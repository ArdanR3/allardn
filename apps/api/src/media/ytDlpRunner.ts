import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_FORMAT_OPTIONS,
  DEFAULT_PHOTO_FORMAT_OPTIONS,
  isPhotoFormat,
  validateMediaUrl,
  type BinaryHealth,
  type FormatOption,
  type InspectResponse,
  type MediaFormat,
  type MediaKind,
  type Platform,
} from "@allardn/shared";
import {
  buildGalleryDlDownloadArgs,
  buildGalleryDlInspectArgs,
  isLikelyPhotoUrl,
  parseGalleryDlDumpJson,
  shouldFallbackToGalleryDl,
} from "./galleryDlArgs.js";
import {
  packageDownloadedPhotos,
  type ConvertImageFn,
  type PhotoFormat,
} from "./photoPackager.js";
import {
  parseFinalFilePathLine,
  parseYtDlpProgressLine,
  type ParsedProgress,
} from "./progressParser.js";
import {
  buildDownloadArgs,
  buildInspectArgs,
  buildYtDlpThumbnailArgs,
  isAudioFormat,
} from "./ytDlpArgs.js";

export interface StartDownloadParams {
  jobId: string;
  url: string;
  format: MediaFormat;
  mediaKind?: MediaKind;
  downloadsDir: string;
  timeoutMs: number;
  onProgress: (progress: ParsedProgress) => void;
}

export interface DownloadResult {
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  photoCount?: number;
}

export interface DownloadExecutionHandle {
  promise: Promise<DownloadResult>;
  cancel: () => void;
}

export interface MediaEngine {
  checkBinaries(): Promise<{
    ytDlp: BinaryHealth;
    galleryDl: BinaryHealth;
    ffmpeg: BinaryHealth;
  }>;
  inspect(url: string): Promise<InspectResponse>;
  startDownload(params: StartDownloadParams): DownloadExecutionHandle;
}

export interface YtDlpMediaEngineOptions {
  ytDlpBin: string;
  galleryDlBin: string;
  ffmpegBin: string;
  maxPhotosPerJob?: number;
  cookiesFilePath?: string;
  inspectTimeoutMs?: number;
  convertImage?: ConvertImageFn;
}

interface RawYtDlpFormat {
  height?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
}

interface RawYtDlpMetadata {
  title?: unknown;
  uploader?: unknown;
  channel?: unknown;
  creator?: unknown;
  duration?: unknown;
  thumbnail?: unknown;
  formats?: unknown;
}

function runQuickVersionCheck(bin: string, args: string[], timeoutMs = 4000): Promise<BinaryHealth> {
  return new Promise((resolve) => {
    let stdout = "";
    let settled = false;

    const finish = (result: BinaryHealth) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(bin, args, { shell: false, windowsHide: true });
    } catch {
      finish({ available: false, version: null });
      return;
    }

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ available: false, version: null });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    child.on("error", () => {
      finish({ available: false, version: null });
    });

    child.on("close", (code) => {
      if (code === 0) {
        const firstLine = stdout.split(/\r?\n/)[0]?.trim() || null;
        finish({ available: true, version: firstLine });
      } else {
        finish({ available: false, version: null });
      }
    });
  });
}

function buildAvailableFormats(rawFormats: unknown): FormatOption[] {
  let maxVideoHeight = 0;
  if (Array.isArray(rawFormats)) {
    for (const item of rawFormats as RawYtDlpFormat[]) {
      const height = typeof item?.height === "number" ? item.height : 0;
      const vcodec = typeof item?.vcodec === "string" ? item.vcodec : "";
      if (height > maxVideoHeight && vcodec !== "none") {
        maxVideoHeight = height;
      }
    }
  }

  return DEFAULT_FORMAT_OPTIONS.filter((opt) => {
    if (opt.container === "mp3" || opt.format === "mp4_best") return true;
    if (!maxVideoHeight || !opt.maxHeight) return true;
    return maxVideoHeight >= opt.maxHeight;
  });
}

function hasAnyVideoOrAudioStream(rawFormats: unknown): boolean {
  if (!Array.isArray(rawFormats) || rawFormats.length === 0) return false;
  return (rawFormats as RawYtDlpFormat[]).some((item) => {
    const vcodec = typeof item?.vcodec === "string" ? item.vcodec : "";
    const acodec = typeof item?.acodec === "string" ? item.acodec : "";
    return (vcodec !== "" && vcodec !== "none") || (acodec !== "" && acodec !== "none");
  });
}

function sanitizeThumbnail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export class YtDlpMediaEngine implements MediaEngine {
  private readonly ytDlpBin: string;
  private readonly galleryDlBin: string;
  private readonly ffmpegBin: string;
  private readonly maxPhotosPerJob: number;
  private readonly cookiesFilePath?: string;
  private readonly inspectTimeoutMs: number;
  private readonly convertImage?: ConvertImageFn;

  constructor(options: YtDlpMediaEngineOptions) {
    this.ytDlpBin = options.ytDlpBin;
    this.galleryDlBin = options.galleryDlBin;
    this.ffmpegBin = options.ffmpegBin;
    this.maxPhotosPerJob = Math.max(1, options.maxPhotosPerJob ?? 30);
    this.cookiesFilePath = options.cookiesFilePath;
    this.inspectTimeoutMs = options.inspectTimeoutMs ?? 30_000;
    this.convertImage = options.convertImage;
  }

  public async checkBinaries(): Promise<{
    ytDlp: BinaryHealth;
    galleryDl: BinaryHealth;
    ffmpeg: BinaryHealth;
  }> {
    const [ytDlp, galleryDl, ffmpeg] = await Promise.all([
      runQuickVersionCheck(this.ytDlpBin, ["--version"]),
      runQuickVersionCheck(this.galleryDlBin, ["--version"]),
      runQuickVersionCheck(this.ffmpegBin, ["-version"]),
    ]);
    return { ytDlp, galleryDl, ffmpeg };
  }

  public async inspect(rawUrl: string): Promise<InspectResponse> {
    const validated = validateMediaUrl(rawUrl);
    if (!validated.valid) {
      throw new Error(validated.error);
    }

    if (isLikelyPhotoUrl(validated.normalizedUrl)) {
      return this.inspectWithGalleryDl(validated.normalizedUrl, validated.platform);
    }

    try {
      const videoMeta = await this.inspectWithYtDlp(
        validated.normalizedUrl,
        validated.platform
      );
      return videoMeta;
    } catch (ytErr) {
      const message = ytErr instanceof Error ? ytErr.message : String(ytErr);
      if (shouldFallbackToGalleryDl(message)) {
        try {
          return await this.inspectWithGalleryDl(validated.normalizedUrl, validated.platform);
        } catch {
          // If gallery-dl fallback also fails (e.g. missing binary or private post), surface original error
          throw ytErr;
        }
      }
      throw ytErr;
    }
  }

  private async inspectWithYtDlp(
    normalizedUrl: string,
    platform: Platform
  ): Promise<InspectResponse> {
    const args = buildInspectArgs(normalizedUrl, {
      cookiesFilePath: this.cookiesFilePath,
    });

    const stdout = await this.spawnCaptureStdout(
      this.ytDlpBin,
      args,
      this.inspectTimeoutMs,
      "yt-dlp"
    );

    let meta: RawYtDlpMetadata;
    try {
      meta = JSON.parse(stdout) as RawYtDlpMetadata;
    } catch {
      throw new Error("Metadata dari yt-dlp tidak dapat diparsing sebagai JSON valid.");
    }

    if (Array.isArray(meta.formats) && meta.formats.length > 0 && !hasAnyVideoOrAudioStream(meta.formats)) {
      throw new Error("No video formats found on this post.");
    }

    const title =
      typeof meta.title === "string" && meta.title.trim().length > 0
        ? meta.title.trim()
        : "Untitled Media";

    const uploaderRaw = meta.uploader ?? meta.channel ?? meta.creator;
    const uploader =
      typeof uploaderRaw === "string" && uploaderRaw.trim().length > 0
        ? uploaderRaw.trim()
        : null;

    const durationSeconds =
      typeof meta.duration === "number" && Number.isFinite(meta.duration) && meta.duration >= 0
        ? Math.round(meta.duration)
        : null;

    return {
      platform,
      normalizedUrl,
      mediaKind: "video",
      photoCount: 1,
      title,
      uploader,
      durationSeconds,
      thumbnail: sanitizeThumbnail(meta.thumbnail),
      availableFormats: buildAvailableFormats(meta.formats),
      availablePhotoFormats: [...DEFAULT_PHOTO_FORMAT_OPTIONS],
    };
  }

  private async inspectWithGalleryDl(
    normalizedUrl: string,
    platform: Platform
  ): Promise<InspectResponse> {
    const args = buildGalleryDlInspectArgs(normalizedUrl, {
      cookiesFilePath: this.cookiesFilePath,
      maxPhotos: this.maxPhotosPerJob,
    });

    const stdout = await this.spawnCaptureStdout(
      this.galleryDlBin,
      args,
      this.inspectTimeoutMs,
      "gallery-dl"
    );

    const parsed = parseGalleryDlDumpJson(stdout);
    return {
      platform,
      normalizedUrl,
      mediaKind: parsed.mediaKind,
      photoCount: parsed.photoCount,
      title: parsed.title,
      uploader: parsed.uploader,
      durationSeconds: null,
      thumbnail: parsed.thumbnail,
      availableFormats: [],
      availablePhotoFormats: [...DEFAULT_PHOTO_FORMAT_OPTIONS],
    };
  }

  private spawnCaptureStdout(
    bin: string,
    args: string[],
    timeoutMs: number,
    label: string
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let out = "";
      let err = "";
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const child = spawn(bin, args, { shell: false, windowsHide: true });

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish(() => reject(new Error(`Inspeksi metadata media (${label}) melebihi batas waktu.`)));
      }, timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        err += chunk.toString("utf8");
      });

      child.on("error", (error) => {
        finish(() =>
          reject(new Error(`Gagal menjalankan ${label} (${bin}): ${error.message}`))
        );
      });

      child.on("close", (code) => {
        if (code === 0) {
          finish(() => resolve(out));
        } else {
          const reason = err.trim().split(/\r?\n/).pop() || `exit code ${code ?? "unknown"}`;
          finish(() => reject(new Error(`Gagal mengambil metadata media: ${reason}`)));
        }
      });
    });
  }

  public startDownload(params: StartDownloadParams): DownloadExecutionHandle {
    if (isPhotoFormat(params.format)) {
      return this.startPhotoDownload(params);
    }
    return this.startVideoOrAudioDownload(params);
  }

  private startPhotoDownload(params: StartDownloadParams): DownloadExecutionHandle {
    let cancelled = false;
    let timedOut = false;
    let activeChild: ReturnType<typeof spawn> | null = null;

    const stageDir = path.join(params.downloadsDir, `${params.jobId}_stage`);
    const isPhotoPost = params.mediaKind === "photo" || params.mediaKind === "carousel";

    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (activeChild) {
        try {
          activeChild.kill("SIGTERM");
          const ref = activeChild;
          const forceTimer = setTimeout(() => {
            if (!ref.killed) ref.kill("SIGKILL");
          }, 3000);
          forceTimer.unref();
        } catch {
          // Ignore already exited
        }
      }
    };

    const promise = (async (): Promise<DownloadResult> => {
      await fs.mkdir(stageDir, { recursive: true });

      try {
        params.onProgress({
          percent: 12,
          speed: null,
          eta: null,
          phase: "downloading",
        });

        const bin = isPhotoPost ? this.galleryDlBin : this.ytDlpBin;
        const args = isPhotoPost
          ? buildGalleryDlDownloadArgs({
              url: params.url,
              targetDir: stageDir,
              cookiesFilePath: this.cookiesFilePath,
              maxPhotos: this.maxPhotosPerJob,
            })
          : buildYtDlpThumbnailArgs({
              url: params.url,
              outputTemplate: path.join(stageDir, "cover.%(ext)s"),
              cookiesFilePath: this.cookiesFilePath,
            });

        await new Promise<void>((resolve, reject) => {
          let lastErrorLine = "";
          let downloadedCount = 0;
          let settled = false;

          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutTimer);
            activeChild = null;
            fn();
          };

          const child = spawn(bin, args, { shell: false, windowsHide: true });
          activeChild = child;

          const timeoutTimer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
            finish(() =>
              reject(
                new Error(
                  `Unduhan foto melebihi batas waktu (${Math.round(params.timeoutMs / 1000)} detik).`
                )
              )
            );
          }, params.timeoutMs);

          child.stdout?.on("data", (chunk: Buffer) => {
            const lines = chunk.toString("utf8").split(/\r?\n/).filter(Boolean);
            if (lines.length > 0) {
              downloadedCount += lines.length;
              const progressPct = Math.min(82, 20 + downloadedCount * 10);
              params.onProgress({
                percent: progressPct,
                speed: null,
                eta: null,
                phase: "downloading",
              });
            }
          });

          child.stderr?.on("data", (chunk: Buffer) => {
            const lines = chunk.toString("utf8").split(/\r?\n/);
            for (const line of lines) {
              const trimmed = line.trim();
              if (trimmed.length > 0) lastErrorLine = trimmed;
            }
          });

          child.on("error", (err) => {
            finish(() =>
              reject(new Error(`Gagal menjalankan ${isPhotoPost ? "gallery-dl" : "yt-dlp"}: ${err.message}`))
            );
          });

          child.on("close", (code) => {
            if (cancelled) {
              finish(() => reject(new Error("Job dibatalkan oleh pengguna.")));
              return;
            }
            if (timedOut) return;
            if (code !== 0) {
              finish(() =>
                reject(
                  new Error(
                    lastErrorLine ||
                      `${isPhotoPost ? "gallery-dl" : "yt-dlp"} berhenti dengan exit code ${code ?? "unknown"}.`
                  )
                )
              );
              return;
            }
            finish(() => resolve());
          });
        });

        if (cancelled) {
          throw new Error("Job dibatalkan oleh pengguna.");
        }

        params.onProgress({
          percent: 90,
          speed: null,
          eta: null,
          phase: "converting",
        });

        const packaged = await packageDownloadedPhotos({
          jobId: params.jobId,
          sourceDir: stageDir,
          downloadsDir: params.downloadsDir,
          format: params.format as PhotoFormat,
          maxPhotos: this.maxPhotosPerJob,
          ffmpegBin: this.ffmpegBin,
          convertImage: this.convertImage,
        });

        return packaged;
      } finally {
        await fs.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
      }
    })();

    return { promise, cancel };
  }

  private startVideoOrAudioDownload(params: StartDownloadParams): DownloadExecutionHandle {
    let cancelled = false;
    let timedOut = false;

    const outputTemplate = path.join(params.downloadsDir, `${params.jobId}.%(ext)s`);
    const args = buildDownloadArgs({
      url: params.url,
      format: params.format,
      outputTemplate,
      cookiesFilePath: this.cookiesFilePath,
    });

    const child = spawn(this.ytDlpBin, args, { shell: false, windowsHide: true });

    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      try {
        child.kill("SIGTERM");
        const forceTimer = setTimeout(() => {
          if (!child.killed) {
            child.kill("SIGKILL");
          }
        }, 3000);
        forceTimer.unref();
      } catch {
        // Ignore if already exited
      }
    };

    const promise = new Promise<DownloadResult>((resolve, reject) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      let lastErrorLine = "";
      let finalFilePath: string | null = null;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        fn();
      };

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
        finish(() =>
          reject(
            new Error(
              `Unduhan melebihi batas waktu (${Math.round(params.timeoutMs / 1000)} detik).`
            )
          )
        );
      }, params.timeoutMs);

      const handleLine = (line: string) => {
        const parsedFile = parseFinalFilePathLine(line);
        if (parsedFile) {
          finalFilePath = parsedFile;
          return;
        }
        const progress = parseYtDlpProgressLine(line);
        if (progress) {
          params.onProgress(progress);
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) handleLine(line);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.length > 0) {
            lastErrorLine = trimmed;
          }
          handleLine(line);
        }
      });

      child.on("error", (error) => {
        finish(() => reject(new Error(`Gagal menjalankan yt-dlp: ${error.message}`)));
      });

      child.on("close", async (code) => {
        if (stdoutBuf.trim()) handleLine(stdoutBuf);
        if (stderrBuf.trim()) handleLine(stderrBuf);

        if (cancelled) {
          finish(() => reject(new Error("Job dibatalkan oleh pengguna.")));
          return;
        }
        if (timedOut) {
          return;
        }
        if (code !== 0) {
          finish(() =>
            reject(
              new Error(
                lastErrorLine || `yt-dlp berhenti dengan exit code ${code ?? "unknown"}.`
              )
            )
          );
          return;
        }

        try {
          let resolvedPath = finalFilePath;
          if (!resolvedPath) {
            const expectedExt = isAudioFormat(params.format) ? ".mp3" : ".mp4";
            resolvedPath = path.join(params.downloadsDir, `${params.jobId}${expectedExt}`);
          }

          const stat = await fs.stat(resolvedPath);
          const fileName = path.basename(resolvedPath);
          finish(() =>
            resolve({
              fileName,
              filePath: resolvedPath,
              fileSizeBytes: stat.size,
            })
          );
        } catch (err) {
          finish(() =>
            reject(
              new Error(
                `File hasil unduhan tidak ditemukan setelah proses selesai: ${
                  err instanceof Error ? err.message : String(err)
                }`
              )
            )
          );
        }
      });
    });

    return { promise, cancel };
  }
}

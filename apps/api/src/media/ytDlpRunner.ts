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
import {
  isSafeUpstreamPreviewUrl,
  sanitizeUpstreamHeaders,
  type PreviewStreamTarget,
  type PreviewTokenStore,
} from "./previewStore.js";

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
  previewStore?: PreviewTokenStore;
}

export interface RawYtDlpFormat {
  url?: unknown;
  ext?: unknown;
  protocol?: unknown;
  height?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  tbr?: unknown;
  http_headers?: unknown;
}

export interface RawYtDlpMetadata {
  title?: unknown;
  uploader?: unknown;
  channel?: unknown;
  creator?: unknown;
  duration?: unknown;
  thumbnail?: unknown;
  url?: unknown;
  ext?: unknown;
  protocol?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  http_headers?: unknown;
  formats?: unknown;
}

function isDirectHttpProtocol(protocol: unknown): boolean {
  if (typeof protocol !== "string" || protocol.trim() === "") return true;
  const p = protocol.toLowerCase();
  return p === "https" || p === "http";
}

function inferMimeType(ext: unknown, isAudioOnly: boolean): string {
  const clean = typeof ext === "string" ? ext.toLowerCase().trim() : "";
  if (isAudioOnly) {
    if (clean === "m4a" || clean === "mp4") return "audio/mp4";
    if (clean === "webm") return "audio/webm";
    if (clean === "mp3") return "audio/mpeg";
    return "audio/mp4";
  }
  if (clean === "webm") return "video/webm";
  return "video/mp4";
}

export function selectBestProgressivePreview(
  meta: RawYtDlpMetadata
): { kind: "video" | "audio"; stream: PreviewStreamTarget } | null {
  const baseHeaders = sanitizeUpstreamHeaders(meta.http_headers);
  const rawFormats: RawYtDlpFormat[] = Array.isArray(meta.formats)
    ? (meta.formats as RawYtDlpFormat[])
    : [];

  const progressiveVideo: Array<{
    url: string;
    height: number;
    ext: string;
    tbr: number;
    headers: Record<string, string>;
  }> = [];

  const progressiveAudio: Array<{
    url: string;
    ext: string;
    tbr: number;
    headers: Record<string, string>;
  }> = [];

  for (const fmt of rawFormats) {
    if (typeof fmt?.url !== "string" || !isSafeUpstreamPreviewUrl(fmt.url)) continue;
    if (!isDirectHttpProtocol(fmt.protocol)) continue;

    const vcodec = typeof fmt.vcodec === "string" ? fmt.vcodec.toLowerCase() : "";
    const acodec = typeof fmt.acodec === "string" ? fmt.acodec.toLowerCase() : "";
    const hasVideo = vcodec !== "" && vcodec !== "none";
    const hasAudio = acodec !== "" && acodec !== "none";
    const ext = typeof fmt.ext === "string" ? fmt.ext.toLowerCase() : "mp4";
    const tbr = typeof fmt.tbr === "number" && Number.isFinite(fmt.tbr) ? fmt.tbr : 0;
    const height = typeof fmt.height === "number" && Number.isFinite(fmt.height) ? fmt.height : 0;
    const headers = {
      ...baseHeaders,
      ...sanitizeUpstreamHeaders(fmt.http_headers),
    };

    if (hasVideo && hasAudio) {
      progressiveVideo.push({ url: fmt.url, height, ext, tbr, headers });
    } else if (!hasVideo && hasAudio && (ext === "m4a" || ext === "mp3" || ext === "webm" || ext === "mp4")) {
      progressiveAudio.push({ url: fmt.url, ext, tbr, headers });
    }
  }

  if (progressiveVideo.length > 0) {
    // Score candidates: prefer MP4 progressive between 360p and 720p closest to 720p
    const score = (c: { height: number; ext: string; tbr: number }) => {
      const mp4Bonus = c.ext === "mp4" ? 1000 : 0;
      let resScore = 0;
      if (c.height >= 360 && c.height <= 720) {
        resScore = 500 + c.height; // 720p beats 480p beats 360p
      } else if (c.height > 720) {
        resScore = 400 - Math.min(300, (c.height - 720) / 4); // prefer closest to 720p if >720p
      } else {
        resScore = 200 + c.height;
      }
      return mp4Bonus + resScore + Math.min(50, c.tbr / 100);
    };

    progressiveVideo.sort((a, b) => score(b) - score(a));
    const best = progressiveVideo[0]!;
    return {
      kind: "video",
      stream: {
        url: best.url,
        headers: best.headers,
        mimeType: inferMimeType(best.ext, false),
        canSeek: true,
      },
    };
  }

  // Fallback: top-level direct progressive URL (common on X / TikTok / Facebook single-stream extractors)
  if (
    typeof meta.url === "string" &&
    isSafeUpstreamPreviewUrl(meta.url) &&
    isDirectHttpProtocol(meta.protocol)
  ) {
    const vcodec = typeof meta.vcodec === "string" ? meta.vcodec.toLowerCase() : "";
    const isAudioOnly = vcodec === "none";
    return {
      kind: isAudioOnly ? "audio" : "video",
      stream: {
        url: meta.url,
        headers: baseHeaders,
        mimeType: inferMimeType(meta.ext, isAudioOnly),
        canSeek: true,
      },
    };
  }

  if (progressiveAudio.length > 0) {
    progressiveAudio.sort((a, b) => {
      const aMp4 = a.ext === "m4a" || a.ext === "mp4" || a.ext === "mp3" ? 1 : 0;
      const bMp4 = b.ext === "m4a" || b.ext === "mp4" || b.ext === "mp3" ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      return b.tbr - a.tbr;
    });
    const bestAudio = progressiveAudio[0]!;
    return {
      kind: "audio",
      stream: {
        url: bestAudio.url,
        headers: bestAudio.headers,
        mimeType: inferMimeType(bestAudio.ext, true),
        canSeek: true,
      },
    };
  }

  return null;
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
  private readonly previewStore?: PreviewTokenStore;

  constructor(options: YtDlpMediaEngineOptions) {
    this.ytDlpBin = options.ytDlpBin;
    this.galleryDlBin = options.galleryDlBin;
    this.ffmpegBin = options.ffmpegBin;
    this.maxPhotosPerJob = Math.max(1, options.maxPhotosPerJob ?? 30);
    this.cookiesFilePath = options.cookiesFilePath;
    this.inspectTimeoutMs = options.inspectTimeoutMs ?? 30_000;
    this.convertImage = options.convertImage;
    this.previewStore = options.previewStore;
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

    const selectedPreview = selectBestProgressivePreview(meta);
    const preview = this.previewStore
      ? selectedPreview
        ? this.previewStore.register({
            kind: selectedPreview.kind,
            videoStream: selectedPreview.stream,
          })
        : this.previewStore.register({
            kind: "none",
            note: "Sumber memakai stream DASH/HLS terpisah tanpa MP4 progresif langsung. Pilih format MP4/MP3 untuk mengunduh penuh.",
          })
      : undefined;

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
      ...(preview ? { preview } : {}),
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
    const preview = this.previewStore
      ? this.previewStore.register({
          kind: parsed.imageUrls.length > 0 ? "images" : "none",
          images: parsed.imageUrls.map((url) => ({
            url,
            headers: parsed.httpHeaders,
          })),
          note:
            parsed.imageUrls.length === 0
              ? "Slide foto tidak menyediakan URL pratinjau langsung. Gunakan tombol Unduh untuk mengambil arsip penuh."
              : undefined,
        })
      : undefined;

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
      ...(preview ? { preview } : {}),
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

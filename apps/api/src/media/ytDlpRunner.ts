import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_FORMAT_OPTIONS,
  validateMediaUrl,
  type BinaryHealth,
  type FormatOption,
  type InspectResponse,
  type MediaFormat,
} from "@allardn/shared";
import { parseFinalFilePathLine, parseYtDlpProgressLine, type ParsedProgress } from "./progressParser.js";
import { buildDownloadArgs, buildInspectArgs, isAudioFormat } from "./ytDlpArgs.js";

export interface StartDownloadParams {
  jobId: string;
  url: string;
  format: MediaFormat;
  downloadsDir: string;
  timeoutMs: number;
  onProgress: (progress: ParsedProgress) => void;
}

export interface DownloadResult {
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
}

export interface DownloadExecutionHandle {
  promise: Promise<DownloadResult>;
  cancel: () => void;
}

export interface MediaEngine {
  checkBinaries(): Promise<{ ytDlp: BinaryHealth; ffmpeg: BinaryHealth }>;
  inspect(url: string): Promise<InspectResponse>;
  startDownload(params: StartDownloadParams): DownloadExecutionHandle;
}

export interface YtDlpMediaEngineOptions {
  ytDlpBin: string;
  ffmpegBin: string;
  cookiesFilePath?: string;
  inspectTimeoutMs?: number;
}

interface RawYtDlpFormat {
  height?: unknown;
  vcodec?: unknown;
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
  private readonly ffmpegBin: string;
  private readonly cookiesFilePath?: string;
  private readonly inspectTimeoutMs: number;

  constructor(options: YtDlpMediaEngineOptions) {
    this.ytDlpBin = options.ytDlpBin;
    this.ffmpegBin = options.ffmpegBin;
    this.cookiesFilePath = options.cookiesFilePath;
    this.inspectTimeoutMs = options.inspectTimeoutMs ?? 30_000;
  }

  public async checkBinaries(): Promise<{ ytDlp: BinaryHealth; ffmpeg: BinaryHealth }> {
    const [ytDlp, ffmpeg] = await Promise.all([
      runQuickVersionCheck(this.ytDlpBin, ["--version"]),
      runQuickVersionCheck(this.ffmpegBin, ["-version"]),
    ]);
    return { ytDlp, ffmpeg };
  }

  public async inspect(rawUrl: string): Promise<InspectResponse> {
    const validated = validateMediaUrl(rawUrl);
    if (!validated.valid) {
      throw new Error(validated.error);
    }

    const args = buildInspectArgs(validated.normalizedUrl, {
      cookiesFilePath: this.cookiesFilePath,
    });

    const stdout = await new Promise<string>((resolve, reject) => {
      let out = "";
      let err = "";
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const child = spawn(this.ytDlpBin, args, { shell: false, windowsHide: true });

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish(() => reject(new Error("Inspeksi metadata media melebihi batas waktu.")));
      }, this.inspectTimeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        err += chunk.toString("utf8");
      });

      child.on("error", (error) => {
        finish(() =>
          reject(
            new Error(
              `Gagal menjalankan yt-dlp (${this.ytDlpBin}): ${error.message}`
            )
          )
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

    let meta: RawYtDlpMetadata;
    try {
      meta = JSON.parse(stdout) as RawYtDlpMetadata;
    } catch {
      throw new Error("Metadata dari yt-dlp tidak dapat diparsing sebagai JSON valid.");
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
      platform: validated.platform,
      normalizedUrl: validated.normalizedUrl,
      title,
      uploader,
      durationSeconds,
      thumbnail: sanitizeThumbnail(meta.thumbnail),
      availableFormats: buildAvailableFormats(meta.formats),
    };
  }

  public startDownload(params: StartDownloadParams): DownloadExecutionHandle {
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
          reject(new Error(`Unduhan melebihi batas waktu (${Math.round(params.timeoutMs / 1000)} detik).`))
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
            const candidate = path.join(params.downloadsDir, `${params.jobId}${expectedExt}`);
            resolvedPath = candidate;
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

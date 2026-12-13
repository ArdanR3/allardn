import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Platform } from "@allardn/shared";
import { withTempCookieFile } from "./cookiesResolver.js";
import { isValidPreviewTokenFormat } from "./previewStore.js";
import {
  isHttpProxyScheme,
  normalizeYoutubeProxyUrl,
  redactProxyCredentials,
} from "./proxySecurity.js";
import {
  buildYtDlpExtractorArgs,
  normalizePotProviderUrl,
  normalizeYouTubeShortsUrl,
} from "./ytDlpArgs.js";

export interface PreviewMuxSource {
  url: string;
  platform: Platform;
  durationSeconds: number | null;
  cookiesFilePath?: string;
  extractorArgs?: string[];
  userAgent?: string;
  ytPotProviderUrl?: string;
  youtubeProxyUrl?: string;
}

export type PreviewMuxExecutor = (params: {
  token: string;
  source: PreviewMuxSource;
  outputFilePath: string;
}) => Promise<void>;

export interface OnDemandPreviewMuxerOptions {
  previewTempDir?: string;
  cookiesTempDir?: string;
  ytDlpBin?: string;
  ytPotProviderUrl?: string;
  youtubeProxyUrl?: string;
  maxDurationSeconds?: number;
  muxTimeoutMs?: number;
  ttlMs?: number;
  now?: () => number;
  executor?: PreviewMuxExecutor;
}

export const MAX_ON_DEMAND_PREVIEW_DURATION_SECONDS = 600; // 10 minutes

export function buildPreviewMuxArgs(params: {
  url: string;
  platform: Platform;
  outputFilePath: string;
  cookiesFilePath?: string;
  extractorArgs?: string[];
  userAgent?: string;
  ytPotProviderUrl?: string;
  youtubeProxyUrl?: string;
}): string[] {
  const targetUrl = normalizeYouTubeShortsUrl(params.url);
  const args: string[] = [
    "--no-playlist",
    "--no-exec",
    "--no-warnings",
    "--no-part",
    "--max-filesize",
    "150M",
    // Prefer H.264 (avc1) up to 720p so ffmpeg can stream-copy faststart with minimal CPU/RAM
    "-S",
    "vcodec:h264,res:720,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=720]+ba[ext=m4a]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[vcodec^=avc1][height<=720]/b[height<=720]/bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
    "--postprocessor-args",
    "Merger+ffmpeg:-c copy -movflags +faststart",
    "-o",
    params.outputFilePath,
  ];

  if (params.platform === "tiktok") {
    args.push("--impersonate", "chrome");
  }

  if (params.userAgent?.trim()) {
    args.push("--user-agent", params.userAgent.trim());
  }

  // Apply YouTube-only proxy to yt-dlp and, for HTTP/HTTPS proxy schemes, to FFmpeg input stream reading
  const youtubeProxy =
    params.platform === "youtube"
      ? normalizeYoutubeProxyUrl(params.youtubeProxyUrl)
      : undefined;
  if (youtubeProxy) {
    args.push("--proxy", youtubeProxy);
    if (isHttpProxyScheme(youtubeProxy)) {
      args.push("--downloader-args", `ffmpeg_i:-http_proxy ${youtubeProxy}`);
    }
  }

  const resolvedExtractorArgs = buildYtDlpExtractorArgs(
    params.platform,
    params.extractorArgs,
    params.ytPotProviderUrl
  );
  for (const extArg of resolvedExtractorArgs) {
    args.push("--extractor-args", extArg);
  }

  if (params.cookiesFilePath?.trim()) {
    args.push("--cookies", params.cookiesFilePath.trim());
  }

  args.push("--", targetUrl);
  return args;
}

export class OnDemandPreviewMuxer {
  private readonly previewTempDir: string;
  private readonly cookiesTempDir?: string;
  private readonly ytDlpBin: string;
  private readonly ytPotProviderUrl?: string;
  private readonly youtubeProxyUrl?: string;
  private readonly maxDurationSeconds: number;
  private readonly muxTimeoutMs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly executor: PreviewMuxExecutor;
  private readonly inFlight = new Map<string, Promise<string>>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options?: OnDemandPreviewMuxerOptions) {
    this.previewTempDir = path.resolve(
      options?.previewTempDir?.trim() || path.join(os.tmpdir(), "allardn-preview")
    );
    this.cookiesTempDir = options?.cookiesTempDir;
    this.ytDlpBin = options?.ytDlpBin?.trim() || "yt-dlp";
    this.ytPotProviderUrl = normalizePotProviderUrl(options?.ytPotProviderUrl);
    this.youtubeProxyUrl = normalizeYoutubeProxyUrl(options?.youtubeProxyUrl);
    this.maxDurationSeconds =
      options?.maxDurationSeconds ?? MAX_ON_DEMAND_PREVIEW_DURATION_SECONDS;
    this.muxTimeoutMs = options?.muxTimeoutMs ?? 75_000;
    this.ttlMs = options?.ttlMs ?? 15 * 60 * 1000;
    this.now = options?.now ?? (() => Date.now());
    this.executor = options?.executor ?? ((p) => this.runDefaultYtDlpMux(p));
  }

  public getPreviewTempDir(): string {
    return this.previewTempDir;
  }

  public getOutputPath(token: string): string {
    if (!isValidPreviewTokenFormat(token)) {
      throw new Error("Token preview tidak valid untuk muxer.");
    }
    return path.join(this.previewTempDir, `${token}.mp4`);
  }

  public startCleanupTimer(intervalMs = 120_000): void {
    this.stopCleanupTimer();
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredFiles();
    }, intervalMs);
    this.cleanupTimer.unref();
  }

  public stopCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * Ensures a single faststart MP4 exists at `/tmp/allardn-preview/<token>.mp4`.
   * Uses a single-flight Promise lock per token so concurrent browser Range requests
   * never spawn duplicate yt-dlp/ffmpeg processes.
   */
  public async ensureMuxedFile(token: string, source: PreviewMuxSource): Promise<string> {
    if (
      source.durationSeconds !== null &&
      source.durationSeconds > this.maxDurationSeconds
    ) {
      throw new Error(
        `Video berdurasi lebih dari ${Math.round(this.maxDurationSeconds / 60)} menit; gunakan tombol Mulai Unduh langsung.`
      );
    }

    const finalPath = this.getOutputPath(token);

    // Return immediately if already muxed and non-empty
    try {
      const existing = await fs.stat(finalPath);
      if (existing.isFile() && existing.size > 0) {
        return finalPath;
      }
    } catch {
      // Not created yet
    }

    // Single-flight Promise lock per token
    const pending = this.inFlight.get(token);
    if (pending) {
      return pending;
    }

    const work = (async (): Promise<string> => {
      await fs.mkdir(this.previewTempDir, { recursive: true });
      const tempPath = path.join(this.previewTempDir, `${token}.tmp.mp4`);

      try {
        await this.executor({
          token,
          source,
          outputFilePath: tempPath,
        });

        // Verify output exists (yt-dlp may write tempPath directly)
        const stat = await fs.stat(tempPath);
        if (!stat.isFile() || stat.size === 0) {
          throw new Error("File preview hasil muxing kosong.");
        }

        await fs.rename(tempPath, finalPath);
        return finalPath;
      } catch (error) {
        await fs.unlink(tempPath).catch(() => undefined);
        await this.cleanupTokenArtifacts(token);
        throw error;
      } finally {
        this.inFlight.delete(token);
      }
    })();

    this.inFlight.set(token, work);
    return work;
  }

  public async cleanupFile(token: string): Promise<void> {
    if (!isValidPreviewTokenFormat(token)) return;
    await this.cleanupTokenArtifacts(token);
  }

  private async cleanupTokenArtifacts(token: string): Promise<void> {
    try {
      const files = await fs.readdir(this.previewTempDir);
      const targets = files.filter((name) => name.startsWith(token));
      await Promise.all(
        targets.map((name) =>
          fs.rm(path.join(this.previewTempDir, name), { force: true }).catch(() => undefined)
        )
      );
    } catch {
      // Directory may not exist yet
    }
  }

  public async cleanupExpiredFiles(): Promise<number> {
    let removed = 0;
    const cutoffMs = this.now() - this.ttlMs;
    try {
      const files = await fs.readdir(this.previewTempDir);
      for (const name of files) {
        const fullPath = path.join(this.previewTempDir, name);
        try {
          const st = await fs.stat(fullPath);
          if (st.isFile() && st.mtimeMs <= cutoffMs) {
            await fs.unlink(fullPath).catch(() => undefined);
            removed += 1;
          }
        } catch {
          // Ignore disappeared file
        }
      }
    } catch {
      // Directory may not exist yet
    }
    return removed;
  }

  private runDefaultYtDlpMux(params: {
    token: string;
    source: PreviewMuxSource;
    outputFilePath: string;
  }): Promise<void> {
    const potUrl = params.source.ytPotProviderUrl ?? this.ytPotProviderUrl;
    const proxyUrl = params.source.youtubeProxyUrl ?? this.youtubeProxyUrl;
    return withTempCookieFile(
      params.source.cookiesFilePath,
      async (tempCookiePath) => {
        const args = buildPreviewMuxArgs({
          url: params.source.url,
          platform: params.source.platform,
          outputFilePath: params.outputFilePath,
          cookiesFilePath: tempCookiePath,
          extractorArgs: params.source.extractorArgs,
          userAgent: params.source.userAgent,
          ytPotProviderUrl: potUrl,
          youtubeProxyUrl: proxyUrl,
        });

        await new Promise<void>((resolve, reject) => {
          let stderr = "";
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
            finish(() => reject(new Error("Pembuatan preview MP4 melebihi batas waktu.")));
          }, this.muxTimeoutMs);

          child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });

          child.on("error", (err) => {
            finish(() =>
              reject(
                new Error(
                  redactProxyCredentials(`Gagal menjalankan yt-dlp muxer: ${err.message}`, proxyUrl)
                )
              )
            );
          });

          child.on("close", (code) => {
            if (code === 0) {
              finish(() => resolve());
            } else {
              const reason = redactProxyCredentials(
                stderr.trim().split(/\r?\n/).pop() || `exit code ${code ?? "unknown"}`,
                proxyUrl
              );
              finish(() => reject(new Error(`Muxing preview gagal: ${reason}`)));
            }
          });
        });
      },
      { tempDir: this.cookiesTempDir }
    );
  }
}

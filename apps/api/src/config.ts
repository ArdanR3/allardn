import os from "node:os";
import path from "node:path";

export interface ApiConfig {
  host: string;
  port: number;
  corsOrigin: string;
  downloadsDir: string;
  dataDir: string;
  maxConcurrentJobs: number;
  maxDurationSeconds: number;
  fileTtlMinutes: number;
  jobTimeoutSeconds: number;
  cookiesFilePath?: string;
  ytDlpBin: string;
  galleryDlBin: string;
  ffmpegBin: string;
  maxPhotosPerJob: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const downloadsDir = env.DOWNLOADS_DIR?.trim()
    ? path.resolve(env.DOWNLOADS_DIR.trim())
    : path.join(os.tmpdir(), "allardn-downloads");

  const dataDir = env.DATA_DIR?.trim()
    ? path.resolve(env.DATA_DIR.trim())
    : path.join(os.tmpdir(), "allardn-data");

  const cookiesFilePath = env.COOKIES_FILE_PATH?.trim()
    ? path.resolve(env.COOKIES_FILE_PATH.trim())
    : undefined;

  return {
    host: env.API_HOST?.trim() || "0.0.0.0",
    port: parsePositiveInt(env.API_PORT, 4000, 1, 65535),
    corsOrigin: env.CORS_ORIGIN?.trim() || "http://localhost:3000",
    downloadsDir,
    dataDir,
    maxConcurrentJobs: parsePositiveInt(env.MAX_CONCURRENT_JOBS, 2, 1, 8),
    maxDurationSeconds: parsePositiveInt(env.MAX_DURATION_SECONDS, 3600, 30, 86400),
    fileTtlMinutes: parsePositiveInt(env.FILE_TTL_MINUTES, 60, 1, 1440),
    jobTimeoutSeconds: parsePositiveInt(env.JOB_TIMEOUT_SECONDS, 900, 15, 7200),
    cookiesFilePath,
    ytDlpBin: env.YTDLP_BIN?.trim() || "yt-dlp",
    galleryDlBin: env.GALLERY_DL_BIN?.trim() || "gallery-dl",
    ffmpegBin: env.FFMPEG_BIN?.trim() || "ffmpeg",
    maxPhotosPerJob: parsePositiveInt(env.MAX_PHOTOS_PER_JOB, 30, 1, 100),
  };
}

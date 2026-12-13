import os from "node:os";
import path from "node:path";
import { validateYoutubeProxyUrl } from "./media/proxySecurity.js";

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
  cookiesDir?: string;
  cookiesTempDir: string;
  previewTempDir: string;
  ytPotProviderUrl?: string;
  youtubeProxyUrl?: string;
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

function parseOptionalHttpUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return undefined;
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return undefined;
  }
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

  const cookiesDir = env.COOKIES_DIR?.trim()
    ? path.resolve(env.COOKIES_DIR.trim())
    : undefined;

  const cookiesTempDir = env.COOKIES_TEMP_DIR?.trim()
    ? path.resolve(env.COOKIES_TEMP_DIR.trim())
    : path.join(os.tmpdir(), "allardn-cookies");

  const previewTempDir = env.PREVIEW_TEMP_DIR?.trim()
    ? path.resolve(env.PREVIEW_TEMP_DIR.trim())
    : path.join(os.tmpdir(), "allardn-preview");

  const ytPotProviderUrl = parseOptionalHttpUrl(env.YT_POT_PROVIDER_URL);
  const youtubeProxyUrl = validateYoutubeProxyUrl(env.YOUTUBE_PROXY_URL);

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
    cookiesDir,
    cookiesTempDir,
    previewTempDir,
    ytPotProviderUrl,
    youtubeProxyUrl,
    ytDlpBin: env.YTDLP_BIN?.trim() || "yt-dlp",
    galleryDlBin: env.GALLERY_DL_BIN?.trim() || "gallery-dl",
    ffmpegBin: env.FFMPEG_BIN?.trim() || "ffmpeg",
    maxPhotosPerJob: parsePositiveInt(env.MAX_PHOTOS_PER_JOB, 30, 1, 100),
  };
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/**
 * Checks whether an HTTP(S) origin targets port 3000 on a Tailscale CGNAT IP
 * (100.64.0.0/10) or RFC1918 private LAN IP (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16).
 */
export function isPrivateOrTailscaleOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.port !== "3000") return false;

  const octets = parseIpv4Octets(parsed.hostname);
  if (!octets) return false;
  const [a, b] = octets;

  // Tailscale CGNAT: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // Private LAN: 10.0.0.0/8
  if (a === 10) return true;
  // Private LAN: 172.16.0.0/12 (172.16.0.0 - 172.31.255.255)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // Private LAN: 192.168.0.0/16
  if (a === 192 && b === 168) return true;

  return false;
}

export function isAllowedCorsOrigin(
  origin: string | undefined,
  configuredCorsOrigin: string
): boolean {
  if (!origin) return true;
  if (configuredCorsOrigin.trim() === "*") return true;

  const explicitList = configuredCorsOrigin
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (explicitList.includes(origin)) {
    return true;
  }

  return isPrivateOrTailscaleOrigin(origin);
}

import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_FORMAT_OPTIONS,
  DEFAULT_PHOTO_FORMAT_OPTIONS,
  getYouTubeFallbackThumbnailUrl,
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
  normalizeYouTubeShortsUrl,
} from "./ytDlpArgs.js";
import { resolveCookiesForPlatform, withTempCookieFile } from "./cookiesResolver.js";
import {
  sanitizeUpstreamHeaders,
  type PreviewTokenStore,
} from "./previewStore.js";
import { redactProxyCredentials } from "./proxySecurity.js";

export interface MediaRuntimeOverrides {
  cookiesFilePath?: string;
  cookiesDir?: string;
  cookiesTempDir?: string;
  ytPotProviderUrl?: string;
  youtubeProxyUrl?: string;
}

export interface InspectOptions extends MediaRuntimeOverrides {
  preferCache?: boolean;
}

export interface StartDownloadParams extends MediaRuntimeOverrides {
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

export interface CheckBinariesOptions {
  refresh?: boolean;
}

export interface MediaEngine {
  checkBinaries(options?: CheckBinariesOptions): Promise<{
    ytDlp: BinaryHealth;
    galleryDl: BinaryHealth;
    ffmpeg: BinaryHealth;
  }>;
  inspect(url: string, options?: InspectOptions): Promise<InspectResponse>;
  startDownload(params: StartDownloadParams): DownloadExecutionHandle;
}

export interface YtDlpMediaEngineOptions extends MediaRuntimeOverrides {
  ytDlpBin: string;
  galleryDlBin: string;
  ffmpegBin: string;
  maxPhotosPerJob?: number;
  inspectTimeoutMs?: number;
  inspectCacheTtlMs?: number;
  binaryCheckTimeoutMs?: number;
  binaryCacheTtlMs?: number;
  binaryExistsFn?: (bin: string) => boolean;
  nowFn?: () => number;
  convertImage?: ConvertImageFn;
  previewStore?: PreviewTokenStore;
  spawnFn?: typeof spawn;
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
  cookies?: unknown;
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
  cookies?: unknown;
  formats?: unknown;
}

export const DEFAULT_INSPECT_TIMEOUT_MS = 45_000;
export const DEFAULT_BINARY_PROBE_TIMEOUT_MS = 15_000;
export const DEFAULT_BINARY_CACHE_TTL_MS = 5 * 60 * 1000;

const YT_BOT_OR_CHALLENGE_RE =
  /sign in to confirm|not a bot|confirm your age|http error 429|http error 403|403:\s*forbidden|player response|unable to extract|bot check|cookies|requested format is not available|video unavailable|po token|sabr|nsig|signature extraction|login required/i;
const IMPERSONATE_MISSING_RE = /impersonate target|curl_cffi|impersonation/i;
const TIKTOK_AUTH_OR_403_RE = /http error 403|403|forbidden|login|cookie|blocked/i;

const ROTATED_YOUTUBE_USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
];

export interface YouTubeClientProfile {
  id: string;
  useCookies: boolean;
  userAgent?: string;
  extractorArgs?: string[];
}

export const YOUTUBE_COOKIE_PROFILES: readonly YouTubeClientProfile[] = [
  { id: "default", useCookies: true },
  {
    id: "mweb-web",
    useCookies: true,
    userAgent: ROTATED_YOUTUBE_USER_AGENTS[0],
    extractorArgs: ["youtube:player_client=mweb,web"],
  },
  {
    id: "web-mweb",
    useCookies: true,
    userAgent: ROTATED_YOUTUBE_USER_AGENTS[1],
    extractorArgs: ["youtube:player_client=web,mweb"],
  },
  {
    id: "tv-embedded",
    useCookies: true,
    userAgent: ROTATED_YOUTUBE_USER_AGENTS[0],
    extractorArgs: ["youtube:player_client=tv_embedded,mweb"],
  },
];

export const YOUTUBE_COOKIELESS_PROFILES: readonly YouTubeClientProfile[] = [
  {
    id: "android-vr-mweb-nocookie",
    useCookies: false,
    extractorArgs: ["youtube:player_client=android_vr,mweb"],
  },
  {
    id: "android-vr-nocookie",
    useCookies: false,
    extractorArgs: ["youtube:player_client=android_vr"],
  },
];

export const YOUTUBE_RETRY_PROFILES: readonly YouTubeClientProfile[] = [
  ...YOUTUBE_COOKIE_PROFILES,
  ...YOUTUBE_COOKIELESS_PROFILES,
];

/**
 * Extracts full, readable ERROR lines from yt-dlp / gallery-dl stderr output
 * instead of keeping only the very last line (which can drop the real ERROR line),
 * and always redacts embedded proxy credentials.
 */
export function extractYtDlpErrorMessage(
  stderr: string,
  fallback: string,
  knownProxyUrl?: string
): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return redactProxyCredentials(fallback, knownProxyUrl);

  const errorLines: string[] = [];
  for (const line of lines) {
    if (/^error:/i.test(line) && !errorLines.includes(line)) {
      errorLines.push(line);
    }
  }

  const combined =
    errorLines.length > 0
      ? errorLines.join(" | ")
      : lines.slice(-2).join(" | ");

  const redacted = redactProxyCredentials(combined, knownProxyUrl);
  return redacted.length > 800 ? `${redacted.slice(0, 797)}...` : redacted;
}

/**
 * Rewrites YouTube Shorts URLs (`/shorts/VIDEO_ID`) into standard `https://www.youtube.com/watch?v=VIDEO_ID`
 * so yt-dlp extracts reliable formats and avoids Shorts-specific bot checks.
 */
export const normalizeYtDlpTargetUrl = normalizeYouTubeShortsUrl;

interface BinaryProbeResult extends BinaryHealth {
  timedOut: boolean;
  notFound: boolean;
}

/**
 * Checks whether an executable binary exists at an explicit path or anywhere on process.env.PATH.
 */
export function binaryExistsInPath(bin: string): boolean {
  const trimmed = bin.trim();
  if (!trimmed) return false;

  const isExecutableFile = (candidate: string): boolean => {
    try {
      const stat = fsSync.statSync(candidate);
      if (!stat.isFile()) return false;
      if (process.platform !== "win32") {
        fsSync.accessSync(candidate, fsSync.constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  };

  if (trimmed.includes(path.sep) || trimmed.includes("/")) {
    return isExecutableFile(trimmed);
  }

  const pathEnv = process.env.PATH ?? "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((e) => e.trim())
          .filter(Boolean)
      : [""];

  const hasKnownExt =
    process.platform === "win32" &&
    exts.some((ext) => trimmed.toLowerCase().endsWith(ext.toLowerCase()));

  for (const dir of dirs) {
    if (hasKnownExt || process.platform !== "win32") {
      if (isExecutableFile(path.join(dir, trimmed))) return true;
    } else {
      if (isExecutableFile(path.join(dir, trimmed))) return true;
      for (const ext of exts) {
        if (isExecutableFile(path.join(dir, `${trimmed}${ext}`))) return true;
      }
    }
  }

  return false;
}

function probeBinaryVersion(
  bin: string,
  args: string[],
  timeoutMs: number,
  spawnFn: typeof spawn
): Promise<BinaryProbeResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let settled = false;

    const finish = (result: BinaryProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawnFn(bin, args, { shell: false, windowsHide: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      finish({ available: false, version: null, timedOut: false, notFound: code === "ENOENT" });
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already exited
      }
      finish({ available: false, version: null, timedOut: true, notFound: false });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException)?.code;
      finish({ available: false, version: null, timedOut: false, notFound: code === "ENOENT" });
    });

    child.on("close", (code) => {
      if (code === 0) {
        const firstLine = stdout.split(/\r?\n/)[0]?.trim() || null;
        finish({ available: true, version: firstLine, timedOut: false, notFound: false });
      } else {
        finish({ available: false, version: null, timedOut: false, notFound: false });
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
  private readonly cookiesDir?: string;
  private readonly cookiesTempDir?: string;
  private readonly ytPotProviderUrl?: string;
  private readonly youtubeProxyUrl?: string;
  private readonly inspectTimeoutMs: number;
  private readonly inspectCacheTtlMs: number;
  private readonly binaryCheckTimeoutMs: number;
  private readonly binaryCacheTtlMs: number;
  private readonly binaryExistsFn: (bin: string) => boolean;
  private readonly nowFn: () => number;
  private readonly convertImage?: ConvertImageFn;
  private readonly previewStore?: PreviewTokenStore;
  private readonly spawnFn: typeof spawn;
  private readonly recentInspectCache = new Map<
    string,
    { metadata: InspectResponse; expiresAt: number }
  >();
  private readonly preferredYoutubeProfiles = new Map<
    string,
    { profileId: string; expiresAt: number }
  >();
  private binaryHealthCache: {
    ytDlp: BinaryHealth;
    galleryDl: BinaryHealth;
    ffmpeg: BinaryHealth;
    checkedAtMs: number;
  } | null = null;
  private lastKnownGoodBinaries: {
    ytDlp?: BinaryHealth;
    galleryDl?: BinaryHealth;
    ffmpeg?: BinaryHealth;
  } = {};
  private inFlightBinaryCheck: Promise<{
    ytDlp: BinaryHealth;
    galleryDl: BinaryHealth;
    ffmpeg: BinaryHealth;
  }> | null = null;

  constructor(options: YtDlpMediaEngineOptions) {
    this.ytDlpBin = options.ytDlpBin;
    this.galleryDlBin = options.galleryDlBin;
    this.ffmpegBin = options.ffmpegBin;
    this.maxPhotosPerJob = Math.max(1, options.maxPhotosPerJob ?? 30);
    this.cookiesFilePath = options.cookiesFilePath;
    this.cookiesDir = options.cookiesDir;
    this.cookiesTempDir = options.cookiesTempDir;
    this.ytPotProviderUrl = options.ytPotProviderUrl;
    this.youtubeProxyUrl = options.youtubeProxyUrl;
    this.inspectTimeoutMs = options.inspectTimeoutMs ?? DEFAULT_INSPECT_TIMEOUT_MS;
    this.inspectCacheTtlMs = options.inspectCacheTtlMs ?? 120_000;
    this.binaryCheckTimeoutMs = Math.max(
      100,
      options.binaryCheckTimeoutMs ?? DEFAULT_BINARY_PROBE_TIMEOUT_MS
    );
    this.binaryCacheTtlMs = Math.max(
      0,
      options.binaryCacheTtlMs ?? DEFAULT_BINARY_CACHE_TTL_MS
    );
    this.binaryExistsFn = options.binaryExistsFn ?? binaryExistsInPath;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.convertImage = options.convertImage;
    this.previewStore = options.previewStore;
    this.spawnFn = options.spawnFn ?? spawn;
  }

  private resolveRuntimeConfig(overrides?: MediaRuntimeOverrides): MediaRuntimeOverrides {
    return {
      cookiesDir: overrides?.cookiesDir ?? this.cookiesDir,
      cookiesFilePath: overrides?.cookiesFilePath ?? this.cookiesFilePath,
      cookiesTempDir: overrides?.cookiesTempDir ?? this.cookiesTempDir,
      ytPotProviderUrl: overrides?.ytPotProviderUrl ?? this.ytPotProviderUrl,
      youtubeProxyUrl: overrides?.youtubeProxyUrl ?? this.youtubeProxyUrl,
    };
  }

  private getPlatformCookies(
    platform: Platform,
    runtime?: MediaRuntimeOverrides
  ): string | undefined {
    const resolved = runtime ?? this.resolveRuntimeConfig();
    return resolveCookiesForPlatform(platform, {
      cookiesDir: resolved.cookiesDir,
      legacyCookiesFilePath: resolved.cookiesFilePath,
    });
  }

  private getCachedInspect(cacheKey: string): InspectResponse | null {
    const entry = this.recentInspectCache.get(cacheKey);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.recentInspectCache.delete(cacheKey);
      return null;
    }
    return entry.metadata;
  }

  private setCachedInspect(cacheKey: string, metadata: InspectResponse): void {
    if (this.inspectCacheTtlMs <= 0) return;
    if (this.recentInspectCache.size >= 100) {
      const oldestKey = this.recentInspectCache.keys().next().value;
      if (oldestKey) this.recentInspectCache.delete(oldestKey);
    }
    this.recentInspectCache.set(cacheKey, {
      metadata,
      expiresAt: Date.now() + this.inspectCacheTtlMs,
    });
  }

  private rememberYoutubeProfile(targetUrl: string, profileId: string): void {
    if (this.preferredYoutubeProfiles.size >= 100) {
      const oldestKey = this.preferredYoutubeProfiles.keys().next().value;
      if (oldestKey) this.preferredYoutubeProfiles.delete(oldestKey);
    }
    this.preferredYoutubeProfiles.set(targetUrl, {
      profileId,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
  }

  private getOrderedYoutubeProfiles(
    targetUrl: string,
    hasCookies: boolean
  ): YouTubeClientProfile[] {
    const baseProfiles: YouTubeClientProfile[] = hasCookies
      ? [...YOUTUBE_COOKIE_PROFILES, ...YOUTUBE_COOKIELESS_PROFILES]
      : [
          YOUTUBE_COOKIE_PROFILES[0]!,
          ...YOUTUBE_COOKIELESS_PROFILES,
          ...YOUTUBE_COOKIE_PROFILES.slice(1),
        ];

    const remembered = this.preferredYoutubeProfiles.get(targetUrl);
    if (!remembered || remembered.expiresAt <= Date.now()) {
      if (remembered) this.preferredYoutubeProfiles.delete(targetUrl);
      return baseProfiles;
    }
    const preferred = baseProfiles.find((p) => p.id === remembered.profileId);
    if (!preferred) return baseProfiles;
    return [preferred, ...baseProfiles.filter((p) => p.id !== preferred.id)];
  }

  private async executeWithYouTubeFallback<T>(params: {
    targetUrl: string;
    platformCookies?: string;
    ytPotProviderUrl?: string;
    youtubeProxyUrl?: string;
    isCancelled?: () => boolean;
    onBeforeRetry?: () => Promise<void>;
    attempt: (profile: YouTubeClientProfile) => Promise<T>;
  }): Promise<{ value: T; profile: YouTubeClientProfile }> {
    const profiles = this.getOrderedYoutubeProfiles(
      params.targetUrl,
      Boolean(params.platformCookies)
    );
    let lastError: unknown = null;

    for (let i = 0; i < profiles.length; i += 1) {
      const profile = profiles[i]!;
      if (params.isCancelled?.()) {
        throw new Error("Job dibatalkan oleh pengguna.");
      }

      if (i > 0 && params.onBeforeRetry) {
        await params.onBeforeRetry();
      }

      try {
        const value = await params.attempt(profile);
        this.rememberYoutubeProfile(params.targetUrl, profile.id);
        return { value, profile };
      } catch (err) {
        lastError = err;
        if (params.isCancelled?.()) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (!YT_BOT_OR_CHALLENGE_RE.test(msg)) {
          throw new Error(redactProxyCredentials(msg, params.youtubeProxyUrl));
        }
      }
    }

    const rawReason = lastError instanceof Error ? lastError.message : String(lastError);
    const reason = redactProxyCredentials(rawReason, params.youtubeProxyUrl);
    const cookieHint = params.platformCookies
      ? `File cookie (${path.basename(params.platformCookies)}) dan fallback tanpa cookie (android_vr + PO Token) ditolak YouTube; perbarui youtube.txt`
      : "Fallback tanpa cookie (android_vr + PO Token) ditolak YouTube; pasang cookies/youtube.txt (COOKIES_DIR)";
    const proxyHint = params.youtubeProxyUrl
      ? " atau periksa koneksi YOUTUBE_PROXY_URL."
      : " atau atur YOUTUBE_PROXY_URL (proxy IP residensial/Tailscale) untuk melewati blokir IP datacenter.";
    const potHint = params.ytPotProviderUrl
      ? " Pastikan sidecar PO Token (bgutil-provider) sedang berjalan."
      : "";
    throw new Error(`${reason} — ${cookieHint}${proxyHint}${potHint}`);
  }

  private resolveBinaryProbe(
    key: "ytDlp" | "galleryDl" | "ffmpeg",
    bin: string,
    probe: BinaryProbeResult
  ): BinaryHealth {
    if (probe.available) {
      const valid: BinaryHealth = { available: true, version: probe.version };
      this.lastKnownGoodBinaries[key] = valid;
      return valid;
    }

    if (probe.notFound || !this.binaryExistsFn(bin)) {
      delete this.lastKnownGoodBinaries[key];
      return { available: false, version: null };
    }

    // Stale-while-revalidate: on transient timeout while binary still exists on PATH,
    // retain last known valid version instead of flipping falsely to "Belum terpasang".
    const stale = this.lastKnownGoodBinaries[key];
    if (probe.timedOut && stale?.available) {
      return { ...stale };
    }

    return { available: false, version: null };
  }

  public async checkBinaries(options?: CheckBinariesOptions): Promise<{
    ytDlp: BinaryHealth;
    galleryDl: BinaryHealth;
    ffmpeg: BinaryHealth;
  }> {
    const now = this.nowFn();
    const forceRefresh = Boolean(options?.refresh);

    if (
      !forceRefresh &&
      this.binaryHealthCache &&
      this.binaryHealthCache.ytDlp.available &&
      this.binaryHealthCache.galleryDl.available &&
      this.binaryHealthCache.ffmpeg.available &&
      now - this.binaryHealthCache.checkedAtMs < this.binaryCacheTtlMs
    ) {
      return {
        ytDlp: { ...this.binaryHealthCache.ytDlp },
        galleryDl: { ...this.binaryHealthCache.galleryDl },
        ffmpeg: { ...this.binaryHealthCache.ffmpeg },
      };
    }

    if (this.inFlightBinaryCheck && !forceRefresh) {
      return this.inFlightBinaryCheck;
    }

    const work = (async () => {
      const [ytProbe, glProbe, ffProbe] = await Promise.all([
        probeBinaryVersion(this.ytDlpBin, ["--version"], this.binaryCheckTimeoutMs, this.spawnFn),
        probeBinaryVersion(
          this.galleryDlBin,
          ["--version"],
          this.binaryCheckTimeoutMs,
          this.spawnFn
        ),
        probeBinaryVersion(this.ffmpegBin, ["-version"], this.binaryCheckTimeoutMs, this.spawnFn),
      ]);

      const result = {
        ytDlp: this.resolveBinaryProbe("ytDlp", this.ytDlpBin, ytProbe),
        galleryDl: this.resolveBinaryProbe("galleryDl", this.galleryDlBin, glProbe),
        ffmpeg: this.resolveBinaryProbe("ffmpeg", this.ffmpegBin, ffProbe),
      };

      this.binaryHealthCache = {
        ...result,
        checkedAtMs: this.nowFn(),
      };
      return result;
    })();

    this.inFlightBinaryCheck = work;
    try {
      return await work;
    } finally {
      if (this.inFlightBinaryCheck === work) {
        this.inFlightBinaryCheck = null;
      }
    }
  }

  public async inspect(rawUrl: string, options?: InspectOptions): Promise<InspectResponse> {
    const validated = validateMediaUrl(rawUrl);
    if (!validated.valid) {
      throw new Error(validated.error);
    }

    const runtime = this.resolveRuntimeConfig(options);
    const canonicalUrl = normalizeYtDlpTargetUrl(validated.normalizedUrl);

    if (options?.preferCache) {
      const cached = this.getCachedInspect(canonicalUrl);
      if (cached) {
        return cached;
      }
    }

    if (isLikelyPhotoUrl(validated.normalizedUrl)) {
      const photoMeta = await this.inspectWithGalleryDl(
        validated.normalizedUrl,
        validated.platform,
        runtime
      );
      this.setCachedInspect(canonicalUrl, photoMeta);
      return photoMeta;
    }

    try {
      const videoMeta = await this.inspectWithYtDlp(
        validated.normalizedUrl,
        validated.platform,
        runtime
      );
      this.setCachedInspect(canonicalUrl, videoMeta);
      return videoMeta;
    } catch (ytErr) {
      const message = ytErr instanceof Error ? ytErr.message : String(ytErr);
      if (shouldFallbackToGalleryDl(message)) {
        try {
          const fallbackMeta = await this.inspectWithGalleryDl(
            validated.normalizedUrl,
            validated.platform,
            runtime
          );
          this.setCachedInspect(canonicalUrl, fallbackMeta);
          return fallbackMeta;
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
    platform: Platform,
    runtime: MediaRuntimeOverrides
  ): Promise<InspectResponse> {
    const targetUrl = normalizeYtDlpTargetUrl(normalizedUrl);
    const platformCookies = this.getPlatformCookies(platform, runtime);

    const runInspectAttempt = async (opts: {
      cookiesPath?: string;
      impersonate?: string;
      userAgent?: string;
      extractorArgs?: string[];
    }): Promise<string> => {
      return withTempCookieFile(
        opts.cookiesPath,
        async (tempCookiePath) => {
          const args = buildInspectArgs(targetUrl, {
            platform,
            cookiesFilePath: tempCookiePath,
            impersonate: opts.impersonate,
            userAgent: opts.userAgent,
            extractorArgs: opts.extractorArgs,
            ytPotProviderUrl: runtime.ytPotProviderUrl,
            proxyUrl: runtime.youtubeProxyUrl,
          });
          return this.spawnCaptureStdout(
            this.ytDlpBin,
            args,
            this.inspectTimeoutMs,
            "yt-dlp",
            runtime.youtubeProxyUrl
          );
        },
        { tempDir: runtime.cookiesTempDir }
      );
    };

    let stdout: string;

    if (platform === "tiktok") {
      // TikTok: use --impersonate chrome WITHOUT cookies first (never pass YouTube cookies);
      // retry with isolated cookies/tiktok.txt only if 403/auth required
      try {
        stdout = await runInspectAttempt({ impersonate: "chrome" });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (IMPERSONATE_MISSING_RE.test(msg)) {
          stdout = await runInspectAttempt({
            impersonate: "",
            cookiesPath: platformCookies,
          });
        } else if (platformCookies && TIKTOK_AUTH_OR_403_RE.test(msg)) {
          stdout = await runInspectAttempt({
            impersonate: "chrome",
            cookiesPath: platformCookies,
          });
        } else {
          throw firstErr;
        }
      }
    } else if (platform === "youtube") {
      const outcome = await this.executeWithYouTubeFallback({
        targetUrl,
        platformCookies,
        ytPotProviderUrl: runtime.ytPotProviderUrl,
        youtubeProxyUrl: runtime.youtubeProxyUrl,
        attempt: (profile) =>
          runInspectAttempt({
            cookiesPath: profile.useCookies ? platformCookies : undefined,
            userAgent: profile.userAgent,
            extractorArgs: profile.extractorArgs,
          }),
      });
      stdout = outcome.value;
    } else {
      stdout = await runInspectAttempt({ cookiesPath: platformCookies });
    }

    let meta: RawYtDlpMetadata;
    try {
      meta = JSON.parse(stdout) as RawYtDlpMetadata;
    } catch {
      throw new Error("Metadata dari yt-dlp tidak dapat diparsing sebagai JSON valid.");
    }

    if (
      Array.isArray(meta.formats) &&
      meta.formats.length > 0 &&
      !hasAnyVideoOrAudioStream(meta.formats) &&
      platform !== "x"
    ) {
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

    const rawThumbnail =
      sanitizeThumbnail(meta.thumbnail) ??
      (platform === "youtube" ? getYouTubeFallbackThumbnailUrl(targetUrl) : null);
    const thumbHeaders = sanitizeUpstreamHeaders(meta.http_headers);

    const preview =
      this.previewStore && rawThumbnail
        ? this.previewStore.register({
            platform,
            kind: "none",
            thumbnail: { url: rawThumbnail, headers: thumbHeaders },
          })
        : undefined;

    return {
      platform,
      normalizedUrl: targetUrl,
      mediaKind: "video",
      photoCount: 1,
      title,
      uploader,
      durationSeconds,
      thumbnail: rawThumbnail,
      availableFormats: buildAvailableFormats(meta.formats),
      availablePhotoFormats: [...DEFAULT_PHOTO_FORMAT_OPTIONS],
      ...(preview ? { preview } : {}),
    };
  }

  private async inspectWithGalleryDl(
    normalizedUrl: string,
    platform: Platform,
    runtime: MediaRuntimeOverrides
  ): Promise<InspectResponse> {
    const platformCookies = this.getPlatformCookies(platform, runtime);
    const stdout = await withTempCookieFile(
      platformCookies,
      async (tempCookiePath) => {
        const args = buildGalleryDlInspectArgs(normalizedUrl, {
          cookiesFilePath: tempCookiePath,
          maxPhotos: this.maxPhotosPerJob,
        });

        return this.spawnCaptureStdout(
          this.galleryDlBin,
          args,
          this.inspectTimeoutMs,
          "gallery-dl"
        );
      },
      { tempDir: runtime.cookiesTempDir }
    );

    const parsed = parseGalleryDlDumpJson(stdout);
    const preview = this.previewStore
      ? this.previewStore.register({
          platform,
          kind: parsed.imageUrls.length > 0 ? "images" : "none",
          thumbnail: parsed.thumbnail
            ? { url: parsed.thumbnail, headers: parsed.httpHeaders }
            : undefined,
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
      thumbnail: preview?.thumbnailUrl ?? parsed.thumbnail,
      availableFormats: [],
      availablePhotoFormats: [...DEFAULT_PHOTO_FORMAT_OPTIONS],
      ...(preview ? { preview } : {}),
    };
  }

  private spawnCaptureStdout(
    bin: string,
    args: string[],
    timeoutMs: number,
    label: string,
    knownProxyUrl?: string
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

      const child = this.spawnFn(bin, args, { shell: false, windowsHide: true });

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
          reject(
            new Error(
              redactProxyCredentials(`Gagal menjalankan ${label} (${bin}): ${error.message}`, knownProxyUrl)
            )
          )
        );
      });

      child.on("close", (code) => {
        if (code === 0) {
          finish(() => resolve(out));
        } else {
          const reason = extractYtDlpErrorMessage(
            err,
            `exit code ${code ?? "unknown"}`,
            knownProxyUrl
          );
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

        const runtime = this.resolveRuntimeConfig(params);
        const validatedPhoto = validateMediaUrl(params.url);
        const photoPlatform: Platform | undefined = validatedPhoto.valid
          ? validatedPhoto.platform
          : undefined;
        const photoCookies = photoPlatform
          ? this.getPlatformCookies(photoPlatform, runtime)
          : runtime.cookiesFilePath;
        const targetPhotoUrl = normalizeYtDlpTargetUrl(params.url);

        const runPhotoAttempt = async (profile?: YouTubeClientProfile): Promise<void> => {
          const attemptCookiePath =
            profile && !profile.useCookies ? undefined : photoCookies;
          await withTempCookieFile(
            attemptCookiePath,
            async (tempCookiePath) => {
              if (cancelled) {
                throw new Error("Job dibatalkan oleh pengguna.");
              }

              const bin = isPhotoPost ? this.galleryDlBin : this.ytDlpBin;
              const args = isPhotoPost
                ? buildGalleryDlDownloadArgs({
                    url: targetPhotoUrl,
                    targetDir: stageDir,
                    cookiesFilePath: tempCookiePath,
                    maxPhotos: this.maxPhotosPerJob,
                  })
                : buildYtDlpThumbnailArgs({
                    url: targetPhotoUrl,
                    outputTemplate: path.join(stageDir, "cover.%(ext)s"),
                    platform: photoPlatform,
                    cookiesFilePath: tempCookiePath,
                    userAgent: profile?.userAgent,
                    extractorArgs: profile?.extractorArgs,
                    ytPotProviderUrl: runtime.ytPotProviderUrl,
                    proxyUrl: runtime.youtubeProxyUrl,
                  });

              await new Promise<void>((resolve, reject) => {
                let stderrFull = "";
                let downloadedCount = 0;
                let settled = false;

                const finish = (fn: () => void) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timeoutTimer);
                  activeChild = null;
                  fn();
                };

                const child = this.spawnFn(bin, args, { shell: false, windowsHide: true });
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
                  stderrFull += chunk.toString("utf8");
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
                    const reason = extractYtDlpErrorMessage(
                      stderrFull,
                      `${isPhotoPost ? "gallery-dl" : "yt-dlp"} berhenti dengan exit code ${code ?? "unknown"}.`,
                      runtime.youtubeProxyUrl
                    );
                    finish(() => reject(new Error(reason)));
                    return;
                  }
                  finish(() => resolve());
                });
              });
            },
            { tempDir: runtime.cookiesTempDir }
          );
        };

        if (!isPhotoPost && photoPlatform === "youtube") {
          await this.executeWithYouTubeFallback({
            targetUrl: targetPhotoUrl,
            platformCookies: photoCookies,
            ytPotProviderUrl: runtime.ytPotProviderUrl,
            youtubeProxyUrl: runtime.youtubeProxyUrl,
            isCancelled: () => cancelled || timedOut,
            attempt: (profile) => runPhotoAttempt(profile),
          });
        } else {
          await runPhotoAttempt();
        }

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
    let activeChild: ReturnType<typeof spawn> | null = null;
    const deadlineMs = Date.now() + params.timeoutMs;

    const runtime = this.resolveRuntimeConfig(params);
    const validated = validateMediaUrl(params.url);
    const platform: Platform | undefined = validated.valid ? validated.platform : undefined;
    const targetUrl = normalizeYtDlpTargetUrl(params.url);
    const platformCookies = platform
      ? this.getPlatformCookies(platform, runtime)
      : runtime.cookiesFilePath;

    const outputTemplate = path.join(params.downloadsDir, `${params.jobId}.%(ext)s`);

    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (activeChild) {
        try {
          activeChild.kill("SIGTERM");
          const ref = activeChild;
          const forceTimer = setTimeout(() => {
            if (!ref.killed) {
              ref.kill("SIGKILL");
            }
          }, 3000);
          forceTimer.unref();
        } catch {
          // Ignore if already exited
        }
      }
    };

    const cleanupAttemptArtifacts = async (): Promise<void> => {
      try {
        const entries = await fs.readdir(params.downloadsDir);
        const matches = entries.filter((name) => name.startsWith(params.jobId));
        await Promise.all(
          matches.map((name) =>
            fs.rm(path.join(params.downloadsDir, name), { recursive: true, force: true }).catch(() => undefined)
          )
        );
      } catch {
        // Directory may not exist yet
      }
    };

    const runDownloadAttempt = async (opts: {
      cookiesPath?: string;
      impersonate?: string;
      userAgent?: string;
      extractorArgs?: string[];
    }): Promise<DownloadResult> => {
      return withTempCookieFile(
        opts.cookiesPath,
        async (tempCookiePath): Promise<DownloadResult> => {
          if (cancelled) {
            throw new Error("Job dibatalkan oleh pengguna.");
          }

          const remainingMs = deadlineMs - Date.now();
          if (remainingMs <= 0) {
            timedOut = true;
            throw new Error(
              `Unduhan melebihi batas waktu (${Math.round(params.timeoutMs / 1000)} detik).`
            );
          }

          const args = buildDownloadArgs({
            url: targetUrl,
            format: params.format,
            outputTemplate,
            platform,
            cookiesFilePath: tempCookiePath,
            impersonate: opts.impersonate,
            userAgent: opts.userAgent,
            extractorArgs: opts.extractorArgs,
            ytPotProviderUrl: runtime.ytPotProviderUrl,
            proxyUrl: runtime.youtubeProxyUrl,
          });

          return new Promise<DownloadResult>((resolve, reject) => {
            let stdoutBuf = "";
            let stderrBuf = "";
            let stderrFull = "";
            let finalFilePath: string | null = null;
            let settled = false;

            const finish = (fn: () => void) => {
              if (settled) return;
              settled = true;
              clearTimeout(timeoutTimer);
              activeChild = null;
              fn();
            };

            const child = this.spawnFn(this.ytDlpBin, args, { shell: false, windowsHide: true });
            activeChild = child;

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
            }, remainingMs);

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
              const text = chunk.toString("utf8");
              stderrFull += text;
              stderrBuf += text;
              const lines = stderrBuf.split(/\r?\n/);
              stderrBuf = lines.pop() ?? "";
              for (const line of lines) {
                handleLine(line);
              }
            });

            child.on("error", (error) => {
              finish(() =>
                reject(
                  new Error(
                    redactProxyCredentials(`Gagal menjalankan yt-dlp: ${error.message}`, runtime.youtubeProxyUrl)
                  )
                )
              );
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
                const reason = extractYtDlpErrorMessage(
                  stderrFull,
                  `yt-dlp berhenti dengan exit code ${code ?? "unknown"}.`,
                  runtime.youtubeProxyUrl
                );
                finish(() => reject(new Error(reason)));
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
        },
        { tempDir: runtime.cookiesTempDir }
      );
    };

    const promise = (async (): Promise<DownloadResult> => {
      if (platform === "youtube") {
        const outcome = await this.executeWithYouTubeFallback({
          targetUrl,
          platformCookies,
          ytPotProviderUrl: runtime.ytPotProviderUrl,
          youtubeProxyUrl: runtime.youtubeProxyUrl,
          isCancelled: () => cancelled || timedOut,
          onBeforeRetry: cleanupAttemptArtifacts,
          attempt: (profile) =>
            runDownloadAttempt({
              cookiesPath: profile.useCookies ? platformCookies : undefined,
              userAgent: profile.userAgent,
              extractorArgs: profile.extractorArgs,
            }),
        });
        return outcome.value;
      }

      if (platform === "tiktok") {
        try {
          return await runDownloadAttempt({ impersonate: "chrome" });
        } catch (firstErr) {
          if (cancelled || timedOut) throw firstErr;
          const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
          if (IMPERSONATE_MISSING_RE.test(msg)) {
            await cleanupAttemptArtifacts();
            return runDownloadAttempt({
              impersonate: "",
              cookiesPath: platformCookies,
            });
          }
          if (platformCookies && TIKTOK_AUTH_OR_403_RE.test(msg)) {
            await cleanupAttemptArtifacts();
            return runDownloadAttempt({
              impersonate: "chrome",
              cookiesPath: platformCookies,
            });
          }
          throw firstErr;
        }
      }

      return runDownloadAttempt({ cookiesPath: platformCookies });
    })();

    return { promise, cancel };
  }
}

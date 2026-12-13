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
  normalizeYouTubeShortsUrl,
} from "./ytDlpArgs.js";
import { resolveCookiesForPlatform, withTempCookieFile } from "./cookiesResolver.js";
import { MAX_ON_DEMAND_PREVIEW_DURATION_SECONDS } from "./previewMuxer.js";
import {
  isSafeUpstreamPreviewUrl,
  sanitizeUpstreamHeaders,
  type PreviewStreamTarget,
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

export interface MediaEngine {
  checkBinaries(): Promise<{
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

const HEVC_CODEC_RE = /(bytevc1|hvc1|hev1|hevc|h265)/i;
const H264_CODEC_RE = /(avc1|h264)/i;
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

function isDirectHttpProtocol(protocol: unknown): boolean {
  if (typeof protocol !== "string" || protocol.trim() === "") return true;
  const p = protocol.toLowerCase();
  return p === "https" || p === "http";
}

function isHevcCodec(vcodec: string): boolean {
  return HEVC_CODEC_RE.test(vcodec);
}

function mergeFormatCookies(
  headers: Record<string, string>,
  formatCookies: unknown,
  metaCookies: unknown
): Record<string, string> {
  const cookieRaw =
    typeof formatCookies === "string" && formatCookies.trim().length > 0
      ? formatCookies
      : typeof metaCookies === "string" && metaCookies.trim().length > 0
        ? metaCookies
        : null;

  if (!cookieRaw) return headers;
  const sanitized = sanitizeUpstreamHeaders({ Cookie: cookieRaw });
  if (sanitized.Cookie && !headers.Cookie && !headers.cookie) {
    return { ...headers, Cookie: sanitized.Cookie };
  }
  return headers;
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
  meta: RawYtDlpMetadata,
  platform?: Platform
): { kind: "video" | "audio"; stream: PreviewStreamTarget } | null {
  const baseHeaders = sanitizeUpstreamHeaders(meta.http_headers);
  const rawFormats: RawYtDlpFormat[] = Array.isArray(meta.formats)
    ? (meta.formats as RawYtDlpFormat[])
    : [];

  const progressiveVideo: Array<{
    url: string;
    height: number;
    ext: string;
    vcodec: string;
    tbr: number;
    headers: Record<string, string>;
  }> = [];

  const progressiveAudio: Array<{
    url: string;
    ext: string;
    tbr: number;
    headers: Record<string, string>;
  }> = [];

  let hasAnyVideoTrack = false;

  for (const fmt of rawFormats) {
    const vcodecRaw = typeof fmt?.vcodec === "string" ? fmt.vcodec.toLowerCase().trim() : "";
    const acodecRaw = typeof fmt?.acodec === "string" ? fmt.acodec.toLowerCase().trim() : "";
    const ext = typeof fmt?.ext === "string" ? fmt.ext.toLowerCase().trim() : "mp4";

    if (vcodecRaw !== "none" && (vcodecRaw !== "" || ext === "mp4")) {
      hasAnyVideoTrack = true;
    }

    if (typeof fmt?.url !== "string" || !isSafeUpstreamPreviewUrl(fmt.url)) continue;
    if (!isDirectHttpProtocol(fmt.protocol)) continue;

    // Reject HEVC/H.265 (bytevc1/hvc1/hev1) for browser preview to prevent 0:00 freeze
    if (vcodecRaw && isHevcCodec(vcodecRaw)) continue;

    const isXProgressiveMp4 =
      platform === "x" &&
      ext === "mp4" &&
      vcodecRaw !== "none" &&
      acodecRaw !== "none";

    const hasVideo = (vcodecRaw !== "" && vcodecRaw !== "none") || isXProgressiveMp4;
    const hasAudio =
      (acodecRaw !== "" && acodecRaw !== "none" && acodecRaw !== "unknown") ||
      isXProgressiveMp4;

    const tbr = typeof fmt.tbr === "number" && Number.isFinite(fmt.tbr) ? fmt.tbr : 0;
    const height = typeof fmt.height === "number" && Number.isFinite(fmt.height) ? fmt.height : 0;
    const mergedHeaders = mergeFormatCookies(
      {
        ...baseHeaders,
        ...sanitizeUpstreamHeaders(fmt.http_headers),
      },
      fmt.cookies,
      meta.cookies
    );

    if (hasVideo && hasAudio) {
      progressiveVideo.push({
        url: fmt.url,
        height,
        ext,
        vcodec: vcodecRaw,
        tbr,
        headers: mergedHeaders,
      });
    } else if (
      !hasVideo &&
      hasAudio &&
      (ext === "m4a" || ext === "mp3" || ext === "webm" || ext === "mp4")
    ) {
      progressiveAudio.push({ url: fmt.url, ext, tbr, headers: mergedHeaders });
    }
  }

  if (progressiveVideo.length > 0) {
    // Score candidates: strongly prefer H.264 (avc1) MP4 between 360p and 720p
    const score = (c: { height: number; ext: string; vcodec: string; tbr: number }) => {
      const h264Bonus = H264_CODEC_RE.test(c.vcodec) ? 2000 : 0;
      const mp4Bonus = c.ext === "mp4" ? 1000 : 0;
      let resScore = 0;
      if (c.height >= 360 && c.height <= 720) {
        resScore = 500 + c.height;
      } else if (c.height > 720) {
        resScore = 400 - Math.min(300, (c.height - 720) / 4);
      } else {
        resScore = 200 + c.height;
      }
      return h264Bonus + mp4Bonus + resScore + Math.min(50, c.tbr / 100);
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

  // Fallback: top-level direct progressive URL (skip HEVC so TikTok/IG never freeze at 0:00)
  if (
    typeof meta.url === "string" &&
    isSafeUpstreamPreviewUrl(meta.url) &&
    isDirectHttpProtocol(meta.protocol)
  ) {
    const vcodec = typeof meta.vcodec === "string" ? meta.vcodec.toLowerCase() : "";
    if (!isHevcCodec(vcodec)) {
      const isAudioOnly = vcodec === "none";
      return {
        kind: isAudioOnly ? "audio" : "video",
        stream: {
          url: meta.url,
          headers: mergeFormatCookies(baseHeaders, undefined, meta.cookies),
          mimeType: inferMimeType(meta.ext, isAudioOnly),
          canSeek: true,
        },
      };
    }
  }

  // Only return audio-only preview if there are NO video tracks at all (otherwise let on-demand muxer build full MP4)
  if (!hasAnyVideoTrack && progressiveAudio.length > 0) {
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
  private readonly cookiesDir?: string;
  private readonly cookiesTempDir?: string;
  private readonly ytPotProviderUrl?: string;
  private readonly youtubeProxyUrl?: string;
  private readonly inspectTimeoutMs: number;
  private readonly inspectCacheTtlMs: number;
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
    this.inspectTimeoutMs = options.inspectTimeoutMs ?? 30_000;
    this.inspectCacheTtlMs = options.inspectCacheTtlMs ?? 120_000;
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
    let activeCookiesUsed: string | undefined = platformCookies;
    let activeYoutubeProfile: YouTubeClientProfile | undefined;

    if (platform === "tiktok") {
      // TikTok: use --impersonate chrome WITHOUT cookies first (never pass YouTube cookies);
      // retry with isolated cookies/tiktok.txt only if 403/auth required
      activeCookiesUsed = undefined;
      try {
        stdout = await runInspectAttempt({ impersonate: "chrome" });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (IMPERSONATE_MISSING_RE.test(msg)) {
          stdout = await runInspectAttempt({
            impersonate: "",
            cookiesPath: platformCookies,
          });
          activeCookiesUsed = platformCookies;
        } else if (platformCookies && TIKTOK_AUTH_OR_403_RE.test(msg)) {
          activeCookiesUsed = platformCookies;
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
      activeYoutubeProfile = outcome.profile;
      activeCookiesUsed = outcome.profile.useCookies ? platformCookies : undefined;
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

    const rawThumbnail = sanitizeThumbnail(meta.thumbnail);
    const thumbHeaders = sanitizeUpstreamHeaders(meta.http_headers);
    const selectedPreview = selectBestProgressivePreview(meta, platform);
    const canOnDemandMux =
      !selectedPreview &&
      (durationSeconds === null || durationSeconds <= MAX_ON_DEMAND_PREVIEW_DURATION_SECONDS);

    const preview = this.previewStore
      ? selectedPreview
        ? this.previewStore.register({
            platform,
            kind: selectedPreview.kind,
            videoStream: selectedPreview.stream,
            thumbnail: rawThumbnail ? { url: rawThumbnail, headers: thumbHeaders } : undefined,
          })
        : canOnDemandMux
          ? this.previewStore.register({
              platform,
              kind: "video",
              muxSource: {
                url: targetUrl,
                platform,
                durationSeconds,
                cookiesFilePath: activeCookiesUsed,
                extractorArgs: activeYoutubeProfile?.extractorArgs,
                userAgent: activeYoutubeProfile?.userAgent,
                ytPotProviderUrl: runtime.ytPotProviderUrl,
                youtubeProxyUrl: runtime.youtubeProxyUrl,
              },
              thumbnail: rawThumbnail ? { url: rawThumbnail, headers: thumbHeaders } : undefined,
              note: "Stream DASH/HLS terpisah otomatis di-mux on-demand ke MP4 faststart saat diputar.",
            })
          : this.previewStore.register({
              platform,
              kind: "none",
              thumbnail: rawThumbnail ? { url: rawThumbnail, headers: thumbHeaders } : undefined,
              note: "Video DASH/HLS berdurasi >10 menit — langsung pilih kualitas MP4/MP3 untuk mengunduh penuh.",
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
      thumbnail: preview?.thumbnailUrl ?? rawThumbnail,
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

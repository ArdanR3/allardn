import fs from "node:fs";
import {
  isAudioFormat,
  isPhotoFormat,
  validateMediaUrl,
  type MediaFormat,
  type Platform,
} from "@allardn/shared";
import { normalizeYoutubeProxyUrl } from "./proxySecurity.js";

/**
 * Rewrites YouTube Shorts URLs (`/shorts/VIDEO_ID`) into standard `https://www.youtube.com/watch?v=VIDEO_ID`
 * so both inspect and download pipelines share the exact same canonical YouTube target URL.
 */
export function normalizeYouTubeShortsUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host === "youtube.com" ||
      host === "www.youtube.com" ||
      host === "m.youtube.com" ||
      host === "music.youtube.com"
    ) {
      const shortsMatch = parsed.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{6,32})(?:\/.*)?$/);
      if (shortsMatch?.[1]) {
        return `https://www.youtube.com/watch?v=${shortsMatch[1]}`;
      }
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

function inferPlatformFromUrl(url: string): Platform | undefined {
  const validated = validateMediaUrl(url);
  return validated.valid ? validated.platform : undefined;
}

/**
 * Splits any semicolon-joined multi-namespace extractor args (e.g.
 * `youtube:player_client=web;youtubepot-bgutilhttp:base_url=...`) into separate
 * `--extractor-args` values while keeping same-extractor parameters intact
 * (e.g. `youtube:player_client=web,mweb;player_skip=webpage`), and safely appends
 * `youtubepot-bgutilhttp:base_url=<url>` for YouTube without overwriting other flags.
 */
export function buildYtDlpExtractorArgs(
  platform: Platform | undefined,
  extractorArgs?: string[],
  ytPotProviderUrl?: string
): string[] {
  const resolvedExtractorArgs: string[] = [];

  if (extractorArgs && extractorArgs.length > 0) {
    for (const rawArg of extractorArgs) {
      const trimmed = rawArg.trim();
      if (!trimmed) continue;
      // Split only when a semicolon starts a NEW `<extractor_key>:` namespace
      const segments = trimmed.split(/;(?=\s*[A-Za-z0-9_-]+:)/);
      for (const seg of segments) {
        const cleaned = seg.trim();
        if (cleaned) {
          resolvedExtractorArgs.push(cleaned);
        }
      }
    }
  }

  const potUrl =
    platform === "youtube" ? normalizePotProviderUrl(ytPotProviderUrl) : undefined;
  if (potUrl) {
    const hasExplicitPotArg = resolvedExtractorArgs.some((arg) =>
      /(?:^|;)\s*youtubepot-bgutilhttp:/i.test(arg)
    );
    if (!hasExplicitPotArg) {
      resolvedExtractorArgs.push(`youtubepot-bgutilhttp:base_url=${potUrl}`);
    }
  }

  return resolvedExtractorArgs;
}

export interface CookiesOptions {
  cookiesFilePath?: string;
  cookiesFileExists?: (filePath: string) => boolean;
  platform?: Platform;
  impersonate?: string;
  userAgent?: string;
  extractorArgs?: string[];
  ytPotProviderUrl?: string;
  proxyUrl?: string;
}

export function normalizePotProviderUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

export interface BuildDownloadArgsParams extends CookiesOptions {
  url: string;
  format: MediaFormat;
  outputTemplate: string;
}

export const PROGRESS_DOWNLOAD_TEMPLATE =
  "download:ALLARDN_PROGRESS|downloading|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s";

export const PROGRESS_POSTPROCESS_TEMPLATE =
  "postprocess:ALLARDN_PROGRESS|postprocess|%(progress.status)s|%(progress.postprocessor)s";

type VideoOrAudioFormat = Exclude<MediaFormat, "photo_original" | "photo_jpg" | "photo_png">;

const FORMAT_ARGS: Record<VideoOrAudioFormat, readonly string[]> = {
  mp4_best: [
    "-S",
    "vcodec:h264,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][ext=mp4]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/b[vcodec^=avc1][ext=mp4]/b[ext=mp4]/bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_1080: [
    "-S",
    "vcodec:h264,res:1080,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_720: [
    "-S",
    "vcodec:h264,res:720,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_480: [
    "-S",
    "vcodec:h264,res:480,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp3_320: ["-x", "--audio-format", "mp3", "--audio-quality", "320K"],
  mp3_192: ["-x", "--audio-format", "mp3", "--audio-quality", "192K"],
  mp3_128: ["-x", "--audio-format", "mp3", "--audio-quality", "128K"],
};

function appendRuntimeOptions(
  args: string[],
  targetUrl: string,
  options?: CookiesOptions
): void {
  const effectivePlatform = options?.platform ?? inferPlatformFromUrl(targetUrl);

  if (options?.impersonate) {
    args.push("--impersonate", options.impersonate);
  } else if (options?.platform === "tiktok" && options.impersonate !== "") {
    args.push("--impersonate", "chrome");
  }

  if (options?.userAgent?.trim()) {
    args.push("--user-agent", options.userAgent.trim());
  }

  // Route --proxy strictly for YouTube; all other platforms stay direct
  const youtubeProxy =
    effectivePlatform === "youtube"
      ? normalizeYoutubeProxyUrl(options?.proxyUrl)
      : undefined;
  if (youtubeProxy) {
    args.push("--proxy", youtubeProxy);
  }

  const resolvedExtractorArgs = buildYtDlpExtractorArgs(
    effectivePlatform,
    options?.extractorArgs,
    options?.ytPotProviderUrl
  );

  // Emit each extractor namespace as its own `--extractor-args` flag for full yt-dlp + bgutil compatibility
  for (const extArg of resolvedExtractorArgs) {
    args.push("--extractor-args", extArg);
  }

  const cookiesPath = options?.cookiesFilePath?.trim();
  if (!cookiesPath) return;

  const existsFn = options?.cookiesFileExists ?? fs.existsSync;
  if (existsFn(cookiesPath)) {
    args.push("--cookies", cookiesPath);
  }
}

export function buildInspectArgs(url: string, options?: CookiesOptions): string[] {
  const targetUrl = normalizeYouTubeShortsUrl(url);
  const args: string[] = [
    "--dump-single-json",
    "--no-playlist",
    "--no-exec",
    "--no-warnings",
    "--skip-download",
  ];

  appendRuntimeOptions(args, targetUrl, options);
  args.push("--", targetUrl);
  return args;
}

export function buildDownloadArgs(params: BuildDownloadArgsParams): string[] {
  if (isPhotoFormat(params.format)) {
    throw new Error(`Format foto '${params.format}' tidak diproses oleh buildDownloadArgs video/audio.`);
  }
  const targetUrl = normalizeYouTubeShortsUrl(params.url);
  const args: string[] = [
    "--no-playlist",
    "--no-exec",
    "--restrict-filenames",
    "--newline",
    "--progress-template",
    PROGRESS_DOWNLOAD_TEMPLATE,
    "--progress-template",
    PROGRESS_POSTPROCESS_TEMPLATE,
    ...FORMAT_ARGS[params.format as VideoOrAudioFormat],
    "-o",
    params.outputTemplate,
    "--print",
    "after_move:ALLARDN_FILE|%(filepath)s",
  ];

  appendRuntimeOptions(args, targetUrl, params);
  args.push("--", targetUrl);
  return args;
}

export const buildYtDlpArgs = buildDownloadArgs;

export function buildYtDlpThumbnailArgs(params: {
  url: string;
  outputTemplate: string;
  platform?: Platform;
  impersonate?: string;
  userAgent?: string;
  extractorArgs?: string[];
  ytPotProviderUrl?: string;
  proxyUrl?: string;
  cookiesFilePath?: string;
  cookiesFileExists?: (filePath: string) => boolean;
}): string[] {
  const targetUrl = normalizeYouTubeShortsUrl(params.url);
  const args: string[] = [
    "--no-playlist",
    "--no-exec",
    "--restrict-filenames",
    "--skip-download",
    "--write-thumbnail",
    "-o",
    params.outputTemplate,
  ];
  appendRuntimeOptions(args, targetUrl, params);
  args.push("--", targetUrl);
  return args;
}

export { isAudioFormat, isPhotoFormat };

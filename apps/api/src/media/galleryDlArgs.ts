import fs from "node:fs";
import type { MediaKind } from "@allardn/shared";
import type { CookiesOptions } from "./ytDlpArgs.js";

export interface BuildGalleryDlInspectOptions extends CookiesOptions {
  maxPhotos?: number;
}

export interface BuildGalleryDlDownloadParams extends CookiesOptions {
  url: string;
  targetDir: string;
  maxPhotos?: number;
}

export interface ParsedGalleryMetadata {
  title: string;
  uploader: string | null;
  thumbnail: string | null;
  photoCount: number;
  mediaKind: Extract<MediaKind, "photo" | "carousel">;
  imageUrls: string[];
  httpHeaders: Record<string, string>;
}

function appendCookiesIfPresent(args: string[], options?: CookiesOptions): void {
  const cookiesPath = options?.cookiesFilePath?.trim();
  if (!cookiesPath) return;

  const existsFn = options?.cookiesFileExists ?? fs.existsSync;
  if (existsFn(cookiesPath)) {
    args.push("--cookies", cookiesPath);
  }
}

export function buildGalleryDlInspectArgs(
  url: string,
  options?: BuildGalleryDlInspectOptions
): string[] {
  const maxPhotos = Math.max(1, Math.min(100, options?.maxPhotos ?? 30));
  const args: string[] = [
    "--dump-json",
    "--no-part",
    "--range",
    `1-${maxPhotos}`,
  ];
  appendCookiesIfPresent(args, options);
  args.push("--", url);
  return args;
}

export function buildGalleryDlDownloadArgs(params: BuildGalleryDlDownloadParams): string[] {
  const maxPhotos = Math.max(1, Math.min(100, params.maxPhotos ?? 30));
  const args: string[] = [
    "-D",
    params.targetDir,
    "--no-part",
    "--no-mtime",
    "--range",
    `1-${maxPhotos}`,
  ];
  appendCookiesIfPresent(args, params);
  args.push("--", params.url);
  return args;
}

export function isLikelyPhotoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (host.includes("tiktok.com") && pathname.includes("/photo/")) {
      return true;
    }
    if (host.includes("facebook.com") && (pathname.includes("/photo") || pathname.includes("/photos/"))) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const NO_VIDEO_ERROR_RE =
  /no video formats found|there is no video|unsupported url|no video could be found|does not contain a video|not a video/i;

export function shouldFallbackToGalleryDl(errorMessage: string): boolean {
  return NO_VIDEO_ERROR_RE.test(errorMessage);
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function sanitizeImageUrl(raw: unknown): string | null {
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

/**
 * Parses `gallery-dl --dump-json` stdout (array of `[type, ...]` tuples or JSON lines)
 * into clean media preview metadata.
 */
export function parseGalleryDlDumpJson(stdout: string): ParsedGalleryMetadata {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error("gallery-dl tidak mengembalikan metadata foto.");
  }

  let items: unknown[] = [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (parsed && typeof parsed === "object") {
      items = [parsed];
    }
  } catch {
    // Fallback: newline-delimited JSON tuples/objects
    for (const line of trimmed.split(/\r?\n/)) {
      const cleanLine = line.trim();
      if (!cleanLine) continue;
      try {
        items.push(JSON.parse(cleanLine));
      } catch {
        // Skip non-JSON log line
      }
    }
  }

  let title: string | null = null;
  let uploader: string | null = null;
  let thumbnail: string | null = null;
  let photoCount = 0;
  const imageUrls: string[] = [];
  const seenImageUrls = new Set<string>();
  const httpHeaders: Record<string, string> = {};

  const pushImageUrl = (rawUrl: unknown) => {
    const clean = sanitizeImageUrl(rawUrl);
    if (!clean || seenImageUrls.has(clean)) return;
    seenImageUrls.add(clean);
    imageUrls.push(clean);
    if (!thumbnail) {
      thumbnail = clean;
    }
  };

  const captureHeaders = (meta: Record<string, unknown>) => {
    if (meta._http_headers && typeof meta._http_headers === "object" && !Array.isArray(meta._http_headers)) {
      for (const [k, v] of Object.entries(meta._http_headers as Record<string, unknown>)) {
        if (typeof v === "string" && !httpHeaders[k]) {
          httpHeaders[k] = v;
        }
      }
    }
    const referer = pickString(meta, ["post_url", "webpage_url", "referer"]);
    if (referer && !httpHeaders["Referer"]) {
      httpHeaders["Referer"] = referer;
    }
  };

  for (const entry of items) {
    if (Array.isArray(entry)) {
      // gallery-dl tuple convention: [2, metadataDict] for directory/post, [3, assetUrl, assetMeta] for each media item
      const code = entry[0];
      if (code === 2 && entry[1] && typeof entry[1] === "object") {
        const meta = entry[1] as Record<string, unknown>;
        title ??= pickString(meta, ["description", "caption", "title", "content", "post_text"]);
        uploader ??= pickString(meta, ["username", "author", "uploader", "fullname", "nick"]);
        captureHeaders(meta);
      } else if (code === 3) {
        photoCount += 1;
        pushImageUrl(entry[1]);
        if (entry[2] && typeof entry[2] === "object") {
          const meta = entry[2] as Record<string, unknown>;
          title ??= pickString(meta, ["description", "caption", "title", "content", "filename"]);
          uploader ??= pickString(meta, ["username", "author", "uploader", "fullname", "nick"]);
          captureHeaders(meta);
          if (!sanitizeImageUrl(entry[1])) {
            pushImageUrl(meta.url ?? meta.thumbnail);
          }
        }
      }
    } else if (entry && typeof entry === "object") {
      const meta = entry as Record<string, unknown>;
      photoCount += 1;
      title ??= pickString(meta, ["description", "caption", "title", "content", "filename"]);
      uploader ??= pickString(meta, ["username", "author", "uploader", "fullname", "nick"]);
      captureHeaders(meta);
      pushImageUrl(meta.url ?? meta.thumbnail);
    }
  }

  if (photoCount === 0) {
    throw new Error("Tidak ada foto yang ditemukan pada tautan tersebut.");
  }

  const normalizedTitle = (title ?? "Photo Archive")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

  return {
    title: normalizedTitle,
    uploader,
    thumbnail,
    photoCount,
    mediaKind: photoCount > 1 ? "carousel" : "photo",
    imageUrls,
    httpHeaders,
  };
}

import type { Platform } from "./types.js";

export const ALLOWED_PLATFORM_HOSTS: Record<Platform, readonly string[]> = {
  youtube: [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
  ],
  tiktok: [
    "tiktok.com",
    "www.tiktok.com",
    "m.tiktok.com",
    "vm.tiktok.com",
    "vt.tiktok.com",
  ],
  instagram: ["instagram.com", "www.instagram.com"],
  x: [
    "x.com",
    "www.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
  ],
  facebook: [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "fb.watch",
    "web.facebook.com",
  ],
};

const HOST_TO_PLATFORM = new Map<string, Platform>();
for (const [platform, hosts] of Object.entries(ALLOWED_PLATFORM_HOSTS) as Array<
  [Platform, readonly string[]]
>) {
  for (const host of hosts) {
    HOST_TO_PLATFORM.set(host.toLowerCase(), platform);
  }
}

const CONTROL_OR_WHITESPACE_RE = /[\x00-\x1F\x7F\s]/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV6_BRACKET_RE = /^\[.*\]$/;

export type UrlValidationResult =
  | {
      valid: true;
      platform: Platform;
      normalizedUrl: string;
    }
  | {
      valid: false;
      error: string;
    };

export function validateMediaUrl(rawUrl: string): UrlValidationResult {
  if (typeof rawUrl !== "string") {
    return { valid: false, error: "URL harus berupa teks." };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { valid: false, error: "URL tidak boleh kosong." };
  }

  if (trimmed.length > 2048) {
    return { valid: false, error: "URL melebihi batas maksimal 2048 karakter." };
  }

  if (trimmed.startsWith("-")) {
    return {
      valid: false,
      error: "URL tidak valid: tidak boleh diawali karakter '-' (indikasi argumen CLI).",
    };
  }

  if (CONTROL_OR_WHITESPACE_RE.test(trimmed)) {
    return {
      valid: false,
      error: "URL mengandung spasi atau karakter kontrol yang tidak diizinkan.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: "Format URL tidak valid. Sertakan protokol https:// atau http://.",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      valid: false,
      error: `Protokol '${parsed.protocol}' tidak diizinkan. Hanya https: dan http: yang diperbolehkan.`,
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      valid: false,
      error: "URL tidak boleh mengandung kredensial (user:pass@).",
    };
  }

  // Also reject bare '@' inside authority segment (e.g. https://@youtube.com)
  const withoutProtocol = trimmed.slice(parsed.protocol.length + 2);
  const authorityEnd = withoutProtocol.search(/[/?#]/);
  const rawAuthority =
    authorityEnd === -1 ? withoutProtocol : withoutProtocol.slice(0, authorityEnd);
  if (rawAuthority.includes("@")) {
    return {
      valid: false,
      error: "URL tidak boleh mengandung kredensial atau karakter '@' pada host.",
    };
  }

  if (parsed.port !== "") {
    return {
      valid: false,
      error: "Port kustom pada URL tidak diizinkan.",
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    IPV4_RE.test(hostname) ||
    IPV6_BRACKET_RE.test(hostname) ||
    hostname.includes(":")
  ) {
    return {
      valid: false,
      error: "Alamat IP mentah dan localhost diblokir demi keamanan.",
    };
  }

  const platform = HOST_TO_PLATFORM.get(hostname);
  if (!platform) {
    return {
      valid: false,
      error: `Domain '${hostname}' tidak didukung. Hanya YouTube, TikTok, Instagram, X/Twitter, dan Facebook yang diizinkan.`,
    };
  }

  parsed.hash = "";
  const normalizedUrl = parsed.toString();

  return {
    valid: true,
    platform,
    normalizedUrl,
  };
}

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Extracts a canonical 11-character YouTube Video ID from watch, youtu.be, shorts,
 * live, or embed URLs. Returns null for non-YouTube or non-video URLs.
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host === "youtu.be") {
    const id = parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
    return YOUTUBE_VIDEO_ID_RE.test(id) ? id : null;
  }

  if (
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com"
  ) {
    const vParam = parsed.searchParams.get("v")?.trim() ?? "";
    if (YOUTUBE_VIDEO_ID_RE.test(vParam)) {
      return vParam;
    }

    const pathMatch = parsed.pathname.match(
      /^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})(?:\/.*)?$/
    );
    if (pathMatch?.[1]) {
      return pathMatch[1];
    }
  }

  return null;
}

/**
 * Returns the direct `https://i.ytimg.com/vi/<VIDEO_ID>/hqdefault.jpg` fallback URL
 * for any recognizable YouTube video/Shorts URL.
 */
export function getYouTubeFallbackThumbnailUrl(rawUrl: string): string | null {
  const videoId = extractYouTubeVideoId(rawUrl);
  return videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : null;
}

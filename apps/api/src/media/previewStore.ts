import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import type { InspectPreview, Platform, PreviewKind } from "@allardn/shared";
import type { PreviewMuxSource } from "./previewMuxer.js";

export interface PreviewStreamTarget {
  url: string;
  headers: Record<string, string>;
  mimeType: string;
  canSeek: boolean;
}

export interface PreviewImageTarget {
  url: string;
  headers: Record<string, string>;
}

export interface PreviewEntry {
  token: string;
  platform: Platform;
  kind: PreviewKind;
  videoStream?: PreviewStreamTarget;
  muxSource?: PreviewMuxSource;
  thumbnail?: PreviewImageTarget;
  images: PreviewImageTarget[];
  note?: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface CreatePreviewInput {
  platform?: Platform;
  kind: PreviewKind;
  videoStream?: PreviewStreamTarget;
  muxSource?: PreviewMuxSource;
  thumbnail?: PreviewImageTarget;
  images?: PreviewImageTarget[];
  note?: string;
}

export interface PreviewTokenStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
  onEvict?: (token: string) => void;
}

const TOKEN_RE = /^[a-f0-9]{32}$/;
const ALLOWED_HEADER_KEYS = new Set([
  "user-agent",
  "referer",
  "accept",
  "accept-language",
  "origin",
  "cookie",
]);

export function isValidPreviewTokenFormat(token: string): boolean {
  return TOKEN_RE.test(token);
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const parts = clean.split(".").map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts as [number, number, number, number];
    // 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10 (CGNAT/Tailscale), 127.0.0.0/8 (loopback)
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16
    if (a === 192 && b === 168) return true;
    // 198.18.0.0/15 (benchmarking), 224.0.0.0/4+ (multicast/reserved)
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ipVersion === 6) {
    const v4Mapped = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped?.[1]) {
      return isPrivateOrReservedIp(v4Mapped[1]);
    }
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(clean)) return true;
    if (clean.startsWith("ff")) return true;
    return false;
  }

  return true;
}

export function isSafeUpstreamPreviewUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return false;
  }

  if (net.isIP(host) !== 0) {
    return false;
  }

  if (!host.includes(".")) {
    return false;
  }

  return true;
}

export type DnsLookupFn = (hostname: string) => Promise<string[]>;

export async function defaultDnsLookup(hostname: string): Promise<string[]> {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => r.address);
}

export async function assertSafeUpstreamUrlWithDns(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<URL> {
  if (!isSafeUpstreamPreviewUrl(rawUrl)) {
    throw new Error("URL upstream preview tidak memenuhi kebijakan keamanan anti-SSRF.");
  }
  const parsed = new URL(rawUrl);
  const addresses = await lookupFn(parsed.hostname);
  if (addresses.length === 0) {
    throw new Error("Host upstream preview tidak memiliki alamat DNS yang valid.");
  }
  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr)) {
      throw new Error("Host upstream preview mengarah ke alamat IP privat atau internal.");
    }
  }
  return parsed;
}

export function sanitizeUpstreamHeaders(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result;
  }

  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val !== "string") continue;
    const lower = key.toLowerCase().trim();
    if (!ALLOWED_HEADER_KEYS.has(lower)) continue;
    const cleanVal = val.replace(/[\r\n]/g, "").trim();
    if (cleanVal.length > 0 && cleanVal.length <= 8192) {
      result[key] = cleanVal;
    }
  }
  return result;
}

export class PreviewTokenStore {
  private readonly entries = new Map<string, PreviewEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly onEvict?: (token: string) => void;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options?: PreviewTokenStoreOptions) {
    this.ttlMs = Math.max(1_000, options?.ttlMs ?? 15 * 60 * 1000);
    this.maxEntries = Math.max(1, options?.maxEntries ?? 200);
    this.now = options?.now ?? (() => Date.now());
    this.onEvict = options?.onEvict;
  }

  public startCleanupTimer(intervalMs = 60_000): void {
    this.stopCleanupTimer();
    this.cleanupTimer = setInterval(() => {
      this.pruneExpired();
    }, intervalMs);
    this.cleanupTimer.unref();
  }

  public stopCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  public register(input: CreatePreviewInput): InspectPreview {
    const nowMs = this.now();
    this.pruneExpired(nowMs);

    let safeVideoStream: PreviewStreamTarget | undefined;
    if (input.videoStream && isSafeUpstreamPreviewUrl(input.videoStream.url)) {
      safeVideoStream = {
        url: input.videoStream.url,
        headers: sanitizeUpstreamHeaders(input.videoStream.headers),
        mimeType: input.videoStream.mimeType || "video/mp4",
        canSeek: Boolean(input.videoStream.canSeek),
      };
    }

    let safeThumbnail: PreviewImageTarget | undefined;
    if (input.thumbnail && isSafeUpstreamPreviewUrl(input.thumbnail.url)) {
      safeThumbnail = {
        url: input.thumbnail.url,
        headers: sanitizeUpstreamHeaders(input.thumbnail.headers),
      };
    }

    const safeImages: PreviewImageTarget[] = [];
    if (Array.isArray(input.images)) {
      for (const img of input.images) {
        if (img && isSafeUpstreamPreviewUrl(img.url)) {
          safeImages.push({
            url: img.url,
            headers: sanitizeUpstreamHeaders(img.headers),
          });
        }
      }
    }

    // Fallback thumbnail to first slide image if no explicit thumbnail provided
    if (!safeThumbnail && safeImages.length > 0) {
      safeThumbnail = safeImages[0];
    }

    const safeMuxSource =
      input.muxSource && isSafeUpstreamPreviewUrl(input.muxSource.url)
        ? input.muxSource
        : undefined;

    let resolvedKind: PreviewKind = input.kind;
    if (resolvedKind === "video" || resolvedKind === "audio") {
      if (!safeVideoStream && !safeMuxSource) {
        resolvedKind = safeImages.length > 0 ? "images" : "none";
      }
    } else if (resolvedKind === "images" && safeImages.length === 0) {
      resolvedKind = "none";
    }

    const token = crypto.randomBytes(16).toString("hex");
    const platform: Platform = input.platform ?? safeMuxSource?.platform ?? "youtube";
    const entry: PreviewEntry = {
      token,
      platform,
      kind: resolvedKind,
      videoStream: safeVideoStream,
      muxSource: safeMuxSource,
      thumbnail: safeThumbnail,
      images: safeImages,
      note: input.note,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
    };

    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey) {
        this.entries.delete(oldestKey);
        this.onEvict?.(oldestKey);
      }
    }
    this.entries.set(token, entry);

    return this.toInspectPreview(entry);
  }

  public toInspectPreview(entry: PreviewEntry): InspectPreview {
    const preview: InspectPreview = {
      token: entry.token,
      kind: entry.kind,
      thumbnailUrl: `/api/preview/image/${entry.token}/thumb?platform=${entry.platform}`,
    };

    if ((entry.kind === "video" || entry.kind === "audio") && (entry.videoStream || entry.muxSource)) {
      preview.videoStreamUrl = `/api/preview/stream/${entry.token}`;
      preview.canSeek = entry.videoStream ? entry.videoStream.canSeek : true;
    }

    if (entry.images.length > 0) {
      preview.imageUrls = entry.images.map(
        (_, idx) => `/api/preview/image/${entry.token}/${idx}`
      );
    }

    if (entry.note) {
      preview.note = entry.note;
    }

    return preview;
  }

  public get(token: string): PreviewEntry | null {
    if (!isValidPreviewTokenFormat(token)) return null;
    const entry = this.entries.get(token);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(token);
      this.onEvict?.(token);
      return null;
    }
    return entry;
  }

  public getImageTarget(token: string, index: number): PreviewImageTarget | null {
    if (!Number.isInteger(index) || index < 0) return null;
    const entry = this.get(token);
    if (!entry) return null;
    if (index >= entry.images.length) return null;
    return entry.images[index] ?? null;
  }

  public getThumbnailTarget(
    token: string
  ): { platform: Platform; target?: PreviewImageTarget } | null {
    const entry = this.get(token);
    if (!entry) return null;
    return {
      platform: entry.platform,
      target: entry.thumbnail,
    };
  }

  public pruneExpired(nowMs: number = this.now()): number {
    let removed = 0;
    for (const [token, entry] of this.entries.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.entries.delete(token);
        this.onEvict?.(token);
        removed += 1;
      }
    }
    return removed;
  }

  public size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  public clear(): void {
    for (const token of this.entries.keys()) {
      this.onEvict?.(token);
    }
    this.entries.clear();
  }
}

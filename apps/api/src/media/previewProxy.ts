import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyReply, FastifyRequest } from "fastify";
import { PlatformSchema, type Platform } from "@allardn/shared";
import { getPlatformFallbackThumbPng } from "./platformFallbackThumb.js";
import {
  assertSafeUpstreamUrlWithDns,
  defaultDnsLookup,
  isValidPreviewTokenFormat,
  type DnsLookupFn,
  type PreviewTokenStore,
} from "./previewStore.js";
import {
  createProxyFetch,
  isYouTubeDomainUrl,
  normalizeYoutubeProxyUrl,
  redactProxyCredentials,
} from "./proxySecurity.js";

export type PreviewFetchFn = typeof fetch;

export interface PreviewProxyDeps {
  store: PreviewTokenStore;
  fetchFn?: PreviewFetchFn;
  youtubeProxyUrl?: string;
  youtubeProxyFetchFn?: PreviewFetchFn;
  dnsLookup?: DnsLookupFn;
  connectTimeoutMs?: number;
  maxRedirects?: number;
  maxImageBytes?: number;
}

const ALLOWED_IMAGE_MIME_RE = /^image\/(jpeg|jpg|png|webp|gif|avif)(?:\s*;.*)?$/i;

const DEFAULT_THUMB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

const PLATFORM_DEFAULT_REFERERS: Record<Platform, string> = {
  youtube: "https://www.youtube.com/",
  tiktok: "https://www.tiktok.com/",
  instagram: "https://www.instagram.com/",
  x: "https://x.com/",
  facebook: "https://www.facebook.com/",
};

function inferRefererFromUrl(rawUrl: string, explicitPlatform?: Platform | null): string {
  if (explicitPlatform) {
    return PLATFORM_DEFAULT_REFERERS[explicitPlatform];
  }
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes("ytimg") || host.includes("youtube") || host.includes("ggpht")) {
      return PLATFORM_DEFAULT_REFERERS.youtube;
    }
    if (host.includes("tiktok") || host.includes("muscdn") || host.includes("byteoversea")) {
      return PLATFORM_DEFAULT_REFERERS.tiktok;
    }
    if (host.includes("instagram") || host.includes("cdninstagram")) {
      return PLATFORM_DEFAULT_REFERERS.instagram;
    }
    if (host.includes("twimg") || host.includes("twitter") || host.includes("x.com")) {
      return PLATFORM_DEFAULT_REFERERS.x;
    }
    if (host.includes("fbcdn") || host.includes("facebook")) {
      return PLATFORM_DEFAULT_REFERERS.facebook;
    }
  } catch {
    // Fallback below
  }
  return PLATFORM_DEFAULT_REFERERS.youtube;
}

async function fetchWithValidatedRedirects(params: {
  initialUrl: string;
  method: "GET" | "HEAD";
  headers: Record<string, string>;
  signal: AbortSignal;
  fetchFn: PreviewFetchFn;
  youtubeProxyFetchFn?: PreviewFetchFn;
  dnsLookup: DnsLookupFn;
  maxRedirects: number;
}): Promise<Response> {
  let currentUrl = params.initialUrl;

  for (let hop = 0; hop <= params.maxRedirects; hop += 1) {
    const safeUrl = await assertSafeUpstreamUrlWithDns(currentUrl, params.dnsLookup);
    const targetString = safeUrl.toString();
    const activeFetch =
      params.youtubeProxyFetchFn && isYouTubeDomainUrl(targetString)
        ? params.youtubeProxyFetchFn
        : params.fetchFn;

    const response = await activeFetch(targetString, {
      method: params.method,
      headers: params.headers,
      redirect: "manual",
      signal: params.signal,
    });

    const isRedirect =
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308;

    if (!isRedirect) {
      return response;
    }

    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);

    if (!location || hop === params.maxRedirects) {
      throw new Error("Upstream redirect tidak valid atau melebihi batas maksimum.");
    }

    currentUrl = new URL(location, safeUrl).toString();
  }

  throw new Error("Gagal menyelesaikan upstream thumbnail.");
}

function sendFallbackThumb(reply: FastifyReply, platform: Platform) {
  const png = getPlatformFallbackThumbPng(platform);
  reply.header("Content-Type", "image/png");
  reply.header("Content-Length", String(png.length));
  reply.header("Cache-Control", "public, max-age=300");
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Cross-Origin-Resource-Policy", "cross-origin");
  reply.header("X-AllArdn-Thumb-Fallback", "1");
  return reply.status(200).send(png);
}

export function createPreviewProxyHandlers(deps: PreviewProxyDeps) {
  const fetchFn = deps.fetchFn ?? fetch;
  const normalizedYoutubeProxy = normalizeYoutubeProxyUrl(deps.youtubeProxyUrl);
  const youtubeProxyFetchFn =
    deps.youtubeProxyFetchFn ??
    (normalizedYoutubeProxy ? createProxyFetch(normalizedYoutubeProxy) : undefined);
  const dnsLookup = deps.dnsLookup ?? defaultDnsLookup;
  const connectTimeoutMs = deps.connectTimeoutMs ?? 15_000;
  const maxRedirects = deps.maxRedirects ?? 3;
  const maxImageBytes = deps.maxImageBytes ?? 25 * 1024 * 1024;

  /**
   * Anti-SSRF direct thumbnail proxy (`GET /api/thumbnail?url=...&platform=...`).
   * Validates DNS and every redirect hop, routes YouTube/GoogleVideo images via YOUTUBE_PROXY_URL
   * when configured, and returns clean HTTP errors on failure so `<img onError>` works cleanly.
   */
  async function handleDirectThumbnail(
    request: FastifyRequest<{
      Querystring: { url?: string; platform?: string };
    }>,
    reply: FastifyReply
  ) {
    const rawUrl = typeof request.query?.url === "string" ? request.query.url.trim() : "";
    if (!rawUrl || rawUrl.length > 2048) {
      return reply.status(400).send({ error: "Parameter URL thumbnail tidak valid." });
    }

    const queryPlatformParsed = PlatformSchema.safeParse(request.query?.platform);
    const explicitPlatform: Platform | null = queryPlatformParsed.success
      ? queryPlatformParsed.data
      : null;

    const controller = new AbortController();
    const connectTimer = setTimeout(() => {
      controller.abort();
    }, Math.min(connectTimeoutMs, 10_000));

    const onClientClose = () => {
      controller.abort();
    };
    request.raw.once("close", onClientClose);

    try {
      const upstreamRes = await fetchWithValidatedRedirects({
        initialUrl: rawUrl,
        method: "GET",
        headers: {
          "User-Agent": DEFAULT_THUMB_UA,
          Referer: inferRefererFromUrl(rawUrl, explicitPlatform),
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
        },
        signal: controller.signal,
        fetchFn,
        youtubeProxyFetchFn,
        dnsLookup,
        maxRedirects,
      });

      clearTimeout(connectTimer);

      if (!upstreamRes.ok) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        request.raw.off("close", onClientClose);
        return reply.status(502).send({
          error: `Gagal memuat thumbnail dari upstream (HTTP ${upstreamRes.status}).`,
        });
      }

      const rawContentType = upstreamRes.headers.get("content-type") ?? "";
      if (!ALLOWED_IMAGE_MIME_RE.test(rawContentType)) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        request.raw.off("close", onClientClose);
        return reply.status(415).send({
          error: "Respons thumbnail upstream bukan format gambar raster yang diizinkan.",
        });
      }

      const contentLengthHeader = upstreamRes.headers.get("content-length");
      if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
        const bytes = Number.parseInt(contentLengthHeader, 10);
        if (bytes > maxImageBytes) {
          await upstreamRes.body?.cancel().catch(() => undefined);
          request.raw.off("close", onClientClose);
          return reply.status(413).send({
            error: "Ukuran gambar thumbnail melebihi batas aman.",
          });
        }
        reply.header("Content-Length", contentLengthHeader);
      }

      reply.header("Content-Type", rawContentType);
      reply.header("Cache-Control", "private, max-age=900");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Cross-Origin-Resource-Policy", "cross-origin");

      if (!upstreamRes.body) {
        request.raw.off("close", onClientClose);
        return reply.status(200).send();
      }

      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as NodeReadableStream
      );
      nodeStream.once("close", () => {
        request.raw.off("close", onClientClose);
      });
      nodeStream.once("error", () => {
        request.raw.off("close", onClientClose);
      });

      return reply.status(200).send(nodeStream);
    } catch (error) {
      clearTimeout(connectTimer);
      request.raw.off("close", onClientClose);
      if (controller.signal.aborted && request.raw.destroyed) {
        return;
      }
      const message = redactProxyCredentials(
        error instanceof Error ? error.message : "Gagal melakukan proxy thumbnail.",
        normalizedYoutubeProxy
      );
      const isPolicyError = /anti-SSRF|IP privat|DNS/i.test(message);
      return reply.status(isPolicyError ? 400 : 502).send({ error: message });
    }
  }

  async function handleThumbnail(
    request: FastifyRequest<{
      Params: { token: string };
      Querystring: { platform?: string };
    }>,
    reply: FastifyReply
  ) {
    const { token } = request.params;
    const queryPlatformParsed = PlatformSchema.safeParse(request.query?.platform);
    const queryPlatform: Platform | null = queryPlatformParsed.success
      ? queryPlatformParsed.data
      : null;

    if (!isValidPreviewTokenFormat(token)) {
      if (queryPlatform) {
        return sendFallbackThumb(reply, queryPlatform);
      }
      return reply.status(400).send({ error: "Token thumbnail tidak valid." });
    }

    const record = deps.store.getThumbnailTarget(token);
    if (!record) {
      if (queryPlatform) {
        return sendFallbackThumb(reply, queryPlatform);
      }
      return reply.status(404).send({
        error: "Thumbnail preview tidak ditemukan atau token sudah kedaluwarsa.",
      });
    }

    const fallbackPlatform = record.platform ?? queryPlatform ?? "youtube";
    if (!record.target) {
      return sendFallbackThumb(reply, fallbackPlatform);
    }

    const controller = new AbortController();
    const connectTimer = setTimeout(() => {
      controller.abort();
    }, Math.min(connectTimeoutMs, 10_000));

    const onClientClose = () => {
      controller.abort();
    };
    request.raw.once("close", onClientClose);

    try {
      const upstreamRes = await fetchWithValidatedRedirects({
        initialUrl: record.target.url,
        method: "GET",
        headers: {
          "User-Agent": DEFAULT_THUMB_UA,
          Referer: PLATFORM_DEFAULT_REFERERS[fallbackPlatform],
          Accept: "image/jpeg,image/png,image/webp,image/avif,*/*;q=0.5",
          ...record.target.headers,
        },
        signal: controller.signal,
        fetchFn,
        youtubeProxyFetchFn,
        dnsLookup,
        maxRedirects,
      });

      clearTimeout(connectTimer);

      const rawContentType = upstreamRes.headers.get("content-type") ?? "";
      const contentLengthHeader = upstreamRes.headers.get("content-length");
      const tooLarge =
        contentLengthHeader &&
        /^\d+$/.test(contentLengthHeader) &&
        Number.parseInt(contentLengthHeader, 10) > maxImageBytes;

      if (!upstreamRes.ok || !ALLOWED_IMAGE_MIME_RE.test(rawContentType) || tooLarge || !upstreamRes.body) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        request.raw.off("close", onClientClose);
        return sendFallbackThumb(reply, fallbackPlatform);
      }

      reply.header("Content-Type", rawContentType);
      if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
        reply.header("Content-Length", contentLengthHeader);
      }
      reply.header("Cache-Control", "private, max-age=900");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Cross-Origin-Resource-Policy", "cross-origin");

      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as NodeReadableStream
      );
      nodeStream.once("close", () => {
        request.raw.off("close", onClientClose);
      });
      nodeStream.once("error", () => {
        request.raw.off("close", onClientClose);
      });

      return reply.status(200).send(nodeStream);
    } catch {
      clearTimeout(connectTimer);
      request.raw.off("close", onClientClose);
      if (controller.signal.aborted && request.raw.destroyed) {
        return;
      }
      return sendFallbackThumb(reply, fallbackPlatform);
    }
  }

  async function handleImage(
    request: FastifyRequest<{ Params: { token: string; index: string } }>,
    reply: FastifyReply
  ) {
    const { token, index: rawIndex } = request.params;
    if (!isValidPreviewTokenFormat(token)) {
      return reply.status(400).send({ error: "Token preview tidak valid." });
    }
    if (!/^\d+$/.test(rawIndex)) {
      return reply.status(400).send({ error: "Indeks gambar preview tidak valid." });
    }

    const index = Number.parseInt(rawIndex, 10);
    const target = deps.store.getImageTarget(token, index);
    if (!target) {
      return reply.status(404).send({
        error: "Gambar preview tidak ditemukan atau token sudah kedaluwarsa.",
      });
    }

    const controller = new AbortController();
    const connectTimer = setTimeout(() => {
      controller.abort();
    }, connectTimeoutMs);

    const onClientClose = () => {
      controller.abort();
    };
    request.raw.once("close", onClientClose);

    try {
      const upstreamRes = await fetchWithValidatedRedirects({
        initialUrl: target.url,
        method: "GET",
        headers: {
          "User-Agent": DEFAULT_THUMB_UA,
          ...target.headers,
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
        },
        signal: controller.signal,
        fetchFn,
        youtubeProxyFetchFn,
        dnsLookup,
        maxRedirects,
      });

      clearTimeout(connectTimer);

      if (!upstreamRes.ok) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        return reply.status(502).send({
          error: `Gagal memuat gambar preview dari upstream (HTTP ${upstreamRes.status}).`,
        });
      }

      const rawContentType = upstreamRes.headers.get("content-type") ?? "";
      if (!ALLOWED_IMAGE_MIME_RE.test(rawContentType)) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        return reply.status(415).send({
          error: "Respons upstream bukan format gambar raster yang diizinkan.",
        });
      }

      const contentLengthHeader = upstreamRes.headers.get("content-length");
      if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
        const bytes = Number.parseInt(contentLengthHeader, 10);
        if (bytes > maxImageBytes) {
          await upstreamRes.body?.cancel().catch(() => undefined);
          return reply.status(413).send({
            error: "Ukuran gambar preview melebihi batas aman.",
          });
        }
        reply.header("Content-Length", contentLengthHeader);
      }

      reply.header("Content-Type", rawContentType);
      reply.header("Cache-Control", "private, max-age=300");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Cross-Origin-Resource-Policy", "cross-origin");

      if (!upstreamRes.body) {
        request.raw.off("close", onClientClose);
        return reply.status(200).send();
      }

      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as NodeReadableStream
      );
      nodeStream.once("close", () => {
        request.raw.off("close", onClientClose);
      });
      nodeStream.once("error", () => {
        request.raw.off("close", onClientClose);
      });

      return reply.status(200).send(nodeStream);
    } catch (error) {
      clearTimeout(connectTimer);
      request.raw.off("close", onClientClose);
      if (controller.signal.aborted && request.raw.destroyed) {
        return;
      }
      const message = redactProxyCredentials(
        error instanceof Error ? error.message : "Gagal melakukan proxy gambar preview.",
        normalizedYoutubeProxy
      );
      return reply.status(502).send({ error: message });
    }
  }

  return { handleDirectThumbnail, handleThumbnail, handleImage };
}

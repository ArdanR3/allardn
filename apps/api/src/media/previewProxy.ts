import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyReply, FastifyRequest } from "fastify";
import { PlatformSchema, type Platform } from "@allardn/shared";
import { getPlatformFallbackThumbPng } from "./platformFallbackThumb.js";
import type { OnDemandPreviewMuxer } from "./previewMuxer.js";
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
  muxer?: OnDemandPreviewMuxer;
  fetchFn?: PreviewFetchFn;
  youtubeProxyUrl?: string;
  youtubeProxyFetchFn?: PreviewFetchFn;
  dnsLookup?: DnsLookupFn;
  connectTimeoutMs?: number;
  maxRedirects?: number;
  maxImageBytes?: number;
}

const VALID_RANGE_RE = /^bytes=(\d*-\d*)$/;
const ALLOWED_IMAGE_MIME_RE = /^image\/(jpeg|jpg|png|webp|gif|avif)(?:\s*;.*)?$/i;
const ALLOWED_MEDIA_MIME_RE = /^(video|audio)\/[a-z0-9.+-]+(?:\s*;.*)?$/i;

const DEFAULT_THUMB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

const PLATFORM_DEFAULT_REFERERS: Record<Platform, string> = {
  youtube: "https://www.youtube.com/",
  tiktok: "https://www.tiktok.com/",
  instagram: "https://www.instagram.com/",
  x: "https://x.com/",
  facebook: "https://www.facebook.com/",
};

export function sanitizeRangeHeader(raw: string | string[] | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!VALID_RANGE_RE.test(trimmed)) return null;
  if (trimmed === "bytes=-") return null;
  return trimmed;
}

export function parseByteRange(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | null {
  const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;

  const [, startStr, endStr] = match;
  if (totalSize <= 0) return null;

  if (startStr === "" && endStr) {
    // Suffix byte range: bytes=-500
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr!, 10);
  const end = endStr ? Math.min(totalSize - 1, Number.parseInt(endStr, 10)) : totalSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
    return null;
  }

  return { start, end };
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

  throw new Error("Gagal menyelesaikan upstream preview.");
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

  async function serveLocalMuxedFile(
    filePath: string,
    request: FastifyRequest,
    reply: FastifyReply
  ) {
    const stat = await fsp.stat(filePath);
    const totalSize = stat.size;
    const method = request.method === "HEAD" ? "HEAD" : "GET";

    reply.header("Accept-Ranges", "bytes");
    reply.header("Cache-Control", "private, max-age=300");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cross-Origin-Resource-Policy", "cross-origin");

    const safeRange = sanitizeRangeHeader(request.headers.range);
    if (safeRange) {
      const parsedRange = parseByteRange(safeRange, totalSize);
      if (!parsedRange) {
        reply.header("Content-Range", `bytes */${totalSize}`);
        return reply.status(416).send({ error: "Rentang byte di luar ukuran video preview." });
      }
      const chunkLength = parsedRange.end - parsedRange.start + 1;
      reply.header("Content-Type", "video/mp4");
      reply.header("Content-Range", `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`);
      reply.header("Content-Length", String(chunkLength));
      if (method === "HEAD") {
        return reply.status(206).send();
      }
      const stream = fs.createReadStream(filePath, {
        start: parsedRange.start,
        end: parsedRange.end,
      });
      return reply.status(206).send(stream);
    }

    reply.header("Content-Type", "video/mp4");
    reply.header("Content-Length", String(totalSize));
    if (method === "HEAD") {
      return reply.status(200).send();
    }
    const stream = fs.createReadStream(filePath);
    return reply.status(200).send(stream);
  }

  async function handleStream(
    request: FastifyRequest<{ Params: { token: string } }>,
    reply: FastifyReply
  ) {
    const { token } = request.params;
    if (!isValidPreviewTokenFormat(token)) {
      return reply.status(400).send({ error: "Token preview tidak valid." });
    }

    const entry = deps.store.get(token);
    if (
      !entry ||
      (!entry.videoStream && !entry.muxSource) ||
      (entry.kind !== "video" && entry.kind !== "audio")
    ) {
      return reply.status(404).send({
        error: "Sesi preview tidak ditemukan atau sudah kedaluwarsa. Periksa ulang URL.",
      });
    }

    // Path A: On-demand DASH/HLS local muxed MP4 with full Range 206 support
    if (!entry.videoStream && entry.muxSource) {
      if (!deps.muxer) {
        return reply.status(503).send({
          error: "Muxer preview on-demand tidak aktif pada server ini.",
        });
      }
      try {
        const muxedFilePath = await deps.muxer.ensureMuxedFile(token, entry.muxSource);
        return await serveLocalMuxedFile(muxedFilePath, request, reply);
      } catch (error) {
        const message = redactProxyCredentials(
          error instanceof Error ? error.message : "Gagal membangun preview MP4 on-demand.",
          normalizedYoutubeProxy
        );
        return reply.status(502).send({ error: message });
      }
    }

    // Path B: Direct progressive upstream streaming proxy with Range 206 support
    const videoStream = entry.videoStream!;
    const upstreamHeaders: Record<string, string> = {
      "User-Agent": DEFAULT_THUMB_UA,
      Referer: PLATFORM_DEFAULT_REFERERS[entry.platform],
      ...videoStream.headers,
    };

    const safeRange = sanitizeRangeHeader(request.headers.range);
    if (safeRange) {
      upstreamHeaders["Range"] = safeRange;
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
      const method = request.method === "HEAD" ? "HEAD" : "GET";
      const upstreamRes = await fetchWithValidatedRedirects({
        initialUrl: videoStream.url,
        method,
        headers: upstreamHeaders,
        signal: controller.signal,
        fetchFn,
        youtubeProxyFetchFn,
        dnsLookup,
        maxRedirects,
      });

      clearTimeout(connectTimer);

      if (upstreamRes.status !== 200 && upstreamRes.status !== 206) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        const mappedStatus = upstreamRes.status === 416 ? 416 : 502;
        return reply.status(mappedStatus).send({
          error: `Stream preview upstream gagal diakses (HTTP ${upstreamRes.status}).`,
        });
      }

      const rawContentType = upstreamRes.headers.get("content-type") ?? "";
      const contentType = ALLOWED_MEDIA_MIME_RE.test(rawContentType)
        ? rawContentType
        : videoStream.mimeType;

      reply.header("Content-Type", contentType);
      reply.header("Accept-Ranges", upstreamRes.headers.get("accept-ranges") || "bytes");
      reply.header("Cache-Control", "private, max-age=300");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Cross-Origin-Resource-Policy", "cross-origin");

      const contentLength = upstreamRes.headers.get("content-length");
      if (contentLength && /^\d+$/.test(contentLength)) {
        reply.header("Content-Length", contentLength);
      }

      const contentRange = upstreamRes.headers.get("content-range");
      if (contentRange) {
        reply.header("Content-Range", contentRange);
      }

      if (method === "HEAD" || !upstreamRes.body) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        request.raw.off("close", onClientClose);
        return reply.status(upstreamRes.status).send();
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

      return reply.status(upstreamRes.status).send(nodeStream);
    } catch (error) {
      clearTimeout(connectTimer);
      request.raw.off("close", onClientClose);
      if (controller.signal.aborted && request.raw.destroyed) {
        return;
      }
      const message = redactProxyCredentials(
        error instanceof Error ? error.message : "Gagal melakukan proxy stream preview.",
        normalizedYoutubeProxy
      );
      return reply.status(502).send({ error: message });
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

  return { handleStream, handleThumbnail, handleImage };
}

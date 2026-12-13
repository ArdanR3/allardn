import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  assertSafeUpstreamUrlWithDns,
  defaultDnsLookup,
  isValidPreviewTokenFormat,
  type DnsLookupFn,
  type PreviewTokenStore,
} from "./previewStore.js";

export type PreviewFetchFn = typeof fetch;

export interface PreviewProxyDeps {
  store: PreviewTokenStore;
  fetchFn?: PreviewFetchFn;
  dnsLookup?: DnsLookupFn;
  connectTimeoutMs?: number;
  maxRedirects?: number;
  maxImageBytes?: number;
}

const VALID_RANGE_RE = /^bytes=(\d*-\d*)$/;
const ALLOWED_IMAGE_MIME_RE = /^image\/(jpeg|jpg|png|webp|gif|avif)(?:\s*;.*)?$/i;
const ALLOWED_MEDIA_MIME_RE = /^(video|audio)\/[a-z0-9.+-]+(?:\s*;.*)?$/i;

export function sanitizeRangeHeader(raw: string | string[] | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!VALID_RANGE_RE.test(trimmed)) return null;
  // Disallow empty range "bytes=-"
  if (trimmed === "bytes=-") return null;
  return trimmed;
}

async function fetchWithValidatedRedirects(params: {
  initialUrl: string;
  method: "GET" | "HEAD";
  headers: Record<string, string>;
  signal: AbortSignal;
  fetchFn: PreviewFetchFn;
  dnsLookup: DnsLookupFn;
  maxRedirects: number;
}): Promise<Response> {
  let currentUrl = params.initialUrl;

  for (let hop = 0; hop <= params.maxRedirects; hop += 1) {
    const safeUrl = await assertSafeUpstreamUrlWithDns(currentUrl, params.dnsLookup);
    const response = await params.fetchFn(safeUrl.toString(), {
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
    // Cancel body if present so connection is released immediately
    await response.body?.cancel().catch(() => undefined);

    if (!location || hop === params.maxRedirects) {
      throw new Error("Upstream redirect tidak valid atau melebihi batas maksimum.");
    }

    currentUrl = new URL(location, safeUrl).toString();
  }

  throw new Error("Gagal menyelesaikan upstream preview.");
}

export function createPreviewProxyHandlers(deps: PreviewProxyDeps) {
  const fetchFn = deps.fetchFn ?? fetch;
  const dnsLookup = deps.dnsLookup ?? defaultDnsLookup;
  const connectTimeoutMs = deps.connectTimeoutMs ?? 15_000;
  const maxRedirects = deps.maxRedirects ?? 3;
  const maxImageBytes = deps.maxImageBytes ?? 25 * 1024 * 1024;

  async function handleStream(
    request: FastifyRequest<{ Params: { token: string } }>,
    reply: FastifyReply
  ) {
    const { token } = request.params;
    if (!isValidPreviewTokenFormat(token)) {
      return reply.status(400).send({ error: "Token preview tidak valid." });
    }

    const entry = deps.store.get(token);
    if (!entry || !entry.videoStream || (entry.kind !== "video" && entry.kind !== "audio")) {
      return reply.status(404).send({
        error: "Sesi preview tidak ditemukan atau sudah kedaluwarsa. Periksa ulang URL.",
      });
    }

    const upstreamHeaders: Record<string, string> = {
      ...entry.videoStream.headers,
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
        initialUrl: entry.videoStream.url,
        method,
        headers: upstreamHeaders,
        signal: controller.signal,
        fetchFn,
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
        : entry.videoStream.mimeType;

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
      const message =
        error instanceof Error ? error.message : "Gagal melakukan proxy stream preview.";
      return reply.status(502).send({ error: message });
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
          ...target.headers,
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
        },
        signal: controller.signal,
        fetchFn,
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
      const message =
        error instanceof Error ? error.message : "Gagal melakukan proxy gambar preview.";
      return reply.status(502).send({ error: message });
    }
  }

  return { handleStream, handleImage };
}

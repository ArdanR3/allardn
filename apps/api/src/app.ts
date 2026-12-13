import fs from "node:fs";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CreateJobRequestSchema,
  InspectRequestSchema,
  isTerminalJobStatus,
  validateMediaUrl,
  type HealthResponse,
  type JobProgressEvent,
} from "@allardn/shared";
import { isAllowedCorsOrigin, type ApiConfig } from "./config.js";
import { OnDemandPreviewMuxer } from "./media/previewMuxer.js";
import {
  createPreviewProxyHandlers,
  type PreviewFetchFn,
} from "./media/previewProxy.js";
import { PreviewTokenStore, type DnsLookupFn } from "./media/previewStore.js";
import { redactProxyCredentials } from "./media/proxySecurity.js";
import type { MediaEngine } from "./media/ytDlpRunner.js";
import type { JobQueueManager } from "./queue/jobQueue.js";

export interface BuildAppDeps {
  config: ApiConfig;
  engine: MediaEngine;
  queue: JobQueueManager;
  previewStore?: PreviewTokenStore;
  previewMuxer?: OnDemandPreviewMuxer;
  previewFetch?: PreviewFetchFn;
  previewYoutubeProxyFetch?: PreviewFetchFn;
  previewDnsLookup?: DnsLookupFn;
  logger?: boolean;
}

const uuidParamSchema = z.string().uuid("ID job harus berupa UUID valid.");

export async function buildApp(deps: BuildAppDeps): Promise<FastifyInstance> {
  const { config, engine, queue } = deps;
  const previewStore = deps.previewStore ?? new PreviewTokenStore();
  const previewMuxer =
    deps.previewMuxer ??
    new OnDemandPreviewMuxer({
      previewTempDir: config.previewTempDir,
      cookiesTempDir: config.cookiesTempDir,
      ytDlpBin: config.ytDlpBin,
      ytPotProviderUrl: config.ytPotProviderUrl,
      youtubeProxyUrl: config.youtubeProxyUrl,
    });
  const previewProxy = createPreviewProxyHandlers({
    store: previewStore,
    muxer: previewMuxer,
    fetchFn: deps.previewFetch,
    youtubeProxyUrl: config.youtubeProxyUrl,
    youtubeProxyFetchFn: deps.previewYoutubeProxyFetch,
    dnsLookup: deps.previewDnsLookup,
  });
  const startedAtMs = Date.now();

  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: 64 * 1024,
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      callback(null, isAllowedCorsOrigin(origin, config.corsOrigin));
    },
    methods: ["GET", "HEAD", "POST", "DELETE", "OPTIONS"],
    exposedHeaders: [
      "Content-Disposition",
      "Content-Length",
      "Content-Type",
      "Content-Range",
      "Accept-Ranges",
    ],
  });

  app.get("/api/health", async (_request, reply) => {
    const binaries = await engine.checkBinaries();
    const status =
      binaries.ytDlp.available && binaries.galleryDl.available && binaries.ffmpeg.available
        ? "ok"
        : "degraded";
    const payload: HealthResponse = {
      status,
      uptimeSeconds: Math.round((Date.now() - startedAtMs) / 1000),
      binaries,
      queue: queue.getStats(),
      potProviderConfigured: Boolean(config.ytPotProviderUrl),
      youtubeProxyConfigured: Boolean(config.youtubeProxyUrl),
    };
    return reply.status(200).send(payload);
  });

  app.post("/api/inspect", async (request, reply) => {
    const parsed = InspectRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message ?? "Payload inspect tidak valid.",
      });
    }

    const validated = validateMediaUrl(parsed.data.url);
    if (!validated.valid) {
      return reply.status(400).send({ error: validated.error });
    }

    try {
      const metadata = await engine.inspect(validated.normalizedUrl);
      return reply.status(200).send(metadata);
    } catch (error) {
      const rawMessage =
        error instanceof Error ? error.message : "Gagal memeriksa metadata media dari URL.";
      return reply.status(502).send({
        error: redactProxyCredentials(rawMessage, config.youtubeProxyUrl),
      });
    }
  });

  const handleCreateJob = async (request: { body: unknown }, reply: { status: (code: number) => { send: (payload: unknown) => unknown } }) => {
    const parsed = CreateJobRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message ?? "Payload pembuatan job tidak valid.",
      });
    }

    const validated = validateMediaUrl(parsed.data.url);
    if (!validated.valid) {
      return reply.status(400).send({ error: validated.error });
    }

    try {
      const job = await queue.createJob({
        url: validated.normalizedUrl,
        format: parsed.data.format,
      });
      return reply.status(201).send({ jobId: job.id, job });
    } catch (error) {
      return reply.status(400).send({
        error: error instanceof Error ? error.message : "Gagal membuat job unduhan.",
      });
    }
  };

  app.post("/api/jobs", handleCreateJob);
  app.post("/api/download", handleCreateJob);

  app.get("/api/jobs", async (_request, reply) => {
    return reply.status(200).send({
      jobs: queue.listJobs(),
      stats: queue.getStats(),
    });
  });

  app.get<{ Params: { id: string } }>("/api/jobs/:id", async (request, reply) => {
    const idParsed = uuidParamSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      return reply.status(400).send({ error: idParsed.error.issues[0]?.message });
    }

    const job = queue.getJob(idParsed.data);
    if (!job) {
      return reply.status(404).send({ error: "Job tidak ditemukan." });
    }

    return reply.status(200).send({ job });
  });

  app.get<{ Params: { id: string } }>("/api/jobs/:id/events", async (request, reply) => {
    const idParsed = uuidParamSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      return reply.status(400).send({ error: idParsed.error.issues[0]?.message });
    }

    const job = queue.getJob(idParsed.data);
    if (!job) {
      return reply.status(404).send({ error: "Job tidak ditemukan." });
    }

    reply.hijack();
    const rawRes = reply.raw;
    const reqOrigin = request.headers.origin;

    const headers: Record<string, string> = {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    };

    if (config.corsOrigin.trim() === "*") {
      headers["Access-Control-Allow-Origin"] = "*";
    } else if (reqOrigin && isAllowedCorsOrigin(reqOrigin, config.corsOrigin)) {
      headers["Access-Control-Allow-Origin"] = reqOrigin;
      headers["Vary"] = "Origin";
    }

    rawRes.writeHead(200, headers);
    rawRes.flushHeaders?.();

    const writeEvent = (evt: JobProgressEvent) => {
      if (rawRes.writableEnded) return;
      rawRes.write(`event: progress\ndata: ${JSON.stringify(evt)}\n\n`);
    };

    const initialSnapshot = queue.buildSnapshotEvent(job);
    writeEvent(initialSnapshot);

    if (isTerminalJobStatus(initialSnapshot.status)) {
      rawRes.end();
      return;
    }

    let closed = false;
    let unsubscribe: () => void = () => undefined;
    const heartbeat = setInterval(() => {
      if (!rawRes.writableEnded) {
        rawRes.write(": ping\n\n");
      }
    }, 15_000);
    heartbeat.unref();

    const closeStream = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      if (!rawRes.writableEnded) {
        rawRes.end();
      }
    };

    unsubscribe = queue.subscribe(idParsed.data, (evt) => {
      writeEvent(evt);
      if (isTerminalJobStatus(evt.status)) {
        closeStream();
      }
    });

    request.raw.on("close", closeStream);
    request.raw.on("error", closeStream);
  });

  app.get<{ Params: { id: string } }>("/api/jobs/:id/file", async (request, reply) => {
    const idParsed = uuidParamSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      return reply.status(400).send({ error: idParsed.error.issues[0]?.message });
    }

    const result = await queue.getDownloadableFile(idParsed.data);
    if (!result.ok) {
      return reply.status(result.status).send({ error: result.error });
    }

    reply.header("Content-Type", result.file.mimeType);
    reply.header("Content-Length", String(result.file.sizeBytes));
    reply.header(
      "Content-Disposition",
      `attachment; filename="${result.file.safeFileName}"`
    );
    reply.header("X-Content-Type-Options", "nosniff");

    const stream = fs.createReadStream(result.file.filePath);
    return reply.status(200).send(stream);
  });

  app.delete<{ Params: { id: string } }>("/api/jobs/:id", async (request, reply) => {
    const idParsed = uuidParamSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      return reply.status(400).send({ error: idParsed.error.issues[0]?.message });
    }

    const deleted = await queue.deleteJob(idParsed.data);
    if (!deleted) {
      return reply.status(404).send({ error: "Job tidak ditemukan." });
    }

    return reply.status(200).send({ deleted: true, id: idParsed.data });
  });

  app.get<{ Params: { token: string } }>(
    "/api/preview/stream/:token",
    previewProxy.handleStream
  );
  app.get<{ Params: { token: string }; Querystring: { platform?: string } }>(
    "/api/preview/image/:token/thumb",
    previewProxy.handleThumbnail
  );
  app.get<{ Params: { token: string; index: string } }>(
    "/api/preview/image/:token/:index",
    previewProxy.handleImage
  );

  return app;
}

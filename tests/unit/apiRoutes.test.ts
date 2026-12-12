import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FORMAT_OPTIONS, type InspectResponse } from "@allardn/shared";
import { buildApp } from "../../apps/api/src/app.js";
import { loadApiConfig } from "../../apps/api/src/config.js";
import type { MediaEngine } from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

describe("Fastify API endpoints & SSE", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-api-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  function createMockEngine(): MediaEngine {
    return {
      async checkBinaries() {
        return {
          ytDlp: { available: true, version: "2025.03.31" },
          ffmpeg: { available: true, version: "ffmpeg version 7.1" },
        };
      },
      async inspect(url: string): Promise<InspectResponse> {
        return {
          platform: "youtube",
          normalizedUrl: url,
          title: "Fastify Test Video",
          uploader: "Ardan",
          durationSeconds: 95,
          thumbnail: "https://i.ytimg.com/vi/test/hqdefault.jpg",
          availableFormats: [...DEFAULT_FORMAT_OPTIONS],
        };
      },
      startDownload(params) {
        const promise = (async () => {
          params.onProgress({
            percent: 50,
            speed: "2.5MiB/s",
            eta: "00:05",
            phase: "downloading",
          });
          const fileName = `${params.jobId}.mp4`;
          const filePath = path.join(params.downloadsDir, fileName);
          await fs.writeFile(filePath, "fake-mp4-binary-payload");
          return {
            fileName,
            filePath,
            fileSizeBytes: 23,
          };
        })();
        return { promise, cancel: () => undefined };
      },
    };
  }

  it("handles health, inspect, job lifecycle, SSE progress, file download, and delete", async () => {
    const config = {
      ...loadApiConfig({}),
      downloadsDir,
      dataDir,
    };
    const engine = createMockEngine();
    const queue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 300,
    });
    await queue.init();

    const app = await buildApp({ config, engine, queue });

    // 1. Health check & CORS headers for local frontend origin
    const healthRes = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "http://localhost:3000" },
    });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(String(healthRes.headers["access-control-expose-headers"] ?? "")).toContain(
      "Content-Disposition"
    );
    const health = healthRes.json();
    expect(health.status).toBe("ok");
    expect(health.binaries.ytDlp.available).toBe(true);
    expect(health.binaries.ffmpeg.available).toBe(true);

    // 2. Inspect valid & invalid URLs
    const badInspect = await app.inject({
      method: "POST",
      url: "/api/inspect",
      payload: { url: "http://127.0.0.1/internal" },
    });
    expect(badInspect.statusCode).toBe(400);

    const goodInspect = await app.inject({
      method: "POST",
      url: "/api/inspect",
      payload: { url: "https://youtu.be/dQw4w9WgXcQ" },
    });
    expect(goodInspect.statusCode).toBe(200);
    expect(goodInspect.json().title).toBe("Fastify Test Video");

    // 3. Create job & verify SSE completes cleanly
    const createRes = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { url: "https://youtu.be/dQw4w9WgXcQ", format: "mp4_720" },
    });
    expect(createRes.statusCode).toBe(201);
    const { jobId } = createRes.json() as { jobId: string };
    expect(jobId).toBeTruthy();

    const sseRes = await app.inject({
      method: "GET",
      url: `/api/jobs/${jobId}/events`,
    });
    expect(sseRes.statusCode).toBe(200);
    expect(sseRes.headers["content-type"]).toContain("text/event-stream");
    expect(sseRes.body).toContain("event: progress");
    expect(sseRes.body).toContain('"status":"completed"');

    // 4. Download file safely with Content-Disposition attachment
    const fileRes = await app.inject({
      method: "GET",
      url: `/api/jobs/${jobId}/file`,
    });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.headers["content-type"]).toBe("video/mp4");
    expect(fileRes.headers["content-disposition"]).toContain('attachment; filename="Fastify_Test_Video.mp4"');
    expect(fileRes.body).toBe("fake-mp4-binary-payload");

    // 5. Delete job removes both history entry and file
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/jobs/${jobId}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ deleted: true, id: jobId });

    const missingRes = await app.inject({
      method: "GET",
      url: `/api/jobs/${jobId}`,
    });
    expect(missingRes.statusCode).toBe(404);

    await app.close();
  });
});

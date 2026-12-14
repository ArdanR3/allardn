import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractYouTubeVideoId,
  getYouTubeFallbackThumbnailUrl,
} from "@allardn/shared";
import { buildApp } from "../../apps/api/src/app.js";
import { loadApiConfig } from "../../apps/api/src/config.js";
import {
  DEFAULT_BINARY_CACHE_TTL_MS,
  DEFAULT_BINARY_PROBE_TIMEOUT_MS,
  DEFAULT_INSPECT_TIMEOUT_MS,
  YtDlpMediaEngine,
} from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

function createFakeProcess(): {
  child: ChildProcess;
  stdout: PassThrough;
  stderr: PassThrough;
  finish: (code: number) => void;
  failWithError: (code: string) => void;
} {
  const emitter = new EventEmitter() as ChildProcess;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  (emitter as unknown as { stdout: PassThrough }).stdout = stdout;
  (emitter as unknown as { stderr: PassThrough }).stderr = stderr;
  (emitter as unknown as { killed: boolean }).killed = false;
  (emitter as unknown as { kill: () => boolean }).kill = () => {
    (emitter as unknown as { killed: boolean }).killed = true;
    return true;
  };

  return {
    child: emitter,
    stdout,
    stderr,
    finish: (code: number) => {
      stdout.end();
      stderr.end();
      setImmediate(() => {
        emitter.emit("close", code, null);
      });
    },
    failWithError: (code: string) => {
      const err = Object.assign(new Error(`spawn ${code}`), { code });
      setImmediate(() => {
        emitter.emit("error", err);
      });
    },
  };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition.");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("YouTube Video ID fallback thumbnail extraction & jobQueue thumbnail persistence", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-thumb-fb-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("extracts 11-character Video ID from watch, youtu.be, shorts, embed, and live URLs", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10")).toBe(
      "dQw4w9WgXcQ"
    );
    expect(extractYouTubeVideoId("https://youtu.be/fXcU_mNnGlw?si=abc")).toBe("fXcU_mNnGlw");
    expect(extractYouTubeVideoId("https://youtube.com/shorts/AbC12-34_xy?feature=share")).toBe(
      "AbC12-34_xy"
    );
    expect(extractYouTubeVideoId("https://m.youtube.com/embed/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://www.youtube.com/live/fXcU_mNnGlw")).toBe("fXcU_mNnGlw");

    expect(getYouTubeFallbackThumbnailUrl("https://youtube.com/shorts/fXcU_mNnGlw")).toBe(
      "https://i.ytimg.com/vi/fXcU_mNnGlw/hqdefault.jpg"
    );

    // Non-YouTube or invalid IDs return null
    expect(extractYouTubeVideoId("https://www.tiktok.com/@creator/video/7401928371")).toBeNull();
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(getYouTubeFallbackThumbnailUrl("https://www.instagram.com/reel/abc123/")).toBeNull();
  });

  it("assigns YouTube hqdefault.jpg fallback thumbnail even when yt-dlp inspect fails, while leaving failed non-YouTube jobs null", async () => {
    const failingSpawn = (() => {
      const { child, stderr, finish } = createFakeProcess();
      setImmediate(() => {
        stderr.write("ERROR: upstream rejected request\n");
        finish(1);
      });
      return child;
    }) as unknown as typeof spawn;

    const engine = new YtDlpMediaEngine({
      ytDlpBin: "yt-dlp",
      galleryDlBin: "gallery-dl",
      ffmpegBin: "ffmpeg",
      spawnFn: failingSpawn,
    });

    const queue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 60,
    });
    await queue.init();

    const ytJob = await queue.createJob({
      url: "https://youtube.com/shorts/fXcU_mNnGlw?feature=share",
      format: "mp4_720",
    });
    const igJob = await queue.createJob({
      url: "https://www.instagram.com/reel/DgF089Xpxj7/",
      format: "mp4_720",
    });

    await waitForCondition(
      () =>
        queue.getJob(ytJob.id)?.status === "failed" &&
        queue.getJob(igJob.id)?.status === "failed"
    );

    const ytFinal = queue.getJob(ytJob.id)!;
    expect(ytFinal.thumbnail).toBe("https://i.ytimg.com/vi/fXcU_mNnGlw/hqdefault.jpg");
    expect(ytFinal.thumbnailUrl).toBe("https://i.ytimg.com/vi/fXcU_mNnGlw/hqdefault.jpg");

    // Failed non-YouTube job with no metadata must NOT get a fake blank thumbnail URL
    const igFinal = queue.getJob(igJob.id)!;
    expect(igFinal.thumbnail).toBeNull();
    expect(igFinal.thumbnailUrl).toBeNull();

    await queue.shutdown();
  });
});

describe("Binary health probe timeout (>=12s), 5m TTL cache, stale-while-revalidate, and ?refresh=1", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-health-probe-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("uses >=12s default timeout, caches successful probes for 5 minutes, keeps stale version on busy timeout, and honors ?refresh=1", async () => {
    expect(DEFAULT_INSPECT_TIMEOUT_MS).toBeGreaterThanOrEqual(45_000);
    expect(DEFAULT_BINARY_PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(12_000);
    expect(DEFAULT_BINARY_CACHE_TTL_MS).toBe(5 * 60 * 1000);

    let clock = 1_000_000;
    let ytDlpMode: "ok-v1" | "timeout" | "ok-v2" | "enoent" = "ok-v1";
    let ytDlpExistsOnPath = true;
    let probeInvocations = 0;

    const fakeSpawn = ((bin: string) => {
      probeInvocations += 1;
      const proc = createFakeProcess();

      if (bin === "yt-dlp") {
        if (ytDlpMode === "ok-v1") {
          proc.stdout.write("2026.04.01\n");
          proc.finish(0);
        } else if (ytDlpMode === "ok-v2") {
          proc.stdout.write("2026.05.10\n");
          proc.finish(0);
        } else if (ytDlpMode === "enoent") {
          proc.failWithError("ENOENT");
        }
        // "timeout" intentionally never closes until killed by probe timeout
        return proc.child;
      }

      if (bin === "gallery-dl") {
        proc.stdout.write("1.29.3\n");
        proc.finish(0);
        return proc.child;
      }

      proc.stdout.write("ffmpeg version 7.1\n");
      proc.finish(0);
      return proc.child;
    }) as unknown as typeof spawn;

    const engine = new YtDlpMediaEngine({
      ytDlpBin: "yt-dlp",
      galleryDlBin: "gallery-dl",
      ffmpegBin: "ffmpeg",
      binaryCheckTimeoutMs: 120,
      binaryCacheTtlMs: 5 * 60 * 1000,
      binaryExistsFn: (bin) => (bin === "yt-dlp" ? ytDlpExistsOnPath : true),
      nowFn: () => clock,
      spawnFn: fakeSpawn,
    });

    const config = { ...loadApiConfig({}), downloadsDir, dataDir };
    const queue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 60,
    });
    await queue.init();
    const app = await buildApp({ config, engine, queue });

    // 1. Initial probe succeeds (3 binary spawns)
    const r1 = await app.inject({ method: "GET", url: "/api/health" });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().status).toBe("ok");
    expect(r1.json().binaries.ytDlp).toEqual({ available: true, version: "2026.04.01" });
    expect(probeInvocations).toBe(3);

    // 2. Subsequent call within 5-minute TTL hits cache (0 new spawns!)
    clock += 60_000;
    const r2 = await app.inject({ method: "GET", url: "/api/health" });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().binaries.ytDlp.version).toBe("2026.04.01");
    expect(probeInvocations).toBe(3);

    // 3. After TTL expires, yt-dlp probe times out on busy 1-vCPU VM while binary still exists on PATH ->
    //    stale-while-revalidate preserves last known good version instead of false "Belum terpasang"!
    clock += 5 * 60 * 1000;
    ytDlpMode = "timeout";
    const r3 = await app.inject({ method: "GET", url: "/api/health" });
    expect(r3.statusCode).toBe(200);
    expect(r3.json().status).toBe("ok");
    expect(r3.json().binaries.ytDlp).toEqual({ available: true, version: "2026.04.01" });
    expect(probeInvocations).toBe(6);

    // 4. Clicking "Cek Ulang" calls ?refresh=1, bypassing cache and picking up new version immediately
    ytDlpMode = "ok-v2";
    const r4 = await app.inject({ method: "GET", url: "/api/health?refresh=1" });
    expect(r4.statusCode).toBe(200);
    expect(r4.json().status).toBe("ok");
    expect(r4.json().binaries.ytDlp).toEqual({ available: true, version: "2026.05.10" });
    expect(probeInvocations).toBe(9);

    // 5. Real ENOENT (binary uninstalled) immediately reports unavailable / degraded
    ytDlpMode = "enoent";
    ytDlpExistsOnPath = false;
    const r5 = await app.inject({ method: "GET", url: "/api/health?refresh=1" });
    expect(r5.statusCode).toBe(200);
    expect(r5.json().status).toBe("degraded");
    expect(r5.json().binaries.ytDlp).toEqual({ available: false, version: null });

    await app.close();
    await queue.shutdown();
  });
});

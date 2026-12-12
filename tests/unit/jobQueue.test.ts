import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FORMAT_OPTIONS,
  DEFAULT_PHOTO_FORMAT_OPTIONS,
  type InspectResponse,
} from "@allardn/shared";
import type {
  DownloadExecutionHandle,
  DownloadResult,
  MediaEngine,
  StartDownloadParams,
} from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";
import {
  resolveSafeDownloadPath,
  sanitizeDownloadFilename,
} from "../../apps/api/src/queue/pathSafety.js";

interface ControlledExecution {
  params: StartDownloadParams;
  resolve: (result: DownloadResult) => void;
  reject: (err: Error) => void;
  cancelSpy: ReturnType<typeof vi.fn>;
}

function createControlledEngine(options?: { durationSeconds?: number }) {
  const activeRuns: ControlledExecution[] = [];
  const durationSeconds = options?.durationSeconds ?? 120;

  const engine: MediaEngine = {
    async checkBinaries() {
      return {
        ytDlp: { available: true, version: "2025.03.31" },
        galleryDl: { available: true, version: "1.29.3" },
        ffmpeg: { available: true, version: "ffmpeg version 7.1" },
      };
    },
    async inspect(url: string): Promise<InspectResponse> {
      return {
        platform: "youtube",
        normalizedUrl: url,
        mediaKind: "video",
        photoCount: 1,
        title: "Sample Archiver Video",
        uploader: "AllArdn Channel",
        durationSeconds,
        thumbnail: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
        availableFormats: [...DEFAULT_FORMAT_OPTIONS],
        availablePhotoFormats: [...DEFAULT_PHOTO_FORMAT_OPTIONS],
      };
    },
    startDownload(params: StartDownloadParams): DownloadExecutionHandle {
      let resolveFn!: (result: DownloadResult) => void;
      let rejectFn!: (err: Error) => void;
      const promise = new Promise<DownloadResult>((res, rej) => {
        resolveFn = res;
        rejectFn = rej;
      });
      const cancelSpy = vi.fn(() => {
        rejectFn(new Error("cancelled"));
      });
      activeRuns.push({
        params,
        resolve: resolveFn,
        reject: rejectFn,
        cancelSpy,
      });
      return { promise, cancel: cancelSpy };
    },
  };

  return { engine, activeRuns };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition.");
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("JobQueueManager & pathSafety", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-test-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("enforces MAX_CONCURRENT_JOBS = 2 and drains queued jobs when slots free up", async () => {
    const { engine, activeRuns } = createControlledEngine();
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

    const j1 = await queue.createJob({ url: "https://youtu.be/video1", format: "mp4_720" });
    const j2 = await queue.createJob({ url: "https://youtu.be/video2", format: "mp4_720" });
    const j3 = await queue.createJob({ url: "https://youtu.be/video3", format: "mp3_192" });

    await waitForCondition(() => activeRuns.length === 2);
    expect(queue.getStats()).toEqual({ activeCount: 2, queuedCount: 1, maxConcurrent: 2 });
    expect(queue.getJob(j3.id)?.status).toBe("queued");

    // Complete job 1 and verify job 3 automatically starts
    const file1 = path.join(downloadsDir, `${j1.id}.mp4`);
    await fs.writeFile(file1, "video-bytes");
    activeRuns[0]!.resolve({ fileName: `${j1.id}.mp4`, filePath: file1, fileSizeBytes: 11 });

    await waitForCondition(() => activeRuns.length === 3);
    expect(queue.getJob(j1.id)?.status).toBe("completed");
    expect(queue.getJob(j3.id)?.status).toBe("downloading");
    expect(queue.getStats().queuedCount).toBe(0);

    // Finish remaining active jobs cleanly
    const file2 = path.join(downloadsDir, `${j2.id}.mp4`);
    const file3 = path.join(downloadsDir, `${j3.id}.mp3`);
    await fs.writeFile(file2, "v2");
    await fs.writeFile(file3, "a3");
    activeRuns[1]!.resolve({ fileName: `${j2.id}.mp4`, filePath: file2, fileSizeBytes: 2 });
    activeRuns[2]!.resolve({ fileName: `${j3.id}.mp3`, filePath: file3, fileSizeBytes: 2 });
    await waitForCondition(() => queue.getStats().activeCount === 0);
  });

  it("cancels an active job, calls child cancel, and deletes partial files", async () => {
    const { engine, activeRuns } = createControlledEngine();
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

    const job = await queue.createJob({ url: "https://youtu.be/cancelme", format: "mp4_1080" });
    await waitForCondition(() => activeRuns.length === 1);

    const partialFile = path.join(downloadsDir, `${job.id}.mp4.part`);
    await fs.writeFile(partialFile, "partial-data");

    const cancelled = await queue.cancelJob(job.id);
    expect(cancelled?.status).toBe("cancelled");
    expect(activeRuns[0]!.cancelSpy).toHaveBeenCalledTimes(1);

    const remaining = await fs.readdir(downloadsDir);
    expect(remaining).toHaveLength(0);
  });

  it("fails jobs exceeding MAX_DURATION_SECONDS before starting download", async () => {
    const { engine, activeRuns } = createControlledEngine({ durationSeconds: 7200 });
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

    const job = await queue.createJob({ url: "https://youtu.be/longvideo", format: "mp4_720" });
    await waitForCondition(() => queue.getJob(job.id)?.status === "failed");

    expect(activeRuns).toHaveLength(0);
    expect(queue.getJob(job.id)?.errorMessage).toContain("melebihi batas maksimal");
  });

  it("blocks path traversal in resolveSafeDownloadPath and getDownloadableFile", async () => {
    expect(resolveSafeDownloadPath(downloadsDir, "../secret.txt")).toBeNull();
    expect(resolveSafeDownloadPath(downloadsDir, "..\\secret.txt")).toBeNull();
    expect(resolveSafeDownloadPath(downloadsDir, "nested/video.mp4")).toBeNull();
    expect(resolveSafeDownloadPath(downloadsDir, "video.mp4\0.jpg")).toBeNull();
    expect(sanitizeDownloadFilename("../../evil name?.mp4")).toBe("evil_name_.mp4");

    const { engine } = createControlledEngine();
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

    // Inject tampered completed job directly into history.json and reload
    const tamperedId = "11111111-1111-4111-8111-111111111111";
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(
      path.join(dataDir, "history.json"),
      JSON.stringify([
        {
          id: tamperedId,
          url: "https://youtu.be/abc",
          platform: "youtube",
          format: "mp4_720",
          status: "completed",
          phase: null,
          percent: 100,
          speed: null,
          eta: "00:00",
          title: "Tampered",
          uploader: null,
          durationSeconds: 10,
          thumbnail: null,
          fileName: "../history.json",
          fileSizeBytes: 100,
          errorMessage: null,
          createdAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      ]),
      "utf8"
    );

    const reloadedQueue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 300,
    });
    await reloadedQueue.init();

    const fileLookup = await reloadedQueue.getDownloadableFile(tamperedId);
    expect(fileLookup.ok).toBe(false);
    if (!fileLookup.ok) {
      expect(fileLookup.status).toBe(400);
    }
  });

  it("removes expired files and history entries on TTL cleanup", async () => {
    let currentTime = new Date("2026-12-13T10:00:00.000Z");
    const { engine, activeRuns } = createControlledEngine();
    const queue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 300,
      now: () => currentTime,
    });
    await queue.init();

    const job = await queue.createJob({ url: "https://youtu.be/ttltest", format: "mp3_128" });
    await waitForCondition(() => activeRuns.length === 1);

    const filePath = path.join(downloadsDir, `${job.id}.mp3`);
    await fs.writeFile(filePath, "audio-bytes");
    activeRuns[0]!.resolve({ fileName: `${job.id}.mp3`, filePath, fileSizeBytes: 11 });
    await waitForCondition(() => queue.getJob(job.id)?.status === "completed");

    // Advance clock 30 minutes: still valid
    currentTime = new Date("2026-12-13T10:30:00.000Z");
    expect(await queue.cleanupExpiredJobs(currentTime)).toBe(0);
    expect(queue.getJob(job.id)).not.toBeNull();

    // Advance clock past 60 minutes TTL: expired and cleaned up
    currentTime = new Date("2026-12-13T11:01:00.000Z");
    expect(await queue.cleanupExpiredJobs(currentTime)).toBe(1);
    expect(queue.getJob(job.id)).toBeNull();
    await expect(fs.stat(filePath)).rejects.toThrow();
  });
});

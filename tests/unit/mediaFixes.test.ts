import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_FORMAT_OPTIONS,
  DEFAULT_PHOTO_FORMAT_OPTIONS,
  type InspectResponse,
} from "@allardn/shared";
import { buildApp } from "../../apps/api/src/app.js";
import { loadApiConfig } from "../../apps/api/src/config.js";
import { resolveCookiesForPlatform } from "../../apps/api/src/media/cookiesResolver.js";
import { PreviewTokenStore } from "../../apps/api/src/media/previewStore.js";
import { buildDownloadArgs, buildInspectArgs } from "../../apps/api/src/media/ytDlpArgs.js";
import {
  normalizeYtDlpTargetUrl,
  type MediaEngine,
} from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

describe("Per-platform cookies resolver & YouTube Shorts normalization", () => {
  it("resolves isolated per-platform cookies and NEVER leaks YouTube/legacy cookies to TikTok", () => {
    const existing = new Set([
      path.join("/app/cookies", "youtube.txt"),
      "/app/cookies.txt",
    ]);
    const fileExists = (p: string) => existing.has(p);

    expect(
      resolveCookiesForPlatform("youtube", {
        cookiesDir: "/app/cookies",
        legacyCookiesFilePath: "/app/cookies.txt",
        fileExists,
      })
    ).toBe(path.join("/app/cookies", "youtube.txt"));

    // TikTok must NEVER receive legacy /app/cookies.txt when cookies/tiktok.txt does not exist
    expect(
      resolveCookiesForPlatform("tiktok", {
        cookiesDir: "/app/cookies",
        legacyCookiesFilePath: "/app/cookies.txt",
        fileExists,
      })
    ).toBeUndefined();

    // TikTok receives cookies/tiktok.txt only when explicitly present
    existing.add(path.join("/app/cookies", "tiktok.txt"));
    expect(
      resolveCookiesForPlatform("tiktok", {
        cookiesDir: "/app/cookies",
        legacyCookiesFilePath: "/app/cookies.txt",
        fileExists,
      })
    ).toBe(path.join("/app/cookies", "tiktok.txt"));
  });

  it("normalizes YouTube Shorts URLs to standard /watch?v=VIDEO_ID format", () => {
    expect(normalizeYtDlpTargetUrl("https://youtube.com/shorts/fXcU_mNnGlw?feature=share")).toBe(
      "https://www.youtube.com/watch?v=fXcU_mNnGlw"
    );
    expect(normalizeYtDlpTargetUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ/")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    expect(normalizeYtDlpTargetUrl("https://m.youtube.com/shorts/abcDEF12345")).toBe(
      "https://www.youtube.com/watch?v=abcDEF12345"
    );
    // Non-shorts URLs remain unchanged
    expect(normalizeYtDlpTargetUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    expect(normalizeYtDlpTargetUrl("https://vt.tiktok.com/ZSGhEr8um/")).toBe(
      "https://vt.tiktok.com/ZSGhEr8um/"
    );
  });

  it("injects --impersonate chrome for TikTok args and prioritizes H.264 for downloads", () => {
    const tiktokInspect = buildInspectArgs("https://vt.tiktok.com/ZSGhEr8um/", {
      platform: "tiktok",
    });
    expect(tiktokInspect).toContain("--impersonate");
    expect(tiktokInspect[tiktokInspect.indexOf("--impersonate") + 1]).toBe("chrome");

    const ytInspect = buildInspectArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      platform: "youtube",
    });
    expect(ytInspect).not.toContain("--impersonate");

    const tiktokDl = buildDownloadArgs({
      url: "https://vt.tiktok.com/ZSGhEr8um/",
      format: "mp4_720",
      outputTemplate: "/tmp/out.%(ext)s",
      platform: "tiktok",
    });
    expect(tiktokDl).toContain("--impersonate");
    expect(tiktokDl).toContain("vcodec:h264,res:720,ext:mp4:m4a");
  });
});

describe("Token-based thumbnail proxy endpoint (/api/preview/image/:token/thumb)", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-fixes-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  function createStubEngine(): MediaEngine {
    return {
      async checkBinaries() {
        return {
          ytDlp: { available: true, version: "2026.03.17" },
          galleryDl: { available: true, version: "1.29.3" },
          ffmpeg: { available: true, version: "7.1.1" },
        };
      },
      async inspect(url: string): Promise<InspectResponse> {
        return {
          platform: "instagram",
          normalizedUrl: url,
          mediaKind: "video",
          photoCount: 1,
          title: "Thumb Test",
          uploader: "Tester",
          durationSeconds: 42,
          thumbnail: null,
          availableFormats: [...DEFAULT_FORMAT_OPTIONS],
          availablePhotoFormats: [...DEFAULT_PHOTO_FORMAT_OPTIONS],
        };
      },
      startDownload() {
        return {
          promise: Promise.reject(new Error("unused")),
          cancel: () => undefined,
        };
      },
    };
  }

  it("proxies token thumbnails cleanly and serves platform PNG fallback on CDN 403/error", async () => {
    const config = { ...loadApiConfig({}), downloadsDir, dataDir };
    const engine = createStubEngine();
    const previewStore = new PreviewTokenStore({ ttlMs: 60_000 });
    const queue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 300,
      previewStore,
    });
    await queue.init();

    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    const okThumb = previewStore.register({
      platform: "instagram",
      kind: "none",
      thumbnail: { url: "https://cdn.example.com/ok-thumb.jpg", headers: {} },
    });
    const blockedThumb = previewStore.register({
      platform: "tiktok",
      kind: "none",
      thumbnail: { url: "https://cdn.example.com/403-thumb.jpg", headers: {} },
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://cdn.example.com/ok-thumb.jpg") {
        return new Response(jpegBytes, {
          status: 200,
          headers: {
            "content-type": "image/jpeg",
            "content-length": String(jpegBytes.length),
          },
        });
      }
      return new Response("Forbidden", { status: 403 });
    };

    const app = await buildApp({
      config,
      engine,
      queue,
      previewStore,
      previewFetch: mockFetch,
      previewDnsLookup: async () => ["93.184.216.34"],
    });

    const okRes = await app.inject({
      method: "GET",
      url: okThumb.thumbnailUrl!,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers["content-type"]).toBe("image/jpeg");
    expect(okRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(okRes.rawPayload.equals(jpegBytes)).toBe(true);

    const fallbackRes = await app.inject({
      method: "GET",
      url: blockedThumb.thumbnailUrl!,
    });
    expect(fallbackRes.statusCode).toBe(200);
    expect(fallbackRes.headers["content-type"]).toBe("image/png");
    expect(fallbackRes.headers["x-allardn-thumb-fallback"]).toBe("1");
    expect(fallbackRes.rawPayload.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))).toBe(true);

    await app.close();
    await queue.shutdown();
  });
});

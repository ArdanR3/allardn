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
import { OnDemandPreviewMuxer } from "../../apps/api/src/media/previewMuxer.js";
import { PreviewTokenStore } from "../../apps/api/src/media/previewStore.js";
import { buildDownloadArgs, buildInspectArgs } from "../../apps/api/src/media/ytDlpArgs.js";
import {
  normalizeYtDlpTargetUrl,
  selectBestProgressivePreview,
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

describe("Codec selection for TikTok H.264, X progressive MP4, and Instagram DASH mux trigger", () => {
  it("rejects TikTok HEVC/bytevc1, selects H.264 avc1, and forwards format.cookies", () => {
    const picked = selectBestProgressivePreview(
      {
        formats: [
          {
            url: "https://v16.tiktokcdn.com/hevc-1080.mp4",
            ext: "mp4",
            protocol: "https",
            height: 1080,
            vcodec: "bytevc1",
            acodec: "mp4a.40.2",
            cookies: "tt_chain_token=hevc_bad",
          },
          {
            url: "https://v16.tiktokcdn.com/h264-720.mp4",
            ext: "mp4",
            protocol: "https",
            height: 720,
            vcodec: "avc1.64001f",
            acodec: "mp4a.40.2",
            cookies: "tt_chain_token=valid_h264_cookie",
          },
        ],
      },
      "tiktok"
    );

    expect(picked?.kind).toBe("video");
    expect(picked?.stream.url).toBe("https://v16.tiktokcdn.com/h264-720.mp4");
    expect(picked?.stream.headers.Cookie).toBe("tt_chain_token=valid_h264_cookie");
  });

  it("allows X (Twitter) progressive MP4 even when acodec is null or unknown", () => {
    const picked = selectBestProgressivePreview(
      {
        formats: [
          {
            url: "https://video.twimg.com/ext_tw_video/12345/pu/vid/720x1280/clip.mp4",
            ext: "mp4",
            protocol: "https",
            height: 720,
            vcodec: "avc1.64001f",
            acodec: null,
          },
          {
            url: "https://video.twimg.com/ext_tw_video/12345/pu/pl/master.m3u8",
            ext: "mp4",
            protocol: "m3u8_native",
            height: 720,
            vcodec: "avc1.64001f",
            acodec: "unknown",
          },
        ],
      },
      "x"
    );

    expect(picked?.kind).toBe("video");
    expect(picked?.stream.url).toBe(
      "https://video.twimg.com/ext_tw_video/12345/pu/vid/720x1280/clip.mp4"
    );
    expect(picked?.stream.canSeek).toBe(true);
  });

  it("returns null for Instagram DASH separated video+audio (never falling back to audio-only) so muxer handles it", () => {
    const picked = selectBestProgressivePreview(
      {
        formats: [
          {
            url: "https://scontent.cdninstagram.com/dash-video-only.mp4",
            ext: "mp4",
            protocol: "https",
            height: 720,
            vcodec: "avc1.64001f",
            acodec: "none",
          },
          {
            url: "https://scontent.cdninstagram.com/dash-audio-only.m4a",
            ext: "m4a",
            protocol: "https",
            vcodec: "none",
            acodec: "mp4a.40.2",
          },
        ],
      },
      "instagram"
    );

    expect(picked).toBeNull();
  });
});

describe("Thumbnail proxy endpoint (/thumb) and On-Demand Preview Muxer (single-flight + Range 206)", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;
  let previewTempDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-fixes-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
    previewTempDir = path.join(tmpRoot, "preview-mux");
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
          title: "Mux Test",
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

  it("proxies thumbnails cleanly and serves platform PNG fallback on CDN 403/error", async () => {
    const config = { ...loadApiConfig({}), downloadsDir, dataDir, previewTempDir };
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

    // 1. Valid CDN thumbnail proxied with image/jpeg
    const okRes = await app.inject({
      method: "GET",
      url: okThumb.thumbnailUrl!,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers["content-type"]).toBe("image/jpeg");
    expect(okRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(okRes.rawPayload.equals(jpegBytes)).toBe(true);

    // 2. CDN 403 -> returns crisp valid PNG platform fallback (never dark broken box)
    const fallbackRes = await app.inject({
      method: "GET",
      url: blockedThumb.thumbnailUrl!,
    });
    expect(fallbackRes.statusCode).toBe(200);
    expect(fallbackRes.headers["content-type"]).toBe("image/png");
    expect(fallbackRes.headers["x-allardn-thumb-fallback"]).toBe("1");
    // Valid PNG magic header bytes
    expect(fallbackRes.rawPayload.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))).toBe(true);

    await app.close();
    await queue.shutdown();
  });

  it("runs single-flight OnDemandPreviewMuxer once for concurrent requests, streams Range 206, and auto-cleans after TTL", async () => {
    let clock = 10_000_000;
    let muxExecutions = 0;
    const fakeMp4Payload = Buffer.from("FTYPMP4-DASH-MUXED-FASTSTART-PAYLOAD-0123456789");

    const muxer = new OnDemandPreviewMuxer({
      previewTempDir,
      ttlMs: 15 * 60 * 1000,
      now: () => clock,
      executor: async ({ outputFilePath }) => {
        muxExecutions += 1;
        await new Promise((r) => setTimeout(r, 40));
        await fs.writeFile(outputFilePath, fakeMp4Payload);
      },
    });

    const previewStore = new PreviewTokenStore({
      ttlMs: 15 * 60 * 1000,
      now: () => clock,
      onEvict: (tok) => {
        void muxer.cleanupFile(tok);
      },
    });

    const config = { ...loadApiConfig({}), downloadsDir, dataDir, previewTempDir };
    const engine = createStubEngine();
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

    const preview = previewStore.register({
      platform: "instagram",
      kind: "video",
      muxSource: {
        url: "https://www.instagram.com/reel/DgF089Xpxj7/",
        platform: "instagram",
        durationSeconds: 42,
      },
    });

    const app = await buildApp({
      config,
      engine,
      queue,
      previewStore,
      previewMuxer: muxer,
    });

    // Fire 2 concurrent Range requests -> muxer must spawn ONLY ONCE (single-flight Promise lock)
    const [r1, r2] = await Promise.all([
      app.inject({
        method: "GET",
        url: preview.videoStreamUrl!,
        headers: { range: "bytes=0-11" },
      }),
      app.inject({
        method: "GET",
        url: preview.videoStreamUrl!,
        headers: { range: "bytes=12-23" },
      }),
    ]);

    expect(muxExecutions).toBe(1);
    expect(r1.statusCode).toBe(206);
    expect(r1.headers["content-type"]).toBe("video/mp4");
    expect(r1.headers["accept-ranges"]).toBe("bytes");
    expect(r1.headers["content-range"]).toBe(`bytes 0-11/${fakeMp4Payload.length}`);
    expect(r1.body).toBe(fakeMp4Payload.subarray(0, 12).toString());

    expect(r2.statusCode).toBe(206);
    expect(r2.headers["content-range"]).toBe(`bytes 12-23/${fakeMp4Payload.length}`);
    expect(r2.body).toBe(fakeMp4Payload.subarray(12, 24).toString());

    // Invalid out-of-range request -> 416 Range Not Satisfiable
    const badRange = await app.inject({
      method: "GET",
      url: preview.videoStreamUrl!,
      headers: { range: "bytes=9999-10050" },
    });
    expect(badRange.statusCode).toBe(416);

    // Advance past 15-min TTL -> token pruned & /tmp/allardn-preview/<token>.mp4 deleted
    const expectedFile = muxer.getOutputPath(preview.token);
    expect((await fs.stat(expectedFile)).isFile()).toBe(true);

    clock += 16 * 60 * 1000;
    previewStore.pruneExpired(clock);
    await new Promise((r) => setTimeout(r, 30));
    await expect(fs.stat(expectedFile)).rejects.toThrow();

    await app.close();
    await queue.shutdown();
  });
});

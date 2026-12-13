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
import {
  PreviewTokenStore,
  isPrivateOrReservedIp,
  isSafeUpstreamPreviewUrl,
} from "../../apps/api/src/media/previewStore.js";
import {
  selectBestProgressivePreview,
  type MediaEngine,
} from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

describe("PreviewTokenStore & anti-SSRF validators", () => {
  it("rejects private, loopback, metadata, CGNAT, and malformed upstream URLs", () => {
    expect(isSafeUpstreamPreviewUrl("https://cdn.example.com/video.mp4")).toBe(true);
    expect(isSafeUpstreamPreviewUrl("http://127.0.0.1/video.mp4")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://10.0.0.5/internal.jpg")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://100.64.42.10:4000/api/health")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://localhost:8080/a.mp4")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("https://metadata.google.internal/computeMetadata/v1/")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("https://user:pass@cdn.example.com/a.mp4")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("file:///etc/passwd")).toBe(false);

    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.42.10")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
  });

  it("enforces TTL expiration, token validation, image bounds, and maxEntries eviction", () => {
    let clock = 1_000_000;
    const store = new PreviewTokenStore({
      ttlMs: 15_000,
      maxEntries: 2,
      now: () => clock,
    });

    const first = store.register({
      kind: "images",
      images: [
        { url: "https://cdn.example.com/slide-0.jpg", headers: { Referer: "https://instagram.com/" } },
        { url: "http://127.0.0.1/ssrf.jpg", headers: {} },
        { url: "https://cdn.example.com/slide-1.jpg", headers: {} },
      ],
    });

    expect(first.kind).toBe("images");
    // Private IP slide must be dropped before storage
    expect(first.imageUrls).toEqual([
      `/api/preview/image/${first.token}/0`,
      `/api/preview/image/${first.token}/1`,
    ]);
    expect(store.getImageTarget(first.token, 0)?.url).toBe("https://cdn.example.com/slide-0.jpg");
    expect(store.getImageTarget(first.token, 1)?.url).toBe("https://cdn.example.com/slide-1.jpg");
    expect(store.getImageTarget(first.token, 2)).toBeNull();
    expect(store.getImageTarget(first.token, -1)).toBeNull();
    expect(store.get("not-a-valid-token")).toBeNull();

    // Evicts oldest when exceeding maxEntries=2
    const second = store.register({
      kind: "video",
      videoStream: {
        url: "https://cdn.example.com/v2.mp4",
        headers: {},
        mimeType: "video/mp4",
        canSeek: true,
      },
    });
    const third = store.register({
      kind: "video",
      videoStream: {
        url: "https://cdn.example.com/v3.mp4",
        headers: {},
        mimeType: "video/mp4",
        canSeek: true,
      },
    });
    expect(store.get(first.token)).toBeNull();
    expect(store.get(second.token)).not.toBeNull();
    expect(store.get(third.token)).not.toBeNull();

    // Advances past TTL -> expires
    clock += 20_000;
    expect(store.get(second.token)).toBeNull();
    expect(store.size()).toBe(0);
  });

  it("selects best progressive MP4 (360p-720p) over HLS/DASH or video-only streams", () => {
    const picked = selectBestProgressivePreview({
      http_headers: { "User-Agent": "AllArdnTest/1.0" },
      formats: [
        {
          url: "https://cdn.example.com/1080-video-only.mp4",
          ext: "mp4",
          protocol: "https",
          height: 1080,
          vcodec: "avc1",
          acodec: "none",
        },
        {
          url: "https://cdn.example.com/hls-720.m3u8",
          ext: "mp4",
          protocol: "m3u8_native",
          height: 720,
          vcodec: "avc1",
          acodec: "mp4a",
        },
        {
          url: "https://cdn.example.com/prog-360.mp4",
          ext: "mp4",
          protocol: "https",
          height: 360,
          vcodec: "avc1",
          acodec: "mp4a",
        },
        {
          url: "https://cdn.example.com/prog-720.mp4",
          ext: "mp4",
          protocol: "https",
          height: 720,
          vcodec: "avc1",
          acodec: "mp4a",
        },
      ],
    });

    expect(picked?.kind).toBe("video");
    expect(picked?.stream.url).toBe("https://cdn.example.com/prog-720.mp4");
    expect(picked?.stream.canSeek).toBe(true);
    expect(picked?.stream.headers["User-Agent"]).toBe("AllArdnTest/1.0");

    const dashOnly = selectBestProgressivePreview({
      formats: [
        {
          url: "https://cdn.example.com/seg.m3u8",
          ext: "mp4",
          protocol: "m3u8_native",
          height: 720,
          vcodec: "avc1",
          acodec: "mp4a",
        },
      ],
    });
    expect(dashOnly).toBeNull();
  });
});

describe("Fastify preview proxy routes (/api/preview/stream & /api/preview/image)", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-preview-"));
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
          platform: "youtube",
          normalizedUrl: url,
          mediaKind: "video",
          photoCount: 1,
          title: "Preview Proxy Test",
          uploader: "Tester",
          durationSeconds: 30,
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

  it("proxies Range requests with 206 Partial Content, serves full images, and blocks SSRF redirects", async () => {
    const config = { ...loadApiConfig({}), downloadsDir, dataDir };
    const engine = createStubEngine();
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

    const previewStore = new PreviewTokenStore({ ttlMs: 60_000 });
    const fullVideoBytes = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const videoPreview = previewStore.register({
      kind: "video",
      videoStream: {
        url: "https://media.example.com/sample.mp4",
        headers: { Referer: "https://youtube.com/" },
        mimeType: "video/mp4",
        canSeek: true,
      },
    });

    const imagePreview = previewStore.register({
      kind: "images",
      images: [
        { url: "https://img.example.com/slide0.png", headers: {} },
        { url: "https://img.example.com/evil.svg", headers: {} },
        { url: "https://img.example.com/redirect-ssrf.png", headers: {} },
      ],
    });

    let lastForwardedRange: string | null = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const hdrs = new Headers(init?.headers);
      if (url === "https://media.example.com/sample.mp4") {
        lastForwardedRange = hdrs.get("range");
        if (lastForwardedRange === "bytes=0-9") {
          const slice = fullVideoBytes.subarray(0, 10);
          return new Response(slice, {
            status: 206,
            headers: {
              "content-type": "video/mp4",
              "content-length": String(slice.length),
              "content-range": `bytes 0-9/${fullVideoBytes.length}`,
              "accept-ranges": "bytes",
            },
          });
        }
        return new Response(fullVideoBytes, {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(fullVideoBytes.length),
            "accept-ranges": "bytes",
          },
        });
      }

      if (url === "https://img.example.com/slide0.png") {
        return new Response(pngBytes, {
          status: 200,
          headers: {
            "content-type": "image/png",
            "content-length": String(pngBytes.length),
          },
        });
      }

      if (url === "https://img.example.com/evil.svg") {
        return new Response("<svg><script>alert(1)</script></svg>", {
          status: 200,
          headers: { "content-type": "image/svg+xml" },
        });
      }

      if (url === "https://img.example.com/redirect-ssrf.png") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }

      return new Response("Not Found", { status: 404 });
    };

    const mockDns = async () => ["93.184.216.34"];

    const app = await buildApp({
      config,
      engine,
      queue,
      previewStore,
      previewFetch: mockFetch,
      previewDnsLookup: mockDns,
    });

    // 1. Range request -> 206 Partial Content with Tailscale CORS
    const rangeRes = await app.inject({
      method: "GET",
      url: videoPreview.videoStreamUrl!,
      headers: {
        range: "bytes=0-9",
        origin: "http://100.88.12.34:3000",
      },
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(lastForwardedRange).toBe("bytes=0-9");
    expect(rangeRes.headers["content-range"]).toBe(`bytes 0-9/${fullVideoBytes.length}`);
    expect(rangeRes.headers["accept-ranges"]).toBe("bytes");
    expect(rangeRes.headers["content-type"]).toBe("video/mp4");
    expect(rangeRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(rangeRes.headers["access-control-allow-origin"]).toBe("http://100.88.12.34:3000");
    expect(rangeRes.body).toBe("0123456789");

    // 2. Full video request without Range -> 200 OK
    const fullRes = await app.inject({
      method: "GET",
      url: videoPreview.videoStreamUrl!,
    });
    expect(fullRes.statusCode).toBe(200);
    expect(fullRes.body).toBe(fullVideoBytes.toString());

    // 3. Invalid & unknown tokens rejected
    const badTokRes = await app.inject({
      method: "GET",
      url: "/api/preview/stream/not-hex-token",
    });
    expect(badTokRes.statusCode).toBe(400);

    const missingTokRes = await app.inject({
      method: "GET",
      url: "/api/preview/stream/0123456789abcdef0123456789abcdef",
    });
    expect(missingTokRes.statusCode).toBe(404);

    // 4. Image proxy succeeds for valid PNG slide
    const imgRes = await app.inject({
      method: "GET",
      url: imagePreview.imageUrls![0]!,
    });
    expect(imgRes.statusCode).toBe(200);
    expect(imgRes.headers["content-type"]).toBe("image/png");
    expect(imgRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(imgRes.rawPayload.equals(pngBytes)).toBe(true);

    // 5. Rejects SVG (415) & blocks SSRF redirect to metadata IP (502) & out-of-range index (404)
    const svgRes = await app.inject({
      method: "GET",
      url: imagePreview.imageUrls![1]!,
    });
    expect(svgRes.statusCode).toBe(415);

    const ssrfRes = await app.inject({
      method: "GET",
      url: imagePreview.imageUrls![2]!,
    });
    expect(ssrfRes.statusCode).toBe(502);

    const oobRes = await app.inject({
      method: "GET",
      url: `/api/preview/image/${imagePreview.token}/99`,
    });
    expect(oobRes.statusCode).toBe(404);

    await app.close();
    await queue.shutdown();
  });
});

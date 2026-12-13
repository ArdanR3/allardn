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
import type { MediaEngine } from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

describe("PreviewTokenStore & anti-SSRF validators", () => {
  it("rejects private, loopback, metadata, CGNAT, and malformed upstream URLs", () => {
    expect(isSafeUpstreamPreviewUrl("https://cdn.example.com/thumb.jpg")).toBe(true);
    expect(isSafeUpstreamPreviewUrl("http://127.0.0.1/thumb.jpg")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://10.0.0.5/internal.jpg")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://100.64.42.10:4000/api/health")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("http://localhost:8080/a.jpg")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("https://metadata.google.internal/computeMetadata/v1/")).toBe(false);
    expect(isSafeUpstreamPreviewUrl("https://user:pass@cdn.example.com/a.jpg")).toBe(false);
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
      kind: "none",
      thumbnail: { url: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg", headers: {} },
    });
    const third = store.register({
      kind: "none",
      thumbnail: { url: "https://i.ytimg.com/vi/def12345678/hqdefault.jpg", headers: {} },
    });
    expect(store.get(first.token)).toBeNull();
    expect(store.get(second.token)).not.toBeNull();
    expect(store.get(third.token)).not.toBeNull();

    // Advances past TTL -> expires
    clock += 20_000;
    expect(store.get(second.token)).toBeNull();
    expect(store.size()).toBe(0);
  });
});

describe("Fastify thumbnail & carousel image proxy routes (/api/thumbnail & /api/preview/image)", () => {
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
          thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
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

  it("proxies /api/thumbnail and carousel images cleanly, blocks SSRF/SVG, and disables removed video stream route", async () => {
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
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    const imagePreview = previewStore.register({
      kind: "images",
      images: [
        { url: "https://img.example.com/slide0.png", headers: {} },
        { url: "https://img.example.com/evil.svg", headers: {} },
        { url: "https://img.example.com/redirect-ssrf.png", headers: {} },
      ],
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg") {
        return new Response(jpgBytes, {
          status: 200,
          headers: {
            "content-type": "image/jpeg",
            "content-length": String(jpgBytes.length),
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

    // 1. Direct /api/thumbnail proxy serves valid JPEG with Tailscale CORS
    const thumbRes = await app.inject({
      method: "GET",
      url: `/api/thumbnail?url=${encodeURIComponent("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")}&platform=youtube`,
      headers: { origin: "http://100.88.12.34:3000" },
    });
    expect(thumbRes.statusCode).toBe(200);
    expect(thumbRes.headers["content-type"]).toBe("image/jpeg");
    expect(thumbRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(thumbRes.headers["access-control-allow-origin"]).toBe("http://100.88.12.34:3000");
    expect(thumbRes.rawPayload.equals(jpgBytes)).toBe(true);

    // 2. Direct /api/thumbnail blocks private IP / SSRF / SVG / missing url
    const badThumbMissing = await app.inject({ method: "GET", url: "/api/thumbnail" });
    expect(badThumbMissing.statusCode).toBe(400);

    const badThumbSsrf = await app.inject({
      method: "GET",
      url: `/api/thumbnail?url=${encodeURIComponent("http://169.254.169.254/latest/meta-data/")}`,
    });
    expect(badThumbSsrf.statusCode).toBe(400);

    const badThumbSvg = await app.inject({
      method: "GET",
      url: `/api/thumbnail?url=${encodeURIComponent("https://img.example.com/evil.svg")}`,
    });
    expect(badThumbSvg.statusCode).toBe(415);

    const badThumbRedirect = await app.inject({
      method: "GET",
      url: `/api/thumbnail?url=${encodeURIComponent("https://img.example.com/redirect-ssrf.png")}`,
    });
    expect(badThumbRedirect.statusCode).toBe(400);

    // 3. Removed video preview stream endpoint returns 404
    const removedStream = await app.inject({
      method: "GET",
      url: "/api/preview/stream/0123456789abcdef0123456789abcdef",
    });
    expect(removedStream.statusCode).toBe(404);

    // 4. Image carousel proxy succeeds for valid PNG slide
    const imgRes = await app.inject({
      method: "GET",
      url: imagePreview.imageUrls![0]!,
    });
    expect(imgRes.statusCode).toBe(200);
    expect(imgRes.headers["content-type"]).toBe("image/png");
    expect(imgRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(imgRes.rawPayload.equals(pngBytes)).toBe(true);

    // 5. Rejects SVG (415) & blocks SSRF redirect (502) & out-of-range index (404)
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

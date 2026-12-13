import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";
import { loadApiConfig } from "../../apps/api/src/config.js";
import { buildPreviewMuxArgs } from "../../apps/api/src/media/previewMuxer.js";
import { PreviewTokenStore } from "../../apps/api/src/media/previewStore.js";
import {
  createProxyFetch,
  isYouTubeDomainUrl,
  redactProxyCredentials,
  validateYoutubeProxyUrl,
} from "../../apps/api/src/media/proxySecurity.js";
import {
  buildDownloadArgs,
  buildInspectArgs,
  buildYtDlpThumbnailArgs,
} from "../../apps/api/src/media/ytDlpArgs.js";
import {
  extractYtDlpErrorMessage,
  YtDlpMediaEngine,
  type MediaEngine,
} from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

function extractFlagValues(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && typeof args[i + 1] === "string") {
      values.push(args[i + 1]!);
    }
  }
  return values;
}

function createFakeChildProcess(): {
  child: ChildProcess;
  stdout: PassThrough;
  stderr: PassThrough;
  finish: (code: number) => void;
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
  };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition.");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("YOUTUBE_PROXY_URL validation & credential redaction", () => {
  it("accepts http, https, socks5, and socks5h proxy URLs and rejects unsupported or broken URLs", () => {
    expect(validateYoutubeProxyUrl(undefined)).toBeUndefined();
    expect(validateYoutubeProxyUrl("   ")).toBeUndefined();
    expect(validateYoutubeProxyUrl("http://proxy.internal:8080/")).toBe(
      "http://proxy.internal:8080"
    );
    expect(validateYoutubeProxyUrl("https://user:pass123@proxy.internal:8443")).toBe(
      "https://user:pass123@proxy.internal:8443"
    );
    expect(validateYoutubeProxyUrl("socks5://127.0.0.1:1080")).toBe("socks5://127.0.0.1:1080");
    expect(validateYoutubeProxyUrl("socks5h://alice:s3cr3t@tailnet-exit:1080/")).toBe(
      "socks5h://alice:s3cr3t@tailnet-exit:1080"
    );

    // Unsupported schemes and malformed values must throw
    expect(() => validateYoutubeProxyUrl("ftp://proxy.internal:21")).toThrow(/tidak didukung/i);
    expect(() => validateYoutubeProxyUrl("socks4://proxy.internal:1080")).toThrow(/tidak didukung/i);
    expect(() => validateYoutubeProxyUrl("file:///etc/passwd")).toThrow(/tidak didukung/i);
    expect(() => validateYoutubeProxyUrl("not-a-valid-proxy-url")).toThrow(/tidak valid/i);
    expect(() => validateYoutubeProxyUrl("http://user:pass@proxy.internal:8080/extra?a=1")).toThrow(
      /tidak valid/i
    );
    expect(() => validateYoutubeProxyUrl("http://proxy.internal:8080 --exec evil")).toThrow(
      /tidak valid/i
    );

    // loadApiConfig integrates strict validation
    expect(loadApiConfig({}).youtubeProxyUrl).toBeUndefined();
    expect(
      loadApiConfig({ YOUTUBE_PROXY_URL: "socks5h://100.64.0.1:1080" }).youtubeProxyUrl
    ).toBe("socks5h://100.64.0.1:1080");
    expect(() => loadApiConfig({ YOUTUBE_PROXY_URL: "ftp://bad:21" })).toThrow();
  });

  it("redacts user:pass credentials in logs and yt-dlp/FFmpeg error strings", () => {
    const proxy = "http://myuser:SuperSecretPass99@res-proxy.example.com:8080";
    const rawError = `ERROR: Unable to download webpage via --proxy ${proxy} (ffmpeg -http_proxy ${proxy}) using myuser:SuperSecretPass99`;
    const redacted = redactProxyCredentials(rawError, proxy);

    expect(redacted).not.toContain("myuser");
    expect(redacted).not.toContain("SuperSecretPass99");
    expect(redacted).toContain("http://***:***@res-proxy.example.com:8080");

    // Generic redaction even when knownProxyUrl is not passed
    const socksError =
      "ERROR: Failed connecting to socks5h://secretUser:topSecretPw@100.64.10.2:1080 timeout";
    const extracted = extractYtDlpErrorMessage(socksError, "exit code 1");
    expect(extracted).not.toContain("secretUser");
    expect(extracted).not.toContain("topSecretPw");
    expect(extracted).toContain("socks5h://***:***@100.64.10.2:1080");
  });

  it("identifies YouTube/GoogleVideo hosts accurately for preview proxy routing", () => {
    expect(isYouTubeDomainUrl("https://rr1---sn-abc.googlevideo.com/videoplayback")).toBe(true);
    expect(isYouTubeDomainUrl("https://i.ytimg.com/vi/abc/hqdefault.jpg")).toBe(true);
    expect(isYouTubeDomainUrl("https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(isYouTubeDomainUrl("https://v16.tiktokcdn.com/video.mp4")).toBe(false);
    expect(isYouTubeDomainUrl("https://video.twimg.com/ext_tw_video/123.mp4")).toBe(false);
    expect(isYouTubeDomainUrl("https://scontent.cdninstagram.com/v/reel.mp4")).toBe(false);
  });
});

describe("YouTube-only --proxy routing across ytDlpArgs, previewMuxer, and previewProxy", () => {
  const httpProxy = "http://proxyuser:proxypass@res.example.com:8080";
  const socksProxy = "socks5h://proxyuser:proxypass@res.example.com:1080";

  it("injects --proxy ONLY for youtube and never for tiktok, x, instagram, or facebook", () => {
    const ytInspect = buildInspectArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      platform: "youtube",
      proxyUrl: socksProxy,
    });
    expect(extractFlagValues(ytInspect, "--proxy")).toEqual([socksProxy]);

    const ytDownload = buildDownloadArgs({
      url: "https://youtube.com/shorts/fXcU_mNnGlw",
      format: "mp4_720",
      outputTemplate: "/tmp/out.%(ext)s",
      platform: "youtube",
      proxyUrl: httpProxy,
    });
    expect(extractFlagValues(ytDownload, "--proxy")).toEqual([httpProxy]);

    const ytThumb = buildYtDlpThumbnailArgs({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      outputTemplate: "/tmp/cover.%(ext)s",
      platform: "youtube",
      proxyUrl: socksProxy,
    });
    expect(extractFlagValues(ytThumb, "--proxy")).toEqual([socksProxy]);

    // Non-YouTube platforms MUST NOT receive --proxy
    const nonYouTubeCases: Array<{ platform: "tiktok" | "x" | "instagram" | "facebook"; url: string }> = [
      { platform: "tiktok", url: "https://www.tiktok.com/@creator/video/123456" },
      { platform: "x", url: "https://x.com/user/status/1234567890" },
      { platform: "instagram", url: "https://www.instagram.com/reel/CxYz123/" },
      { platform: "facebook", url: "https://fb.watch/abc123/" },
    ];

    for (const tc of nonYouTubeCases) {
      const inspectArgs = buildInspectArgs(tc.url, {
        platform: tc.platform,
        proxyUrl: httpProxy,
      });
      const dlArgs = buildDownloadArgs({
        url: tc.url,
        format: "mp4_720",
        outputTemplate: "/tmp/out.%(ext)s",
        platform: tc.platform,
        proxyUrl: httpProxy,
      });
      expect(inspectArgs).not.toContain("--proxy");
      expect(dlArgs).not.toContain("--proxy");
    }
  });

  it("configures previewMuxer with --proxy and FFmpeg -http_proxy for HTTP/HTTPS proxy on YouTube only", () => {
    const ytHttpMux = buildPreviewMuxArgs({
      url: "https://youtube.com/shorts/fXcU_mNnGlw",
      platform: "youtube",
      outputFilePath: "/tmp/p.mp4",
      youtubeProxyUrl: httpProxy,
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(extractFlagValues(ytHttpMux, "--proxy")).toEqual([httpProxy]);
    expect(extractFlagValues(ytHttpMux, "--downloader-args")).toEqual([
      `ffmpeg_i:-http_proxy ${httpProxy}`,
    ]);

    // SOCKS5 proxy uses yt-dlp --proxy without FFmpeg -http_proxy (HTTP/HTTPS only)
    const ytSocksMux = buildPreviewMuxArgs({
      url: "https://www.youtube.com/watch?v=fXcU_mNnGlw",
      platform: "youtube",
      outputFilePath: "/tmp/p.mp4",
      youtubeProxyUrl: socksProxy,
    });
    expect(extractFlagValues(ytSocksMux, "--proxy")).toEqual([socksProxy]);
    expect(ytSocksMux).not.toContain("--downloader-args");

    // Instagram mux never gets --proxy or -http_proxy
    const igMux = buildPreviewMuxArgs({
      url: "https://www.instagram.com/reel/abc/",
      platform: "instagram",
      outputFilePath: "/tmp/p.mp4",
      youtubeProxyUrl: httpProxy,
    });
    expect(igMux).not.toContain("--proxy");
    expect(igMux).not.toContain("--downloader-args");
  });

  it("routes YouTube/GoogleVideo preview proxy fetches through youtubeProxyFetchFn while keeping other CDNs direct", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-preview-yt-proxy-"));
    try {
      const directCalls: string[] = [];
      const proxyCalls: string[] = [];

      const stubEngine: MediaEngine = {
        checkBinaries: async () => ({
          ytDlp: { available: true, version: "2026.04.01" },
          galleryDl: { available: true, version: "1.29.0" },
          ffmpeg: { available: true, version: "ffmpeg 7.1" },
        }),
        inspect: async () => {
          throw new Error("unused");
        },
        startDownload: () => {
          throw new Error("unused");
        },
      };

      const config = loadApiConfig({
        DOWNLOADS_DIR: path.join(tmpDir, "dl"),
        DATA_DIR: path.join(tmpDir, "data"),
        YOUTUBE_PROXY_URL: httpProxy,
      });
      const previewStore = new PreviewTokenStore();
      const queue = new JobQueueManager({
        engine: stubEngine,
        downloadsDir: config.downloadsDir,
        dataDir: config.dataDir,
        maxConcurrentJobs: 2,
        maxDurationSeconds: 3600,
        fileTtlMinutes: 60,
        jobTimeoutSeconds: 120,
        youtubeProxyUrl: config.youtubeProxyUrl,
        previewStore,
      });
      await queue.init();

      const ytPreview = previewStore.register({
        platform: "youtube",
        kind: "video",
        videoStream: {
          url: "https://rr1---sn.googlevideo.com/videoplayback?id=1",
          mimeType: "video/mp4",
          headers: {},
        },
        thumbnail: {
          url: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
          headers: {},
        },
      });
      const tiktokPreview = previewStore.register({
        platform: "tiktok",
        kind: "video",
        videoStream: {
          url: "https://v16.tiktokcdn.com/clip.mp4",
          mimeType: "video/mp4",
          headers: {},
        },
      });

      const directFetch: typeof fetch = async (input) => {
        const u = typeof input === "string" ? input : input.toString();
        directCalls.push(u);
        return new Response(Buffer.from("DIRECT-MP4"), {
          status: 200,
          headers: { "content-type": "video/mp4", "content-length": "10" },
        });
      };

      const ytProxyFetch: typeof fetch = async (input) => {
        const u = typeof input === "string" ? input : input.toString();
        proxyCalls.push(u);
        if (u.includes("ytimg.com")) {
          const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
          return new Response(jpg, {
            status: 200,
            headers: { "content-type": "image/jpeg", "content-length": String(jpg.length) },
          });
        }
        return new Response(Buffer.from("PROXIED-YT"), {
          status: 200,
          headers: { "content-type": "video/mp4", "content-length": "10" },
        });
      };

      const app = await buildApp({
        config,
        engine: stubEngine,
        queue,
        previewStore,
        previewFetch: directFetch,
        previewYoutubeProxyFetch: ytProxyFetch,
        previewDnsLookup: async () => ["93.184.216.34"],
      });

      const ytStreamRes = await app.inject({ method: "GET", url: ytPreview.videoStreamUrl! });
      expect(ytStreamRes.statusCode).toBe(200);
      expect(ytStreamRes.body).toBe("PROXIED-YT");

      const ytThumbRes = await app.inject({ method: "GET", url: ytPreview.thumbnailUrl! });
      expect(ytThumbRes.statusCode).toBe(200);
      expect(ytThumbRes.headers["content-type"]).toBe("image/jpeg");

      const tiktokStreamRes = await app.inject({ method: "GET", url: tiktokPreview.videoStreamUrl! });
      expect(tiktokStreamRes.statusCode).toBe(200);
      expect(tiktokStreamRes.body).toBe("DIRECT-MP4");

      expect(proxyCalls).toEqual([
        "https://rr1---sn.googlevideo.com/videoplayback?id=1",
        "https://i.ytimg.com/vi/abc/hqdefault.jpg",
      ]);
      expect(directCalls).toEqual(["https://v16.tiktokcdn.com/clip.mp4"]);

      // Also verify /api/health reports youtubeProxyConfigured: true without leaking proxy URL or secrets
      const healthRes = await app.inject({ method: "GET", url: "/api/health" });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json().youtubeProxyConfigured).toBe(true);
      expect(healthRes.body).not.toContain("proxyuser");
      expect(healthRes.body).not.toContain("proxypass");
      expect(healthRes.body).not.toContain("res.example.com");

      await app.close();
      await queue.shutdown();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("executes real HTTP proxy forwarding via createProxyFetch with Proxy-Authorization header", async () => {
    let seenProxyAuth = "";
    let seenTargetUrl = "";

    const mockProxyServer = http.createServer((req, res) => {
      seenProxyAuth = String(req.headers["proxy-authorization"] ?? "");
      seenTargetUrl = req.url ?? "";
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("VIA-LOCAL-HTTP-PROXY");
    });

    await new Promise<void>((resolve) => {
      mockProxyServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = mockProxyServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const proxyFetch = createProxyFetch(`http://demoUser:demoPass@127.0.0.1:${port}`);
      const res = await proxyFetch("http://i.ytimg.com/vi/demo/hqdefault.jpg");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("VIA-LOCAL-HTTP-PROXY");
      expect(seenTargetUrl).toBe("http://i.ytimg.com/vi/demo/hqdefault.jpg");
      expect(seenProxyAuth).toBe(
        `Basic ${Buffer.from("demoUser:demoPass", "utf8").toString("base64")}`
      );
    } finally {
      await new Promise<void>((resolve) => mockProxyServer.close(() => resolve()));
    }
  });
});

describe("Cookieless android_vr + PO Token fallback & /api/health youtubeProxyConfigured", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;
  let cookiesDir: string;
  let cookiesTempDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-android-vr-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
    cookiesDir = path.join(tmpRoot, "cookies");
    cookiesTempDir = path.join(tmpRoot, "temp-cookies");
    await fs.mkdir(cookiesDir, { recursive: true });
    await fs.writeFile(
      path.join(cookiesDir, "youtube.txt"),
      "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tstale_google_cookie\n",
      "utf8"
    );
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("falls back to cookieless android_vr + PO Token + proxy when all cookie-backed attempts hit bot-check", async () => {
    const inspectAttempts: Array<{ args: string[]; hasCookies: boolean }> = [];
    const sampleMeta = JSON.stringify({
      title: "Recovered Via Android VR",
      uploader: "PublicChannel",
      duration: 42,
      thumbnail: "https://i.ytimg.com/vi/vr123456789/hqdefault.jpg",
      formats: [
        {
          url: "https://rr1---sn.googlevideo.com/videoplayback",
          ext: "mp4",
          protocol: "https",
          height: 720,
          vcodec: "avc1.64001f",
          acodec: "mp4a.40.2",
        },
      ],
    });

    const proxyWithSecret = "socks5h://u1:SecretProxyPw123@proxy.tailnet:1080";

    const fakeSpawn = ((_bin: string, args: readonly string[]) => {
      const argList = [...args];
      const hasCookies = argList.includes("--cookies");
      inspectAttempts.push({ args: argList, hasCookies });
      const { child, stdout, stderr, finish } = createFakeChildProcess();

      setImmediate(() => {
        const extArgs = extractFlagValues(argList, "--extractor-args");
        const isAndroidVr = extArgs.some((a) => a.includes("player_client=android_vr"));

        // Reject all cookie-backed attempts (simulating rotated/revoked Google session)
        if (hasCookies || !isAndroidVr) {
          stderr.write(
            "ERROR: [youtube] vr123456789: Sign in to confirm you're not a bot. Use --cookies for authentication.\n"
          );
          finish(1);
          return;
        }

        stdout.write(sampleMeta);
        finish(0);
      });

      return child;
    }) as unknown as typeof spawn;

    const engine = new YtDlpMediaEngine({
      ytDlpBin: "yt-dlp",
      galleryDlBin: "gallery-dl",
      ffmpegBin: "ffmpeg",
      cookiesDir,
      cookiesTempDir,
      ytPotProviderUrl: "http://bgutil-provider:4416",
      youtubeProxyUrl: proxyWithSecret,
      spawnFn: fakeSpawn,
    });

    const result = await engine.inspect("https://youtube.com/shorts/vr123456789");
    expect(result.title).toBe("Recovered Via Android VR");

    // First 4 attempts tried cookie-backed clients; 5th switched to cookieless android_vr,mweb!
    expect(inspectAttempts).toHaveLength(5);
    expect(inspectAttempts.slice(0, 4).every((a) => a.hasCookies)).toBe(true);

    const cookielessAttempt = inspectAttempts[4]!;
    expect(cookielessAttempt.hasCookies).toBe(false);
    expect(cookielessAttempt.args).not.toContain("--cookies");
    expect(extractFlagValues(cookielessAttempt.args, "--extractor-args")).toEqual([
      "youtube:player_client=android_vr,mweb",
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);
    expect(extractFlagValues(cookielessAttempt.args, "--proxy")).toEqual([proxyWithSecret]);
  });

  it("redacts proxy credentials in failed job state and includes actionable guidance when all cookie + cookieless attempts fail", async () => {
    const proxyWithSecret = "http://user42:VerySecretPass42@res-proxy.internal:8080";
    const attemptsSeen: Array<{ hasCookies: boolean; extArgs: string[] }> = [];

    const fakeSpawn = ((_bin: string, args: readonly string[]) => {
      const argList = [...args];
      attemptsSeen.push({
        hasCookies: argList.includes("--cookies"),
        extArgs: extractFlagValues(argList, "--extractor-args"),
      });
      const { child, stderr, finish } = createFakeChildProcess();
      setImmediate(() => {
        stderr.write(
          `ERROR: [youtube] blocked1234: HTTP Error 403: Forbidden via ${proxyWithSecret}\n`
        );
        finish(1);
      });
      return child;
    }) as unknown as typeof spawn;

    const engine = new YtDlpMediaEngine({
      ytDlpBin: "yt-dlp",
      galleryDlBin: "gallery-dl",
      ffmpegBin: "ffmpeg",
      spawnFn: fakeSpawn,
    });

    const queue = new JobQueueManager({
      engine,
      downloadsDir,
      dataDir,
      maxConcurrentJobs: 2,
      maxDurationSeconds: 3600,
      fileTtlMinutes: 60,
      jobTimeoutSeconds: 120,
      cookiesDir,
      cookiesTempDir,
      ytPotProviderUrl: "http://bgutil-provider:4416",
      youtubeProxyUrl: proxyWithSecret,
    });
    await queue.init();

    const job = await queue.createJob({
      url: "https://youtube.com/shorts/blocked1234",
      format: "mp4_720",
    });

    await waitForCondition(() => queue.getJob(job.id)?.status === "failed");
    const failed = queue.getJob(job.id)!;

    // Tried all 6 profiles: 4 cookie-backed + 2 cookieless (android_vr,mweb and android_vr)
    expect(attemptsSeen).toHaveLength(6);
    expect(attemptsSeen[4]!.hasCookies).toBe(false);
    expect(attemptsSeen[4]!.extArgs).toContain("youtube:player_client=android_vr,mweb");
    expect(attemptsSeen[5]!.hasCookies).toBe(false);
    expect(attemptsSeen[5]!.extArgs).toContain("youtube:player_client=android_vr");

    // Job errorMessage must NEVER contain proxy credentials and must contain clear guidance
    expect(failed.errorMessage).toBeDefined();
    expect(failed.errorMessage).not.toContain("user42");
    expect(failed.errorMessage).not.toContain("VerySecretPass42");
    expect(failed.errorMessage).toContain("http://***:***@res-proxy.internal:8080");
    expect(failed.errorMessage).toContain("android_vr");
    expect(failed.errorMessage).toContain("YOUTUBE_PROXY_URL");

    // Also verify GET /api/health reports youtubeProxyConfigured: false when unset
    const stubConfig = loadApiConfig({
      DOWNLOADS_DIR: path.join(tmpRoot, "dl2"),
      DATA_DIR: path.join(tmpRoot, "data2"),
    });
    const appNoProxy = await buildApp({ config: stubConfig, engine, queue });
    const healthRes = await appNoProxy.inject({ method: "GET", url: "/api/health" });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().youtubeProxyConfigured).toBe(false);
    await appNoProxy.close();
    await queue.shutdown();
  });
});

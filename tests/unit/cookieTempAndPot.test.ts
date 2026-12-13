import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";
import { loadApiConfig } from "../../apps/api/src/config.js";
import {
  cleanupStaleTempCookies,
  withTempCookieFile,
} from "../../apps/api/src/media/cookiesResolver.js";
import { buildPreviewMuxArgs } from "../../apps/api/src/media/previewMuxer.js";
import {
  buildDownloadArgs,
  buildInspectArgs,
  buildYtDlpThumbnailArgs,
} from "../../apps/api/src/media/ytDlpArgs.js";
import type { MediaEngine } from "../../apps/api/src/media/ytDlpRunner.js";
import { JobQueueManager } from "../../apps/api/src/queue/jobQueue.js";

function extractExtractorArgs(args: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--extractor-args" && typeof args[i + 1] === "string") {
      result.push(args[i + 1]!);
    }
  }
  return result;
}

describe("Temp-copy cookie protection (withTempCookieFile & startup sweep)", () => {
  let rootDir: string;
  let cookiesDir: string;
  let tempDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-cookie-temp-test-"));
    cookiesDir = path.join(rootDir, "cookies");
    tempDir = path.join(rootDir, "temp-cookies");
    await fs.mkdir(cookiesDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it("copies source cookie to isolated temp path, keeps original untouched if temp is mutated, and cleans up after success", async () => {
    const sourcePath = path.join(cookiesDir, "youtube.txt");
    const originalContent = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tdummy_token_value\n";
    await fs.writeFile(sourcePath, originalContent, "utf8");

    let observedTempPath: string | undefined;

    const result = await withTempCookieFile(
      sourcePath,
      async (tempCookiePath) => {
        observedTempPath = tempCookiePath;
        expect(tempCookiePath).toBeDefined();
        expect(tempCookiePath).not.toBe(sourcePath);
        expect(path.dirname(tempCookiePath!)).toBe(path.resolve(tempDir));
        expect(tempCookiePath!.endsWith(".txt")).toBe(true);

        const copiedContent = await fs.readFile(tempCookiePath!, "utf8");
        expect(copiedContent).toBe(originalContent);

        // Simulate yt-dlp overwriting/corrupting the cookie file it received
        await fs.writeFile(tempCookiePath!, "# CORRUPTED BY CHILD PROCESS\n", "utf8");
        return "ok";
      },
      { tempDir }
    );

    expect(result).toBe("ok");
    // Original cookie file remains byte-for-byte identical
    expect(await fs.readFile(sourcePath, "utf8")).toBe(originalContent);
    // Temp copy is always removed in finally
    await expect(fs.stat(observedTempPath!)).rejects.toThrow();
  });

  it("removes the temp cookie copy even when the callback throws an error", async () => {
    const sourcePath = path.join(cookiesDir, "instagram.txt");
    await fs.writeFile(sourcePath, "# Netscape HTTP Cookie File\n", "utf8");

    let observedTempPath: string | undefined;

    await expect(
      withTempCookieFile(
        sourcePath,
        async (tempCookiePath) => {
          observedTempPath = tempCookiePath;
          expect(tempCookiePath).toBeDefined();
          throw new Error("simulated yt-dlp failure");
        },
        { tempDir }
      )
    ).rejects.toThrow("simulated yt-dlp failure");

    expect(observedTempPath).toBeDefined();
    await expect(fs.stat(observedTempPath!)).rejects.toThrow();
    // Source file still exists intact
    expect(await fs.readFile(sourcePath, "utf8")).toBe("# Netscape HTTP Cookie File\n");
  });

  it("isolates parallel workers with distinct temp paths so concurrent runs never collide", async () => {
    const sourcePath = path.join(cookiesDir, "youtube.txt");
    await fs.writeFile(sourcePath, "# Netscape HTTP Cookie File\nparallel_test=1\n", "utf8");

    const [pathA, pathB] = await Promise.all([
      withTempCookieFile(
        sourcePath,
        async (tempCookiePath) => {
          await new Promise((r) => setTimeout(r, 25));
          return tempCookiePath;
        },
        { tempDir }
      ),
      withTempCookieFile(
        sourcePath,
        async (tempCookiePath) => {
          await new Promise((r) => setTimeout(r, 25));
          return tempCookiePath;
        },
        { tempDir }
      ),
    ]);

    expect(pathA).toBeDefined();
    expect(pathB).toBeDefined();
    expect(pathA).not.toBe(pathB);
    await expect(fs.stat(pathA!)).rejects.toThrow();
    await expect(fs.stat(pathB!)).rejects.toThrow();
  });

  it("falls back safely to undefined when source cookie is unset, missing, or unreadable", async () => {
    const missingPath = path.join(cookiesDir, "does-not-exist.txt");

    const resUnset = await withTempCookieFile(undefined, async (p) => p, { tempDir });
    const resBlank = await withTempCookieFile("   ", async (p) => p, { tempDir });
    const resMissing = await withTempCookieFile(missingPath, async (p) => p, { tempDir });
    // Passing a directory path causes readFile to fail (EISDIR) -> must fall back safely
    const resDir = await withTempCookieFile(cookiesDir, async (p) => p, { tempDir });

    expect(resUnset).toBeUndefined();
    expect(resBlank).toBeUndefined();
    expect(resMissing).toBeUndefined();
    expect(resDir).toBeUndefined();
  });

  it("sweeps stale .txt cookie files on startup while ignoring non-.txt entries and missing dirs", async () => {
    // Missing directory returns 0 without throwing
    expect(await cleanupStaleTempCookies(path.join(rootDir, "not-created-yet"))).toBe(0);

    await fs.mkdir(tempDir, { recursive: true });
    await fs.writeFile(path.join(tempDir, "stale-1.txt"), "old1", "utf8");
    await fs.writeFile(path.join(tempDir, "stale-2.txt"), "old2", "utf8");
    await fs.writeFile(path.join(tempDir, "keep.marker"), "keep", "utf8");

    const removed = await cleanupStaleTempCookies(tempDir);
    expect(removed).toBe(2);

    const remaining = await fs.readdir(tempDir);
    expect(remaining).toEqual(["keep.marker"]);
  });
});

describe("YouTube PO Token (bgutil-ytdlp-pot-provider) config, extractor-args merging, and /api/health", () => {
  it("validates YT_POT_PROVIDER_URL in loadApiConfig and defaults safely to undefined", () => {
    expect(loadApiConfig({}).ytPotProviderUrl).toBeUndefined();
    expect(loadApiConfig({ YT_POT_PROVIDER_URL: "   " }).ytPotProviderUrl).toBeUndefined();
    expect(
      loadApiConfig({ YT_POT_PROVIDER_URL: "http://bgutil-provider:4416///" }).ytPotProviderUrl
    ).toBe("http://bgutil-provider:4416");
    expect(
      loadApiConfig({ YT_POT_PROVIDER_URL: "https://pot.internal.local:4416" }).ytPotProviderUrl
    ).toBe("https://pot.internal.local:4416");

    // Reject non-HTTP protocols, invalid URLs, or embedded credentials
    expect(
      loadApiConfig({ YT_POT_PROVIDER_URL: "ftp://bgutil-provider:4416" }).ytPotProviderUrl
    ).toBeUndefined();
    expect(
      loadApiConfig({ YT_POT_PROVIDER_URL: "http://user:pass@bgutil-provider:4416" })
        .ytPotProviderUrl
    ).toBeUndefined();
    expect(
      loadApiConfig({ YT_POT_PROVIDER_URL: "not-a-valid-url" }).ytPotProviderUrl
    ).toBeUndefined();
  });

  it("merges youtubepot-bgutilhttp:base_url with existing YouTube --extractor-args without overwriting", () => {
    const args = buildInspectArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      platform: "youtube",
      extractorArgs: ["youtube:player_client=web,mweb"],
      ytPotProviderUrl: "http://bgutil-provider:4416/",
    });

    const extractorArgs = extractExtractorArgs(args);
    expect(extractorArgs).toEqual([
      "youtube:player_client=web,mweb",
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);

    // Does not duplicate if caller already supplied explicit youtubepot-bgutilhttp arg
    const explicitArgs = buildInspectArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      platform: "youtube",
      extractorArgs: ["youtubepot-bgutilhttp:base_url=http://custom:4416"],
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(extractExtractorArgs(explicitArgs)).toEqual([
      "youtubepot-bgutilhttp:base_url=http://custom:4416",
    ]);
  });

  it("adds PO Token extractor-args only for YouTube when configured and omits when empty or non-YouTube", () => {
    const ytDownload = buildDownloadArgs({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      format: "mp4_720",
      outputTemplate: "/tmp/out.%(ext)s",
      platform: "youtube",
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(extractExtractorArgs(ytDownload)).toContain(
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416"
    );

    const ytDownloadNoPot = buildDownloadArgs({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      format: "mp4_720",
      outputTemplate: "/tmp/out.%(ext)s",
      platform: "youtube",
    });
    expect(extractExtractorArgs(ytDownloadNoPot)).toEqual([]);

    const tiktokDownload = buildDownloadArgs({
      url: "https://vt.tiktok.com/ZSGhEr8um/",
      format: "mp4_720",
      outputTemplate: "/tmp/out.%(ext)s",
      platform: "tiktok",
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(extractExtractorArgs(tiktokDownload)).toEqual([]);

    const ytThumb = buildYtDlpThumbnailArgs({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      outputTemplate: "/tmp/cover.%(ext)s",
      platform: "youtube",
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(extractExtractorArgs(ytThumb)).toEqual([
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);

    const ytMux = buildPreviewMuxArgs({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      platform: "youtube",
      outputFilePath: "/tmp/preview.mp4",
      ytPotProviderUrl: "http://bgutil-provider:4416/",
    });
    expect(extractExtractorArgs(ytMux)).toEqual([
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);

    const igMux = buildPreviewMuxArgs({
      url: "https://www.instagram.com/reel/abc123/",
      platform: "instagram",
      outputFilePath: "/tmp/preview.mp4",
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(extractExtractorArgs(igMux)).toEqual([]);
  });

  it("reports potProviderConfigured boolean on GET /api/health without leaking the provider URL", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-health-pot-"));
    try {
      const stubEngine: MediaEngine = {
        checkBinaries: async () => ({
          ytDlp: { available: true, version: "2026.04.01" },
          galleryDl: { available: true, version: "1.29.0" },
          ffmpeg: { available: true, version: "ffmpeg 7.1" },
        }),
        inspect: async () => {
          throw new Error("not used");
        },
        startDownload: () => {
          throw new Error("not used");
        },
      };

      const configWithPot = loadApiConfig({
        DOWNLOADS_DIR: path.join(tmpDir, "dl-1"),
        DATA_DIR: path.join(tmpDir, "data-1"),
        YT_POT_PROVIDER_URL: "http://bgutil-provider:4416",
      });
      const queue1 = new JobQueueManager({
        engine: stubEngine,
        downloadsDir: configWithPot.downloadsDir,
        dataDir: configWithPot.dataDir,
        maxConcurrentJobs: configWithPot.maxConcurrentJobs,
        maxDurationSeconds: configWithPot.maxDurationSeconds,
        fileTtlMinutes: configWithPot.fileTtlMinutes,
        jobTimeoutSeconds: configWithPot.jobTimeoutSeconds,
      });
      await queue1.init();
      const app1 = await buildApp({ config: configWithPot, engine: stubEngine, queue: queue1 });

      const res1 = await app1.inject({ method: "GET", url: "/api/health" });
      expect(res1.statusCode).toBe(200);
      const body1 = res1.json();
      expect(body1.potProviderConfigured).toBe(true);
      expect(res1.body).not.toContain("bgutil-provider");
      expect(res1.body).not.toContain("4416");
      await app1.close();
      await queue1.shutdown();

      const configWithoutPot = loadApiConfig({
        DOWNLOADS_DIR: path.join(tmpDir, "dl-2"),
        DATA_DIR: path.join(tmpDir, "data-2"),
      });
      const queue2 = new JobQueueManager({
        engine: stubEngine,
        downloadsDir: configWithoutPot.downloadsDir,
        dataDir: configWithoutPot.dataDir,
        maxConcurrentJobs: configWithoutPot.maxConcurrentJobs,
        maxDurationSeconds: configWithoutPot.maxDurationSeconds,
        fileTtlMinutes: configWithoutPot.fileTtlMinutes,
        jobTimeoutSeconds: configWithoutPot.jobTimeoutSeconds,
      });
      await queue2.init();
      const app2 = await buildApp({ config: configWithoutPot, engine: stubEngine, queue: queue2 });

      const res2 = await app2.inject({ method: "GET", url: "/api/health" });
      expect(res2.statusCode).toBe(200);
      expect(res2.json().potProviderConfigured).toBe(false);
      await app2.close();
      await queue2.shutdown();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

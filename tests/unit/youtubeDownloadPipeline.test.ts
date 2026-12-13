import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildInspectArgs,
  buildYtDlpArgs,
  buildYtDlpExtractorArgs,
  normalizeYouTubeShortsUrl,
} from "../../apps/api/src/media/ytDlpArgs.js";
import {
  extractYtDlpErrorMessage,
  YtDlpMediaEngine,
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

interface RecordedSpawnCall {
  bin: string;
  args: string[];
  cookiePathAtSpawn?: string;
  cookieExistsAtSpawn: boolean;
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
      throw new Error("Timed out waiting for job condition.");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("YouTube Shorts normalization & yt-dlp --extractor-args alignment", () => {
  it("normalizes YouTube Shorts URLs in buildYtDlpArgs and buildInspectArgs and emits separate --extractor-args flags", () => {
    const shortsUrl = "https://youtube.com/shorts/fXcU_mNnGlw?feature=share";
    expect(normalizeYouTubeShortsUrl(shortsUrl)).toBe(
      "https://www.youtube.com/watch?v=fXcU_mNnGlw"
    );

    const downloadArgs = buildYtDlpArgs({
      url: shortsUrl,
      format: "mp4_720",
      outputTemplate: "/tmp/job-1.%(ext)s",
      extractorArgs: ["youtube:player_client=tv_embedded,mweb"],
      ytPotProviderUrl: "http://bgutil-provider:4416/",
      cookiesFilePath: "/tmp/allardn-cookies/temp-copy.txt",
      cookiesFileExists: () => true,
    });

    // Normalized URL right after `--`
    expect(downloadArgs.slice(-2)).toEqual([
      "--",
      "https://www.youtube.com/watch?v=fXcU_mNnGlw",
    ]);

    // Separate --extractor-args flags so yt-dlp + bgutil never drop PO token or player_client
    expect(extractFlagValues(downloadArgs, "--extractor-args")).toEqual([
      "youtube:player_client=tv_embedded,mweb",
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);

    // Temp cookie passed properly
    expect(extractFlagValues(downloadArgs, "--cookies")).toEqual([
      "/tmp/allardn-cookies/temp-copy.txt",
    ]);

    const inspectArgs = buildInspectArgs(shortsUrl, {
      extractorArgs: ["youtube:player_client=mweb,web;player_skip=webpage"],
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(inspectArgs.slice(-2)).toEqual([
      "--",
      "https://www.youtube.com/watch?v=fXcU_mNnGlw",
    ]);
    expect(extractFlagValues(inspectArgs, "--extractor-args")).toEqual([
      "youtube:player_client=mweb,web;player_skip=webpage",
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);
  });

  it("splits accidentally semicolon-joined multi-namespace extractor args cleanly", () => {
    const resolved = buildYtDlpExtractorArgs(
      "youtube",
      ["youtube:player_client=web,mweb;youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416"],
      "http://bgutil-provider:4416"
    );
    expect(resolved).toEqual([
      "youtube:player_client=web,mweb",
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);
  });

  it("extracts full ERROR lines from multi-line stderr without losing them to trailing warnings", () => {
    const stderr = [
      "WARNING: [youtube] Falling back to generic n function search",
      "ERROR: [youtube] fXcU_mNnGlw: Sign in to confirm you're not a bot. Use --cookies for authentication.",
      "WARNING: Retryable warning printed after error",
    ].join("\n");

    const extracted = extractYtDlpErrorMessage(stderr, "exit code 1");
    expect(extracted).toContain("ERROR: [youtube] fXcU_mNnGlw: Sign in to confirm you're not a bot.");
    expect(extracted).not.toContain("Retryable warning");
  });
});

describe("Unified inspect & jobQueue download pipeline for YouTube Shorts", () => {
  let tmpRoot: string;
  let downloadsDir: string;
  let dataDir: string;
  let cookiesDir: string;
  let cookiesTempDir: string;
  let sourceCookieFile: string;
  const originalCookieContent =
    "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tdummy_sid\n";

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-yt-pipeline-"));
    downloadsDir = path.join(tmpRoot, "downloads");
    dataDir = path.join(tmpRoot, "data");
    cookiesDir = path.join(tmpRoot, "cookies");
    cookiesTempDir = path.join(tmpRoot, "temp-cookies");
    await fs.mkdir(cookiesDir, { recursive: true });
    sourceCookieFile = path.join(cookiesDir, "youtube.txt");
    await fs.writeFile(sourceCookieFile, originalCookieContent, "utf8");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("reuses fresh inspect cache in jobQueue and passes PO Token, temp cookie copy, and normalized Shorts URL to download", async () => {
    const calls: RecordedSpawnCall[] = [];
    const sampleMeta = JSON.stringify({
      title: "Shorts Clip Test",
      uploader: "Creator",
      duration: 28,
      thumbnail: "https://i.ytimg.com/vi/fXcU_mNnGlw/hqdefault.jpg",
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

    const fakeSpawn = ((bin: string, args: readonly string[]) => {
      const argList = [...args];
      const cookiePath = extractFlagValues(argList, "--cookies")[0];
      const { child, stdout, finish } = createFakeChildProcess();

      void (async () => {
        let cookieExists = false;
        if (cookiePath) {
          try {
            await fs.stat(cookiePath);
            cookieExists = true;
          } catch {
            cookieExists = false;
          }
        }
        calls.push({
          bin,
          args: argList,
          cookiePathAtSpawn: cookiePath,
          cookieExistsAtSpawn: cookieExists,
        });

        if (argList.includes("--dump-single-json")) {
          stdout.write(sampleMeta);
          finish(0);
        } else {
          const outIdx = argList.indexOf("-o");
          const outTemplate = argList[outIdx + 1]!;
          const actualFile = outTemplate.replace(".%(ext)s", ".mp4");
          await fs.writeFile(actualFile, "fake-mp4-shorts-bytes");
          stdout.write(`ALLARDN_FILE|${actualFile}\n`);
          finish(0);
        }
      })();

      return child;
    }) as unknown as typeof spawn;

    // Deliberately construct engine WITHOUT ytPotProviderUrl/cookiesDir to prove jobQueue forwards them!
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
    });
    await queue.init();

    // Step 1: Simulate POST /api/inspect with explicit runtime options (as configured in server.ts)
    const inspectRes = await engine.inspect("https://youtube.com/shorts/fXcU_mNnGlw?feature=share", {
      cookiesDir,
      cookiesTempDir,
      ytPotProviderUrl: "http://bgutil-provider:4416",
    });
    expect(inspectRes.normalizedUrl).toBe("https://www.youtube.com/watch?v=fXcU_mNnGlw");
    expect(calls).toHaveLength(1);

    // Step 2: Queue download for the Shorts URL -> must reuse inspect cache (still only 1 inspect spawn)
    // and execute download with normalized URL, PO token extractor-args, and isolated temp cookie!
    const job = await queue.createJob({
      url: "https://youtube.com/shorts/fXcU_mNnGlw?feature=share",
      format: "mp4_720",
    });
    expect(job.url).toBe("https://www.youtube.com/watch?v=fXcU_mNnGlw");

    await waitForCondition(() => queue.getJob(job.id)?.status === "completed");

    // 1 inspect + 1 download (no redundant second inspect!)
    expect(calls).toHaveLength(2);
    const downloadCall = calls[1]!;
    expect(downloadCall.args.slice(-2)).toEqual([
      "--",
      "https://www.youtube.com/watch?v=fXcU_mNnGlw",
    ]);
    expect(extractFlagValues(downloadCall.args, "--extractor-args")).toEqual([
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);
    expect(downloadCall.cookieExistsAtSpawn).toBe(true);
    expect(downloadCall.cookiePathAtSpawn).toBeDefined();
    expect(downloadCall.cookiePathAtSpawn).not.toBe(sourceCookieFile);
    expect(path.dirname(downloadCall.cookiePathAtSpawn!)).toBe(path.resolve(cookiesTempDir));

    // Temp cookie cleaned up after download while original remains untouched
    await expect(fs.stat(downloadCall.cookiePathAtSpawn!)).rejects.toThrow();
    expect(await fs.readFile(sourceCookieFile, "utf8")).toBe(originalCookieContent);

    await queue.shutdown();
  });

  it("retries YouTube download through mweb/web/tv_embedded fallback profiles while keeping PO Token and temp cookies on every attempt", async () => {
    const downloadAttempts: RecordedSpawnCall[] = [];
    const sampleMeta = JSON.stringify({
      title: "Challenged Shorts Video",
      uploader: "Creator",
      duration: 19,
      thumbnail: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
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

    const fakeSpawn = ((bin: string, args: readonly string[]) => {
      const argList = [...args];
      const cookiePath = extractFlagValues(argList, "--cookies")[0];
      const { child, stdout, stderr, finish } = createFakeChildProcess();

      void (async () => {
        let cookieExists = false;
        if (cookiePath) {
          try {
            await fs.stat(cookiePath);
            cookieExists = true;
          } catch {
            cookieExists = false;
          }
        }

        if (argList.includes("--dump-single-json")) {
          stdout.write(sampleMeta);
          finish(0);
          return;
        }

        downloadAttempts.push({
          bin,
          args: argList,
          cookiePathAtSpawn: cookiePath,
          cookieExistsAtSpawn: cookieExists,
        });

        const extArgs = extractFlagValues(argList, "--extractor-args");
        const isTvEmbedded = extArgs.some((a) => a.includes("tv_embedded"));

        if (!isTvEmbedded) {
          stderr.write(
            "ERROR: [youtube] abc12345678: Requested format is not available. Sign in to confirm you're not a bot.\n"
          );
          finish(1);
          return;
        }

        const outIdx = argList.indexOf("-o");
        const outTemplate = argList[outIdx + 1]!;
        const actualFile = outTemplate.replace(".%(ext)s", ".mp4");
        await fs.writeFile(actualFile, "tv-embedded-recovered-mp4");
        stdout.write(`ALLARDN_FILE|${actualFile}\n`);
        finish(0);
      })();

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
    });
    await queue.init();

    const job = await queue.createJob({
      url: "https://m.youtube.com/shorts/abc12345678",
      format: "mp4_720",
    });

    await waitForCondition(() => queue.getJob(job.id)?.status === "completed");

    // Attempts: default -> mweb-web -> web-mweb -> tv-embedded (succeeded on 4th)
    expect(downloadAttempts).toHaveLength(4);

    for (const attempt of downloadAttempts) {
      expect(attempt.cookieExistsAtSpawn).toBe(true);
      expect(attempt.cookiePathAtSpawn).not.toBe(sourceCookieFile);
      expect(attempt.args.slice(-2)).toEqual([
        "--",
        "https://www.youtube.com/watch?v=abc12345678",
      ]);
      expect(extractFlagValues(attempt.args, "--extractor-args")).toContain(
        "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416"
      );
    }

    // Final winning attempt carries BOTH separate --extractor-args flags + rotated UA
    const winningAttempt = downloadAttempts[3]!;
    expect(extractFlagValues(winningAttempt.args, "--extractor-args")).toEqual([
      "youtube:player_client=tv_embedded,mweb",
      "youtubepot-bgutilhttp:base_url=http://bgutil-provider:4416",
    ]);
    expect(extractFlagValues(winningAttempt.args, "--user-agent")).toHaveLength(1);

    // Every single temp cookie copy from all 4 attempts has been cleaned up
    const leftoverTemp = await fs.readdir(cookiesTempDir);
    expect(leftoverTemp).toEqual([]);

    await queue.shutdown();
  });

  it("preserves full multi-line yt-dlp ERROR diagnostic message on failed jobs", async () => {
    const fakeSpawn = ((_bin: string, _args: readonly string[]) => {
      const { child, stderr, finish } = createFakeChildProcess();
      setImmediate(() => {
        stderr.write(
          "ERROR: [youtube] deadbeef123: Sign in to confirm you're not a bot. Use --cookies for the authentication.\nWARNING: trailing note that must not hide the error\n"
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
    });
    await queue.init();

    const job = await queue.createJob({
      url: "https://youtube.com/shorts/deadbeef123",
      format: "mp4_720",
    });

    await waitForCondition(() => queue.getJob(job.id)?.status === "failed");
    const failedJob = queue.getJob(job.id);
    expect(failedJob?.errorMessage).toContain(
      "ERROR: [youtube] deadbeef123: Sign in to confirm you're not a bot."
    );
    expect(failedJob?.errorMessage).toContain("youtube.txt");
    expect(failedJob?.errorMessage).toContain("bgutil-provider");

    await queue.shutdown();
  });
});

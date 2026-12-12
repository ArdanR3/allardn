import { describe, expect, it } from "vitest";
import { buildDownloadArgs, buildInspectArgs } from "../../apps/api/src/media/ytDlpArgs.js";

describe("ytDlpArgs", () => {
  const sampleUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

  it("builds MP4 720p and 1080p arguments with safety flags and '--' right before URL", () => {
    const args720 = buildDownloadArgs({
      url: sampleUrl,
      format: "mp4_720",
      outputTemplate: "/tmp/job1.%(ext)s",
    });

    expect(args720).toContain("--no-playlist");
    expect(args720).toContain("--no-exec");
    expect(args720).toContain("--restrict-filenames");
    expect(args720).toContain("--merge-output-format");
    expect(args720).toContain("mp4");
    expect(args720).toContain("--remux-video");
    expect(args720.some((arg) => arg.includes("height<=720"))).toBe(true);
    expect(args720.slice(-2)).toEqual(["--", sampleUrl]);

    const args1080 = buildDownloadArgs({
      url: sampleUrl,
      format: "mp4_1080",
      outputTemplate: "/tmp/job2.%(ext)s",
    });
    expect(args1080.some((arg) => arg.includes("height<=1080"))).toBe(true);
    expect(args1080.slice(-2)).toEqual(["--", sampleUrl]);
  });

  it("builds MP3 128k and 320k extraction arguments", () => {
    const args128 = buildDownloadArgs({
      url: sampleUrl,
      format: "mp3_128",
      outputTemplate: "/tmp/job3.%(ext)s",
    });
    expect(args128).toContain("-x");
    expect(args128).toContain("--audio-format");
    expect(args128).toContain("mp3");
    expect(args128).toContain("--audio-quality");
    expect(args128).toContain("128K");
    expect(args128.slice(-2)).toEqual(["--", sampleUrl]);

    const args320 = buildDownloadArgs({
      url: sampleUrl,
      format: "mp3_320",
      outputTemplate: "/tmp/job4.%(ext)s",
    });
    expect(args320).toContain("320K");
    expect(args320.slice(-2)).toEqual(["--", sampleUrl]);
  });

  it("includes --cookies only when path is configured and file actually exists", () => {
    const withoutFile = buildDownloadArgs({
      url: sampleUrl,
      format: "mp4_best",
      outputTemplate: "/tmp/job5.%(ext)s",
      cookiesFilePath: "/app/data/cookies.txt",
      cookiesFileExists: () => false,
    });
    expect(withoutFile).not.toContain("--cookies");

    const withFile = buildDownloadArgs({
      url: sampleUrl,
      format: "mp4_best",
      outputTemplate: "/tmp/job5.%(ext)s",
      cookiesFilePath: "/app/data/cookies.txt",
      cookiesFileExists: () => true,
    });
    const cookiesIdx = withFile.indexOf("--cookies");
    expect(cookiesIdx).toBeGreaterThan(-1);
    expect(withFile[cookiesIdx + 1]).toBe("/app/data/cookies.txt");
    expect(withFile.slice(-2)).toEqual(["--", sampleUrl]);

    const inspectArgs = buildInspectArgs(sampleUrl, {
      cookiesFilePath: "/app/data/cookies.txt",
      cookiesFileExists: () => true,
    });
    expect(inspectArgs).toContain("--dump-single-json");
    expect(inspectArgs).toContain("--no-exec");
    expect(inspectArgs).toContain("--cookies");
    expect(inspectArgs.slice(-2)).toEqual(["--", sampleUrl]);
  });
});

import { describe, expect, it } from "vitest";
import {
  parseFinalFilePathLine,
  parseYtDlpProgressLine,
} from "../../apps/api/src/media/progressParser.js";

describe("parseYtDlpProgressLine", () => {
  it("parses custom download progress template lines", () => {
    const parsed = parseYtDlpProgressLine(
      "ALLARDN_PROGRESS|downloading| 42.7%| 3.21MiB/s|00:18"
    );
    expect(parsed).toEqual({
      percent: 42.7,
      speed: "3.21MiB/s",
      eta: "00:18",
      phase: "downloading",
    });

    const withNA = parseYtDlpProgressLine("ALLARDN_PROGRESS|downloading|100%|NA|Unknown");
    expect(withNA).toEqual({
      percent: 100,
      speed: null,
      eta: null,
      phase: "downloading",
    });
  });

  it("parses postprocessing merging and MP3 converting phases", () => {
    expect(
      parseYtDlpProgressLine("ALLARDN_PROGRESS|postprocess|started|Merger")
    ).toEqual({
      percent: 99,
      speed: null,
      eta: null,
      phase: "merging",
    });

    expect(
      parseYtDlpProgressLine("ALLARDN_PROGRESS|postprocess|finished|FFmpegExtractAudio")
    ).toEqual({
      percent: 100,
      speed: null,
      eta: null,
      phase: "converting",
    });
  });

  it("parses fallback standard yt-dlp lines and final filepath markers", () => {
    expect(
      parseYtDlpProgressLine("[download]  67.5% of 18.20MiB at 4.10MiB/s ETA 00:04")
    ).toEqual({
      percent: 67.5,
      speed: "4.10MiB/s",
      eta: "00:04",
      phase: "downloading",
    });

    expect(parseYtDlpProgressLine("[Merger] Merging formats into \"out.mp4\"")).toEqual({
      percent: 99,
      speed: null,
      eta: null,
      phase: "merging",
    });

    expect(parseYtDlpProgressLine("[ExtractAudio] Destination: track.mp3")).toEqual({
      percent: 99,
      speed: null,
      eta: null,
      phase: "converting",
    });

    expect(parseFinalFilePathLine("ALLARDN_FILE|/tmp/downloads/abc.mp4")).toBe(
      "/tmp/downloads/abc.mp4"
    );
  });

  it("returns null for unrelated or malformed lines", () => {
    expect(parseYtDlpProgressLine("")).toBeNull();
    expect(parseYtDlpProgressLine("[youtube] Extracting URL")).toBeNull();
    expect(parseYtDlpProgressLine("ALLARDN_PROGRESS|downloading|not-a-number|1MB/s|00:01")).toBeNull();
    expect(parseYtDlpProgressLine("ALLARDN_PROGRESS|unknown|10%")).toBeNull();
    expect(parseFinalFilePathLine("ALLARDN_FILE|   ")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  formatBroadcastDuration,
  formatBytes,
  formatClockTimecode,
  formatDuration,
  getFormatDisplay,
  getMediaKindBadge,
  getStatusDisplay,
  humanizeInspectError,
} from "../../apps/web/src/lib/formatters.js";

describe("web UI formatters", () => {
  it("formats durations, broadcast timecodes, and clock readouts cleanly", () => {
    expect(formatDuration(null)).toBe("--:--");
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(3661)).toBe("01:01:01");
    expect(formatBroadcastDuration(185)).toBe("00:00 / 03:05");
    expect(formatClockTimecode(new Date(2026, 11, 13, 9, 5, 7))).toBe("TC 09:05:07");
  });

  it("formats byte sizes cleanly across B, KB, MB, and GB", () => {
    expect(formatBytes(null)).toBe("--");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(18.4 * 1024 * 1024)).toBe("18.4 MB");
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe("2.50 GB");
  });

  it("maps video, audio, single photo, and carousel ZIP formats & statuses accurately", () => {
    expect(getFormatDisplay("mp4_1080")).toEqual({
      container: "MP4",
      quality: "1080p",
      shortLabel: "MP4 1080p",
    });
    expect(getFormatDisplay("mp3_320")).toEqual({
      container: "MP3",
      quality: "320 kbps",
      shortLabel: "MP3 320k",
    });
    expect(getFormatDisplay("photo_jpg", { mediaKind: "photo", photoCount: 1 })).toEqual({
      container: "IMG",
      quality: "JPG",
      shortLabel: "IMG JPG",
    });
    expect(getFormatDisplay("photo_png", { mediaKind: "carousel", photoCount: 5 })).toEqual({
      container: "ZIP",
      quality: "PNG",
      shortLabel: "ZIP PNG",
    });

    expect(getMediaKindBadge("video")).toBe("VIDEO");
    expect(getMediaKindBadge("photo", 1)).toBe("FOTO");
    expect(getMediaKindBadge("carousel", 6)).toBe("CAROUSEL · 6 FOTO");

    expect(getStatusDisplay("converting", "converting", "mp3_192")).toMatchObject({
      label: "Konversi MP3",
      tone: "active",
    });
    expect(getStatusDisplay("converting", "converting", "photo_jpg")).toMatchObject({
      label: "Mengemas Foto",
      tone: "active",
    });
  });

  it("humanizes common yt-dlp and gallery-dl failure messages with actionable hints", () => {
    const missingBin = humanizeInspectError("Gagal menjalankan gallery-dl (gallery-dl): ENOENT");
    expect(missingBin.title).toContain("belum ditemukan");
    expect(missingBin.hint).toContain("Docker");

    const privateVideo = humanizeInspectError("ERROR: Sign in to confirm your age or use cookies");
    expect(privateVideo.title).toContain("autentikasi");
    expect(privateVideo.hint).toContain("COOKIES_FILE_PATH");
  });
});

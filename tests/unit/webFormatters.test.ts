import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatDuration,
  getFormatDisplay,
  getStatusDisplay,
  humanizeInspectError,
} from "../../apps/web/src/lib/formatters.js";

describe("web UI formatters", () => {
  it("formats durations cleanly as MM:SS and HH:MM:SS", () => {
    expect(formatDuration(null)).toBe("--:--");
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(3661)).toBe("01:01:01");
  });

  it("formats byte sizes cleanly across B, KB, MB, and GB", () => {
    expect(formatBytes(null)).toBe("--");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(18.4 * 1024 * 1024)).toBe("18.4 MB");
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe("2.50 GB");
  });

  it("maps formats and job statuses to human-readable studio labels", () => {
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

    expect(getStatusDisplay("queued", null)).toMatchObject({
      label: "Antre",
      tone: "warning",
    });
    expect(getStatusDisplay("merging", "merging")).toMatchObject({
      label: "Menggabungkan",
      tone: "active",
    });
    expect(getStatusDisplay("converting", "converting")).toMatchObject({
      label: "Konversi MP3",
      tone: "active",
    });
    expect(getStatusDisplay("completed", null)).toMatchObject({
      label: "Selesai",
      tone: "success",
    });
    expect(getStatusDisplay("failed", null)).toMatchObject({
      label: "Gagal",
      tone: "danger",
    });
  });

  it("humanizes common yt-dlp failure messages with actionable hints", () => {
    const missingBin = humanizeInspectError("Gagal menjalankan yt-dlp (yt-dlp): spawn yt-dlp ENOENT");
    expect(missingBin.title).toContain("belum ditemukan");
    expect(missingBin.hint).toContain("Docker");

    const privateVideo = humanizeInspectError("ERROR: Sign in to confirm your age or use cookies");
    expect(privateVideo.title).toContain("autentikasi");
    expect(privateVideo.hint).toContain("COOKIES_FILE_PATH");
  });
});

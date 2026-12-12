import type { JobPhase, JobStatus, MediaFormat, MediaKind } from "@allardn/shared";

export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "--:--";
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatBroadcastDuration(seconds: number | null | undefined): string {
  const formatted = formatDuration(seconds);
  if (formatted === "--:--") return "00:00 / --:--";
  return `00:00 / ${formatted}`;
}

export function formatClockTimecode(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `TC ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "--";
  }
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function getFormatDisplay(
  format: MediaFormat,
  options?: { fileName?: string | null; mediaKind?: MediaKind; photoCount?: number | null }
): {
  container: "MP4" | "MP3" | "IMG" | "ZIP";
  quality: string;
  shortLabel: string;
} {
  const isZip =
    Boolean(options?.fileName?.toLowerCase().endsWith(".zip")) ||
    (format.startsWith("photo_") &&
      (options?.mediaKind === "carousel" || (options?.photoCount ?? 0) > 1));

  switch (format) {
    case "mp4_best":
      return { container: "MP4", quality: "Terbaik", shortLabel: "MP4 Terbaik" };
    case "mp4_1080":
      return { container: "MP4", quality: "1080p", shortLabel: "MP4 1080p" };
    case "mp4_720":
      return { container: "MP4", quality: "720p", shortLabel: "MP4 720p" };
    case "mp4_480":
      return { container: "MP4", quality: "480p", shortLabel: "MP4 480p" };
    case "mp3_320":
      return { container: "MP3", quality: "320 kbps", shortLabel: "MP3 320k" };
    case "mp3_192":
      return { container: "MP3", quality: "192 kbps", shortLabel: "MP3 192k" };
    case "mp3_128":
      return { container: "MP3", quality: "128 kbps", shortLabel: "MP3 128k" };
    case "photo_original":
      return {
        container: isZip ? "ZIP" : "IMG",
        quality: "Asli",
        shortLabel: isZip ? "ZIP Asli" : "IMG Asli",
      };
    case "photo_jpg":
      return {
        container: isZip ? "ZIP" : "IMG",
        quality: "JPG",
        shortLabel: isZip ? "ZIP JPG" : "IMG JPG",
      };
    case "photo_png":
      return {
        container: isZip ? "ZIP" : "IMG",
        quality: "PNG",
        shortLabel: isZip ? "ZIP PNG" : "IMG PNG",
      };
  }
}

export function getMediaKindBadge(
  mediaKind: MediaKind,
  photoCount?: number | null
): string {
  if (mediaKind === "carousel") {
    const count = photoCount && photoCount > 1 ? photoCount : 2;
    return `CAROUSEL · ${count} FOTO`;
  }
  if (mediaKind === "photo") {
    return "FOTO";
  }
  return "VIDEO";
}

export type StatusTone = "neutral" | "active" | "success" | "warning" | "danger";

export function getStatusDisplay(
  status: JobStatus,
  phase: JobPhase | null,
  format?: MediaFormat
): { label: string; phaseLabel: string; tone: StatusTone } {
  const isPhoto = format?.startsWith("photo_") ?? false;

  switch (status) {
    case "queued":
      return { label: "Antre", phaseLabel: "Menunggu slot antrean", tone: "warning" };
    case "downloading":
      return {
        label: "Mengunduh",
        phaseLabel: isPhoto ? "Mengambil foto resolusi penuh" : "Mengunduh aliran media",
        tone: "active",
      };
    case "merging":
      return {
        label: "Menggabungkan",
        phaseLabel: "Remux video & audio via FFmpeg",
        tone: "active",
      };
    case "converting":
      return {
        label: isPhoto ? "Mengemas Foto" : "Konversi MP3",
        phaseLabel: isPhoto
          ? "Konversi format & pengemasan IMG/ZIP"
          : "Ekstraksi & konversi audio MP3",
        tone: "active",
      };
    case "completed":
      return { label: "Selesai", phaseLabel: "Siap disimpan ke perangkat", tone: "success" };
    case "failed":
      return { label: "Gagal", phaseLabel: "Unduhan terhenti", tone: "danger" };
    case "cancelled":
      return { label: "Dibatalkan", phaseLabel: "Dibatalkan pengguna", tone: "neutral" };
    default:
      return {
        label: phase ?? "Proses",
        phaseLabel: "Memproses",
        tone: "neutral",
      };
  }
}

export function humanizeInspectError(rawMessage: string): {
  title: string;
  detail: string;
  hint?: string;
} {
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes("enoent") ||
    lower.includes("gagal menjalankan yt-dlp") ||
    lower.includes("gagal menjalankan gallery-dl")
  ) {
    return {
      title: "Engine lokal (yt-dlp / gallery-dl) belum ditemukan",
      detail: rawMessage,
      hint: "Pasang yt-dlp, gallery-dl, dan FFmpeg di PATH lokal, atau jalankan seluruh stack lewat Docker Compose.",
    };
  }

  if (
    lower.includes("private") ||
    lower.includes("login") ||
    lower.includes("sign in") ||
    lower.includes("cookies") ||
    lower.includes("age") ||
    lower.includes("members-only")
  ) {
    return {
      title: "Konten memerlukan autentikasi atau dibatasi",
      detail: rawMessage,
      hint: "Postingan privat, khusus dewasa, atau terbatas login memerlukan file cookies.txt melalui env COOKIES_FILE_PATH.",
    };
  }

  if (lower.includes("timeout") || lower.includes("batas waktu")) {
    return {
      title: "Permintaan inspeksi melewati batas waktu",
      detail: rawMessage,
      hint: "Periksa koneksi internet Anda lalu tekan Periksa Media kembali.",
    };
  }

  return {
    title: "Gagal memeriksa metadata media",
    detail: rawMessage,
  };
}

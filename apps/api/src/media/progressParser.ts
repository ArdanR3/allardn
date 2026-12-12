import type { JobPhase } from "@allardn/shared";

export interface ParsedProgress {
  percent: number;
  speed: string | null;
  eta: string | null;
  phase: JobPhase;
}

const STANDARD_DOWNLOAD_RE =
  /^\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+\S+)?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i;

function normalizeNullableField(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (
    cleaned.length === 0 ||
    cleaned === "NA" ||
    cleaned === "N/A" ||
    cleaned === "Unknown" ||
    cleaned === "None"
  ) {
    return null;
  }
  return cleaned;
}

function parsePercent(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/%$/, "");
  const value = Number.parseFloat(cleaned);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function resolvePostprocessPhase(postprocessor: string): JobPhase {
  const lower = postprocessor.toLowerCase();
  if (lower.includes("extractaudio") || lower.includes("audio") || lower.includes("convert")) {
    return "converting";
  }
  return "merging";
}

export function parseYtDlpProgressLine(line: string): ParsedProgress | null {
  if (typeof line !== "string") return null;
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;

  if (trimmed.startsWith("ALLARDN_PROGRESS|")) {
    const parts = trimmed.split("|");
    const kind = parts[1]?.trim().toLowerCase();

    if (kind === "downloading") {
      const percent = parsePercent(parts[2]);
      if (percent === null) return null;
      return {
        percent,
        speed: normalizeNullableField(parts[3]),
        eta: normalizeNullableField(parts[4]),
        phase: "downloading",
      };
    }

    if (kind === "postprocess") {
      const status = (parts[2] ?? "").trim().toLowerCase();
      const postprocessor = (parts[3] ?? "").trim();
      const phase = resolvePostprocessPhase(postprocessor);
      return {
        percent: status === "finished" ? 100 : 99,
        speed: null,
        eta: null,
        phase,
      };
    }

    return null;
  }

  const downloadMatch = STANDARD_DOWNLOAD_RE.exec(trimmed);
  if (downloadMatch) {
    const percent = parsePercent(downloadMatch[1]);
    if (percent === null) return null;
    return {
      percent,
      speed: normalizeNullableField(downloadMatch[2]),
      eta: normalizeNullableField(downloadMatch[3]),
      phase: "downloading",
    };
  }

  if (trimmed.startsWith("[Merger]") || trimmed.startsWith("[VideoRemuxer]")) {
    return {
      percent: 99,
      speed: null,
      eta: null,
      phase: "merging",
    };
  }

  if (trimmed.startsWith("[ExtractAudio]") || trimmed.startsWith("[FFmpegExtractAudio]")) {
    return {
      percent: 99,
      speed: null,
      eta: null,
      phase: "converting",
    };
  }

  return null;
}

export function parseFinalFilePathLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("ALLARDN_FILE|")) return null;
  const filePath = trimmed.slice("ALLARDN_FILE|".length).trim();
  return filePath.length > 0 ? filePath : null;
}

import path from "node:path";

const UNSAFE_FILENAME_RE = /[^a-zA-Z0-9._-]/g;

/**
 * Produces a strictly safe single-segment filename for Content-Disposition headers.
 */
export function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, "/"));
  const cleaned = base
    .replace(/\x00/g, "")
    .replace(/\.\./g, ".")
    .replace(UNSAFE_FILENAME_RE, "_")
    .replace(/^_+/, "")
    .slice(0, 180);

  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".."
    ? cleaned
    : "download.bin";
}

/**
 * Resolves a filename strictly inside downloadsDir, blocking path traversal,
 * null bytes, nested paths, and drive-letter escapes.
 */
export function resolveSafeDownloadPath(
  downloadsDir: string,
  fileName: string
): string | null {
  if (!fileName || fileName.includes("\0")) {
    return null;
  }

  if (fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")) {
    return null;
  }

  if (path.basename(fileName) !== fileName) {
    return null;
  }

  const root = path.resolve(downloadsDir);
  const resolved = path.resolve(root, fileName);
  const relative = path.relative(root, resolved);

  if (
    relative.length === 0 ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    return null;
  }

  return resolved;
}

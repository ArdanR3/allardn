import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Platform } from "@allardn/shared";

export interface PlatformCookiesConfig {
  cookiesDir?: string;
  legacyCookiesFilePath?: string;
  fileExists?: (filePath: string) => boolean;
}

export interface TempCookieOptions {
  tempDir?: string;
}

export function getDefaultTempCookiesDir(): string {
  return path.join(os.tmpdir(), "allardn-cookies");
}

/**
 * Resolves isolated Netscape cookies.txt per platform:
 * - Looks up `<COOKIES_DIR>/<platform>.txt` first (e.g. cookies/youtube.txt, cookies/tiktok.txt).
 * - For TikTok: strictly isolated! Never falls back to legacy `COOKIES_FILE_PATH`
 *   (which is commonly a YouTube/Google cookies file that triggers TikTok 403 blocks).
 * - For other platforms: falls back to legacy `COOKIES_FILE_PATH` only if no platform file exists.
 */
export function resolveCookiesForPlatform(
  platform: Platform,
  config?: PlatformCookiesConfig
): string | undefined {
  const exists = config?.fileExists ?? fs.existsSync;
  const cookiesDir = config?.cookiesDir?.trim();

  if (cookiesDir) {
    const candidate = path.join(cookiesDir, `${platform}.txt`);
    if (exists(candidate)) {
      return candidate;
    }
  }

  // Never send legacy generic/YouTube cookies to TikTok
  if (platform === "tiktok") {
    return undefined;
  }

  const legacy = config?.legacyCookiesFilePath?.trim();
  if (legacy && exists(legacy)) {
    return legacy;
  }

  return undefined;
}

/**
 * Copies a source Netscape cookie file into an isolated per-invocation temp file
 * (`/tmp/allardn-cookies/<uuid>.txt`, mode 0600) so:
 * 1. Child processes (`yt-dlp` / `gallery-dl`) never mutate or corrupt the original cookie file.
 * 2. Parallel workers never race or overwrite each other's cookie file.
 * 3. Read-only Docker mounts (`./cookies:/app/cookies:ro`) work cleanly without EROFS errors.
 *
 * If `sourceCookiePath` is unset, missing, or unreadable, safely invokes `fn(undefined)`.
 */
export async function withTempCookieFile<T>(
  sourceCookiePath: string | undefined,
  fn: (tempCookiePath?: string) => Promise<T>,
  options?: TempCookieOptions
): Promise<T> {
  const trimmed = sourceCookiePath?.trim();
  if (!trimmed) {
    return fn(undefined);
  }

  let content: Buffer;
  try {
    content = await fsp.readFile(trimmed);
  } catch {
    // Missing or unreadable cookie file must not break cookie-less extraction
    return fn(undefined);
  }

  const tempDir = path.resolve(options?.tempDir?.trim() || getDefaultTempCookiesDir());
  await fsp.mkdir(tempDir, { recursive: true, mode: 0o700 });

  const tempPath = path.join(tempDir, `${crypto.randomUUID()}.txt`);
  await fsp.writeFile(tempPath, content, { mode: 0o600 });
  await fsp.chmod(tempPath, 0o600).catch(() => undefined);

  try {
    return await fn(tempPath);
  } finally {
    await fsp.unlink(tempPath).catch(() => undefined);
  }
}

/**
 * Sweeps any leftover temporary cookie files in `/tmp/allardn-cookies/`
 * (for example after an abrupt server crash or SIGKILL).
 */
export async function cleanupStaleTempCookies(tempDir?: string): Promise<number> {
  const targetDir = path.resolve(tempDir?.trim() || getDefaultTempCookiesDir());
  let removed = 0;

  try {
    const entries = await fsp.readdir(targetDir);
    for (const name of entries) {
      if (!name.endsWith(".txt")) continue;
      const fullPath = path.join(targetDir, name);
      try {
        const st = await fsp.stat(fullPath);
        if (st.isFile()) {
          await fsp.unlink(fullPath);
          removed += 1;
        }
      } catch {
        // Ignore vanished or inaccessible entry
      }
    }
  } catch {
    // Temp directory does not exist yet
  }

  return removed;
}

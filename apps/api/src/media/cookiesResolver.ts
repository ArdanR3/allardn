import fs from "node:fs";
import path from "node:path";
import type { Platform } from "@allardn/shared";

export interface PlatformCookiesConfig {
  cookiesDir?: string;
  legacyCookiesFilePath?: string;
  fileExists?: (filePath: string) => boolean;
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

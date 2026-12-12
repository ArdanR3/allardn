import { describe, expect, it } from "vitest";
import { validateMediaUrl } from "@allardn/shared";

describe("validateMediaUrl", () => {
  it("accepts valid URLs across all 5 supported platforms", () => {
    const cases = [
      { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ#t=10", platform: "youtube" },
      { url: "https://youtu.be/dQw4w9WgXcQ", platform: "youtube" },
      { url: "https://music.youtube.com/watch?v=abc123", platform: "youtube" },
      { url: "https://www.tiktok.com/@creator/video/1234567890", platform: "tiktok" },
      { url: "https://vt.tiktok.com/ZSNabcdef/", platform: "tiktok" },
      { url: "https://www.instagram.com/reel/CxYz12345/", platform: "instagram" },
      { url: "https://x.com/user/status/1234567890", platform: "x" },
      { url: "https://mobile.twitter.com/user/status/1234567890", platform: "x" },
      { url: "https://fb.watch/abc123xyz/", platform: "facebook" },
      { url: "https://web.facebook.com/watch/?v=987654321", platform: "facebook" },
    ] as const;

    for (const item of cases) {
      const result = validateMediaUrl(item.url);
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.platform).toBe(item.platform);
        expect(result.normalizedUrl).not.toContain("#");
      }
    }
  });

  it("rejects CLI flag injections starting with '-'", () => {
    for (const bad of ["-o /tmp/pwn", "--exec=whoami", "-a https://youtube.com/watch?v=1"]) {
      const result = validateMediaUrl(bad);
      expect(result.valid).toBe(false);
    }
  });

  it("rejects credentials, SSRF targets, localhost, and raw IPs", () => {
    const badUrls = [
      "https://user:pass@www.youtube.com/watch?v=abc",
      "https://@www.youtube.com/watch?v=abc",
      "http://127.0.0.1/watch?v=abc",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/video",
      "http://localhost/video",
      "https://www.youtube.com:8443/watch?v=abc",
    ];

    for (const bad of badUrls) {
      const result = validateMediaUrl(bad);
      expect(result.valid).toBe(false);
    }
  });

  it("rejects disallowed protocols, whitespace, and non-whitelisted domains", () => {
    const badUrls = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://youtube.com/file.mp4",
      "https://youtube.com/watch?v=1 --exec calc",
      "https://evil.com/watch?v=1",
      "https://notyoutube.com/watch?v=1",
      "https://youtube.com.evil.com/watch?v=1",
      "",
    ];

    for (const bad of badUrls) {
      const result = validateMediaUrl(bad);
      expect(result.valid).toBe(false);
    }
  });
});

import { describe, expect, it } from "vitest";
import {
  isAllowedCorsOrigin,
  isPrivateOrTailscaleOrigin,
} from "../../apps/api/src/config.js";
import { resolveApiBaseUrl } from "../../apps/web/src/lib/apiClient.js";

describe("resolveApiBaseUrl (browser auto-host & SSR fallback)", () => {
  it("uses explicit NEXT_PUBLIC_API_URL when set and not 'auto'", () => {
    expect(
      resolveApiBaseUrl("https://api.allardn.example/", {
        protocol: "http:",
        hostname: "100.88.12.34",
      })
    ).toBe("https://api.allardn.example");
  });

  it("derives host:4000 from browser location when empty or 'auto'", () => {
    expect(
      resolveApiBaseUrl("", { protocol: "http:", hostname: "100.64.10.5" })
    ).toBe("http://100.64.10.5:4000");

    expect(
      resolveApiBaseUrl("auto", { protocol: "https:", hostname: "192.168.1.42" })
    ).toBe("https://192.168.1.42:4000");

    expect(
      resolveApiBaseUrl("  AUTO ", { protocol: "http:", hostname: "localhost" })
    ).toBe("http://localhost:4000");
  });

  it("falls back to http://localhost:4000 during SSR when browser location is absent", () => {
    expect(resolveApiBaseUrl("", null)).toBe("http://localhost:4000");
    expect(resolveApiBaseUrl("auto", undefined)).toBe("http://localhost:4000");
    expect(resolveApiBaseUrl(undefined, null)).toBe("http://localhost:4000");
  });
});

describe("Tailscale & Private LAN CORS origin validator", () => {
  it("allows Tailscale CGNAT (100.64.0.0/10) and RFC1918 private LAN origins on port 3000", () => {
    const allowed = [
      "http://100.64.0.1:3000",
      "http://100.100.55.12:3000",
      "https://100.127.255.254:3000",
      "http://192.168.1.25:3000",
      "http://10.0.0.8:3000",
      "http://172.16.0.5:3000",
      "http://172.31.255.10:3000",
    ];

    for (const origin of allowed) {
      expect(isPrivateOrTailscaleOrigin(origin)).toBe(true);
      expect(isAllowedCorsOrigin(origin, "http://localhost:3000")).toBe(true);
    }
  });

  it("rejects non-3000 ports, public IPs, out-of-range subnets, and unknown domains", () => {
    const blocked = [
      "http://100.64.0.1:4000",
      "http://100.64.0.1:8080",
      "http://100.64.0.1",
      "http://100.63.255.254:3000",
      "http://100.128.0.1:3000",
      "http://172.15.0.1:3000",
      "http://172.32.0.1:3000",
      "http://8.8.8.8:3000",
      "https://evil.example.com:3000",
      "ftp://100.64.0.1:3000",
      "http://user:pass@100.64.0.1:3000",
    ];

    for (const origin of blocked) {
      expect(isPrivateOrTailscaleOrigin(origin)).toBe(false);
      expect(isAllowedCorsOrigin(origin, "http://localhost:3000")).toBe(false);
    }
  });

  it("still respects explicit CORS_ORIGIN values and wildcard '*'", () => {
    expect(isAllowedCorsOrigin("http://localhost:3000", "http://localhost:3000")).toBe(true);
    expect(
      isAllowedCorsOrigin("https://media.internal", "http://localhost:3000,https://media.internal")
    ).toBe(true);
    expect(isAllowedCorsOrigin("https://any.example", "*")).toBe(true);
  });
});

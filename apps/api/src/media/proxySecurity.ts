import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import tls from "node:tls";

export const ALLOWED_YOUTUBE_PROXY_PROTOCOLS = new Set([
  "http:",
  "https:",
  "socks5:",
  "socks5h:",
]);

const UNSAFE_PROXY_CHARS_RE = /[\x00-\x1F\x7F\s'"\\]/;
const GENERIC_URL_CREDENTIALS_RE =
  /((?:https?|socks5h?|socks4a?):\/\/)([^/\s@'"]+@)/gi;

const YOUTUBE_HOST_SUFFIXES = [
  "youtube.com",
  "youtu.be",
  "googlevideo.com",
  "ytimg.com",
  "ggpht.com",
  "youtube-nocookie.com",
];

/**
 * Redacts embedded credentials (user:pass@) from any HTTP/HTTPS/SOCKS proxy URL
 * or child-process error message so proxy secrets never appear in logs, job state,
 * or API responses.
 */
export function redactProxyCredentials(text: string, knownProxyUrl?: string): string {
  if (!text) return text;
  let result = text;

  const trimmedProxy = knownProxyUrl?.trim();
  if (trimmedProxy) {
    try {
      const parsed = new URL(trimmedProxy);
      if (parsed.username !== "" || parsed.password !== "") {
        const maskedUrl = `${parsed.protocol}//***:***@${parsed.host}`;
        const rawNormalized = trimmedProxy.replace(/\/+$/, "");
        result = result.split(trimmedProxy).join(maskedUrl);
        result = result.split(rawNormalized).join(maskedUrl);

        const decodedUser = decodeURIComponent(parsed.username);
        const decodedPass = decodeURIComponent(parsed.password);
        const authPairs = new Set<string>([
          `${parsed.username}:${parsed.password}`,
          `${decodedUser}:${decodedPass}`,
        ]);
        for (const pair of authPairs) {
          if (pair.length > 1) {
            result = result.split(pair).join("***:***");
          }
        }
        if (parsed.password.length >= 4) {
          result = result.split(parsed.password).join("***");
        }
        if (decodedPass.length >= 4) {
          result = result.split(decodedPass).join("***");
        }
      }
    } catch {
      // Fallback to generic regex below
    }
  }

  return result.replace(GENERIC_URL_CREDENTIALS_RE, "$1***:***@");
}

/**
 * Strictly validates YOUTUBE_PROXY_URL for startup/config validation.
 * Accepts only valid `http://`, `https://`, `socks5://`, or `socks5h://` URLs.
 * Returns `undefined` when empty; throws a credential-redacted Error when invalid.
 */
export function validateYoutubeProxyUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;

  if (UNSAFE_PROXY_CHARS_RE.test(trimmed)) {
    throw new Error(
      "YOUTUBE_PROXY_URL tidak valid: mengandung spasi, tanda kutip, atau karakter kontrol."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `YOUTUBE_PROXY_URL tidak valid (${redactProxyCredentials(trimmed)}). Gunakan format http://, https://, socks5://, atau socks5h://.`
    );
  }

  if (!ALLOWED_YOUTUBE_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Skema YOUTUBE_PROXY_URL '${parsed.protocol}' tidak didukung. Gunakan http://, https://, socks5://, atau socks5h://.`
    );
  }

  if (!parsed.hostname) {
    throw new Error("YOUTUBE_PROXY_URL tidak valid: hostname proxy kosong.");
  }

  if (
    (parsed.pathname !== "" && parsed.pathname !== "/") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      "YOUTUBE_PROXY_URL tidak valid: hanya skema, kredensial opsional, host, dan port yang diizinkan."
    );
  }

  const normalized = parsed.toString().replace(/\/+$/, "");
  return normalized;
}

/**
 * Non-throwing helper for defensive argument builders.
 * Returns normalized proxy URL if valid, otherwise `undefined`.
 */
export function normalizeYoutubeProxyUrl(raw: string | undefined): string | undefined {
  try {
    return validateYoutubeProxyUrl(raw);
  } catch {
    return undefined;
  }
}

export function isHttpProxyScheme(proxyUrl: string): boolean {
  try {
    const parsed = new URL(proxyUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Returns true if the URL targets YouTube or GoogleVideo media/thumbnail CDNs.
 */
export function isYouTubeDomainUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return YOUTUBE_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
  } catch {
    return false;
  }
}

function defaultPortForProtocol(protocol: string): number {
  if (protocol === "https:") return 443;
  if (protocol === "socks5:" || protocol === "socks5h:") return 1080;
  return 80;
}

function buildProxyAuthHeader(proxyUrl: URL): string | undefined {
  if (proxyUrl.username === "" && proxyUrl.password === "") return undefined;
  const user = decodeURIComponent(proxyUrl.username);
  const pass = decodeURIComponent(proxyUrl.password);
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

class SocketByteReader {
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;
  private failure: Error | null = null;
  private waiters: Array<{
    needed: number;
    resolve: (buf: Buffer) => void;
    reject: (err: Error) => void;
  }> = [];

  constructor(private readonly socket: net.Socket) {
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private onData = (chunk: Buffer) => {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.flushWaiters();
  };

  private onError = (err: Error) => {
    this.failure = err;
    this.flushWaiters();
  };

  private onClose = () => {
    this.ended = true;
    this.flushWaiters();
  };

  private flushWaiters() {
    while (this.waiters.length > 0) {
      const next = this.waiters[0]!;
      if (this.buffer.length >= next.needed) {
        this.waiters.shift();
        const slice = this.buffer.subarray(0, next.needed);
        this.buffer = this.buffer.subarray(next.needed);
        next.resolve(slice);
      } else if (this.failure) {
        this.waiters.shift();
        next.reject(this.failure);
      } else if (this.ended) {
        this.waiters.shift();
        next.reject(new Error("Koneksi SOCKS5 proxy terputus saat handshake."));
      } else {
        break;
      }
    }
  }

  public readExact(bytes: number): Promise<Buffer> {
    if (this.buffer.length >= bytes) {
      const slice = this.buffer.subarray(0, bytes);
      this.buffer = this.buffer.subarray(bytes);
      return Promise.resolve(slice);
    }
    if (this.failure) return Promise.reject(this.failure);
    if (this.ended) {
      return Promise.reject(new Error("Koneksi SOCKS5 proxy terputus saat handshake."));
    }
    return new Promise<Buffer>((resolve, reject) => {
      this.waiters.push({ needed: bytes, resolve, reject });
    });
  }

  public detach(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
    if (this.buffer.length > 0) {
      this.socket.unshift(this.buffer);
      this.buffer = Buffer.alloc(0);
    }
  }
}

async function openSocks5Tunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  const proxyPort = proxyUrl.port
    ? Number.parseInt(proxyUrl.port, 10)
    : defaultPortForProtocol(proxyUrl.protocol);

  const socket = net.connect({ host: proxyUrl.hostname, port: proxyPort });

  const onAbort = () => {
    socket.destroy(new Error("Permintaan proxy dibatalkan."));
  };
  if (signal?.aborted) {
    socket.destroy();
    throw new Error("Permintaan proxy dibatalkan.");
  }
  signal?.addEventListener("abort", onAbort, { once: true });

  const reader = new SocketByteReader(socket);

  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("error", (err) => reject(err));
    });

    const hasAuth = proxyUrl.username !== "" || proxyUrl.password !== "";
    const greeting = hasAuth
      ? Buffer.from([0x05, 0x02, 0x00, 0x02])
      : Buffer.from([0x05, 0x01, 0x00]);
    socket.write(greeting);

    const methodReply = await reader.readExact(2);
    if (methodReply[0] !== 0x05) {
      throw new Error("Respons handshake SOCKS5 tidak valid.");
    }
    const chosenMethod = methodReply[1];
    if (chosenMethod === 0xff) {
      throw new Error("Server SOCKS5 menolak metode autentikasi yang ditawarkan.");
    }

    if (chosenMethod === 0x02) {
      const userBuf = Buffer.from(decodeURIComponent(proxyUrl.username), "utf8");
      const passBuf = Buffer.from(decodeURIComponent(proxyUrl.password), "utf8");
      if (userBuf.length > 255 || passBuf.length > 255) {
        throw new Error("Kredensial SOCKS5 melebihi batas 255 byte.");
      }
      const authPacket = Buffer.concat([
        Buffer.from([0x01, userBuf.length]),
        userBuf,
        Buffer.from([passBuf.length]),
        passBuf,
      ]);
      socket.write(authPacket);
      const authReply = await reader.readExact(2);
      if (authReply[1] !== 0x00) {
        throw new Error("Autentikasi SOCKS5 proxy ditolak.");
      }
    } else if (chosenMethod !== 0x00) {
      throw new Error(`Metode autentikasi SOCKS5 tidak didukung (${chosenMethod}).`);
    }

    // Use ATYP=0x03 (domain name) so DNS resolution stays remote for socks5h:// and works cleanly for hostnames
    const hostBuf = Buffer.from(targetHost, "utf8");
    if (hostBuf.length > 255) {
      throw new Error("Hostname target terlalu panjang untuk SOCKS5.");
    }
    const reqPacket = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
      hostBuf,
      Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
    ]);
    socket.write(reqPacket);

    const head = await reader.readExact(4);
    if (head[0] !== 0x05 || head[1] !== 0x00) {
      throw new Error(`Koneksi SOCKS5 ke target gagal (kode ${head[1]}).`);
    }

    const atyp = head[3];
    if (atyp === 0x01) {
      await reader.readExact(4 + 2);
    } else if (atyp === 0x03) {
      const lenBuf = await reader.readExact(1);
      await reader.readExact((lenBuf[0] ?? 0) + 2);
    } else if (atyp === 0x04) {
      await reader.readExact(16 + 2);
    } else {
      throw new Error(`Tipe alamat respons SOCKS5 tidak dikenal (${atyp}).`);
    }

    reader.detach();
    signal?.removeEventListener("abort", onAbort);
    return socket;
  } catch (err) {
    reader.detach();
    signal?.removeEventListener("abort", onAbort);
    socket.destroy();
    throw err;
  }
}

async function openHttpConnectTunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  const proxyPort = proxyUrl.port
    ? Number.parseInt(proxyUrl.port, 10)
    : defaultPortForProtocol(proxyUrl.protocol);
  const authHeader = buildProxyAuthHeader(proxyUrl);
  const authority = `${targetHost}:${targetPort}`;

  return new Promise<net.Socket>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Permintaan proxy dibatalkan."));
      return;
    }

    const transport = proxyUrl.protocol === "https:" ? https : http;
    const reqHeaders: Record<string, string> = {
      Host: authority,
    };
    if (authHeader) {
      reqHeaders["Proxy-Authorization"] = authHeader;
    }

    const req = transport.request({
      host: proxyUrl.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: authority,
      headers: reqHeaders,
    });

    const onAbort = () => {
      req.destroy(new Error("Permintaan proxy dibatalkan."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    req.once("connect", (res, socket, head) => {
      cleanup();
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`HTTP proxy CONNECT ditolak (HTTP ${res.statusCode ?? "unknown"}).`));
        return;
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      resolve(socket);
    });

    req.once("error", (err) => {
      cleanup();
      reject(err);
    });

    req.end();
  });
}

function incomingMessageToWebResponse(
  res: http.IncomingMessage,
  method: string
): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }

  const status = res.statusCode ?? 502;
  const nullBodyStatus = status === 204 || status === 205 || status === 304;
  if (method.toUpperCase() === "HEAD" || nullBodyStatus) {
    res.resume();
    return new Response(null, { status, statusText: res.statusMessage, headers });
  }

  const webStream = Readable.toWeb(res) as unknown as BodyInit;
  return new Response(webStream, { status, statusText: res.statusMessage, headers });
}

function normalizeInitHeaders(rawHeaders: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders) return out;
  const headers = new Headers(rawHeaders);
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * Zero-dependency Web Fetch wrapper routing requests through an HTTP, HTTPS,
 * SOCKS5, or SOCKS5H proxy while redacting any proxy credentials on error.
 */
export function createProxyFetch(rawProxyUrl: string): typeof fetch {
  const normalizedProxy = validateYoutubeProxyUrl(rawProxyUrl);
  if (!normalizedProxy) {
    throw new Error("URL proxy kosong.");
  }
  const proxyUrl = new URL(normalizedProxy);
  const isSocks = proxyUrl.protocol === "socks5:" || proxyUrl.protocol === "socks5h:";

  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const targetStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const targetUrl = new URL(targetStr);
    const method = (init?.method ?? "GET").toUpperCase();
    const signal = init?.signal ?? undefined;
    const reqHeaders = normalizeInitHeaders(init?.headers);
    const targetPort = targetUrl.port
      ? Number.parseInt(targetUrl.port, 10)
      : defaultPortForProtocol(targetUrl.protocol);

    try {
      // Plain HTTP target via HTTP/HTTPS proxy uses absolute-URI proxy forwarding
      if (!isSocks && targetUrl.protocol === "http:") {
        const proxyPort = proxyUrl.port
          ? Number.parseInt(proxyUrl.port, 10)
          : defaultPortForProtocol(proxyUrl.protocol);
        const authHeader = buildProxyAuthHeader(proxyUrl);
        if (authHeader) {
          reqHeaders["Proxy-Authorization"] = authHeader;
        }
        reqHeaders["Host"] = targetUrl.host;

        const transport = proxyUrl.protocol === "https:" ? https : http;
        return await new Promise<Response>((resolve, reject) => {
          const req = transport.request(
            {
              host: proxyUrl.hostname,
              port: proxyPort,
              method,
              path: targetUrl.toString(),
              headers: reqHeaders,
              signal,
            },
            (res) => resolve(incomingMessageToWebResponse(res, method))
          );
          req.once("error", reject);
          req.end();
        });
      }

      // Tunnel socket via SOCKS5/SOCKS5H or HTTP CONNECT
      const rawSocket = isSocks
        ? await openSocks5Tunnel(proxyUrl, targetUrl.hostname, targetPort, signal)
        : await openHttpConnectTunnel(proxyUrl, targetUrl.hostname, targetPort, signal);

      const finalSocket: net.Socket =
        targetUrl.protocol === "https:"
          ? tls.connect({
              socket: rawSocket,
              servername: targetUrl.hostname,
            })
        : rawSocket;

      const transport = targetUrl.protocol === "https:" ? https : http;
      return await new Promise<Response>((resolve, reject) => {
        const req = transport.request(
          {
            host: targetUrl.hostname,
            port: targetPort,
            method,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            headers: {
              Host: targetUrl.host,
              ...reqHeaders,
            },
            agent: false,
            createConnection: () => finalSocket,
            signal,
          },
          (res) => resolve(incomingMessageToWebResponse(res, method))
        );
        req.once("error", (err) => {
          finalSocket.destroy();
          reject(err);
        });
        req.end();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(redactProxyCredentials(msg, normalizedProxy));
    }
  }) as typeof fetch;
}

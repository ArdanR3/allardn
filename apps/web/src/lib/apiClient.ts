import type {
  DownloadJob,
  HealthResponse,
  InspectResponse,
  MediaFormat,
  Platform,
} from "@allardn/shared";

const DEFAULT_API_URL = "http://localhost:4000";

export interface BrowserLocationLike {
  protocol: string;
  hostname: string;
}

export function resolveApiBaseUrl(
  configuredUrl: string | undefined,
  browserLocation?: BrowserLocationLike | null
): string {
  const trimmed = configuredUrl?.trim() ?? "";
  if (trimmed.length > 0 && trimmed.toLowerCase() !== "auto") {
    return trimmed.replace(/\/+$/, "");
  }

  if (browserLocation?.protocol && browserLocation?.hostname) {
    const protocol =
      browserLocation.protocol === "https:" ? "https:" : "http:";
    const host = browserLocation.hostname.includes(":")
      ? `[${browserLocation.hostname}]`
      : browserLocation.hostname;
    return `${protocol}//${host}:4000`;
  }

  return DEFAULT_API_URL;
}

export function getApiBaseUrl(): string {
  const loc =
    typeof window !== "undefined" && window.location
      ? { protocol: window.location.protocol, hostname: window.location.hostname }
      : null;
  return resolveApiBaseUrl(process.env.NEXT_PUBLIC_API_URL, loc);
}

export function getJobEventsUrl(jobId: string): string {
  return `${getApiBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}/events`;
}

export function getJobFileUrl(jobId: string): string {
  return `${getApiBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}/file`;
}

export function resolvePreviewAssetUrl(relativeOrAbsolutePath: string): string {
  if (/^https?:\/\//i.test(relativeOrAbsolutePath) || relativeOrAbsolutePath.startsWith("data:")) {
    return relativeOrAbsolutePath;
  }
  const normalized = relativeOrAbsolutePath.startsWith("/")
    ? relativeOrAbsolutePath
    : `/${relativeOrAbsolutePath}`;
  return `${getApiBaseUrl()}${normalized}`;
}

/**
 * Routes external thumbnail URLs (`https://...`) through the anti-hotlink/SSRF-safe
 * `/api/thumbnail?url=...` backend proxy while resolving already-proxied `/api/...` paths directly.
 */
export function getThumbnailProxyUrl(rawUrl: string, platform?: Platform): string {
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const params = new URLSearchParams({ url: trimmed });
    if (platform) params.set("platform", platform);
    return `${getApiBaseUrl()}/api/thumbnail?${params.toString()}`;
  }
  return resolvePreviewAssetUrl(trimmed);
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const data = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | { error?: string }
    | null;

  if (!response.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `Permintaan gagal dengan status HTTP ${response.status}.`;
    throw new Error(message);
  }

  return data as T;
}

export async function fetchHealth(
  options?: { refresh?: boolean; signal?: AbortSignal } | AbortSignal
): Promise<HealthResponse> {
  const isSignal = options instanceof AbortSignal;
  const refresh = !isSignal && Boolean(options?.refresh);
  const signal = isSignal ? options : options?.signal;
  const query = refresh ? "?refresh=1" : "";
  const res = await fetch(`${getApiBaseUrl()}/api/health${query}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  return parseJsonOrThrow<HealthResponse>(res);
}

export async function inspectMedia(
  url: string,
  signal?: AbortSignal
): Promise<InspectResponse> {
  const res = await fetch(`${getApiBaseUrl()}/api/inspect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
    signal,
  });
  return parseJsonOrThrow<InspectResponse>(res);
}

export async function fetchJobs(signal?: AbortSignal): Promise<{
  jobs: DownloadJob[];
  stats: { activeCount: number; queuedCount: number; maxConcurrent: number };
}> {
  const res = await fetch(`${getApiBaseUrl()}/api/jobs`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  return parseJsonOrThrow(res);
}

export async function createDownloadJob(
  url: string,
  format: MediaFormat
): Promise<{ jobId: string; job: DownloadJob }> {
  const res = await fetch(`${getApiBaseUrl()}/api/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, format }),
  });
  return parseJsonOrThrow(res);
}

export async function deleteDownloadJob(jobId: string): Promise<{ deleted: boolean; id: string }> {
  const res = await fetch(`${getApiBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
  });
  return parseJsonOrThrow(res);
}

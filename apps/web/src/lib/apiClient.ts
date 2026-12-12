import type {
  DownloadJob,
  HealthResponse,
  InspectResponse,
  MediaFormat,
} from "@allardn/shared";

const DEFAULT_API_URL = "http://localhost:4000";

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  const base = configured && configured.length > 0 ? configured : DEFAULT_API_URL;
  return base.replace(/\/+$/, "");
}

export function getJobEventsUrl(jobId: string): string {
  return `${getApiBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}/events`;
}

export function getJobFileUrl(jobId: string): string {
  return `${getApiBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}/file`;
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

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch(`${getApiBaseUrl()}/api/health`, {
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

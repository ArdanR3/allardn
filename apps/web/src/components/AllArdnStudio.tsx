"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  isTerminalJobStatus,
  PLATFORMS,
  PLATFORM_LABELS,
  validateMediaUrl,
  type DownloadJob,
  type HealthResponse,
  type InspectResponse,
  type JobProgressEvent,
  type MediaFormat,
} from "@allardn/shared";
import {
  createDownloadJob,
  deleteDownloadJob,
  fetchHealth,
  fetchJobs,
  getApiBaseUrl,
  getJobEventsUrl,
  inspectMedia,
} from "@/lib/apiClient";
import { humanizeInspectError } from "@/lib/formatters";
import { EngineStatusPill } from "./EngineStatusPill";
import { JobQueueList } from "./JobQueueList";
import { MediaPreviewCard } from "./MediaPreviewCard";

export function AllArdnStudio() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [rawUrl, setRawUrl] = useState("");
  const [submitValidationError, setSubmitValidationError] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<InspectResponse | null>(null);
  const [inspectError, setInspectError] = useState<{
    title: string;
    detail: string;
    hint?: string;
  } | null>(null);

  const [submittingJob, setSubmittingJob] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [stats, setStats] = useState({ activeCount: 0, queuedCount: 0, maxConcurrent: 2 });
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const inputRef = useRef<HTMLInputElement>(null);
  const eventSourcesRef = useRef<Map<string, EventSource>>(new Map());

  const liveValidation = useMemo(() => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    return validateMediaUrl(trimmed);
  }, [rawUrl]);

  const detectedPlatform = liveValidation?.valid ? liveValidation.platform : null;
  const inlineError =
    submitValidationError ??
    (liveValidation && !liveValidation.valid ? liveValidation.error : null);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const data = await fetchHealth();
      setHealth(data);
      setHealthError(null);
    } catch (err) {
      setHealth(null);
      setHealthError(err instanceof Error ? err.message : "API tidak terjangkau.");
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const loadJobs = useCallback(async () => {
    try {
      const data = await fetchJobs();
      setJobs(data.jobs);
      setStats(data.stats);
      setQueueError(null);
    } catch {
      // Keep current list if API is temporarily unreachable
    }
  }, []);

  useEffect(() => {
    void loadHealth();
    void loadJobs();
  }, [loadHealth, loadJobs]);

  // Manage live EventSource subscriptions for every active (non-terminal) job
  useEffect(() => {
    const sources = eventSourcesRef.current;
    const activeJobIds = new Set(
      jobs.filter((job) => !isTerminalJobStatus(job.status)).map((job) => job.id)
    );

    // Close streams for jobs that became terminal or were removed
    for (const [id, es] of sources.entries()) {
      if (!activeJobIds.has(id)) {
        es.close();
        sources.delete(id);
      }
    }

    // Open SSE streams for newly active jobs
    for (const jobId of activeJobIds) {
      if (sources.has(jobId)) continue;
      if (typeof window === "undefined" || typeof window.EventSource === "undefined") continue;

      const es = new EventSource(getJobEventsUrl(jobId));
      sources.set(jobId, es);

      es.addEventListener("progress", (rawEvent) => {
        try {
          const payload = JSON.parse((rawEvent as MessageEvent).data) as JobProgressEvent;
          setJobs((prev) =>
            prev.map((item) => {
              if (item.id !== payload.jobId) return item;
              return {
                ...item,
                status: payload.status,
                phase: payload.phase,
                percent: payload.percent,
                speed: payload.speed,
                eta: payload.eta,
                title: payload.title !== undefined ? payload.title : item.title,
                fileName: payload.fileName !== undefined ? payload.fileName : item.fileName,
                fileSizeBytes:
                  payload.fileSizeBytes !== undefined ? payload.fileSizeBytes : item.fileSizeBytes,
                errorMessage:
                  payload.errorMessage !== undefined ? payload.errorMessage : item.errorMessage,
              };
            })
          );

          if (isTerminalJobStatus(payload.status)) {
            es.close();
            sources.delete(jobId);
            void loadJobs();
            void loadHealth();
          }
        } catch {
          // Ignore malformed frame
        }
      });

      es.onerror = () => {
        // Close broken stream and reconcile state via REST
        if (es.readyState === EventSource.CLOSED) {
          sources.delete(jobId);
          void loadJobs();
        }
      };
    }
  }, [jobs, loadHealth, loadJobs]);

  useEffect(() => {
    const sources = eventSourcesRef.current;
    return () => {
      for (const es of sources.values()) {
        es.close();
      }
      sources.clear();
    };
  }, []);

  const handlePaste = async () => {
    setPasteNotice(null);
    setSubmitValidationError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setPasteNotice("Clipboard kosong.");
        return;
      }
      setRawUrl(text.trim());
      setInspectError(null);
      inputRef.current?.focus();
    } catch {
      setPasteNotice("Akses clipboard ditolak browser. Gunakan Ctrl+V langsung pada kolom URL.");
      inputRef.current?.focus();
    }
  };

  const handleClear = () => {
    setRawUrl("");
    setSubmitValidationError(null);
    setPasteNotice(null);
    setInspectResult(null);
    setInspectError(null);
    inputRef.current?.focus();
  };

  const handleInspectSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setPasteNotice(null);
    setInspectError(null);
    setQueueError(null);

    const validated = validateMediaUrl(rawUrl);
    if (!validated.valid) {
      setSubmitValidationError(validated.error);
      inputRef.current?.focus();
      return;
    }

    setSubmitValidationError(null);
    setInspecting(true);
    setInspectResult(null);

    try {
      const metadata = await inspectMedia(validated.normalizedUrl);
      setInspectResult(metadata);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "Gagal memeriksa media.";
      setInspectError(humanizeInspectError(rawMsg));
    } finally {
      setInspecting(false);
    }
  };

  const handleStartDownload = async (format: MediaFormat) => {
    if (!inspectResult) return;
    setQueueError(null);
    setSubmittingJob(true);
    try {
      const { job } = await createDownloadJob(inspectResult.normalizedUrl, format);
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      void loadJobs();
      void loadHealth();
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : "Gagal memulai job unduhan.");
    } finally {
      setSubmittingJob(false);
    }
  };

  const handleCancelOrDelete = async (jobId: string) => {
    setBusyIds((prev) => new Set(prev).add(jobId));
    try {
      await deleteDownloadJob(jobId);
      const es = eventSourcesRef.current.get(jobId);
      if (es) {
        es.close();
        eventSourcesRef.current.delete(jobId);
      }
      setJobs((prev) => prev.filter((item) => item.id !== jobId));
      void loadJobs();
      void loadHealth();
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : "Gagal memproses penghapusan job.");
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    }
  };

  const handleRetry = async (job: DownloadJob) => {
    setBusyIds((prev) => new Set(prev).add(job.id));
    setQueueError(null);
    try {
      const { job: nextJob } = await createDownloadJob(job.url, job.format);
      setJobs((prev) => [nextJob, ...prev.filter((item) => item.id !== nextJob.id)]);
      void loadJobs();
      void loadHealth();
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : "Gagal mengulang unduhan.");
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      {/* Top Utility Header */}
      <header className="border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            {/* Precision Tape-Reel / Archiver Geometric Mark */}
            <svg
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <rect width="32" height="32" rx="8" fill="#141413" />
              <circle cx="11.5" cy="16" r="4" stroke="#F4F3EF" strokeWidth="1.75" />
              <circle cx="20.5" cy="16" r="4" stroke="#F4F3EF" strokeWidth="1.75" />
              <circle cx="11.5" cy="16" r="1.25" fill="#D9480F" />
              <circle cx="20.5" cy="16" r="1.25" fill="#D9480F" />
              <path d="M9 22.5H23" stroke="#F4F3EF" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-lg font-bold leading-none text-[var(--ink-primary)]">
                  AllArdn
                </span>
                <span className="font-mono-tech rounded border border-[var(--border-hairline)] bg-[var(--bg-well)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--ink-secondary)]">
                  v0.1
                </span>
              </div>
              <p className="font-mono-tech mt-0.5 text-[10.5px] uppercase tracking-wider text-[var(--ink-muted)]">
                Self-Hosted Media Archiver
              </p>
            </div>
          </div>

          <EngineStatusPill
            health={health}
            loading={healthLoading}
            error={healthError}
            onRefresh={() => void loadHealth()}
          />
        </div>
      </header>

      {/* Single-Page Studio Workspace */}
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
        {/* Command Deck: Smart URL Input */}
        <section
          aria-label="Pemeriksa tautan media"
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 sm:p-6"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="font-display text-2xl font-bold leading-tight text-[var(--ink-primary)] sm:text-[28px]">
                Arsipkan MP4 &amp; MP3 langsung di perangkat lokal.
              </h1>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                Tempel tautan media, pilih resolusi video atau bitrate audio, dan pantau progres
                secara real-time.
              </p>
            </div>
          </div>

          {/* 5 Supported Platforms Indicator Strip */}
          <div
            aria-label="Platform yang didukung"
            className="mt-4 flex flex-wrap items-center gap-1.5"
          >
            {PLATFORMS.map((platform) => {
              const isMatched = detectedPlatform === platform;
              return (
                <span
                  key={platform}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                    isMatched
                      ? "border-[var(--accent-signal)] bg-[var(--accent-signal-soft)] text-[var(--accent-signal-hover)]"
                      : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)]"
                  }`}
                >
                  {isMatched && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full bg-[var(--accent-signal)]"
                    />
                  )}
                  {PLATFORM_LABELS[platform]}
                </span>
              );
            })}
          </div>

          {/* URL Form */}
          <form onSubmit={handleInspectSubmit} noValidate className="mt-4">
            <label
              htmlFor="allardn-url-input"
              className="block text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
            >
              Tautan Media
            </label>

            <div className="mt-1.5 flex flex-col gap-2.5 sm:flex-row">
              <div
                className={`flex min-h-[46px] flex-1 items-center gap-1 rounded-lg border bg-[var(--bg-canvas)] px-2 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--accent-signal)] ${
                  inlineError
                    ? "border-[var(--status-err-fg)]"
                    : detectedPlatform
                      ? "border-[var(--accent-signal)]"
                      : "border-[var(--border-strong)]"
                }`}
              >
                <input
                  ref={inputRef}
                  id="allardn-url-input"
                  name="mediaUrl"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={rawUrl}
                  onChange={(e) => {
                    setRawUrl(e.target.value);
                    setSubmitValidationError(null);
                    setPasteNotice(null);
                  }}
                  aria-invalid={Boolean(inlineError)}
                  aria-describedby={inlineError ? "url-validation-error" : "url-helper-status"}
                  placeholder="https://www.youtube.com/watch?v=... atau tautan TikTok / IG / X / FB"
                  className="font-mono-tech min-w-0 flex-1 bg-transparent py-2.5 pl-1.5 pr-1 text-base text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-none sm:text-sm"
                />

                <div className="flex shrink-0 items-center gap-1">
                  {rawUrl.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClear}
                      className="min-h-[34px] rounded-md px-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-well)] hover:text-[var(--ink-primary)]"
                    >
                      Bersihkan
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handlePaste()}
                    className="min-h-[34px] rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-well)]"
                  >
                    Tempel
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={inspecting}
                className="inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-lg bg-[var(--ink-primary)] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#2c2b29] disabled:cursor-wait disabled:opacity-75"
              >
                {inspecting ? "Memeriksa..." : "Periksa Media"}
              </button>
            </div>

            {/* Inline Status / Validation Message */}
            <div className="mt-2 min-h-[20px]" aria-live="polite">
              {inlineError ? (
                <p
                  id="url-validation-error"
                  role="alert"
                  className="text-xs font-medium text-[var(--status-err-fg)]"
                >
                  {inlineError}
                </p>
              ) : detectedPlatform ? (
                <p
                  id="url-helper-status"
                  className="font-mono-tech text-xs text-[var(--status-ok-fg)]"
                >
                  Platform terdeteksi: {PLATFORM_LABELS[detectedPlatform]} · Siap diperiksa
                </p>
              ) : pasteNotice ? (
                <p id="url-helper-status" className="text-xs text-[var(--ink-secondary)]">
                  {pasteNotice}
                </p>
              ) : (
                <p id="url-helper-status" className="text-xs text-[var(--ink-muted)]">
                  Hanya menerima URL publik https/http dari 5 domain whitelist resmi.
                </p>
              )}
            </div>
          </form>
        </section>

        {/* Inspect Loading Skeleton */}
        {inspecting && (
          <section
            aria-label="Memuat metadata media"
            className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
          >
            <div className="grid grid-cols-1 md:grid-cols-12">
              <div className="aspect-video animate-pulse bg-[var(--bg-well)] md:col-span-5 md:h-full md:min-h-[220px]" />
              <div className="space-y-4 p-6 md:col-span-7">
                <div className="h-3.5 w-36 animate-pulse rounded bg-[var(--bg-well)]" />
                <div className="h-6 w-4/5 animate-pulse rounded bg-[var(--bg-well)]" />
                <div className="grid grid-cols-4 gap-2 pt-2">
                  <div className="h-14 animate-pulse rounded-lg bg-[var(--bg-well)]" />
                  <div className="h-14 animate-pulse rounded-lg bg-[var(--bg-well)]" />
                  <div className="h-14 animate-pulse rounded-lg bg-[var(--bg-well)]" />
                  <div className="h-14 animate-pulse rounded-lg bg-[var(--bg-well)]" />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Inspect Error Box */}
        {inspectError && !inspecting && (
          <section
            role="alert"
            className="rounded-xl border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-4 sm:p-5"
          >
            <h2 className="font-display text-sm font-semibold text-[var(--status-err-fg)]">
              {inspectError.title}
            </h2>
            <p className="font-mono-tech mt-1 text-xs text-[var(--ink-primary)]">
              {inspectError.detail}
            </p>
            {inspectError.hint && (
              <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
                {inspectError.hint}
              </p>
            )}
          </section>
        )}

        {/* Inspected Media Preview & Format Selector */}
        {inspectResult && !inspecting && (
          <MediaPreviewCard
            media={inspectResult}
            submitting={submittingJob}
            onStartDownload={(fmt) => void handleStartDownload(fmt)}
          />
        )}

        {/* Queue-Level Error Banner */}
        {queueError && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-4 py-3 text-xs font-medium text-[var(--status-err-fg)]"
          >
            {queueError}
          </div>
        )}

        {/* Live SSE Queue & History */}
        <JobQueueList
          jobs={jobs}
          stats={stats}
          busyIds={busyIds}
          onCancelOrDelete={(id) => void handleCancelOrDelete(id)}
          onRetry={(job) => void handleRetry(job)}
          onRefresh={() => {
            void loadJobs();
            void loadHealth();
          }}
        />
      </main>

      {/* Studio Privacy & TTL Footer */}
      <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-3.5 text-xs text-[var(--ink-secondary)] sm:px-6">
          <p>File sementara otomatis dibersihkan setiap 60 menit · 100% lokal di perangkat Anda</p>
          <p className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
            API: {getApiBaseUrl()}
          </p>
        </div>
      </footer>
    </div>
  );
}

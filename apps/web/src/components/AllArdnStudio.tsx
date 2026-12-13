"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { MotionConfig } from "framer-motion";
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
import { formatClockTimecode, humanizeInspectError } from "@/lib/formatters";
import { EngineStatusPill } from "./EngineStatusPill";
import { JobQueueList } from "./JobQueueList";
import { MediaPreviewCard } from "./MediaPreviewCard";
import { StudioMenuOverlay } from "./StudioMenuOverlay";

const PLATFORM_MATRIX = [
  {
    name: "YouTube",
    domains: "youtube.com · youtu.be · music.youtube.com",
    formats: "MP4 · MP3 · Cover HD",
  },
  {
    name: "TikTok",
    domains: "tiktok.com · vm.tiktok.com · vt.tiktok.com",
    formats: "MP4 · MP3 · Photo / ZIP",
  },
  {
    name: "Instagram",
    domains: "instagram.com (Reels, Post, Carousel)",
    formats: "MP4 · MP3 · IMG / ZIP",
  },
  {
    name: "X / Twitter",
    domains: "x.com · twitter.com · mobile.twitter.com",
    formats: "MP4 · MP3 · IMG / ZIP",
  },
  {
    name: "Facebook",
    domains: "facebook.com · fb.watch · m.facebook.com",
    formats: "MP4 · MP3 · IMG / ZIP",
  },
] as const;

export function AllArdnStudio() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState("capture");
  const [timecode, setTimecode] = useState("TC --:--:--");
  const [apiBaseDisplay, setApiBaseDisplay] = useState("http://localhost:4000");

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

  // Live broadcast clock & resolved client API endpoint hydrated cleanly on client (no SSR mismatch)
  useEffect(() => {
    setApiBaseDisplay(getApiBaseUrl());
    const updateClock = () => setTimecode(formatClockTimecode(new Date()));
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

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
      // Retain last known queue state if API temporarily unavailable
    }
  }, []);

  useEffect(() => {
    void loadHealth();
    void loadJobs();
  }, [loadHealth, loadJobs]);

  // Manage real-time SSE EventSource subscriptions for non-terminal jobs
  useEffect(() => {
    const sources = eventSourcesRef.current;
    const activeJobIds = new Set(
      jobs.filter((job) => !isTerminalJobStatus(job.status)).map((job) => job.id)
    );

    for (const [id, es] of sources.entries()) {
      if (!activeJobIds.has(id)) {
        es.close();
        sources.delete(id);
      }
    }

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
                mediaKind: payload.mediaKind ?? item.mediaKind,
                photoCount:
                  payload.photoCount !== undefined ? payload.photoCount : item.photoCount,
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

  const handleNavigate = (sectionId: string) => {
    setActiveSection(sectionId);
    const el = document.getElementById(sectionId);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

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
    <MotionConfig reducedMotion="user">
      <div className="relative flex min-h-screen bg-[var(--bg-void)] text-[var(--ink-primary)]">
        {/* Single Deliberate Crimson Studio Atmosphere Wash (top-right focal lighting) */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_55%_70%_at_86%_0%,rgba(208,9,52,0.22),transparent_70%)]"
        />

        {/* Desktop Left Persistent Vertical Studio Rail (dropped on mobile) */}
        <aside
          aria-hidden="true"
          className="sticky top-0 hidden h-screen w-11 shrink-0 flex-col items-center justify-between border-r border-[var(--border-hairline)] bg-[var(--bg-void)]/90 py-5 lg:flex"
        >
          <span className="font-mono-tech writing-vertical-rl rotate-180 rounded border border-[var(--border-strong)] px-1 py-2 text-[10px] tracking-widest text-[var(--ink-secondary)]">
            {timecode}
          </span>
          <span className="h-16 w-[2px] bg-[var(--accent-crimson)]" />
          <span className="font-mono-tech writing-vertical-rl rotate-180 rounded-full border border-[var(--border-hairline)] px-1 py-2.5 text-[10px] tracking-widest text-[var(--ink-muted)]">
            ALLARDN · 02
          </span>
        </aside>

        {/* Main Studio Column */}
        <div className="relative z-10 flex min-w-0 flex-1 flex-col">
          {/* Top Broadcast Chrome (sticky on desktop; static on small mobile so tall 2-row chrome never eats viewport) */}
          <header className="relative z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-void)]/95 backdrop-blur-sm sm:sticky sm:top-0">
            <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
              <div className="flex items-center gap-3">
                <svg
                  width="32"
                  height="32"
                  viewBox="0 0 32 32"
                  fill="none"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect width="32" height="32" rx="8" fill="#121015" />
                  <rect
                    x="0.75"
                    y="0.75"
                    width="30.5"
                    height="30.5"
                    rx="7.25"
                    stroke="#D00934"
                    strokeWidth="1.5"
                  />
                  <circle cx="11.5" cy="15.5" r="3.75" stroke="#FFFFFF" strokeWidth="1.6" />
                  <circle cx="20.5" cy="15.5" r="3.75" stroke="#FFFFFF" strokeWidth="1.6" />
                  <circle cx="11.5" cy="15.5" r="1.3" fill="#D00934" />
                  <circle cx="20.5" cy="15.5" r="1.3" fill="#D00934" />
                  <path
                    d="M9 22.5H23"
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>

                <div>
                  <div className="flex items-center gap-2.5">
                    <span className="font-display text-lg font-bold leading-none text-white">
                      AllArdn
                    </span>
                    <span
                      aria-label="Live studio timecode"
                      className="font-mono-tech rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                    >
                      {timecode}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <EngineStatusPill
                  health={health}
                  loading={healthLoading}
                  error={healthError}
                  onRefresh={() => void loadHealth()}
                />

                {/* High-Contrast Sweet Justice-inspired Capsule Menu Button */}
                <button
                  type="button"
                  aria-expanded={menuOpen}
                  aria-haspopup="dialog"
                  onClick={() => setMenuOpen(true)}
                  className="inline-flex min-h-[38px] items-center gap-2 rounded-full bg-white py-1 pl-1.5 pr-4 text-xs font-bold tracking-wide text-[var(--ink-dark)] transition-transform hover:bg-[#f2edf0] active:scale-[0.96]"
                >
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-crimson)] text-white"
                  >
                    <svg width="12" height="10" viewBox="0 0 12 10" fill="none">
                      <path
                        d="M1 1.5H11M1 5H11M1 8.5H11"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                  <span>Menu</span>
                </button>
              </div>
            </div>
          </header>

          {/* Studio Workspace */}
          <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-7 px-4 py-8 sm:px-6 sm:py-10">
            {/* Hero Statement + Above-the-Fold Capture Deck */}
            <section id="capture" aria-label="Capture Workspace" className="scroll-mt-24">
              <div className="max-w-3xl">
                <h1 className="font-display text-[36px] font-bold leading-[1.02] tracking-[-0.04em] text-white sm:text-6xl sm:leading-[0.96]">
                  Arsip media lokal,
                  <br />
                  <span className="relative inline-block">
                    tanpa kompromi.
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 280 12"
                      fill="none"
                      preserveAspectRatio="none"
                      className="mt-1 block h-2.5 w-full"
                    >
                      <path
                        d="M2 8.5C72 3 195 2.5 278 7"
                        stroke="#D00934"
                        strokeWidth="4.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                </h1>
                <p className="mt-3 max-w-xl text-sm leading-relaxed text-[var(--ink-secondary)] sm:text-base">
                  Unduh video MP4, audio MP3, serta foto &amp; carousel IMG/ZIP langsung di
                  perangkat Anda dari 5 platform resmi.
                </p>
              </div>

              {/* Smart URL Capture Console */}
              <div className="mt-6 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 sm:p-5">
                {/* 5 Supported Platform Indicators */}
                <div
                  aria-label="Platform yang didukung"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {PLATFORMS.map((platform) => {
                    const isMatched = detectedPlatform === platform;
                    return (
                      <span
                        key={platform}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                          isMatched
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)] text-white"
                            : "border-[var(--border-hairline)] bg-[var(--bg-well)] text-[var(--ink-secondary)]"
                        }`}
                      >
                        {isMatched && (
                          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-white" />
                        )}
                        {PLATFORM_LABELS[platform]}
                      </span>
                    );
                  })}
                </div>

                {/* Flex URL Input Bar (Zero Overlap at 390px and 1440px) */}
                <form onSubmit={handleInspectSubmit} noValidate className="mt-4">
                  <label
                    htmlFor="allardn-url-input"
                    className="font-mono-tech block text-[11px] font-medium uppercase tracking-wider text-[var(--ink-secondary)]"
                  >
                    Tautan Video, Audio, atau Foto / Carousel
                  </label>

                  <div className="mt-2 flex flex-col gap-2.5 sm:flex-row">
                    <div
                      className={`flex min-h-[48px] flex-1 items-center gap-1.5 rounded-lg border bg-[var(--bg-void)] px-2.5 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--accent-rose)] ${
                        inlineError
                          ? "border-[var(--status-err-fg)]"
                          : detectedPlatform
                            ? "border-[var(--accent-crimson)]"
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
                        placeholder="https://www.instagram.com/p/... atau YouTube / TikTok / X / FB"
                        className="font-mono-tech min-w-0 flex-1 bg-transparent py-2.5 pl-1 pr-1 text-base text-white placeholder:text-[var(--ink-muted)] focus-visible:outline-none sm:text-sm"
                      />

                      <div className="flex shrink-0 items-center gap-1">
                        {rawUrl.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClear}
                            className="min-h-[34px] rounded px-2 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-well)] hover:text-white"
                          >
                            Bersihkan
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handlePaste()}
                          className="min-h-[34px] rounded border border-[var(--border-strong)] bg-[var(--bg-well)] px-2.5 text-xs font-semibold text-white transition-colors hover:border-white/40"
                        >
                          Tempel
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={inspecting}
                      className="inline-flex min-h-[48px] shrink-0 items-center justify-center rounded-lg bg-[var(--accent-crimson)] px-6 py-2.5 text-sm font-bold text-white transition-all hover:bg-[var(--accent-crimson-hover)] active:scale-[0.97] disabled:cursor-wait disabled:opacity-75"
                    >
                      {inspecting ? "Memeriksa..." : "Periksa Media"}
                    </button>
                  </div>

                  {/* Inline Validation & Status Region */}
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
              </div>
            </section>

            {/* Inspect Skeleton */}
            {inspecting && (
              <section
                aria-label="Memuat metadata media"
                className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              >
                <div className="grid grid-cols-1 md:grid-cols-12">
                  <div className="aspect-video animate-pulse bg-[var(--bg-well)] md:col-span-5 md:h-full md:min-h-[220px]" />
                  <div className="space-y-4 p-6 md:col-span-7">
                    <div className="h-3.5 w-36 animate-pulse rounded bg-[var(--bg-well)]" />
                    <div className="h-6 w-4/5 animate-pulse rounded bg-[var(--bg-well)]" />
                    <div className="grid grid-cols-3 gap-2 pt-2">
                      <div className="h-14 animate-pulse rounded bg-[var(--bg-well)]" />
                      <div className="h-14 animate-pulse rounded bg-[var(--bg-well)]" />
                      <div className="h-14 animate-pulse rounded bg-[var(--bg-well)]" />
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Inspect Error Callout */}
            {inspectError && !inspecting && (
              <section
                role="alert"
                className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-4 sm:p-5"
              >
                <h2 className="font-display text-sm font-bold text-[var(--status-err-fg)]">
                  {inspectError.title}
                </h2>
                <p className="font-mono-tech mt-1 text-xs text-white">{inspectError.detail}</p>
                {inspectError.hint && (
                  <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {inspectError.hint}
                  </p>
                )}
              </section>
            )}

            {/* Broadcast Media Preview & 3-Tab Format Console */}
            {inspectResult && !inspecting && (
              <MediaPreviewCard
                media={inspectResult}
                submitting={submittingJob}
                onStartDownload={(fmt) => void handleStartDownload(fmt)}
              />
            )}

            {queueError && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-4 py-3 text-xs font-medium text-[var(--status-err-fg)]"
              >
                {queueError}
              </div>
            )}

            {/* Live SSE Queue & Archive Tracklist */}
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

            {/* Studio Reference Strip (Targets for Overlay Menu Anchors) */}
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <section
                id="platforms"
                aria-label="Supported Platforms"
                className="scroll-mt-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5"
              >
                <h2 className="font-display text-base font-bold text-white">
                  Supported Platforms
                </h2>
                <ul className="mt-3 divide-y divide-dotted divide-[var(--border-hairline)] text-xs">
                  {PLATFORM_MATRIX.map((row) => (
                    <li
                      key={row.name}
                      className="flex items-start justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-semibold text-white">{row.name}</span>
                        <p className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                          {row.domains}
                        </p>
                      </div>
                      <span className="font-mono-tech shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--bg-well)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]">
                        {row.formats}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <section
                id="setup-guide"
                aria-label="Setup dan Cookies Guide"
                className="scroll-mt-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5"
              >
                <h2 className="font-display text-base font-bold text-white">
                  Setup &amp; Cookies Guide
                </h2>
                <div className="mt-3 space-y-3 text-xs leading-relaxed text-[var(--ink-secondary)]">
                  <div>
                    <p className="font-semibold text-white">1. Jalankan penuh lewat Docker</p>
                    <pre className="font-mono-tech mt-1.5 overflow-x-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-void)] px-3 py-2 text-[11.5px] text-white">
                      docker compose up --build
                    </pre>
                  </div>
                  <div>
                    <p className="font-semibold text-white">
                      2. Konten privat / Reels / batas usia (opsional)
                    </p>
                    <p className="mt-1">
                      Simpan cookie format Netscape sebagai{" "}
                      <code className="font-mono-tech text-white">cookies.txt</code> lalu aktifkan
                      mount read-only dan{" "}
                      <code className="font-mono-tech text-white">COOKIES_FILE_PATH</code> di{" "}
                      <code className="font-mono-tech text-white">docker-compose.yml</code>.
                    </p>
                  </div>
                  <div>
                    <p className="font-semibold text-white">3. Perbarui yt-dlp &amp; gallery-dl</p>
                    <pre className="font-mono-tech mt-1.5 overflow-x-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-void)] px-3 py-2 text-[11.5px] text-white">
                      docker compose build --no-cache api
                    </pre>
                  </div>
                </div>
              </section>
            </div>
          </main>

          {/* Studio Footer */}
          <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]">
            <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-[var(--ink-secondary)] sm:px-6">
              <p>File sementara otomatis dibersihkan setiap 60 menit · 100% lokal di perangkat Anda</p>
              <p className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                API: {apiBaseDisplay}
              </p>
            </div>
          </footer>
        </div>

        {/* Animated Fullscreen / Inset Studio Overlay Menu */}
        <StudioMenuOverlay
          open={menuOpen}
          activeSection={activeSection}
          health={health}
          onClose={() => setMenuOpen(false)}
          onNavigate={handleNavigate}
        />
      </div>
    </MotionConfig>
  );
}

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
import type { ShowcaseAssetItem } from "@/lib/showcaseData";
import { BroadcastLeftRail, type StudioTheme } from "./BroadcastLeftRail";
import { BroadcastStatusBar } from "./BroadcastStatusBar";
import {
  DiagonalVectorWipe,
  type DiagonalWipeState,
} from "./DiagonalVectorWipe";
import { EngineStatusPill } from "./EngineStatusPill";
import { JobQueueTable } from "./JobQueueTable";
import { MediaPreviewCard } from "./MediaPreviewCard";
import {
  MediaTheaterModal,
  type TheaterModalPayload,
} from "./MediaTheaterModal";
import { ShowcaseCarousel } from "./ShowcaseCarousel";
import { StudioMenuOverlay } from "./StudioMenuOverlay";

const WIPE_ACCENTS: DiagonalWipeState["accent"][] = ["crimson", "cyan", "amber"];

export function AllArdnStudio() {
  const [theme, setTheme] = useState<StudioTheme>("light");
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState("capture");
  const [timecode, setTimecode] = useState("TC --:--:--");
  const [apiBaseDisplay, setApiBaseDisplay] = useState("http://localhost:4000");

  const [wipe, setWipe] = useState<DiagonalWipeState | null>(null);
  const wipeCounterRef = useRef(0);
  const pendingMidpointActionRef = useRef<(() => void) | null>(null);

  const [theaterPayload, setTheaterPayload] = useState<TheaterModalPayload | null>(null);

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

  // Sync hydrated theme, live clock, and resolved client API endpoint safely after mount
  useEffect(() => {
    const domTheme = document.documentElement.dataset.theme;
    setTheme(domTheme === "dark" ? "dark" : "light");
    setApiBaseDisplay(getApiBaseUrl());

    const updateClock = () => setTimecode(formatClockTimecode(new Date()));
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  const handleToggleTheme = useCallback(() => {
    const next: StudioTheme = theme === "dark" ? "light" : "dark";
    const root = document.documentElement;
    // Suppress color transitions during theme swap so the UI switches crisply without smearing
    root.classList.add("theme-switching");
    root.dataset.theme = next;
    try {
      localStorage.setItem("allardn-theme", next);
    } catch {
      // Ignore storage restrictions
    }
    setTheme(next);
    void root.offsetHeight;
    requestAnimationFrame(() => {
      root.classList.remove("theme-switching");
    });
  }, [theme]);

  const triggerDiagonalWipe = useCallback(
    (label: string, onMidpointAction: () => void) => {
      wipeCounterRef.current += 1;
      const accent = WIPE_ACCENTS[wipeCounterRef.current % WIPE_ACCENTS.length]!;
      pendingMidpointActionRef.current = onMidpointAction;
      setWipe({
        active: true,
        label,
        accent,
        id: wipeCounterRef.current,
      });
    },
    []
  );

  const handleWipeMidpoint = useCallback(() => {
    const action = pendingMidpointActionRef.current;
    pendingMidpointActionRef.current = null;
    action?.();
  }, []);

  const handleWipeComplete = useCallback(() => {
    setWipe(null);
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

  const loadHealth = useCallback(async (refresh = false) => {
    setHealthLoading(true);
    try {
      const data = await fetchHealth({ refresh });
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
                thumbnail: payload.thumbnail !== undefined ? payload.thumbnail : item.thumbnail,
                thumbnailUrl:
                  payload.thumbnailUrl !== undefined
                    ? payload.thumbnailUrl
                    : payload.thumbnail !== undefined
                      ? payload.thumbnail
                      : item.thumbnailUrl,
                durationSeconds:
                  payload.durationSeconds !== undefined
                    ? payload.durationSeconds
                    : item.durationSeconds,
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

  const handleNavigate = useCallback(
    (sectionId: string, wipeLabel: string) => {
      setActiveSection(sectionId);
      triggerDiagonalWipe(wipeLabel, () => {
        const target =
          document.getElementById(sectionId) ??
          document.getElementById("capture");
        target?.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "start" });
      });
    },
    [triggerDiagonalWipe]
  );

  const handleOpenTheater = useCallback(
    (payload: TheaterModalPayload) => {
      triggerDiagonalWipe(payload.mode === "video" ? "THEATER PLAYER" : "LIGHTBOX ZOOM", () => {
        setTheaterPayload(payload);
      });
    },
    [triggerDiagonalWipe]
  );

  const handleCloseTheater = useCallback(() => {
    triggerDiagonalWipe("STUDIO DECK", () => {
      setTheaterPayload(null);
    });
  }, [triggerDiagonalWipe]);

  const handleOpenShowcaseAsset = useCallback(
    (item: ShowcaseAssetItem) => {
      if (item.kind === "video") {
        handleOpenTheater({
          mode: "video",
          title: item.title,
          subtitle: `${item.badge} · ${item.subtitle}`,
          badge: item.badge,
          videoSrc: item.src,
          poster: item.poster,
        });
      } else {
        handleOpenTheater({
          mode: "lightbox",
          title: item.title,
          subtitle: `${item.badge} · ${item.subtitle}`,
          badge: item.badge,
          images: [item.poster],
          initialIndex: 0,
        });
      }
    },
    [handleOpenTheater]
  );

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
      setActiveSection("full-preview");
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
      const bestThumb =
        job.thumbnailUrl ??
        job.thumbnail ??
        inspectResult.thumbnail ??
        inspectResult.preview?.thumbnailUrl ??
        null;
      const enrichedJob: DownloadJob = {
        ...job,
        title: job.title ?? inspectResult.title,
        thumbnail: bestThumb,
        thumbnailUrl: bestThumb,
        durationSeconds: job.durationSeconds ?? inspectResult.durationSeconds,
      };
      setJobs((prev) => [enrichedJob, ...prev.filter((item) => item.id !== job.id)]);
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
      <div className="relative flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:flex-row">
        {/* Permanent Crimson Left Broadcast Rail (Desktop) + Compact Bar (Mobile) */}
        <BroadcastLeftRail
          timecode={timecode}
          theme={theme}
          menuOpen={menuOpen}
          onToggleTheme={handleToggleTheme}
          onToggleMenu={() => setMenuOpen((prev) => !prev)}
          onJumpTop={() => {
            setActiveSection("capture");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />

        {/* Main Editorial Studio Column */}
        <div className="relative z-10 flex min-w-0 flex-1 flex-col">
          {/* Desktop Top Editorial Header Bar */}
          <header className="relative z-20 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 backdrop-blur-sm lg:sticky lg:top-0">
            <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-8 lg:px-10">
              <div className="flex items-center gap-3">
                <span className="font-display text-xl font-bold tracking-[-0.04em] text-[var(--ink-heading)]">
                  AllArdn
                </span>
                <span className="hidden bg-[var(--accent-blush-bg)] px-2.5 py-0.5 font-mono-tech text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[var(--accent-blush-ink)] sm:inline-block">
                  BROADCAST ARCHIVER · V3
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <EngineStatusPill
                  health={health}
                  loading={healthLoading}
                  error={healthError}
                  onRefresh={() => void loadHealth(true)}
                />

                {/* Signature Floating Capsule Menu Trigger (Desktop) */}
                <button
                  type="button"
                  aria-expanded={menuOpen}
                  aria-haspopup="dialog"
                  onClick={() => setMenuOpen(true)}
                  className="hidden min-h-[42px] items-center gap-2.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] py-1 pl-1.5 pr-4 text-xs font-bold tracking-wide text-[var(--ink-primary)] shadow-sm transition-transform hover:border-[var(--accent-crimson)] active:scale-[0.96] lg:inline-flex"
                >
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-crimson-rail)] text-white"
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

          {/* Editorial Main Content */}
          <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12 lg:px-10">
            {/* 1. HERO + SMART URL CAPTURE CONSOLE */}
            <section id="capture" aria-label="Capture Workspace" className="scroll-mt-24">
              <div className="max-w-4xl">
                <span className="inline-block bg-[var(--accent-blush-bg)] px-2.5 py-1 font-mono-tech text-[10px] font-semibold uppercase tracking-[0.11em] text-[var(--accent-blush-ink)] sm:px-3 sm:text-[11px] sm:tracking-[0.16em]">
                  Self-Hosted · 5 Platforms · Fast Archive
                </span>
                <h1 className="font-display mt-4 text-[40px] font-bold leading-[0.95] tracking-[-0.045em] text-[var(--ink-heading)] sm:text-[68px] lg:text-[84px]">
                  Arsip media lokal,
                  <br />
                  <span className="text-[var(--accent-crimson)]">tanpa kompromi.</span>
                </h1>
                <p className="mt-4 max-w-2xl text-sm leading-relaxed text-[var(--ink-secondary)] sm:text-base">
                  Pratinjau thumbnail &amp; galeri carousel cepat sebelum mengunduh MP4, MP3, atau
                  paket foto ZIP secara privat langsung di server Anda.
                </p>
              </div>

              {/* Smart URL Capture Console */}
              <div className="mt-7 border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] sm:p-6">
                {/* 5 Supported Platform Pills */}
                <div
                  aria-label="Platform yang didukung"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {PLATFORMS.map((platform) => {
                    const isMatched = detectedPlatform === platform;
                    return (
                      <span
                        key={platform}
                        className={`inline-flex items-center gap-1.5 border px-2.5 py-1 font-mono-tech text-[11px] font-semibold transition-colors ${
                          isMatched
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)] text-white"
                            : "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)]"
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
                    className="font-mono-tech block text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
                  >
                    Tautan Video, Audio, atau Foto / Carousel
                  </label>

                  <div className="mt-2 flex flex-col gap-2.5 sm:flex-row">
                    <div
                      className={`flex min-h-[50px] flex-1 items-center gap-1.5 border bg-[var(--bg-elevated)] px-3 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--accent-crimson)] ${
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
                        placeholder="Tempel tautan YouTube, TikTok, IG, X, atau FB..."
                        aria-invalid={Boolean(inlineError)}
                        aria-describedby={inlineError ? "url-validation-error" : "url-helper-status"}
                        className="min-w-0 flex-1 truncate bg-transparent py-2.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                      />

                      <div className="flex shrink-0 items-center gap-1.5">
                        {rawUrl && (
                          <button
                            type="button"
                            onClick={handleClear}
                            className="border border-[var(--border-hairline)] bg-[var(--bg-well)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                          >
                            Bersihkan
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handlePaste()}
                          className="border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-crimson)] hover:text-[var(--accent-crimson)]"
                        >
                          Tempel
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={inspecting}
                      className="inline-flex min-h-[50px] shrink-0 items-center justify-center gap-2 rounded-full bg-[var(--accent-crimson)] px-7 py-2.5 text-sm font-bold text-white transition-transform hover:bg-[var(--accent-crimson-hover)] active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span>{inspecting ? "Memeriksa..." : "Periksa Media"}</span>
                      <span aria-hidden="true">→</span>
                    </button>
                  </div>

                  {/* Live Validation / Platform Feedback Row */}
                  <div className="mt-2.5 min-h-[20px] text-xs">
                    {inlineError ? (
                      <p
                        id="url-validation-error"
                        role="alert"
                        className="font-semibold text-[var(--status-err-fg)]"
                      >
                        {inlineError}
                      </p>
                    ) : pasteNotice ? (
                      <p className="text-[var(--status-warn-fg)]">{pasteNotice}</p>
                    ) : detectedPlatform ? (
                      <p
                        id="url-helper-status"
                        className="flex items-center gap-2 font-medium text-[var(--status-ok-fg)]"
                      >
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok-fg)]"
                        />
                        <span>
                          Platform terdeteksi:{" "}
                          <strong className="text-[var(--ink-primary)]">
                            {PLATFORM_LABELS[detectedPlatform]}
                          </strong>{" "}
                          — siap diperiksa &amp; unduh cepat
                        </span>
                      </p>
                    ) : (
                      <p id="url-helper-status" className="text-[var(--ink-muted)]">
                        Mendukung pratinjau thumbnail video serta galeri foto &amp; carousel
                        sebelum unduhan cepat.
                      </p>
                    )}
                  </div>
                </form>
              </div>
            </section>

            {/* 2. FULL PREVIEW MEDIA DECK (appears upon inspect) */}
            {inspecting && (
              <section
                id="full-preview"
                aria-busy="true"
                aria-label="Memuat metadata dan pratinjau media"
                className="border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6"
              >
                <div className="grid animate-pulse grid-cols-1 gap-5 lg:grid-cols-12">
                  <div className="aspect-video bg-[var(--bg-well)] lg:col-span-6" />
                  <div className="space-y-3 lg:col-span-6">
                    <div className="h-4 w-32 bg-[var(--bg-well)]" />
                    <div className="h-7 w-4/5 bg-[var(--bg-well)]" />
                    <div className="h-10 w-full bg-[var(--bg-well)]" />
                    <div className="grid grid-cols-4 gap-2">
                      <div className="h-14 bg-[var(--bg-well)]" />
                      <div className="h-14 bg-[var(--bg-well)]" />
                      <div className="h-14 bg-[var(--bg-well)]" />
                      <div className="h-14 bg-[var(--bg-well)]" />
                    </div>
                  </div>
                </div>
              </section>
            )}

            {inspectError && !inspecting && (
              <section
                id="full-preview"
                role="alert"
                className="overflow-hidden border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-5"
              >
                <h2 className="font-display break-words text-base font-bold text-[var(--status-err-fg)]">
                  {inspectError.title}
                </h2>
                <p className="mt-1 whitespace-normal break-words text-xs leading-relaxed text-[var(--ink-primary)]">
                  {inspectError.detail}
                </p>
                {inspectError.hint && (
                  <p className="mt-2 whitespace-normal break-words font-mono-tech text-[11px] text-[var(--ink-secondary)]">
                    Saran: {inspectError.hint}
                  </p>
                )}
              </section>
            )}

            {inspectResult && !inspecting && (
              <MediaPreviewCard
                media={inspectResult}
                submitting={submittingJob}
                onStartDownload={(format) => void handleStartDownload(format)}
                onOpenTheater={handleOpenTheater}
              />
            )}

            {queueError && (
              <div
                role="alert"
                className="overflow-hidden whitespace-normal break-words border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-4 py-3 text-xs font-medium text-[var(--status-err-fg)]"
              >
                {queueError}
              </div>
            )}

            {/* 3. INTERACTIVE HOVER-PREVIEW QUEUE & HISTORY TABLE */}
            <JobQueueTable
              jobs={jobs}
              stats={stats}
              busyIds={busyIds}
              onCancelOrDelete={(id) => void handleCancelOrDelete(id)}
              onRetry={(job) => void handleRetry(job)}
              onRefresh={() => void loadJobs()}
            />

            {/* 4. TILTED COLLAGE & HORIZONTAL SHOWCASE CAROUSEL (5 LOCAL ASSETS) */}
            <ShowcaseCarousel onOpenAsset={handleOpenShowcaseAsset} />

            {/* 5. INTERACTIVE BOTTOM DAW BROADCAST STATUS BAR */}
            <BroadcastStatusBar
              health={health}
              stats={stats}
              apiBaseDisplay={apiBaseDisplay}
              loading={healthLoading}
              onRefresh={() => void loadHealth(true)}
            />
          </main>
        </div>

        {/* Crimson Overlay Drawer Menu */}
        <StudioMenuOverlay
          open={menuOpen}
          activeSection={activeSection}
          theme={theme}
          health={health}
          onClose={() => setMenuOpen(false)}
          onNavigate={handleNavigate}
          onToggleTheme={handleToggleTheme}
        />

        {/* Full-Screen Video Theater & Photo/Carousel Lightbox Modal */}
        <MediaTheaterModal
          payload={theaterPayload}
          onClose={handleCloseTheater}
        />

        {/* Diagonal Vector Broadcast Wipe Overlay */}
        <DiagonalVectorWipe
          wipe={wipe}
          onMidpoint={handleWipeMidpoint}
          onComplete={handleWipeComplete}
        />
      </div>
    </MotionConfig>
  );
}

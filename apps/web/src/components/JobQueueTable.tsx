"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  getYouTubeFallbackThumbnailUrl,
  isTerminalJobStatus,
  PLATFORM_LABELS,
  type DownloadJob,
  type MediaFormat,
} from "@allardn/shared";
import { getJobFileUrl, getThumbnailProxyUrl } from "@/lib/apiClient";
import {
  formatBytes,
  formatDuration,
  getFormatDisplay,
  getStatusDisplay,
} from "@/lib/formatters";

interface JobQueueTableProps {
  jobs: DownloadJob[];
  stats: { activeCount: number; queuedCount: number; maxConcurrent: number };
  busyIds: Set<string>;
  onCancelOrDelete: (jobId: string) => void;
  onRetry: (job: DownloadJob) => void;
  onRefresh: () => void;
}

function getFormatDotColor(format: MediaFormat): string {
  if (format.startsWith("mp4_")) return "var(--dot-mp4)";
  if (format.startsWith("mp3_")) return "var(--dot-mp3)";
  return "var(--dot-photo)";
}

/**
 * Interactive Hover-Preview Table inspired by Sweet Justice Sound's "Prime Cuts":
 * - Minimalist columns: Title | Platform | Format | Progress / Status Dots | Action
 * - Desktop hover turns entire row solid crimson with pure white text + hollow white rings
 *   and floats a damped cursor-following thumbnail preview card.
 * - Mobile falls back cleanly to stacked touch cards without hover traps.
 */
export function JobQueueTable({
  jobs,
  stats,
  busyIds,
  onCancelOrDelete,
  onRetry,
  onRefresh,
}: JobQueueTableProps) {
  const reducedMotion = useReducedMotion();
  const [hoveredJobId, setHoveredJobId] = useState<string | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [failedThumbIds, setFailedThumbIds] = useState<Set<string>>(() => new Set());

  const hoveredJob = hoveredJobId ? jobs.find((item) => item.id === hoveredJobId) ?? null : null;

  // Immediately clear hover state if the hovered job disappears from the list (e.g. after Delete)
  useEffect(() => {
    if (hoveredJobId && !jobs.some((item) => item.id === hoveredJobId)) {
      setHoveredJobId(null);
    }
  }, [jobs, hoveredJobId]);

  // Clear stuck hover preview on page/container scroll or window blur
  useEffect(() => {
    if (!hoveredJobId) return;
    const clearHover = () => setHoveredJobId(null);
    window.addEventListener("scroll", clearHover, { capture: true, passive: true });
    window.addEventListener("blur", clearHover);
    return () => {
      window.removeEventListener("scroll", clearHover, { capture: true });
      window.removeEventListener("blur", clearHover);
    };
  }, [hoveredJobId]);

  const handleRowMove = (event: MouseEvent<HTMLElement>, job: DownloadJob) => {
    setHoveredJobId(job.id);
    const maxX = typeof window !== "undefined" ? window.innerWidth - 264 : event.clientX;
    const clampedX = Math.max(88, Math.min(maxX, event.clientX + 24));
    const clampedY = Math.max(76, event.clientY - 216);
    setCursorPos({ x: clampedX, y: clampedY });
  };

  const handleDeleteClick = (jobId: string) => {
    setHoveredJobId(null);
    onCancelOrDelete(jobId);
  };

  const resolveJobThumbUrl = (job: DownloadJob): string | null => {
    if (failedThumbIds.has(job.id)) {
      return null;
    }
    const rawThumb =
      job.thumbnailUrl ??
      job.thumbnail ??
      (job.platform === "youtube" ? getYouTubeFallbackThumbnailUrl(job.url) : null);
    if (!rawThumb) {
      return null;
    }
    return getThumbnailProxyUrl(rawThumb, job.platform);
  };

  return (
    <section
      id="queue"
      aria-label="Queue dan Archive Tracklist"
      className="scroll-mt-24 border-t border-[var(--border-hairline)] pt-10"
    >
      {/* Editorial Section Header + Dot Legend */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <span className="inline-block bg-[var(--accent-blush-bg)] px-3 py-1 font-mono-tech text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--accent-blush-ink)]">
            Queue &amp; History · Live SSE
          </span>
          <h2 className="font-display text-3xl font-bold leading-[1.02] text-[var(--ink-heading)] sm:text-5xl">
            Antrean &amp; arsip{" "}
            <span className="text-[var(--accent-crimson)]">real-time.</span>
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono-tech border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-semibold text-[var(--ink-primary)]">
            Aktif {stats.activeCount}/{stats.maxConcurrent}
          </span>
          <span className="font-mono-tech border border-[var(--border-hairline)] bg-[var(--bg-well)] px-3 py-1.5 text-[11px] text-[var(--ink-secondary)]">
            Antre {stats.queuedCount}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[36px] rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-1 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-crimson)] hover:text-[var(--accent-crimson)]"
          >
            Muat Ulang
          </button>
        </div>
      </div>

      {/* Discipline Status Dots Legend */}
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded-full" style={{ backgroundColor: "var(--dot-mp4)" }} />
          Video MP4
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded-full" style={{ backgroundColor: "var(--dot-mp3)" }} />
          Audio MP3
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded-full" style={{ backgroundColor: "var(--dot-photo)" }} />
          Foto / ZIP
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-3 rounded-full" style={{ backgroundColor: "var(--dot-active)" }} />
          Streaming SSE Aktif
        </span>
      </div>

      {jobs.length === 0 ? (
        <div className="mt-6 border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] px-6 py-12 text-center">
          <p className="font-display text-lg font-bold text-[var(--ink-heading)]">
            Belum ada tugas di antrean
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--ink-secondary)]">
            Tempel tautan video atau foto carousel di konsol Capture, cek pratinjau thumbnail-nya,
            lalu klik Mulai Unduh.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Editorial Hover-Preview Table (md+) */}
          <div
            onMouseLeave={() => setHoveredJobId(null)}
            className="mt-6 hidden md:block"
          >
            {/* Column Headers */}
            <div className="grid grid-cols-12 items-center gap-3 border-b border-[var(--border-strong)] px-3 pb-2.5 font-mono-tech text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              <div className="col-span-4">Title</div>
              <div className="col-span-2">Platform</div>
              <div className="col-span-1">Format</div>
              <div className="col-span-2">Progress / Dots</div>
              <div className="col-span-3 text-right">Action</div>
            </div>

            <ul className="divide-y divide-[var(--border-hairline)] border-b border-[var(--border-hairline)]">
              {jobs.map((job, idx) => {
                const trackNum = String(idx + 1).padStart(2, "0");
                const formatMeta = getFormatDisplay(job.format, {
                  fileName: job.fileName,
                  mediaKind: job.mediaKind,
                  photoCount: job.photoCount,
                });
                const statusMeta = getStatusDisplay(job.status, job.phase, job.format);
                const isActive = !isTerminalJobStatus(job.status);
                const isBusy = busyIds.has(job.id);
                const isHovered = hoveredJob?.id === job.id;
                const pct = Math.max(0, Math.min(100, Math.round(job.percent)));

                return (
                  <li
                    key={job.id}
                    data-testid={`queue-row-${job.id}`}
                    onMouseEnter={(e) => handleRowMove(e, job)}
                    onMouseMove={(e) => handleRowMove(e, job)}
                    className={`group -mx-2 grid grid-cols-12 items-center gap-3 px-5 py-3 transition-colors duration-150 ${
                      isHovered
                        ? "bg-[var(--accent-crimson-rail)] text-white"
                        : "bg-transparent text-[var(--ink-primary)]"
                    }`}
                  >
                    {/* Title */}
                    <div className="col-span-4 flex min-w-0 items-center gap-3">
                      <span
                        className={`font-mono-tech shrink-0 text-xs font-semibold ${
                          isHovered ? "text-white/85" : "text-[var(--accent-crimson)]"
                        }`}
                      >
                        {trackNum}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">
                          {job.title ?? job.url}
                        </p>
                      </div>
                    </div>

                    {/* Platform */}
                    <div className="col-span-2 font-mono-tech text-xs">
                      {PLATFORM_LABELS[job.platform]}
                    </div>

                    {/* Format */}
                    <div className="col-span-1 font-mono-tech text-xs font-semibold">
                      {formatMeta.shortLabel}
                    </div>

                    {/* Progress & Status Dots */}
                    <div className="col-span-2 flex items-center gap-2.5">
                      <div className="flex items-center gap-1.5" aria-hidden="true">
                        <span
                          className="h-3.5 w-3.5 rounded-full transition-colors"
                          style={
                            isHovered
                              ? {
                                  backgroundColor: "transparent",
                                  border: "1.5px solid #FFFFFF",
                                }
                              : { backgroundColor: getFormatDotColor(job.format) }
                          }
                        />
                        {isActive && (
                          <span
                            className="h-3.5 w-3.5 rounded-full transition-colors"
                            style={
                              isHovered
                                ? {
                                    backgroundColor: "transparent",
                                    border: "1.5px solid #FFFFFF",
                                  }
                                : { backgroundColor: "var(--dot-active)" }
                            }
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 font-mono-tech text-[11px] font-semibold">
                          <span>{isActive ? `${pct}%` : statusMeta.label}</span>
                          {job.status === "completed" && job.fileSizeBytes && (
                            <span className={isHovered ? "text-white/80" : "text-[var(--ink-muted)]"}>
                              · {formatBytes(job.fileSizeBytes)}
                            </span>
                          )}
                        </div>
                        {isActive && (
                          <div
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={pct}
                            className={`mt-1 h-1 w-full overflow-hidden rounded-full ${
                              isHovered ? "bg-white/30" : "bg-[var(--bg-well)]"
                            }`}
                          >
                            <div
                              className={`h-full transition-[width] duration-200 ${
                                isHovered ? "bg-white" : "bg-[var(--accent-crimson)]"
                              }`}
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Action */}
                    <div className="col-span-3 flex items-center justify-end gap-1.5">
                      {isActive && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDeleteClick(job.id)}
                          className={`min-h-[32px] whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60 ${
                            isHovered
                              ? "border-white bg-white text-[#0D0D0F]"
                              : "border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
                          }`}
                        >
                          {isBusy ? "..." : "Batalkan"}
                        </button>
                      )}

                      {job.status === "completed" && (
                        <>
                          <a
                            href={getJobFileUrl(job.id)}
                            download
                            className={`inline-flex min-h-[32px] whitespace-nowrap items-center gap-1 rounded-full px-3.5 py-1 text-[11px] font-bold transition-transform active:scale-[0.96] ${
                              isHovered
                                ? "bg-white text-[#0D0D0F]"
                                : "bg-[var(--ink-primary)] text-[var(--bg-canvas)] hover:bg-[var(--accent-crimson)] hover:text-white"
                            }`}
                          >
                            <span>Simpan ke Perangkat</span>
                            <span aria-hidden="true">↓</span>
                          </a>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeleteClick(job.id)}
                            className={`min-h-[32px] whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60 ${
                              isHovered
                                ? "border-white/80 text-white hover:bg-white hover:text-[#0D0D0F]"
                                : "border-[var(--border-strong)] text-[var(--ink-primary)] hover:border-[var(--accent-crimson)] hover:text-[var(--accent-crimson)]"
                            }`}
                          >
                            Hapus
                          </button>
                        </>
                      )}

                      {(job.status === "failed" || job.status === "cancelled") && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onRetry(job)}
                            className={`min-h-[32px] rounded-full border px-3 py-1 text-[11px] font-semibold ${
                              isHovered
                                ? "border-white bg-white text-[#0D0D0F]"
                                : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                            }`}
                          >
                            Coba Lagi
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeleteClick(job.id)}
                            className={`min-h-[32px] rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                              isHovered
                                ? "border-white/70 text-white"
                                : "border-[var(--border-hairline)] text-[var(--ink-secondary)]"
                            }`}
                          >
                            Hapus
                          </button>
                        </>
                      )}
                    </div>

                    {/* Full non-truncated diagnostic error message for failed jobs */}
                    {job.errorMessage && job.status === "failed" && (
                      <div
                        data-testid={`job-error-${job.id}`}
                        title={job.errorMessage}
                        className={`col-span-12 ml-7 mt-1 border-l-2 pl-3 text-[11.5px] leading-relaxed whitespace-normal break-words ${
                          isHovered
                            ? "border-white/75 text-white/95"
                            : "border-[var(--status-err-border)] text-[var(--status-err-fg)]"
                        }`}
                      >
                        {job.errorMessage}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Mobile Stacked Editorial Fallback Cards (< md) */}
          <ul className="mt-5 space-y-3 md:hidden">
            {jobs.map((job, idx) => {
              const trackNum = String(idx + 1).padStart(2, "0");
              const formatMeta = getFormatDisplay(job.format, {
                fileName: job.fileName,
                mediaKind: job.mediaKind,
                photoCount: job.photoCount,
              });
              const statusMeta = getStatusDisplay(job.status, job.phase, job.format);
              const isActive = !isTerminalJobStatus(job.status);
              const isBusy = busyIds.has(job.id);
              const pct = Math.max(0, Math.min(100, Math.round(job.percent)));

              return (
                <li
                  key={job.id}
                  className="border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-mono-tech text-xs font-bold text-[var(--accent-crimson)]">
                        {trackNum}
                      </span>
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: getFormatDotColor(job.format) }}
                      />
                      <span className="font-mono-tech text-[11px] font-semibold text-[var(--ink-secondary)]">
                        {PLATFORM_LABELS[job.platform]} · {formatMeta.shortLabel}
                      </span>
                    </div>
                    <span className="font-mono-tech shrink-0 text-[11px] font-semibold text-[var(--ink-primary)]">
                      {isActive ? `${pct}%` : statusMeta.label}
                    </span>
                  </div>

                  <p className="mt-2 truncate text-sm font-semibold text-[var(--ink-primary)]">
                    {job.title ?? job.url}
                  </p>

                  {job.errorMessage && job.status === "failed" && (
                    <p
                      title={job.errorMessage}
                      className="mt-2 border-l-2 border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-2.5 py-1.5 text-[11.5px] leading-relaxed whitespace-normal break-words text-[var(--status-err-fg)]"
                    >
                      {job.errorMessage}
                    </p>
                  )}

                  {isActive && (
                    <div className="mt-2.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-well)]">
                        <div
                          className="h-full bg-[var(--accent-crimson)] transition-[width] duration-200"
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                      <div className="mt-1 flex justify-between font-mono-tech text-[10.5px] text-[var(--ink-secondary)]">
                        <span>{job.speed ?? statusMeta.phaseLabel}</span>
                        <span>{job.eta ? `ETA ${job.eta}` : `${pct}%`}</span>
                      </div>
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {isActive && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onCancelOrDelete(job.id)}
                        className="min-h-[40px] rounded-full border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-4 py-1.5 text-xs font-semibold text-[var(--status-err-fg)]"
                      >
                        Batalkan
                      </button>
                    )}

                    {job.status === "completed" && (
                      <>
                        <a
                          href={getJobFileUrl(job.id)}
                          download
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[var(--accent-crimson)] px-4 py-1.5 text-xs font-bold text-white"
                        >
                          <span>Simpan ke Perangkat</span>
                          <span aria-hidden="true">↓</span>
                        </a>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onCancelOrDelete(job.id)}
                          className="min-h-[40px] rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)]"
                        >
                          Hapus
                        </button>
                      </>
                    )}

                    {(job.status === "failed" || job.status === "cancelled") && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onRetry(job)}
                          className="min-h-[40px] rounded-full border border-[var(--border-strong)] px-4 py-1.5 text-xs font-semibold text-[var(--ink-primary)]"
                        >
                          Coba Lagi
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onCancelOrDelete(job.id)}
                          className="min-h-[40px] rounded-full border border-[var(--border-hairline)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)]"
                        >
                          Hapus
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {/* Floating Cursor-Follow Thumbnail Preview Card (Desktop Hover Only; suppressed if no valid thumbnail) */}
      {hoveredJob && (() => {
        const hoverThumbSrc = resolveJobThumbUrl(hoveredJob);
        // Never display an empty dark card with `--:--` when a failed non-YouTube job has no valid thumbnail
        if (!hoverThumbSrc) {
          return null;
        }
        const hoverStatus = getStatusDisplay(hoveredJob.status, hoveredJob.phase, hoveredJob.format);
        const hoverFormat = getFormatDisplay(hoveredJob.format, {
          fileName: hoveredJob.fileName,
          mediaKind: hoveredJob.mediaKind,
          photoCount: hoveredJob.photoCount,
        });
        const hoverPct = Math.max(0, Math.min(100, Math.round(hoveredJob.percent)));
        const isPhotoHover =
          hoveredJob.mediaKind === "photo" || hoveredJob.mediaKind === "carousel";
        const durationBadge = isPhotoHover
          ? `${hoveredJob.photoCount ?? 1} FOTO`
          : hoveredJob.durationSeconds !== null
            ? formatDuration(hoveredJob.durationSeconds)
            : null;

        return (
          <motion.div
            aria-hidden="true"
            data-testid="queue-hover-preview"
            initial={reducedMotion ? false : { opacity: 0, scale: 0.94 }}
            animate={{
              opacity: 1,
              scale: 1,
              x: cursorPos.x,
              y: cursorPos.y,
            }}
            transition={
              reducedMotion
                ? { duration: 0.05 }
                : { type: "spring", duration: 0.24, bounce: 0 }
            }
            className="pointer-events-none fixed left-0 top-0 z-40 hidden w-[240px] overflow-hidden border border-white/25 bg-[#121015] shadow-[var(--shadow-float)] md:block"
          >
            {/* Full 16:9 Proxied Thumbnail Stage with Platform Fallback */}
            <div className="relative aspect-video w-full overflow-hidden bg-[#1D1822]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={hoverThumbSrc}
                src={hoverThumbSrc}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => {
                  if (!failedThumbIds.has(hoveredJob.id)) {
                    setFailedThumbIds((prev) => new Set(prev).add(hoveredJob.id));
                  }
                }}
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/35" />

              {/* Platform Badge (Top-Left) */}
              <span className="font-mono-tech absolute left-2 top-2 bg-[var(--accent-crimson)] px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-white shadow-sm">
                {PLATFORM_LABELS[hoveredJob.platform]}
              </span>

              {/* Format Badge (Top-Right) */}
              <span className="font-mono-tech absolute right-2 top-2 bg-black/75 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                {hoverFormat.shortLabel}
              </span>

              {/* Duration / Slide Pill (Bottom-Right, hidden if unknown) */}
              {durationBadge && (
                <span className="font-mono-tech absolute bottom-2 right-2 bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {durationBadge}
                </span>
              )}
            </div>

            {/* Crisp Editorial Status & Progress Bar Footer */}
            <div className="space-y-1.5 bg-[#0C0709] px-3 py-2.5 text-white">
              <p className="truncate text-[11.5px] font-semibold leading-tight text-white">
                {hoveredJob.title ?? hoveredJob.url}
              </p>

              <div className="flex items-center justify-between gap-2 font-mono-tech text-[10px]">
                <span className="font-semibold text-[#FFD6E5]">
                  {hoverStatus.label}
                  {hoveredJob.fileSizeBytes ? ` · ${formatBytes(hoveredJob.fileSizeBytes)}` : ""}
                </span>
                <span className="font-bold text-white">{hoverPct}%</span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                <div
                  className={`h-full transition-[width] duration-200 ${
                    hoveredJob.status === "failed"
                      ? "bg-[#F87171]"
                      : hoveredJob.status === "completed"
                        ? "bg-[#4ADE80]"
                        : "bg-[var(--accent-crimson)]"
                  }`}
                  style={{
                    width: `${
                      hoveredJob.status === "completed"
                        ? 100
                        : hoveredJob.status === "failed"
                          ? 100
                          : Math.max(6, hoverPct)
                    }%`,
                  }}
                />
              </div>
            </div>
          </motion.div>
        );
      })()}
    </section>
  );
}

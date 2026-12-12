"use client";

import {
  isTerminalJobStatus,
  PLATFORM_LABELS,
  type DownloadJob,
} from "@allardn/shared";
import { getJobFileUrl } from "@/lib/apiClient";
import {
  formatBytes,
  getFormatDisplay,
  getStatusDisplay,
  type StatusTone,
} from "@/lib/formatters";

interface JobQueueListProps {
  jobs: DownloadJob[];
  stats: { activeCount: number; queuedCount: number; maxConcurrent: number };
  busyIds: Set<string>;
  onCancelOrDelete: (jobId: string) => void;
  onRetry: (job: DownloadJob) => void;
  onRefresh: () => void;
}

const BADGE_CLASSES: Record<StatusTone, string> = {
  neutral: "border-[var(--border-hairline)] bg-[var(--bg-well)] text-[var(--ink-secondary)]",
  active:
    "border-[var(--accent-signal)]/30 bg-[var(--accent-signal-soft)] text-[var(--accent-signal-hover)]",
  success:
    "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]",
  warning:
    "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]",
  danger:
    "border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-fg)]",
};

export function JobQueueList({
  jobs,
  stats,
  busyIds,
  onCancelOrDelete,
  onRetry,
  onRefresh,
}: JobQueueListProps) {
  return (
    <section
      aria-label="Antrean unduhan dan riwayat lokal"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4">
        <div>
          <h2 className="font-display text-base font-semibold text-[var(--ink-primary)]">
            Antrean &amp; Riwayat Unduhan
          </h2>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Pembaruan progres mengalir langsung melalui Server-Sent Events (SSE).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono-tech rounded-full border border-[var(--border-hairline)] bg-[var(--bg-well)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-primary)]">
            Aktif {stats.activeCount}/{stats.maxConcurrent}
          </span>
          <span className="font-mono-tech rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)]">
            Antre {stats.queuedCount}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[32px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-well)]"
          >
            Muat Ulang
          </button>
        </div>
      </div>

      {jobs.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="font-display text-sm font-semibold text-[var(--ink-primary)]">
            Belum ada tugas unduhan
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--ink-secondary)]">
            Tempel tautan dari YouTube, TikTok, Instagram, X, atau Facebook di atas, pilih MP4 atau
            MP3, lalu tekan Mulai Unduh.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--border-hairline)]">
          {jobs.map((job) => {
            const formatMeta = getFormatDisplay(job.format);
            const statusMeta = getStatusDisplay(job.status, job.phase);
            const isActive = !isTerminalJobStatus(job.status);
            const isBusy = busyIds.has(job.id);
            const pct = Math.max(0, Math.min(100, Math.round(job.percent)));

            return (
              <li key={job.id} className="px-5 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${BADGE_CLASSES[statusMeta.tone]}`}
                      >
                        {statusMeta.label}
                      </span>
                      <span className="font-mono-tech rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-primary)]">
                        {formatMeta.shortLabel}
                      </span>
                      <span className="font-mono-tech text-[11px] text-[var(--ink-secondary)]">
                        {PLATFORM_LABELS[job.platform]}
                      </span>
                    </div>

                    <p className="mt-2 truncate text-sm font-semibold text-[var(--ink-primary)]">
                      {job.title ?? job.url}
                    </p>
                    {job.title && (
                      <p className="font-mono-tech mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                        {job.url}
                      </p>
                    )}
                  </div>

                  {/* Action Controls */}
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {isActive && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onCancelOrDelete(job.id)}
                        className="min-h-[36px] rounded-lg border border-[var(--status-err-border)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--status-err-fg)] transition-colors hover:bg-[var(--status-err-bg)] disabled:opacity-60"
                      >
                        {isBusy ? "Membatalkan..." : "Batalkan"}
                      </button>
                    )}

                    {job.status === "completed" && (
                      <>
                        <a
                          href={getJobFileUrl(job.id)}
                          download
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--ink-primary)] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#2c2b29]"
                        >
                          Simpan ke Perangkat
                          <span aria-hidden="true">↓</span>
                        </a>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onCancelOrDelete(job.id)}
                          className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:opacity-60"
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
                          className="min-h-[36px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-well)] disabled:opacity-60"
                        >
                          Coba Lagi
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onCancelOrDelete(job.id)}
                          className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:opacity-60"
                        >
                          Hapus
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Progress Bar & Live Telemetry Readout */}
                {isActive && (
                  <div className="mt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[var(--ink-secondary)]">{statusMeta.phaseLabel}</span>
                      <div className="font-mono-tech flex items-center gap-3 text-[11.5px] text-[var(--ink-primary)]">
                        {job.speed && <span>{job.speed}</span>}
                        {job.eta && <span>ETA {job.eta}</span>}
                        <span className="font-semibold">{pct}%</span>
                      </div>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`Progres unduhan ${job.title ?? job.platform}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                      className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-well)]"
                    >
                      <div
                        className="h-full rounded-full bg-[var(--accent-signal)] transition-[width] duration-200"
                        style={{ width: `${Math.max(job.status === "queued" ? 4 : 2, pct)}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Completed File Info */}
                {job.status === "completed" && (
                  <div className="font-mono-tech mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[var(--ink-secondary)]">
                    <span>Ukuran: {formatBytes(job.fileSizeBytes)}</span>
                    {job.fileName && <span className="truncate">File: {job.fileName}</span>}
                  </div>
                )}

                {/* Failure Message */}
                {job.status === "failed" && job.errorMessage && (
                  <p
                    role="alert"
                    className="mt-2.5 rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]"
                  >
                    {job.errorMessage}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

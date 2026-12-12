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
  neutral: "border-[var(--border-strong)] bg-[var(--bg-well)] text-[var(--ink-secondary)]",
  active: "border-[var(--accent-crimson)]/50 bg-[var(--accent-crimson)]/20 text-[var(--accent-blush)]",
  success: "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]",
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
      id="queue"
      aria-label="Queue dan Archive Tracklist"
      className="scroll-mt-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4">
        <div>
          <h2 className="font-display text-lg font-bold text-white">
            Queue &amp; Archive Tracklist
          </h2>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Pembaruan progres mengalir langsung via Server-Sent Events (SSE).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono-tech rounded border border-[var(--border-strong)] bg-[var(--bg-well)] px-2.5 py-1 text-[11px] font-medium text-white">
            Aktif {stats.activeCount}/{stats.maxConcurrent}
          </span>
          <span className="font-mono-tech rounded border border-[var(--border-hairline)] bg-[var(--bg-void)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)]">
            Antre {stats.queuedCount}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[34px] rounded border border-[var(--border-strong)] bg-[var(--bg-well)] px-3 py-1 text-xs font-medium text-white transition-colors hover:border-white/40"
          >
            Muat Ulang
          </button>
        </div>
      </div>

      {jobs.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="font-display text-base font-semibold text-white">
            Belum ada tugas di antrean
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--ink-secondary)]">
            Tempel tautan video atau foto carousel dari YouTube, TikTok, Instagram, X, atau
            Facebook di atas, pilih MP4, MP3, atau Foto, lalu tekan Mulai Unduh.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-dotted divide-[var(--border-strong)]">
          {jobs.map((job, idx) => {
            const trackNumber = String(idx + 1).padStart(2, "0");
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
              <li key={job.id} className="px-5 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    <span className="font-mono-tech mt-0.5 shrink-0 text-sm font-semibold text-[var(--accent-rose)]">
                      {trackNumber}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${BADGE_CLASSES[statusMeta.tone]}`}
                        >
                          {statusMeta.label}
                        </span>
                        <span className="font-mono-tech rounded border border-[var(--border-strong)] bg-[var(--bg-well)] px-2 py-0.5 text-[11px] font-medium text-white">
                          {formatMeta.shortLabel}
                        </span>
                        {job.photoCount && job.photoCount > 1 && (
                          <span className="font-mono-tech text-[11px] text-[var(--accent-blush)]">
                            {job.photoCount} foto
                          </span>
                        )}
                        <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                          {PLATFORM_LABELS[job.platform]}
                        </span>
                      </div>

                      <p className="mt-2 truncate text-sm font-semibold text-white">
                        {job.title ?? job.url}
                      </p>
                      {job.title && (
                        <p className="font-mono-tech mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                          {job.url}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex shrink-0 flex-wrap items-center gap-2 pl-8 sm:pl-0">
                    {isActive && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onCancelOrDelete(job.id)}
                        className="min-h-[36px] rounded border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--status-err-fg)] transition-colors hover:brightness-110 disabled:opacity-60"
                      >
                        {isBusy ? "Membatalkan..." : "Batalkan"}
                      </button>
                    )}

                    {job.status === "completed" && (
                      <>
                        <a
                          href={getJobFileUrl(job.id)}
                          download
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-xs font-bold text-[var(--ink-dark)] transition-transform hover:bg-[#f2edf0] active:scale-[0.96]"
                        >
                          <span>Simpan ke Perangkat</span>
                          <span aria-hidden="true">↓</span>
                        </a>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onCancelOrDelete(job.id)}
                          className="min-h-[36px] rounded border border-[var(--border-strong)] bg-[var(--bg-well)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:text-white disabled:opacity-60"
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
                          className="min-h-[36px] rounded border border-[var(--border-strong)] bg-[var(--bg-well)] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:border-white/50 disabled:opacity-60"
                        >
                          Coba Lagi
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onCancelOrDelete(job.id)}
                          className="min-h-[36px] rounded border border-[var(--border-hairline)] bg-transparent px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:text-white disabled:opacity-60"
                        >
                          Hapus
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Live SSE Progress Bar */}
                {isActive && (
                  <div className="mt-3 pl-8">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[var(--ink-secondary)]">{statusMeta.phaseLabel}</span>
                      <div className="font-mono-tech flex items-center gap-3 text-[11.5px] text-white">
                        {job.speed && <span>{job.speed}</span>}
                        {job.eta && <span>ETA {job.eta}</span>}
                        <span className="font-semibold text-[var(--accent-rose)]">{pct}%</span>
                      </div>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`Progres unduhan ${job.title ?? job.platform}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                      className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-well)]"
                    >
                      <div
                        className="h-full rounded-full bg-[var(--accent-crimson)] transition-[width] duration-200"
                        style={{ width: `${Math.max(job.status === "queued" ? 4 : 2, pct)}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Completed File Readout */}
                {job.status === "completed" && (
                  <div className="font-mono-tech mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 pl-8 text-[11.5px] text-[var(--ink-secondary)]">
                    <span>Ukuran: {formatBytes(job.fileSizeBytes)}</span>
                    {job.fileName && <span className="truncate">File: {job.fileName}</span>}
                  </div>
                )}

                {/* Error Callout */}
                {job.status === "failed" && job.errorMessage && (
                  <p
                    role="alert"
                    className="mt-2.5 ml-8 rounded border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]"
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

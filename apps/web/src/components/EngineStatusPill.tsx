"use client";

import { useEffect, useRef, useState } from "react";
import type { HealthResponse } from "@allardn/shared";

interface EngineStatusPillProps {
  health: HealthResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export function EngineStatusPill({
  health,
  loading,
  error,
  onRefresh,
}: EngineStatusPillProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  const isReady = health?.status === "ok";
  const isOffline = Boolean(error) && !health;

  const pillClasses = isOffline
    ? "border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
    : isReady
      ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
      : "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]";

  const dotClasses = isOffline
    ? "bg-[var(--status-err-fg)]"
    : isReady
      ? "bg-[var(--status-ok-fg)]"
      : "bg-[var(--status-warn-fg)]";

  const statusText =
    loading && !health
      ? "Cek Engine..."
      : isOffline
        ? "API Offline"
        : isReady
          ? "Engine Siap"
          : "Biner Lokal Belum Lengkap";

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex min-h-[38px] items-center gap-2 rounded-full border px-3.5 py-1.5 text-left text-xs font-medium transition-colors hover:brightness-110 ${pillClasses}`}
      >
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dotClasses}`} />
        <span className="leading-snug">{statusText}</span>
        <span aria-hidden="true" className="font-mono-tech text-[10px] opacity-80">
          {open ? "▲" : "▼"}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Detail status engine media lokal"
          className="absolute right-0 z-30 mt-2.5 w-[320px] max-w-[calc(100vw-2rem)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4 shadow-[var(--shadow-float)]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2.5">
            <span className="font-mono-tech text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Diagnostik Engine Lokal
            </span>
            <button
              type="button"
              onClick={onRefresh}
              className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-well)]"
            >
              Cek Ulang
            </button>
          </div>

          {isOffline ? (
            <div className="mt-3 space-y-2 text-xs text-[var(--ink-secondary)]">
              <p className="font-semibold text-[var(--status-err-fg)]">
                Backend Fastify belum merespons.
              </p>
              <p>
                Jalankan{" "}
                <code className="rounded bg-[var(--code-bg)] px-1.5 py-0.5 font-mono-tech text-[11px] font-semibold text-[var(--code-fg)]">
                  npm run dev
                </code>{" "}
                atau{" "}
                <code className="rounded bg-[var(--code-bg)] px-1.5 py-0.5 font-mono-tech text-[11px] font-semibold text-[var(--code-fg)]">
                  docker compose up --build
                </code>{" "}
                untuk menyalakan API port 4000.
              </p>
            </div>
          ) : (
            <dl className="mt-3 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-3">
                <dt className="font-mono-tech text-[var(--ink-secondary)]">yt-dlp</dt>
                <dd className="text-right font-mono-tech">
                  {health?.binaries.ytDlp.available ? (
                    <span className="text-[var(--status-ok-fg)]">
                      {health.binaries.ytDlp.version ?? "Tersedia"}
                    </span>
                  ) : (
                    <span className="text-[var(--status-warn-fg)]">Belum terpasang</span>
                  )}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="font-mono-tech text-[var(--ink-secondary)]">gallery-dl</dt>
                <dd className="text-right font-mono-tech">
                  {health?.binaries.galleryDl.available ? (
                    <span className="text-[var(--status-ok-fg)]">
                      {health.binaries.galleryDl.version ?? "Tersedia"}
                    </span>
                  ) : (
                    <span className="text-[var(--status-warn-fg)]">Belum terpasang</span>
                  )}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="font-mono-tech text-[var(--ink-secondary)]">FFmpeg</dt>
                <dd className="max-w-[190px] truncate text-right font-mono-tech">
                  {health?.binaries.ffmpeg.available ? (
                    <span
                      className="text-[var(--status-ok-fg)]"
                      title={health.binaries.ffmpeg.version ?? "Tersedia"}
                    >
                      {health.binaries.ffmpeg.version ?? "Tersedia"}
                    </span>
                  ) : (
                    <span className="text-[var(--status-warn-fg)]">Belum terpasang</span>
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-2">
                <dt className="text-[var(--ink-secondary)]">Slot Antrean</dt>
                <dd className="font-mono-tech text-[var(--ink-primary)]">
                  {health?.queue.activeCount ?? 0}/{health?.queue.maxConcurrent ?? 2} aktif ·{" "}
                  {health?.queue.queuedCount ?? 0} antre
                </dd>
              </div>
            </dl>
          )}

          {!isReady && !isOffline && (
            <p className="mt-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-well)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
              Siap dijalankan instan lewat{" "}
              <code className="rounded bg-[var(--code-bg)] px-1.5 py-0.5 font-mono-tech text-[11px] font-semibold text-[var(--code-fg)]">
                docker compose up --build
              </code>{" "}
              dengan yt-dlp, gallery-dl, dan FFmpeg terpasang otomatis.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

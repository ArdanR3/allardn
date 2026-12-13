"use client";

import type { HealthResponse } from "@allardn/shared";

interface BroadcastStatusBarProps {
  health: HealthResponse | null;
  stats: { activeCount: number; queuedCount: number; maxConcurrent: number };
  apiBaseDisplay: string;
  loading: boolean;
  onRefresh: () => void;
}

const DAW_BAR_HEIGHTS = [10, 22, 14, 28, 18, 26, 12, 24, 16, 20, 11, 27, 15, 21];

function BinaryLed({ label, available, version }: { label: string; available: boolean; version?: string | null }) {
  return (
    <div
      title={version ?? (available ? "Tersedia" : "Belum tersedia")}
      className="inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tech text-[11px]"
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 rounded-full ${
          available ? "bg-[#22C55E]" : "bg-[#EF4444]"
        }`}
      />
      <span className="font-semibold text-[var(--ink-primary)]">{label}</span>
      <span className={available ? "text-[var(--status-ok-fg)]" : "text-[var(--status-err-fg)]"}>
        {available ? "OK" : "OFF"}
      </span>
    </div>
  );
}

/**
 * Interactive Bottom DAW Broadcast Status Bar:
 * displays active worker slots, auto-cleanup TTL 60 min, and live engine LEDs.
 */
export function BroadcastStatusBar({
  health,
  stats,
  apiBaseDisplay,
  loading,
  onRefresh,
}: BroadcastStatusBarProps) {
  return (
    <section
      id="engines"
      aria-label="Broadcast Engine Status Bar"
      className="scroll-mt-24 mt-4 border-t border-[var(--border-hairline)] pt-8"
    >
      {/* DAW Track Lane */}
      <div className="flex flex-col gap-3 border border-[var(--border-hairline)] bg-[var(--bg-well)] p-2.5 lg:flex-row lg:items-center lg:justify-between">
        {/* Left Broadcast Region Clip (Worker Slot Scrubber) */}
        <div className="flex items-center gap-3.5 bg-[var(--accent-crimson-rail)] px-3.5 py-2.5 text-white">
          <div className="min-w-0">
            <p className="font-mono-tech text-[10px] font-semibold uppercase tracking-[0.18em] text-[#F6D5D9]">
              WORKER SLOTS
            </p>
            <p className="font-mono-tech whitespace-nowrap text-xs font-bold tracking-wider">
              {stats.activeCount}/{stats.maxConcurrent} AKTIF · {stats.queuedCount} ANTRE
            </p>
          </div>

          <div
            aria-hidden="true"
            className="hidden h-7 items-center gap-[3px] sm:flex"
          >
            {DAW_BAR_HEIGHTS.map((h, i) => (
              <span
                key={i}
                className="daw-bar block w-[2px] rounded-full bg-white/85"
                style={{ height: `${h}px`, animationDelay: `${i * 75}ms` }}
              />
            ))}
          </div>
        </div>

        {/* Center TTL & API Metadata */}
        <div className="flex flex-col gap-0.5 px-1 font-mono-tech text-[11px] text-[var(--ink-secondary)]">
          <span className="whitespace-nowrap font-semibold text-[var(--ink-primary)]">
            AUTO-CLEANUP TTL 60 MENIT
          </span>
          <span className="truncate">API {apiBaseDisplay}</span>
        </div>

        {/* Right Binary Health LEDs + Refresh */}
        <div className="flex flex-wrap items-center gap-2">
          <BinaryLed
            label="yt-dlp"
            available={Boolean(health?.binaries.ytDlp.available)}
            version={health?.binaries.ytDlp.version}
          />
          <BinaryLed
            label="gallery-dl"
            available={Boolean(health?.binaries.galleryDl.available)}
            version={health?.binaries.galleryDl.version}
          />
          <BinaryLed
            label="FFmpeg"
            available={Boolean(health?.binaries.ffmpeg.available)}
            version={health?.binaries.ffmpeg.version}
          />
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="min-h-[30px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tech text-[11px] font-semibold text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-crimson)] hover:text-[var(--accent-crimson)] disabled:opacity-50"
          >
            {loading ? "..." : "Cek Ulang"}
          </button>
        </div>
      </div>

      {/* Minimalist Legal / Architecture Footer Strip */}
      <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 pb-6 font-mono-tech text-[11px] text-[var(--ink-muted)]">
        <span>AllArdn v3 · Broadcast Editorial Media Archiver</span>
        <span>Non-shell spawn · Anti-SSRF Preview Proxy · Auto-CORS Tailscale</span>
      </footer>
    </section>
  );
}

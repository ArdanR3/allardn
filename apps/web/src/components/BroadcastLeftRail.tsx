"use client";

export type StudioTheme = "light" | "dark";

interface BroadcastLeftRailProps {
  timecode: string;
  theme: StudioTheme;
  menuOpen: boolean;
  onToggleTheme: () => void;
  onToggleMenu: () => void;
  onJumpTop: () => void;
}

const WAVEFORM_WEIGHTS = [
  0.34, 0.72, 0.48, 0.96, 0.62, 0.85, 0.4, 0.92, 0.55, 0.78, 0.36, 0.88, 0.64,
  0.5, 0.94, 0.44, 0.7, 0.32,
];

/**
 * Permanent Crimson Left Broadcast Rail on desktop (72px fixed edge strip)
 * + compact crimson top bar on mobile (< lg) so phone layouts stay crisp.
 */
export function BroadcastLeftRail({
  timecode,
  theme,
  menuOpen,
  onToggleTheme,
  onToggleMenu,
  onJumpTop,
}: BroadcastLeftRailProps) {
  const isDark = theme === "dark";

  return (
    <>
      {/* Desktop Permanent Crimson Left Rail */}
      <aside
        aria-label="AllArdn Broadcast Rail"
        className="sticky top-0 z-30 hidden h-screen w-[72px] shrink-0 flex-col items-center justify-between bg-[var(--accent-crimson-rail)] py-5 text-white select-none lg:flex"
      >
        {/* Top Live SMPTE-style Timecode Capsule */}
        <div
          aria-label="Live studio timecode rail"
          className="font-mono-tech writing-vertical-rl rotate-180 border border-white/90 bg-[var(--accent-crimson-inset)] px-1.5 py-2.5 text-[10.5px] font-medium tracking-[0.16em] text-white"
        >
          {timecode}
        </div>

        {/* Center Controls: Live Vertical Waveform + Theme Switch + Rail Menu Button */}
        <div className="flex flex-col items-center gap-4">
          {/* Symmetric Vertical Audio Waveform */}
          <div
            aria-hidden="true"
            className="flex flex-col items-center justify-center gap-[5px] py-1"
          >
            {WAVEFORM_WEIGHTS.map((weight, idx) => (
              <span
                key={idx}
                className="waveform-bar block h-[2px] rounded-full bg-white/95"
                style={{
                  width: `${Math.round(8 + weight * 22)}px`,
                  animationDelay: `${(idx % 6) * 140}ms`,
                }}
              />
            ))}
          </div>

          {/* Theme Switch: Editorial Light <-> Obsidian Dark */}
          <button
            type="button"
            data-testid="theme-toggle-desktop"
            onClick={onToggleTheme}
            aria-label={isDark ? "Ganti ke tema Editorial Light" : "Ganti ke tema Obsidian Dark"}
            aria-pressed={isDark}
            title={isDark ? "Editorial Light" : "Obsidian Dark"}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/75 bg-[var(--accent-crimson-inset)] text-white transition-transform hover:scale-[1.06] hover:bg-white hover:text-[#0D0D0F] active:scale-[0.96]"
          >
            {isDark ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth="2" />
                <path
                  d="M12 2.5V5M12 19V21.5M4.9 4.9L6.7 6.7M17.3 17.3L19.1 19.1M2.5 12H5M19 12H21.5M4.9 19.1L6.7 17.3M17.3 6.7L19.1 4.9"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M20.2 14.8A8.5 8.5 0 0 1 9.2 3.8a8.5 8.5 0 1 0 11 11Z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>

          {/* Compact Rail Drawer Trigger */}
          <button
            type="button"
            onClick={onToggleMenu}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            aria-label="Buka Overlay Menu dari rail"
            title="Buka Studio Menu"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/60 bg-white/10 text-white transition-colors hover:bg-white hover:text-[#0D0D0F] active:scale-[0.96]"
          >
            <svg width="14" height="12" viewBox="0 0 14 12" fill="none" aria-hidden="true">
              <path
                d="M1 2H13M1 6H13M1 10H13"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        {/* Bottom Vertical Oval Monogram Capsule */}
        <button
          type="button"
          onClick={onJumpTop}
          aria-label="AllArdn kembali ke atas"
          className="font-mono-tech writing-vertical-rl rotate-180 rounded-full border border-white/90 px-2 py-3 text-[10.5px] font-bold tracking-[0.2em] text-white transition-colors hover:bg-white hover:text-[#0D0D0F]"
        >
          ALLARDN
        </button>
      </aside>

      {/* Mobile Compact Crimson Top Broadcast Bar (< lg) */}
      <div className="z-30 flex items-center justify-between gap-2 bg-[var(--accent-crimson-rail)] px-3.5 py-2.5 text-white lg:hidden">
        <button
          type="button"
          onClick={onJumpTop}
          className="flex items-center gap-2 text-left"
        >
          <span className="font-mono-tech rounded-full border border-white/85 px-2.5 py-0.5 text-[11px] font-bold tracking-[0.16em]">
            ALLARDN
          </span>
          <span className="font-mono-tech rounded border border-white/50 bg-[var(--accent-crimson-inset)] px-2 py-0.5 text-[10.5px] tracking-wider">
            {timecode}
          </span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="theme-toggle-mobile"
            onClick={onToggleTheme}
            aria-label={isDark ? "Ganti ke tema Editorial Light" : "Ganti ke tema Obsidian Dark"}
            aria-pressed={isDark}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/75 bg-[var(--accent-crimson-inset)] text-white"
          >
            {isDark ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth="2" />
                <path
                  d="M12 2.5V5M12 19V21.5M2.5 12H5M19 12H21.5"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M20.2 14.8A8.5 8.5 0 0 1 9.2 3.8a8.5 8.5 0 1 0 11 11Z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleMenu}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-white py-1 pl-1.5 pr-3 text-xs font-bold text-[#0D0D0F] active:scale-[0.96]"
          >
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent-crimson-rail)] text-white"
            >
              <svg width="11" height="9" viewBox="0 0 12 10" fill="none">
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
    </>
  );
}

"use client";

import { useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { HealthResponse } from "@allardn/shared";

interface StudioMenuOverlayProps {
  open: boolean;
  activeSection: string;
  health: HealthResponse | null;
  onClose: () => void;
  onNavigate: (sectionId: string) => void;
}

const NAV_ITEMS = [
  { id: "capture", label: "Capture Workspace", index: "01" },
  { id: "queue", label: "Queue & Archive", index: "02" },
  { id: "platforms", label: "Supported Platforms", index: "03" },
  { id: "setup-guide", label: "Setup & Cookies Guide", index: "04" },
] as const;

export function StudioMenuOverlay({
  open,
  activeSection,
  health,
  onClose,
  onNavigate,
}: StudioMenuOverlayProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigasi AllArdn Studio"
          className="fixed inset-0 z-50"
        >
          {/* Obsidian Backdrop Scrim */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            onClick={onClose}
            className="absolute inset-0 bg-[#060508]/85 backdrop-blur-[2px]"
          />

          {/* Inset Crimson Studio Navigation Panel (Sweet Justice-inspired visual grammar) */}
          <motion.aside
            initial={{ x: "100%", opacity: 0.96 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "100%", opacity: 0.96 }}
            transition={{ type: "spring", duration: 0.42, bounce: 0 }}
            className="absolute inset-0 flex flex-col justify-between bg-[var(--bg-panel-accent)] p-6 text-white sm:p-8 md:inset-y-5 md:left-auto md:right-5 md:w-[460px] md:shadow-[0_24px_64px_rgba(0,0,0,0.65)]"
          >
            {/* Top Bar inside Overlay */}
            <div className="flex items-center justify-between gap-4">
              <span className="font-mono-tech rounded bg-white/15 px-2.5 py-1 text-[11px] font-medium uppercase tracking-widest text-white">
                Studio Index
              </span>

              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[40px] items-center gap-2.5 rounded-full bg-white py-1.5 pl-1.5 pr-4 text-xs font-bold tracking-wide text-[var(--ink-dark)] transition-transform active:scale-[0.96]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-crimson)] font-mono-tech text-xs font-bold text-white"
                >
                  ✕
                </span>
                <span>Close</span>
              </button>
            </div>

            {/* Primary Staggered Oversized Navigation Links */}
            <nav aria-label="Menu navigasi utama" className="my-auto py-8">
              <ul className="border-t border-dotted border-white/40">
                {NAV_ITEMS.map((item, idx) => {
                  const isActive = activeSection === item.id;
                  return (
                    <motion.li
                      key={item.id}
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{
                        duration: 0.28,
                        delay: 0.06 + idx * 0.055,
                        ease: "easeOut",
                      }}
                      className="border-b border-dotted border-white/40"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onNavigate(item.id);
                          onClose();
                        }}
                        className={`group flex w-full items-baseline justify-between gap-4 py-4 text-left transition-colors ${
                          isActive ? "text-white" : "text-[var(--accent-blush)] hover:text-white"
                        }`}
                      >
                        <span className="font-display text-3xl font-bold leading-none tracking-[-0.03em] sm:text-[40px]">
                          {item.label}
                        </span>
                        <span className="font-mono-tech shrink-0 text-xs opacity-80">
                          {item.index}
                        </span>
                      </button>
                    </motion.li>
                  );
                })}
              </ul>
            </nav>

            {/* Bottom Studio Metadata & Edition Spine */}
            <div className="flex items-end justify-between gap-4 border-t border-dotted border-white/35 pt-4">
              <div className="space-y-1 text-xs">
                <p className="font-mono-tech text-[10.5px] uppercase tracking-widest text-[var(--accent-blush)]">
                  Local Engine Stack
                </p>
                <p className="font-mono-tech text-xs text-white">
                  yt-dlp: {health?.binaries.ytDlp.available ? "OK" : "OFF"} · gallery-dl:{" "}
                  {health?.binaries.galleryDl.available ? "OK" : "OFF"} · FFmpeg:{" "}
                  {health?.binaries.ffmpeg.available ? "OK" : "OFF"}
                </p>
              </div>

              <div className="font-mono-tech hidden text-right text-[10px] uppercase tracking-widest text-white/80 sm:block">
                <div>ALLARDN · V0.2</div>
                <div>SELF-HOSTED</div>
              </div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

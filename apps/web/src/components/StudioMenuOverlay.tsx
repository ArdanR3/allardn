"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { HealthResponse } from "@allardn/shared";
import type { StudioTheme } from "./BroadcastLeftRail";

interface StudioMenuOverlayProps {
  open: boolean;
  activeSection: string;
  theme: StudioTheme;
  health: HealthResponse | null;
  onClose: () => void;
  onNavigate: (sectionId: string, wipeLabel: string) => void;
  onToggleTheme: () => void;
}

const NAV_ITEMS = [
  { id: "capture", label: "Capture", index: "01" },
  { id: "full-preview", label: "Full Preview", index: "02" },
  { id: "showcase", label: "Showcase", index: "03" },
  { id: "queue", label: "Queue & History", index: "04" },
  { id: "engines", label: "Engines", index: "05" },
] as const;

export function StudioMenuOverlay({
  open,
  activeSection,
  theme,
  health,
  onClose,
  onNavigate,
  onToggleTheme,
}: StudioMenuOverlayProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setHoveredId(null);
      return;
    }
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
          {/* Near-black 90% Editorial Scrim */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            onClick={onClose}
            className="absolute inset-0 bg-[#0C0709]/88 backdrop-blur-[2px]"
          />

          {/* Floating Crimson Drawer Slab */}
          <motion.aside
            initial={{ x: "100%", opacity: 0.96 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "100%", opacity: 0.96 }}
            transition={{ type: "spring", duration: 0.44, bounce: 0 }}
            className="absolute inset-0 flex flex-col justify-between bg-[var(--accent-crimson-rail)] p-6 text-white sm:p-9 md:inset-y-6 md:left-auto md:right-8 md:w-[540px] md:rounded-[4px] md:shadow-[0_28px_72px_rgba(0,0,0,0.68)]"
          >
            {/* Top Bar: Blush Tag + Morphing Close Capsule */}
            <div className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center bg-[#F6D5D9] px-3 py-1.5 font-mono-tech text-[11px] font-semibold uppercase tracking-[0.16em] text-[#A4002B]">
                Where to?
              </span>

              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center gap-2.5 rounded-full bg-white py-1.5 pl-1.5 pr-5 text-xs font-bold tracking-wide text-[#0D0D0F] shadow-md transition-transform hover:bg-[#FAF5F6] active:scale-[0.96]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-crimson-rail)] font-mono-tech text-xs font-bold text-white"
                >
                  ✕
                </span>
                <span>Close</span>
              </button>
            </div>

            {/* Stacked Oversized Typography Navigation with Focus-Dim Hover & Dashed Hairlines */}
            <nav
              aria-label="Menu navigasi utama"
              onMouseLeave={() => setHoveredId(null)}
              className="my-auto py-6"
            >
              <ul className="border-t border-dashed border-[var(--drawer-dash)]">
                {NAV_ITEMS.map((item, idx) => {
                  const isActive = activeSection === item.id;
                  const isHovered = hoveredId === item.id;
                  const isLit = hoveredId ? isHovered : isActive;

                  return (
                    <li
                      key={item.id}
                      className="overflow-hidden border-b border-dashed border-[var(--drawer-dash)]"
                    >
                      <motion.button
                        type="button"
                        initial={{ y: "100%", opacity: 0 }}
                        animate={{ y: "0%", opacity: 1 }}
                        exit={{ y: "-24%", opacity: 0 }}
                        transition={{
                          duration: 0.3,
                          delay: 0.05 + idx * 0.045,
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        onMouseEnter={() => setHoveredId(item.id)}
                        onFocus={() => setHoveredId(item.id)}
                        onBlur={() => setHoveredId(null)}
                        onClick={() => {
                          onClose();
                          onNavigate(item.id, item.label.toUpperCase());
                        }}
                        className={`group flex w-full items-baseline justify-between gap-4 py-3.5 text-left transition-[color,transform,opacity] duration-150 ease-out sm:py-4 ${
                          isLit
                            ? "text-white opacity-100"
                            : "text-[#FFD8E6] opacity-75 hover:text-white hover:opacity-100"
                        } ${isHovered ? "translate-x-5" : "translate-x-0"}`}
                      >
                        <span className="font-display text-[34px] font-bold leading-[0.98] tracking-[-0.035em] sm:text-[52px]">
                          {item.label}
                        </span>
                        <span className="font-mono-tech shrink-0 text-xs font-semibold tracking-widest text-white">
                          {item.index}
                        </span>
                      </motion.button>
                    </li>
                  );
                })}
              </ul>
            </nav>

            {/* Bottom Metadata + Theme Toggle + Debossed VOL.3 Barcode Stamp */}
            <div className="flex items-end justify-between gap-4 border-t border-dashed border-[var(--drawer-dash)] pt-4">
              <div className="space-y-2.5">
                <span className="inline-block bg-[#F6D5D9] px-2.5 py-0.5 font-mono-tech text-[10px] font-semibold uppercase tracking-[0.16em] text-[#A4002B]">
                  Engine Stack
                </span>
                <p className="font-mono-tech text-xs text-white">
                  yt-dlp: {health?.binaries.ytDlp.available ? "OK" : "OFF"} · gallery-dl:{" "}
                  {health?.binaries.galleryDl.available ? "OK" : "OFF"} · FFmpeg:{" "}
                  {health?.binaries.ffmpeg.available ? "OK" : "OFF"}
                </p>
                <button
                  type="button"
                  onClick={onToggleTheme}
                  className="inline-flex items-center gap-2 rounded-full border border-white/60 bg-[var(--accent-crimson-inset)] px-3 py-1 font-mono-tech text-[11px] font-medium text-white transition-colors hover:bg-white hover:text-[#0D0D0F]"
                >
                  <span>Tema: {theme === "dark" ? "Obsidian Studio" : "Editorial Light"}</span>
                </button>
              </div>

              {/* High-Contrast Edition Barcode + VOL.3 Spine */}
              <div
                aria-hidden="true"
                className="hidden flex-col items-end gap-1.5 text-white/90 sm:flex"
              >
                <div className="flex h-12 items-stretch gap-[2px]">
                  {[2, 4, 1, 3, 2, 1, 4, 2, 3, 1, 2, 4].map((w, i) => (
                    <span
                      key={i}
                      className="block bg-current"
                      style={{ width: `${w}px` }}
                    />
                  ))}
                </div>
                <span className="font-mono-tech text-[10.5px] font-bold tracking-[0.2em] text-white">
                  ALLARDN · VOL.3
                </span>
              </div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

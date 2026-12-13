"use client";

import { useEffect, useRef, useState, type TouchEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";

export type TheaterModalPayload =
  | {
      mode: "video";
      title: string;
      subtitle: string;
      badge: string;
      videoSrc: string;
      poster?: string;
    }
  | {
      mode: "lightbox";
      title: string;
      subtitle: string;
      badge: string;
      images: string[];
      initialIndex: number;
    };

interface MediaTheaterModalProps {
  payload: TheaterModalPayload | null;
  onClose: () => void;
}

export function MediaTheaterModal({ payload, onClose }: MediaTheaterModalProps) {
  const [slideIndex, setSlideIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    if (!payload) return;
    setZoomed(false);
    if (payload.mode === "lightbox") {
      setSlideIndex(
        Math.max(0, Math.min(payload.images.length - 1, payload.initialIndex))
      );
    }
  }, [payload]);

  useEffect(() => {
    if (!payload) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (payload.mode === "lightbox" && payload.images.length > 1) {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          setZoomed(false);
          setSlideIndex((prev) => (prev + 1) % payload.images.length);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          setZoomed(false);
          setSlideIndex(
            (prev) => (prev - 1 + payload.images.length) % payload.images.length
          );
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payload, onClose]);

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    if (!payload || payload.mode !== "lightbox" || payload.images.length <= 1) return;
    const startX = touchStartX.current;
    const endX = event.changedTouches[0]?.clientX ?? null;
    touchStartX.current = null;
    if (startX === null || endX === null) return;
    const delta = endX - startX;
    if (Math.abs(delta) < 42) return;
    setZoomed(false);
    if (delta < 0) {
      setSlideIndex((prev) => (prev + 1) % payload.images.length);
    } else {
      setSlideIndex(
        (prev) => (prev - 1 + payload.images.length) % payload.images.length
      );
    }
  };

  return (
    <AnimatePresence>
      {payload && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            payload.mode === "video"
              ? `Theater Player: ${payload.title}`
              : `Lightbox Foto: ${payload.title}`
          }
          data-testid="media-theater-modal"
          className="fixed inset-0 z-[70] flex flex-col bg-[#0A0709]/95 text-white backdrop-blur-sm"
        >
          {/* Top Theater Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 px-4 py-3 sm:px-7">
            <div className="flex min-w-0 items-center gap-3">
              <span className="shrink-0 bg-[var(--accent-crimson)] px-2.5 py-1 font-mono-tech text-[11px] font-bold uppercase tracking-widest text-white">
                {payload.badge}
              </span>
              <div className="min-w-0">
                <p className="font-display truncate text-sm font-bold text-white sm:text-base">
                  {payload.title}
                </p>
                <p className="font-mono-tech truncate text-[11px] text-white/70">
                  {payload.subtitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {payload.mode === "lightbox" && (
                <>
                  <span
                    data-testid="lightbox-slide-counter"
                    className="font-mono-tech rounded border border-white/25 bg-white/10 px-2.5 py-1 text-xs font-semibold"
                  >
                    {String(slideIndex + 1).padStart(2, "0")} /{" "}
                    {String(payload.images.length).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setZoomed((prev) => !prev)}
                    aria-pressed={zoomed}
                    className={`min-h-[38px] rounded-full border px-3.5 py-1 font-mono-tech text-xs font-semibold transition-colors ${
                      zoomed
                        ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)] text-white"
                        : "border-white/30 bg-white/10 text-white hover:bg-white/20"
                    }`}
                  >
                    {zoomed ? "Fit Layar" : "Zoom 100%"}
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-full bg-white py-1 pl-1.5 pr-4 text-xs font-bold text-[#0D0D0F] transition-transform hover:bg-[#F5EEF0] active:scale-[0.96]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent-crimson)] font-mono-tech text-[11px] text-white"
                >
                  ✕
                </span>
                <span>Tutup</span>
              </button>
            </div>
          </div>

          {/* Main Theater Stage */}
          <motion.div
            initial={{ opacity: 0, scale: 0.985 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.99 }}
            transition={{ duration: 0.24, ease: "easeOut" }}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-8"
          >
            {payload.mode === "video" ? (
              <div className="flex h-full w-full max-w-5xl items-center justify-center">
                <video
                  key={payload.videoSrc}
                  src={payload.videoSrc}
                  poster={payload.poster}
                  controls
                  autoPlay
                  playsInline
                  preload="auto"
                  className="max-h-[76vh] w-auto max-w-full rounded border border-white/20 bg-black shadow-[0_24px_64px_rgba(0,0,0,0.8)]"
                />
              </div>
            ) : (
              <>
                {payload.images.length > 1 && (
                  <button
                    type="button"
                    aria-label="Slide foto sebelumnya"
                    onClick={() => {
                      setZoomed(false);
                      setSlideIndex(
                        (prev) => (prev - 1 + payload.images.length) % payload.images.length
                      );
                    }}
                    className="fixed left-3 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/40 bg-black/75 text-lg text-white transition-colors hover:border-[var(--accent-crimson)] hover:bg-[var(--accent-crimson)] sm:left-6 sm:h-12 sm:w-12"
                  >
                    ←
                  </button>
                )}

                <div
                  className={
                    zoomed
                      ? "m-auto cursor-zoom-out"
                      : "flex max-h-full max-w-full items-center justify-center cursor-zoom-in"
                  }
                  onClick={() => setZoomed((prev) => !prev)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    key={payload.images[slideIndex]}
                    src={payload.images[slideIndex]}
                    alt={`${payload.title} slide ${slideIndex + 1}`}
                    referrerPolicy="no-referrer"
                    className={
                      zoomed
                        ? "h-auto w-auto max-w-none rounded border border-white/20 shadow-2xl"
                        : "max-h-[70vh] max-w-[88vw] rounded border border-white/20 object-contain shadow-2xl"
                    }
                  />
                </div>

                {payload.images.length > 1 && (
                  <button
                    type="button"
                    aria-label="Slide foto berikutnya"
                    onClick={() => {
                      setZoomed(false);
                      setSlideIndex((prev) => (prev + 1) % payload.images.length);
                    }}
                    className="fixed right-3 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/40 bg-black/75 text-lg text-white transition-colors hover:border-[var(--accent-crimson)] hover:bg-[var(--accent-crimson)] sm:right-6 sm:h-12 sm:w-12"
                  >
                    →
                  </button>
                )}
              </>
            )}
          </motion.div>

          {/* Bottom Thumbnail Strip for Carousel Lightbox */}
          {payload.mode === "lightbox" && payload.images.length > 1 && (
            <div className="border-t border-white/15 bg-black/60 px-4 py-3 sm:px-7">
              <div className="no-scrollbar mx-auto flex max-w-4xl items-center justify-start gap-2.5 overflow-x-auto sm:justify-center">
                {payload.images.map((imgSrc, idx) => {
                  const active = idx === slideIndex;
                  return (
                    <button
                      key={`${imgSrc}-${idx}`}
                      type="button"
                      onClick={() => {
                        setZoomed(false);
                        setSlideIndex(idx);
                      }}
                      aria-label={`Pilih slide ${idx + 1}`}
                      aria-current={active ? "true" : undefined}
                      className={`relative h-14 w-14 shrink-0 overflow-hidden rounded border-2 transition-transform ${
                        active
                          ? "scale-105 border-[var(--accent-crimson)]"
                          : "border-white/20 opacity-65 hover:opacity-100"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={imgSrc}
                        alt={`Thumbnail slide ${idx + 1}`}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                      <span className="font-mono-tech absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 text-[9px] text-white">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatePresence>
  );
}

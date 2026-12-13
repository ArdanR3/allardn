"use client";

import { useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { SHOWCASE_ITEMS, type ShowcaseAssetItem } from "@/lib/showcaseData";

interface ShowcaseCarouselProps {
  onOpenAsset: (item: ShowcaseAssetItem) => void;
}

function ShowcaseCard({
  item,
  onOpenAsset,
}: {
  item: ShowcaseAssetItem;
  onOpenAsset: (item: ShowcaseAssetItem) => void;
}) {
  const reducedMotion = useReducedMotion();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [hovered, setHovered] = useState(false);

  const handleMouseEnter = () => {
    setHovered(true);
    if (reducedMotion || item.kind !== "video") return;
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = true;
    vid.currentTime = 0;
    const playPromise = vid.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => undefined);
    }
  };

  const handleMouseLeave = () => {
    setHovered(false);
    const vid = videoRef.current;
    if (!vid) return;
    vid.pause();
  };

  const transformStyle = reducedMotion
    ? undefined
    : {
        transform: hovered
          ? "rotate(0deg) scale(1.025)"
          : `rotate(${item.tiltDeg}deg) scale(1)`,
      };

  return (
    <article className="w-[290px] shrink-0 snap-start py-4 sm:w-[340px] lg:w-[376px]">
      <button
        type="button"
        data-testid={`showcase-card-${item.platform}`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={() => onOpenAsset(item)}
        style={transformStyle}
        className="group block w-full text-left transition-transform duration-300 ease-out focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--accent-crimson)]"
      >
        {/* Dark Architectural Framing Mat (Sweet Justice Deep Dives style) */}
        <div className="relative overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-stage)] p-4 shadow-[var(--shadow-card)] sm:p-5">
          {/* Top-left Platform Badge & Index */}
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 bg-[var(--accent-crimson)] px-2.5 py-0.5 font-mono-tech text-[10.5px] font-bold tracking-[0.16em] text-white">
              <span>{item.badge}</span>
            </span>
            <span className="font-mono-tech text-[11px] font-medium tracking-widest text-white/75">
              {item.indexLabel} · {item.durationLabel}
            </span>
          </div>

          {/* Centered Media Frame (4:5 Editorial Stage) */}
          <div className="relative aspect-[4/5] w-full overflow-hidden bg-black">
            {item.kind === "video" ? (
              <video
                ref={videoRef}
                src={item.src}
                poster={item.poster}
                muted
                loop
                playsInline
                preload="none"
                className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={item.poster}
                alt={item.title}
                className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
              />
            )}

            {/* Hover / Focus Play Indicator Pill */}
            <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center justify-between gap-2">
              <span className="font-mono-tech bg-black/80 px-2 py-0.5 text-[10px] tracking-wider text-white">
                {item.aspectNote}
              </span>
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white text-xs font-bold text-[#0D0D0F] shadow-md transition-colors group-hover:bg-[var(--accent-crimson)] group-hover:text-white">
                ▶
              </span>
            </div>
          </div>
        </div>

        {/* Editorial Caption & Circular Arrow Link Indicator */}
        <div className="mt-4 flex items-start justify-between gap-3 px-0.5">
          <div className="min-w-0">
            <h3 className="font-display text-lg font-bold leading-tight text-[var(--ink-heading)] group-hover:text-[var(--accent-crimson)]">
              {item.title}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
              {item.subtitle}
            </p>
          </div>
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] font-mono-tech text-xs text-[var(--ink-primary)] transition-colors group-hover:border-[var(--accent-crimson)] group-hover:bg-[var(--accent-crimson)] group-hover:text-white"
          >
            →
          </span>
        </div>
      </button>
    </article>
  );
}

export function ShowcaseCarousel({ onOpenAsset }: ShowcaseCarouselProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);

  const syncScrollButtons = () => {
    const el = trackRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 8);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
  };

  const scrollByCard = (direction: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    const distance = Math.max(320, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: direction * distance, behavior: "smooth" });
  };

  return (
    <section
      id="showcase"
      aria-label="Platform Showcase dan Deep Dives"
      className="scroll-mt-24 border-t border-[var(--border-hairline)] pt-10"
    >
      {/* Editorial Section Header + Top-Right Circular Carousel Controls */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <span className="inline-block bg-[var(--accent-blush-bg)] px-3 py-1 font-mono-tech text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--accent-blush-ink)]">
            Deep Dives · 5 Platform Showcase
          </span>
          <h2 className="font-display text-3xl font-bold leading-[1.02] text-[var(--ink-heading)] sm:text-5xl">
            Sampel hasil arsip,{" "}
            <span className="text-[var(--accent-crimson)]">siap putar penuh.</span>
          </h2>
          <p className="max-w-2xl text-sm leading-relaxed text-[var(--ink-secondary)]">
            Arahkan kursor pada kartu untuk memutar loop sunyi otomatis, atau klik kartu untuk
            membuka Showcase Player layar penuh bersuara.
          </p>
        </div>

        {/* Twin Circular Arrow Controls */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-testid="showcase-prev"
            aria-label="Geser showcase ke kiri"
            disabled={!canScrollLeft}
            onClick={() => scrollByCard(-1)}
            className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] font-mono-tech text-base text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-crimson)] hover:text-[var(--accent-crimson)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            ←
          </button>
          <button
            type="button"
            data-testid="showcase-next"
            aria-label="Geser showcase ke kanan"
            disabled={!canScrollRight}
            onClick={() => scrollByCard(1)}
            className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--accent-crimson)]/60 bg-[var(--bg-elevated)] font-mono-tech text-base text-[var(--accent-crimson)] transition-colors hover:border-[var(--accent-crimson)] hover:bg-[var(--accent-crimson)] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            →
          </button>
        </div>
      </div>

      {/* Horizontal Tilted Collage Track (overflow-x-auto + scroll-pl-6 px-6 so tilt & hover scale never clip) */}
      <div
        ref={trackRef}
        onScroll={syncScrollButtons}
        className="no-scrollbar mt-6 flex snap-x snap-mandatory scroll-pl-6 gap-7 overflow-x-auto px-6 pb-6 pt-3"
      >
        {SHOWCASE_ITEMS.map((item) => (
          <ShowcaseCard key={item.id} item={item} onOpenAsset={onOpenAsset} />
        ))}
      </div>
    </section>
  );
}

"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { motion } from "framer-motion";
import {
  PLATFORM_LABELS,
  type InspectResponse,
  type MediaFormat,
} from "@allardn/shared";
import { resolvePreviewAssetUrl } from "@/lib/apiClient";
import { formatBroadcastDuration, getMediaKindBadge } from "@/lib/formatters";
import type { TheaterModalPayload } from "./MediaTheaterModal";

interface MediaPreviewCardProps {
  media: InspectResponse;
  submitting: boolean;
  onStartDownload: (format: MediaFormat) => void;
  onOpenTheater: (payload: TheaterModalPayload) => void;
}

type FormatTab = "mp4" | "mp3" | "photo";

const VIDEO_OPTIONS: Array<{ format: MediaFormat; title: string; sub: string }> = [
  { format: "mp4_best", title: "Terbaik", sub: "Resolusi asli" },
  { format: "mp4_1080", title: "1080p", sub: "Full HD" },
  { format: "mp4_720", title: "720p", sub: "HD Seimbang" },
  { format: "mp4_480", title: "480p", sub: "Hemat Kuota" },
];

const AUDIO_OPTIONS: Array<{ format: MediaFormat; title: string; sub: string }> = [
  { format: "mp3_320", title: "320 kbps", sub: "Studio Maks" },
  { format: "mp3_192", title: "192 kbps", sub: "Standar Jernih" },
  { format: "mp3_128", title: "128 kbps", sub: "Ringan" },
];

const PHOTO_OPTIONS: Array<{ format: MediaFormat; title: string; sub: string }> = [
  { format: "photo_original", title: "Resolusi Asli", sub: "Tanpa re-encode" },
  { format: "photo_jpg", title: "JPG", sub: "Kompatibel universal" },
  { format: "photo_png", title: "PNG", sub: "Lossless tajam" },
];

export function MediaPreviewCard({
  media,
  submitting,
  onStartDownload,
  onOpenTheater,
}: MediaPreviewCardProps) {
  const isPhotoOnly = media.mediaKind === "photo" || media.mediaKind === "carousel";
  const isCarousel = media.mediaKind === "carousel" || (media.photoCount ?? 0) > 1;

  const [mode, setMode] = useState<FormatTab>(isPhotoOnly ? "photo" : "mp4");
  const [selectedVideo, setSelectedVideo] = useState<MediaFormat>("mp4_720");
  const [selectedAudio, setSelectedAudio] = useState<MediaFormat>("mp3_320");
  const [selectedPhoto, setSelectedPhoto] = useState<MediaFormat>("photo_original");
  const [thumbFailed, setThumbFailed] = useState(false);
  const [stageMode, setStageMode] = useState<"player" | "poster">("player");
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [detectedDuration, setDetectedDuration] = useState<number | null>(
    media.durationSeconds
  );

  const preview = media.preview;
  const rawThumbRef = preview?.thumbnailUrl ?? media.thumbnail;
  const resolvedThumbSrc = rawThumbRef ? resolvePreviewAssetUrl(rawThumbRef) : null;
  const resolvedVideoSrc =
    preview?.kind === "video" && preview.videoStreamUrl
      ? resolvePreviewAssetUrl(preview.videoStreamUrl)
      : null;
  const resolvedAudioSrc =
    preview?.kind === "audio" && preview.videoStreamUrl
      ? resolvePreviewAssetUrl(preview.videoStreamUrl)
      : null;
  const resolvedImageSlides =
    preview?.kind === "images" && preview.imageUrls && preview.imageUrls.length > 0
      ? preview.imageUrls.map((u) => resolvePreviewAssetUrl(u))
      : [];

  useEffect(() => {
    setMode(media.mediaKind === "photo" || media.mediaKind === "carousel" ? "photo" : "mp4");
    setThumbFailed(false);
    setStageMode("player");
    setActiveSlideIdx(0);
    setDetectedDuration(media.durationSeconds);
  }, [media.normalizedUrl, media.mediaKind, media.durationSeconds]);

  const availableVideoSet = new Set(media.availableFormats.map((item) => item.format));
  const activeFormat =
    mode === "mp4" ? selectedVideo : mode === "mp3" ? selectedAudio : selectedPhoto;

  const tabs: Array<{ id: FormatTab; label: string; disabled: boolean }> = [
    { id: "mp4", label: "Video (MP4)", disabled: isPhotoOnly },
    { id: "mp3", label: "Audio (MP3)", disabled: isPhotoOnly },
    { id: "photo", label: "Foto (IMG / ZIP)", disabled: false },
  ];

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const enabledTabs = tabs.filter((t) => !t.disabled).map((t) => t.id);
    if (enabledTabs.length <= 1) return;
    const currentIdx = enabledTabs.indexOf(mode);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      setMode(enabledTabs[(currentIdx + 1) % enabledTabs.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setMode(enabledTabs[(currentIdx - 1 + enabledTabs.length) % enabledTabs.length]!);
    }
  };

  const outputNote =
    mode === "mp4"
      ? "Remux MP4 via FFmpeg"
      : mode === "mp3"
        ? "Ekstrak MP3 via FFmpeg"
        : isCarousel
          ? `Otomatis dikemas .ZIP (${media.photoCount ?? 2} foto)`
          : isPhotoOnly
            ? "Unduh file gambar langsung via gallery-dl"
            : "Unduh thumbnail / cover HD video";

  const openFullVideoTheater = () => {
    if (!resolvedVideoSrc) return;
    onOpenTheater({
      mode: "video",
      title: media.title,
      subtitle: `${PLATFORM_LABELS[media.platform]} · Full Seeking Stream Preview`,
      badge: PLATFORM_LABELS[media.platform].toUpperCase(),
      videoSrc: resolvedVideoSrc,
      poster: resolvedThumbSrc ?? undefined,
    });
  };

  const openPhotoLightbox = (startIndex = activeSlideIdx) => {
    const slides =
      resolvedImageSlides.length > 0
        ? resolvedImageSlides
        : resolvedThumbSrc
          ? [resolvedThumbSrc]
          : [];
    if (slides.length === 0) return;
    onOpenTheater({
      mode: "lightbox",
      title: media.title,
      subtitle: `${PLATFORM_LABELS[media.platform]} · ${slides.length} Slide Resolusi Penuh`,
      badge: PLATFORM_LABELS[media.platform].toUpperCase(),
      images: slides,
      initialIndex: startIndex,
    });
  };

  const safeSlideIdx = Math.min(activeSlideIdx, Math.max(0, resolvedImageSlides.length - 1));

  return (
    <motion.section
      id="full-preview"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: "easeOut" }}
      aria-label="Broadcast Media Preview Deck"
      className="scroll-mt-24 overflow-hidden border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)]"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Left: Full Streaming Video / Carousel Photo Stage */}
        <div className="flex flex-col justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-stage)] p-4 text-white lg:col-span-6 lg:border-b-0 lg:border-r">
          {/* Top Stage Action Strip */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-mono-tech bg-[var(--accent-crimson)] px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-white">
                {getMediaKindBadge(media.mediaKind, media.photoCount)}
              </span>
              {resolvedVideoSrc && (
                <span className="font-mono-tech rounded border border-white/25 bg-white/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-white/90">
                  {preview?.canSeek ? "RANGE 206 SEEK" : "STREAM PREVIEW"}
                </span>
              )}
              {resolvedImageSlides.length > 0 && (
                <span className="font-mono-tech rounded border border-white/25 bg-white/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-white/90">
                  {String(safeSlideIdx + 1).padStart(2, "0")} /{" "}
                  {String(resolvedImageSlides.length).padStart(2, "0")}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {resolvedVideoSrc && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setStageMode((prev) => (prev === "player" ? "poster" : "player"))
                    }
                    className="rounded border border-white/25 bg-white/10 px-2.5 py-1 font-mono-tech text-[10.5px] font-medium text-white transition-colors hover:bg-white/20"
                  >
                    {stageMode === "player" ? "Detail Cover" : "Player Video"}
                  </button>
                  <button
                    type="button"
                    data-testid="expand-theater-btn"
                    onClick={openFullVideoTheater}
                    className="rounded bg-white px-2.5 py-1 font-mono-tech text-[10.5px] font-bold text-[#0D0D0F] transition-colors hover:bg-[#F6D5D9] active:scale-[0.96]"
                  >
                    Expand Theater ⤢
                  </button>
                </>
              )}

              {(resolvedImageSlides.length > 0 || (isPhotoOnly && resolvedThumbSrc)) && (
                <button
                  type="button"
                  data-testid="open-lightbox-btn"
                  onClick={() => openPhotoLightbox(safeSlideIdx)}
                  className="rounded bg-white px-2.5 py-1 font-mono-tech text-[10.5px] font-bold text-[#0D0D0F] transition-colors hover:bg-[#F6D5D9] active:scale-[0.96]"
                >
                  Lightbox &amp; Zoom ⤢
                </button>
              )}
            </div>
          </div>

          {/* Core Media Surface */}
          <div className="relative aspect-video w-full overflow-hidden border border-white/15 bg-black">
            {resolvedVideoSrc && stageMode === "player" ? (
              <video
                key={resolvedVideoSrc}
                data-testid="inline-video-preview"
                src={resolvedVideoSrc}
                poster={resolvedThumbSrc ?? undefined}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) {
                    setDetectedDuration(Math.round(d));
                  }
                }}
                className="h-full w-full bg-black object-contain"
              />
            ) : resolvedImageSlides.length > 0 ? (
              <div className="relative h-full w-full">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  key={resolvedImageSlides[safeSlideIdx]}
                  data-testid="inline-photo-preview"
                  src={resolvedImageSlides[safeSlideIdx]}
                  alt={`${media.title} slide ${safeSlideIdx + 1}`}
                  referrerPolicy="no-referrer"
                  onClick={() => openPhotoLightbox(safeSlideIdx)}
                  className="h-full w-full cursor-zoom-in object-contain bg-[#110F14]"
                />
                {resolvedImageSlides.length > 1 && (
                  <>
                    <button
                      type="button"
                      aria-label="Slide sebelumnya"
                      onClick={() =>
                        setActiveSlideIdx(
                          (prev) =>
                            (prev - 1 + resolvedImageSlides.length) %
                            resolvedImageSlides.length
                        )
                      }
                      className="absolute left-2.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/40 bg-black/75 font-mono-tech text-sm text-white hover:bg-[var(--accent-crimson)]"
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      aria-label="Slide berikutnya"
                      onClick={() =>
                        setActiveSlideIdx((prev) => (prev + 1) % resolvedImageSlides.length)
                      }
                      className="absolute right-2.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/40 bg-black/75 font-mono-tech text-sm text-white hover:bg-[var(--accent-crimson)]"
                    >
                      →
                    </button>
                  </>
                )}
              </div>
            ) : resolvedThumbSrc && !thumbFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={resolvedThumbSrc}
                alt={`Thumbnail ${media.title}`}
                referrerPolicy="no-referrer"
                onError={() => setThumbFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#141118] px-5 text-center">
                <span className="font-mono-tech border border-white/20 bg-white/5 px-2.5 py-0.5 text-[11px] uppercase tracking-widest text-white">
                  {PLATFORM_LABELS[media.platform]}
                </span>
                <span className="text-xs text-white/70">
                  Pratinjau visual tidak tersedia dari sumber
                </span>
              </div>
            )}
          </div>

          {/* Optional Audio Player if source provides audio-only progressive preview */}
          {resolvedAudioSrc && (
            <div className="mt-3 rounded border border-white/15 bg-black/60 p-2.5">
              <audio
                data-testid="inline-audio-preview"
                src={resolvedAudioSrc}
                controls
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) {
                    setDetectedDuration(Math.round(d));
                  }
                }}
                className="w-full"
              />
            </div>
          )}

          {/* Horizontal Thumbnail Strip for Multi-Slide Carousels */}
          {resolvedImageSlides.length > 1 && (
            <div
              aria-label="Strip thumbnail slide carousel"
              className="no-scrollbar mt-3 flex items-center gap-2 overflow-x-auto pb-0.5"
            >
              {resolvedImageSlides.map((src, idx) => {
                const active = idx === safeSlideIdx;
                return (
                  <button
                    key={`${src}-${idx}`}
                    type="button"
                    onClick={() => setActiveSlideIdx(idx)}
                    aria-label={`Lihat slide ${idx + 1}`}
                    aria-current={active ? "true" : undefined}
                    className={`relative h-12 w-12 shrink-0 overflow-hidden border-2 transition-opacity ${
                      active
                        ? "border-[var(--accent-crimson)] opacity-100"
                        : "border-white/20 opacity-60 hover:opacity-100"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={src}
                      alt={`Thumb slide ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                    <span className="font-mono-tech absolute bottom-0 right-0 bg-black/80 px-1 text-[9px] text-white">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Stage Footer Readout / Fallback Note */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/15 pt-2.5 text-[11px]">
            <span className="font-mono-tech text-white/80">
              {PLATFORM_LABELS[media.platform]} ·{" "}
              {isPhotoOnly
                ? `${media.photoCount ?? 1} SLIDE`
                : formatBroadcastDuration(detectedDuration ?? media.durationSeconds)}
            </span>
            {preview?.note && (
              <span className="text-[11px] text-[#FFADC9]">{preview.note}</span>
            )}
          </div>
        </div>

        {/* Right: Studio Metadata & 3-Tab Format Console */}
        <div className="flex flex-col justify-between p-5 lg:col-span-6 lg:p-6">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-secondary)]">
              <span className="bg-[var(--accent-blush-bg)] px-2 py-0.5 font-mono-tech text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent-blush-ink)]">
                DECK TERVERIFIKASI
              </span>
              {media.uploader && (
                <>
                  <span aria-hidden="true">/</span>
                  <span className="font-semibold text-[var(--ink-primary)]">{media.uploader}</span>
                </>
              )}
            </div>

            <h2 className="font-display mt-2 text-2xl font-bold leading-snug text-[var(--ink-heading)] sm:text-[26px]">
              {media.title}
            </h2>

            {/* 3-Tab Studio Console Switch */}
            <div className="mt-5">
              <div
                role="tablist"
                aria-label="Jenis container unduhan"
                onKeyDown={handleTabKeyDown}
                className="grid grid-cols-3 border border-[var(--border-hairline)] bg-[var(--bg-well)] p-1"
              >
                {tabs.map((tab) => {
                  const selected = mode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      disabled={tab.disabled}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => !tab.disabled && setMode(tab.id)}
                      className={`relative min-h-[38px] px-2 py-1.5 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${
                        selected
                          ? "text-white"
                          : tab.disabled
                            ? "cursor-not-allowed text-[var(--ink-muted)] opacity-45"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {selected && (
                        <motion.span
                          layoutId="format-console-tab"
                          transition={{ type: "spring", duration: 0.35, bounce: 0 }}
                          className="absolute inset-0 bg-[var(--accent-crimson)]"
                        />
                      )}
                      <span className="relative z-10">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Quality Selector Grid */}
              <div
                role="radiogroup"
                aria-label="Pilih kualitas media"
                className="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-4"
              >
                {mode === "mp4" &&
                  VIDEO_OPTIONS.map((opt) => {
                    const isAvailable =
                      availableVideoSet.size === 0 || availableVideoSet.has(opt.format);
                    const isSelected = selectedVideo === opt.format;
                    return (
                      <button
                        key={opt.format}
                        type="button"
                        role="radio"
                        disabled={!isAvailable}
                        aria-checked={isSelected}
                        onClick={() => setSelectedVideo(opt.format)}
                        className={`flex min-h-[58px] flex-col items-start justify-center border px-3 py-2 text-left transition-colors ${
                          isSelected
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)] text-white"
                            : isAvailable
                              ? "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--accent-crimson)]"
                              : "cursor-not-allowed border-[var(--border-hairline)] bg-[var(--bg-well)] text-[var(--ink-muted)] opacity-45"
                        }`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span
                          className={`text-[11px] ${
                            isSelected ? "text-white/90" : "text-[var(--ink-secondary)]"
                          }`}
                        >
                          {opt.sub}
                        </span>
                      </button>
                    );
                  })}

                {mode === "mp3" &&
                  AUDIO_OPTIONS.map((opt) => {
                    const isSelected = selectedAudio === opt.format;
                    return (
                      <button
                        key={opt.format}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setSelectedAudio(opt.format)}
                        className={`flex min-h-[58px] flex-col items-start justify-center border px-3 py-2 text-left transition-colors ${
                          isSelected
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)] text-white"
                            : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--accent-crimson)]"
                        }`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span
                          className={`text-[11px] ${
                            isSelected ? "text-white/90" : "text-[var(--ink-secondary)]"
                          }`}
                        >
                          {opt.sub}
                        </span>
                      </button>
                    );
                  })}

                {mode === "photo" &&
                  PHOTO_OPTIONS.map((opt) => {
                    const isSelected = selectedPhoto === opt.format;
                    return (
                      <button
                        key={opt.format}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setSelectedPhoto(opt.format)}
                        className={`flex min-h-[58px] flex-col items-start justify-center border px-3 py-2 text-left transition-colors ${
                          isSelected
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)] text-white"
                            : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--accent-crimson)]"
                        }`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span
                          className={`text-[11px] ${
                            isSelected ? "text-white/90" : "text-[var(--ink-secondary)]"
                          }`}
                        >
                          {opt.sub}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          </div>

          {/* Primary Action Footer */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
            <span className="font-mono-tech text-xs text-[var(--ink-secondary)]">{outputNote}</span>

            <button
              type="button"
              disabled={submitting}
              onClick={() => onStartDownload(activeFormat)}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full bg-[var(--accent-crimson)] px-6 py-2.5 text-sm font-bold text-white transition-transform hover:bg-[var(--accent-crimson-hover)] active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>{submitting ? "Menambahkan ke Antrean..." : "Mulai Unduh"}</span>
              <span aria-hidden="true">↓</span>
            </button>
          </div>
        </div>
      </div>
    </motion.section>
  );
}

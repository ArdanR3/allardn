"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { motion } from "framer-motion";
import {
  PLATFORM_LABELS,
  type InspectResponse,
  type MediaFormat,
} from "@allardn/shared";
import { formatBroadcastDuration, getMediaKindBadge } from "@/lib/formatters";

interface MediaPreviewCardProps {
  media: InspectResponse;
  submitting: boolean;
  onStartDownload: (format: MediaFormat) => void;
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
}: MediaPreviewCardProps) {
  const isPhotoOnly = media.mediaKind === "photo" || media.mediaKind === "carousel";
  const isCarousel = media.mediaKind === "carousel" || (media.photoCount ?? 0) > 1;

  const [mode, setMode] = useState<FormatTab>(isPhotoOnly ? "photo" : "mp4");
  const [selectedVideo, setSelectedVideo] = useState<MediaFormat>("mp4_720");
  const [selectedAudio, setSelectedAudio] = useState<MediaFormat>("mp3_320");
  const [selectedPhoto, setSelectedPhoto] = useState<MediaFormat>("photo_original");
  const [thumbFailed, setThumbFailed] = useState(false);

  // Sync default tab automatically whenever a newly inspected media arrives
  useEffect(() => {
    setMode(media.mediaKind === "photo" || media.mediaKind === "carousel" ? "photo" : "mp4");
    setThumbFailed(false);
  }, [media.normalizedUrl, media.mediaKind]);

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

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: "easeOut" }}
      aria-label="Broadcast Media Preview Deck"
      className="overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)]"
    >
      <div className="grid grid-cols-1 md:grid-cols-12">
        {/* Left: Strict 16:9 Broadcast Thumbnail Stage */}
        <div className="flex items-center justify-center border-b border-[var(--border-hairline)] bg-[#060508] p-3.5 sm:p-4 md:col-span-5 md:border-b-0 md:border-r">
          <div className="relative aspect-video w-full overflow-hidden rounded border border-[var(--border-hairline)] bg-[#141118]">
            {media.thumbnail && !thumbFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={media.thumbnail}
                alt={`Thumbnail ${media.title}`}
                referrerPolicy="no-referrer"
                onError={() => setThumbFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#141118] px-5 text-center">
                <span className="font-mono-tech rounded border border-white/15 bg-white/5 px-2.5 py-0.5 text-[11px] uppercase tracking-widest text-white">
                  {PLATFORM_LABELS[media.platform]}
                </span>
                <span className="text-xs text-[var(--ink-muted)]">
                  Pratinjau gambar tidak tersedia dari sumber
                </span>
              </div>
            )}

            {/* Top-left Broadcast Kind Badge */}
            <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5">
              <span className="font-mono-tech rounded bg-[var(--accent-crimson)] px-2 py-0.5 text-[10.5px] font-semibold tracking-wider text-white">
                {getMediaKindBadge(media.mediaKind, media.photoCount)}
              </span>
            </div>

            {/* Bottom Broadcast Platform + Timecode Readout */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 py-2">
              <span className="font-mono-tech text-[11px] font-medium text-white">
                {PLATFORM_LABELS[media.platform]}
              </span>
              <span className="font-mono-tech rounded bg-black/80 px-2 py-0.5 text-[11px] text-white">
                {isPhotoOnly
                  ? `${media.photoCount ?? 1} SLIDE`
                  : formatBroadcastDuration(media.durationSeconds)}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Studio Metadata & 3-Tab Format Console */}
        <div className="flex flex-col justify-between p-5 md:col-span-7 md:p-6">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-secondary)]">
              <span className="font-mono-tech uppercase tracking-wider text-[var(--accent-rose)]">
                DECK TERVERIFIKASI
              </span>
              {media.uploader && (
                <>
                  <span aria-hidden="true">/</span>
                  <span className="font-medium text-white">{media.uploader}</span>
                </>
              )}
            </div>

            <h2 className="font-display mt-1.5 text-xl font-bold leading-snug text-white sm:text-2xl">
              {media.title}
            </h2>

            {/* 3-Tab Studio Console Switch */}
            <div className="mt-5">
              <div
                role="tablist"
                aria-label="Jenis container unduhan"
                onKeyDown={handleTabKeyDown}
                className="grid grid-cols-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-well)] p-1"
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
                      className={`relative min-h-[38px] rounded-md px-2 py-1.5 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${
                        selected
                          ? "text-white"
                          : tab.disabled
                            ? "cursor-not-allowed text-[var(--ink-muted)] opacity-45"
                            : "text-[var(--ink-secondary)] hover:text-white"
                      }`}
                    >
                      {selected && (
                        <motion.span
                          layoutId="format-console-tab"
                          transition={{ type: "spring", duration: 0.35, bounce: 0 }}
                          className="absolute inset-0 rounded-md bg-[var(--accent-crimson)]"
                        />
                      )}
                      <span className="relative z-10">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {isPhotoOnly && (
                <p className="font-mono-tech mt-2 text-[11px] text-[var(--ink-secondary)]">
                  Postingan ini hanya berisi foto — Video (MP4) &amp; Audio (MP3) dinonaktifkan.
                </p>
              )}

              {/* Quality Option Grid */}
              {mode === "mp4" && (
                <div
                  role="radiogroup"
                  aria-label="Kualitas video MP4"
                  className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4"
                >
                  {VIDEO_OPTIONS.map((opt) => {
                    const available =
                      availableVideoSet.size === 0 || availableVideoSet.has(opt.format);
                    const selected = selectedVideo === opt.format;
                    return (
                      <button
                        key={opt.format}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={!available}
                        onClick={() => setSelectedVideo(opt.format)}
                        className={`flex min-h-[58px] flex-col items-start justify-center rounded-md border px-3 py-2 text-left transition-colors ${
                          selected
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)]/15 text-white"
                            : "border-[var(--border-hairline)] bg-[var(--bg-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                        } disabled:cursor-not-allowed disabled:opacity-40`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span className="text-[11px] text-[var(--ink-secondary)]">{opt.sub}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {mode === "mp3" && (
                <div
                  role="radiogroup"
                  aria-label="Bitrate audio MP3"
                  className="mt-3 grid grid-cols-3 gap-2"
                >
                  {AUDIO_OPTIONS.map((opt) => {
                    const selected = selectedAudio === opt.format;
                    return (
                      <button
                        key={opt.format}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setSelectedAudio(opt.format)}
                        className={`flex min-h-[58px] flex-col items-start justify-center rounded-md border px-3 py-2 text-left transition-colors ${
                          selected
                            ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)]/15 text-white"
                            : "border-[var(--border-hairline)] bg-[var(--bg-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span className="text-[11px] text-[var(--ink-secondary)]">{opt.sub}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {mode === "photo" && (
                <div className="mt-3 space-y-2.5">
                  <div
                    role="radiogroup"
                    aria-label="Format foto IMG atau ZIP"
                    className="grid grid-cols-3 gap-2"
                  >
                    {PHOTO_OPTIONS.map((opt) => {
                      const selected = selectedPhoto === opt.format;
                      return (
                        <button
                          key={opt.format}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSelectedPhoto(opt.format)}
                          className={`flex min-h-[58px] flex-col items-start justify-center rounded-md border px-3 py-2 text-left transition-colors ${
                            selected
                              ? "border-[var(--accent-crimson)] bg-[var(--accent-crimson)]/15 text-white"
                              : "border-[var(--border-hairline)] bg-[var(--bg-well)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                          <span className="text-[11px] text-[var(--ink-secondary)]">{opt.sub}</span>
                        </button>
                      );
                    })}
                  </div>

                  {isCarousel && (
                    <div className="font-mono-tech inline-flex items-center rounded border border-[var(--accent-crimson)]/45 bg-[var(--accent-crimson)]/15 px-3 py-1.5 text-xs leading-snug text-[var(--accent-blush)]">
                      Otomatis dikemas .ZIP ({media.photoCount ?? 2} foto)
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-3 border-t border-dotted border-[var(--border-strong)] pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="font-mono-tech truncate text-xs text-[var(--ink-secondary)]">
              {outputNote}
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={() => onStartDownload(activeFormat)}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-full bg-white px-6 py-2.5 text-sm font-bold text-[var(--ink-dark)] transition-transform hover:bg-[#f2edf0] active:scale-[0.96] disabled:cursor-wait disabled:opacity-70"
            >
              <span>{submitting ? "Memasukkan Antrean..." : "Mulai Unduh"}</span>
              <span
                aria-hidden="true"
                className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent-crimson)] font-mono-tech text-[11px] text-white"
              >
                ↓
              </span>
            </button>
          </div>
        </div>
      </div>
    </motion.section>
  );
}

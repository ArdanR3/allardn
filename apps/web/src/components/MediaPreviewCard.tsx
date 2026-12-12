"use client";

import { useState, type KeyboardEvent } from "react";
import {
  PLATFORM_LABELS,
  type InspectResponse,
  type MediaFormat,
} from "@allardn/shared";
import { formatDuration } from "@/lib/formatters";

interface MediaPreviewCardProps {
  media: InspectResponse;
  submitting: boolean;
  onStartDownload: (format: MediaFormat) => void;
}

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

export function MediaPreviewCard({
  media,
  submitting,
  onStartDownload,
}: MediaPreviewCardProps) {
  const [mode, setMode] = useState<"mp4" | "mp3">("mp4");
  const [selectedVideo, setSelectedVideo] = useState<MediaFormat>("mp4_720");
  const [selectedAudio, setSelectedAudio] = useState<MediaFormat>("mp3_320");
  const [thumbFailed, setThumbFailed] = useState(false);

  const availableSet = new Set(media.availableFormats.map((item) => item.format));
  const activeFormat = mode === "mp4" ? selectedVideo : selectedAudio;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      setMode((prev) => (prev === "mp4" ? "mp3" : "mp4"));
    }
  };

  return (
    <section
      aria-label="Pratinjau media dan pemilih format"
      className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[0_6px_24px_rgba(20,20,19,0.05)]"
    >
      <div className="grid grid-cols-1 gap-0 md:grid-cols-12">
        {/* Left: Strict 16:9 Thumbnail Deck */}
        <div className="flex items-center justify-center bg-[#141413] p-3 sm:p-4 md:col-span-5">
          <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-[#1c1b19]">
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
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#1c1b19] px-6 text-center text-[#d8d5cc]">
                <span className="font-mono-tech rounded-full border border-white/15 px-3 py-1 text-[11px] uppercase tracking-wider">
                  {PLATFORM_LABELS[media.platform]}
                </span>
                <span className="text-xs text-[#a5a299]">
                  Pratinjau gambar tidak tersedia dari sumber
                </span>
              </div>
            )}

            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/75 via-black/30 to-transparent px-3.5 py-2.5">
              <span className="rounded-full bg-white/95 px-2.5 py-0.5 text-[11px] font-semibold text-[#141413]">
                {PLATFORM_LABELS[media.platform]}
              </span>
              <span className="font-mono-tech rounded-md bg-black/80 px-2 py-0.5 text-xs font-medium text-white">
                {formatDuration(media.durationSeconds)}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Metadata & Format Selector */}
        <div className="flex flex-col justify-between p-5 md:col-span-7 md:p-6">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-secondary)]">
              <span className="font-mono-tech uppercase tracking-wider">Metadata Terverifikasi</span>
              {media.uploader && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[var(--ink-primary)]">{media.uploader}</span>
                </>
              )}
            </div>

            <h2 className="font-display mt-1.5 text-lg font-semibold leading-snug text-[var(--ink-primary)] sm:text-xl">
              {media.title}
            </h2>

            {/* Segmented Tab Switcher */}
            <div className="mt-5">
              <div
                role="tablist"
                aria-label="Jenis container unduhan"
                onKeyDown={handleTabKeyDown}
                className="inline-grid w-full grid-cols-2 rounded-lg bg-[var(--bg-well)] p-1 sm:w-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "mp4"}
                  tabIndex={mode === "mp4" ? 0 : -1}
                  onClick={() => setMode("mp4")}
                  className={`min-h-[38px] rounded-md px-4 py-1.5 text-sm font-semibold transition-colors ${
                    mode === "mp4"
                      ? "bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  Video (MP4)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "mp3"}
                  tabIndex={mode === "mp3" ? 0 : -1}
                  onClick={() => setMode("mp3")}
                  className={`min-h-[38px] rounded-md px-4 py-1.5 text-sm font-semibold transition-colors ${
                    mode === "mp3"
                      ? "bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  Audio (MP3)
                </button>
              </div>

              {/* Quality Option Buttons */}
              {mode === "mp4" ? (
                <div
                  role="radiogroup"
                  aria-label="Kualitas video MP4"
                  className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4"
                >
                  {VIDEO_OPTIONS.map((opt) => {
                    const available = availableSet.size === 0 || availableSet.has(opt.format);
                    const selected = selectedVideo === opt.format;
                    return (
                      <button
                        key={opt.format}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={!available}
                        onClick={() => setSelectedVideo(opt.format)}
                        className={`flex min-h-[58px] flex-col items-start justify-center rounded-lg border px-3 py-2 text-left transition-colors ${
                          selected
                            ? "border-[var(--accent-signal)] bg-[var(--accent-signal-soft)] text-[var(--ink-primary)]"
                            : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                        } disabled:cursor-not-allowed disabled:opacity-45`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span className="text-[11px] text-[var(--ink-secondary)]">{opt.sub}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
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
                        className={`flex min-h-[58px] flex-col items-start justify-center rounded-lg border px-3 py-2 text-left transition-colors ${
                          selected
                            ? "border-[var(--accent-signal)] bg-[var(--accent-signal-soft)] text-[var(--ink-primary)]"
                            : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <span className="font-mono-tech text-sm font-semibold">{opt.title}</span>
                        <span className="text-[11px] text-[var(--ink-secondary)]">{opt.sub}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-3 border-t border-[var(--border-hairline)] pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="font-mono-tech truncate text-xs text-[var(--ink-secondary)]">
              Output: {mode === "mp4" ? "Remux MP4 (FFmpeg)" : "Ekstrak MP3 (FFmpeg)"}
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={() => onStartDownload(activeFormat)}
              className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[var(--accent-signal)] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent-signal-hover)] disabled:cursor-wait disabled:opacity-70"
            >
              {submitting ? "Memasukkan Antrean..." : "Mulai Unduh"}
              <span aria-hidden="true">↓</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

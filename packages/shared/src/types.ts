import { z } from "zod";

export const PLATFORMS = ["youtube", "tiktok", "instagram", "x", "facebook"] as const;
export const PlatformSchema = z.enum(PLATFORMS);
export type Platform = z.infer<typeof PlatformSchema>;

export const PLATFORM_LABELS: Record<Platform, string> = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
  x: "X / Twitter",
  facebook: "Facebook",
};

export const MEDIA_KINDS = ["video", "photo", "carousel"] as const;
export const MediaKindSchema = z.enum(MEDIA_KINDS);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const MEDIA_FORMATS = [
  "mp4_best",
  "mp4_1080",
  "mp4_720",
  "mp4_480",
  "mp3_320",
  "mp3_192",
  "mp3_128",
  "photo_original",
  "photo_jpg",
  "photo_png",
] as const;
export const MediaFormatSchema = z.enum(MEDIA_FORMATS);
export type MediaFormat = z.infer<typeof MediaFormatSchema>;

export const JOB_STATUSES = [
  "queued",
  "downloading",
  "merging",
  "converting",
  "completed",
  "failed",
  "cancelled",
] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JOB_PHASES = ["downloading", "merging", "converting"] as const;
export const JobPhaseSchema = z.enum(JOB_PHASES);
export type JobPhase = z.infer<typeof JobPhaseSchema>;

export const FormatOptionSchema = z.object({
  format: MediaFormatSchema,
  label: z.string(),
  container: z.enum(["mp4", "mp3", "img"]),
  qualityLabel: z.string(),
  maxHeight: z.number().int().positive().nullable().optional(),
  bitrateKbps: z.number().int().positive().nullable().optional(),
});
export type FormatOption = z.infer<typeof FormatOptionSchema>;

export const InspectRequestSchema = z.object({
  url: z.string().trim().min(1, "URL wajib diisi.").max(2048, "URL terlalu panjang."),
});
export type InspectRequest = z.infer<typeof InspectRequestSchema>;

export const PREVIEW_KINDS = ["video", "images", "audio", "none"] as const;
export const PreviewKindSchema = z.enum(PREVIEW_KINDS);
export type PreviewKind = z.infer<typeof PreviewKindSchema>;

export const InspectPreviewSchema = z.object({
  token: z.string().min(1),
  kind: PreviewKindSchema,
  thumbnailUrl: z.string().optional(),
  imageUrls: z.array(z.string()).optional(),
  note: z.string().optional(),
});
export type InspectPreview = z.infer<typeof InspectPreviewSchema>;

export const InspectResponseSchema = z.object({
  platform: PlatformSchema,
  normalizedUrl: z.string().url(),
  mediaKind: MediaKindSchema,
  photoCount: z.number().int().nonnegative().optional(),
  title: z.string(),
  uploader: z.string().nullable(),
  durationSeconds: z.number().nonnegative().nullable(),
  thumbnail: z.string().min(1).nullable(),
  availableFormats: z.array(FormatOptionSchema),
  availablePhotoFormats: z.array(FormatOptionSchema),
  preview: InspectPreviewSchema.optional(),
});
export type InspectResponse = z.infer<typeof InspectResponseSchema>;

export const CreateJobRequestSchema = z.object({
  url: z.string().trim().min(1, "URL wajib diisi.").max(2048, "URL terlalu panjang."),
  format: MediaFormatSchema,
});
export type CreateJobRequest = z.infer<typeof CreateJobRequestSchema>;

export const DownloadJobSchema = z.object({
  id: z.string().uuid(),
  url: z.string().url(),
  platform: PlatformSchema,
  format: MediaFormatSchema,
  mediaKind: MediaKindSchema.optional(),
  photoCount: z.number().int().nonnegative().nullable().optional(),
  status: JobStatusSchema,
  phase: JobPhaseSchema.nullable(),
  percent: z.number().min(0).max(100),
  speed: z.string().nullable(),
  eta: z.string().nullable(),
  title: z.string().nullable(),
  uploader: z.string().nullable(),
  durationSeconds: z.number().nonnegative().nullable(),
  thumbnail: z.string().min(1).nullable(),
  thumbnailUrl: z.string().min(1).nullable().optional(),
  fileName: z.string().nullable(),
  fileSizeBytes: z.number().int().nonnegative().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable(),
});
export type DownloadJob = z.infer<typeof DownloadJobSchema>;

export const JobProgressEventSchema = z.object({
  jobId: z.string().uuid(),
  status: JobStatusSchema,
  phase: JobPhaseSchema.nullable(),
  percent: z.number().min(0).max(100),
  speed: z.string().nullable(),
  eta: z.string().nullable(),
  mediaKind: MediaKindSchema.optional(),
  photoCount: z.number().int().nonnegative().nullable().optional(),
  title: z.string().nullable().optional(),
  thumbnail: z.string().min(1).nullable().optional(),
  thumbnailUrl: z.string().min(1).nullable().optional(),
  durationSeconds: z.number().nonnegative().nullable().optional(),
  fileName: z.string().nullable().optional(),
  fileSizeBytes: z.number().int().nonnegative().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  timestamp: z.string().datetime(),
});
export type JobProgressEvent = z.infer<typeof JobProgressEventSchema>;

export const BinaryHealthSchema = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
});
export type BinaryHealth = z.infer<typeof BinaryHealthSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  uptimeSeconds: z.number().nonnegative(),
  binaries: z.object({
    ytDlp: BinaryHealthSchema,
    galleryDl: BinaryHealthSchema,
    ffmpeg: BinaryHealthSchema,
  }),
  queue: z.object({
    activeCount: z.number().int().nonnegative(),
    queuedCount: z.number().int().nonnegative(),
    maxConcurrent: z.number().int().positive(),
  }),
  potProviderConfigured: z.boolean().optional(),
  youtubeProxyConfigured: z.boolean().optional(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const DEFAULT_FORMAT_OPTIONS: readonly FormatOption[] = [
  { format: "mp4_best", label: "MP4 Best Quality", container: "mp4", qualityLabel: "Best", maxHeight: null },
  { format: "mp4_1080", label: "MP4 1080p HD", container: "mp4", qualityLabel: "1080p", maxHeight: 1080 },
  { format: "mp4_720", label: "MP4 720p HD", container: "mp4", qualityLabel: "720p", maxHeight: 720 },
  { format: "mp4_480", label: "MP4 480p SD", container: "mp4", qualityLabel: "480p", maxHeight: 480 },
  { format: "mp3_320", label: "MP3 320 kbps", container: "mp3", qualityLabel: "320 kbps", bitrateKbps: 320 },
  { format: "mp3_192", label: "MP3 192 kbps", container: "mp3", qualityLabel: "192 kbps", bitrateKbps: 192 },
  { format: "mp3_128", label: "MP3 128 kbps", container: "mp3", qualityLabel: "128 kbps", bitrateKbps: 128 },
];

export const DEFAULT_PHOTO_FORMAT_OPTIONS: readonly FormatOption[] = [
  { format: "photo_original", label: "Resolusi Asli", container: "img", qualityLabel: "Asli" },
  { format: "photo_jpg", label: "JPG Universal", container: "img", qualityLabel: "JPG" },
  { format: "photo_png", label: "PNG Lossless", container: "img", qualityLabel: "PNG" },
];

export function isPhotoFormat(format: MediaFormat): boolean {
  return format.startsWith("photo_");
}

export function isAudioFormat(format: MediaFormat): boolean {
  return format.startsWith("mp3_");
}

export function isVideoFormat(format: MediaFormat): boolean {
  return format.startsWith("mp4_");
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import {
  getYouTubeFallbackThumbnailUrl,
  isAudioFormat,
  isPhotoFormat,
  isTerminalJobStatus,
  validateMediaUrl,
  type DownloadJob,
  type JobProgressEvent,
  type MediaFormat,
} from "@allardn/shared";
import type { PreviewTokenStore } from "../media/previewStore.js";
import { redactProxyCredentials } from "../media/proxySecurity.js";
import { normalizeYouTubeShortsUrl } from "../media/ytDlpArgs.js";
import type {
  DownloadExecutionHandle,
  MediaEngine,
  MediaRuntimeOverrides,
} from "../media/ytDlpRunner.js";
import { HistoryStore } from "./historyStore.js";
import { resolveSafeDownloadPath, sanitizeDownloadFilename } from "./pathSafety.js";

export interface JobQueueOptions {
  engine: MediaEngine;
  downloadsDir: string;
  dataDir: string;
  maxConcurrentJobs: number;
  maxDurationSeconds: number;
  fileTtlMinutes: number;
  jobTimeoutSeconds: number;
  cookiesFilePath?: string;
  cookiesDir?: string;
  cookiesTempDir?: string;
  ytPotProviderUrl?: string;
  youtubeProxyUrl?: string;
  previewStore?: PreviewTokenStore;
  now?: () => Date;
}

export interface DownloadableFileInfo {
  filePath: string;
  safeFileName: string;
  mimeType: string;
  sizeBytes: number;
}

export class JobQueueManager {
  private readonly engine: MediaEngine;
  private readonly downloadsDir: string;
  private readonly historyStore: HistoryStore;
  private readonly maxConcurrentJobs: number;
  private readonly maxDurationSeconds: number;
  private readonly fileTtlMinutes: number;
  private readonly jobTimeoutMs: number;
  private readonly cookiesFilePath?: string;
  private readonly cookiesDir?: string;
  private readonly cookiesTempDir?: string;
  private readonly ytPotProviderUrl?: string;
  private readonly youtubeProxyUrl?: string;
  private readonly previewStore?: PreviewTokenStore;
  private readonly nowFn: () => Date;

  private readonly jobs = new Map<string, DownloadJob>();
  private readonly queuedIds: string[] = [];
  private readonly activeHandles = new Map<string, DownloadExecutionHandle>();
  private readonly cancelledIds = new Set<string>();
  private readonly emitter = new EventEmitter();
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: JobQueueOptions) {
    this.engine = options.engine;
    this.downloadsDir = path.resolve(options.downloadsDir);
    this.historyStore = new HistoryStore(path.resolve(options.dataDir));
    this.maxConcurrentJobs = Math.max(1, options.maxConcurrentJobs);
    this.maxDurationSeconds = Math.max(1, options.maxDurationSeconds);
    this.fileTtlMinutes = Math.max(1, options.fileTtlMinutes);
    this.jobTimeoutMs = Math.max(1000, options.jobTimeoutSeconds * 1000);
    this.cookiesFilePath = options.cookiesFilePath;
    this.cookiesDir = options.cookiesDir;
    this.cookiesTempDir = options.cookiesTempDir;
    this.ytPotProviderUrl = options.ytPotProviderUrl;
    this.youtubeProxyUrl = options.youtubeProxyUrl;
    this.previewStore = options.previewStore;
    this.nowFn = options.now ?? (() => new Date());
    this.emitter.setMaxListeners(100);
  }

  public async init(): Promise<void> {
    await fs.mkdir(this.downloadsDir, { recursive: true });
    const loaded = await this.historyStore.load();
    let dirty = false;

    for (const job of loaded) {
      if (!isTerminalJobStatus(job.status)) {
        job.status = "failed";
        job.phase = null;
        job.errorMessage = "Proses terhenti saat server restart.";
        job.completedAt = this.nowFn().toISOString();
        dirty = true;
      }
      this.jobs.set(job.id, job);
    }

    if (dirty) {
      await this.persist();
    }

    await this.cleanupExpiredJobs();
  }

  public startCleanupTimer(intervalMs = 5 * 60 * 1000): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredJobs();
    }, intervalMs);
    this.cleanupTimer.unref();
  }

  public async shutdown(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    for (const jobId of [...this.activeHandles.keys()]) {
      await this.cancelJob(jobId);
    }
  }

  public getStats(): { activeCount: number; queuedCount: number; maxConcurrent: number } {
    return {
      activeCount: this.activeHandles.size,
      queuedCount: this.queuedIds.length,
      maxConcurrent: this.maxConcurrentJobs,
    };
  }

  public listJobs(): DownloadJob[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public getJob(id: string): DownloadJob | null {
    return this.jobs.get(id) ?? null;
  }

  public subscribe(jobId: string, listener: (event: JobProgressEvent) => void): () => void {
    const channel = `job:${jobId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  public buildSnapshotEvent(job: DownloadJob): JobProgressEvent {
    return {
      jobId: job.id,
      status: job.status,
      phase: job.phase,
      percent: job.percent,
      speed: job.speed,
      eta: job.eta,
      mediaKind: job.mediaKind,
      photoCount: job.photoCount,
      title: job.title,
      thumbnail: job.thumbnail,
      thumbnailUrl: job.thumbnailUrl ?? job.thumbnail,
      durationSeconds: job.durationSeconds,
      fileName: job.fileName,
      fileSizeBytes: job.fileSizeBytes,
      errorMessage: job.errorMessage,
      timestamp: this.nowFn().toISOString(),
    };
  }

  public async createJob(input: { url: string; format: MediaFormat }): Promise<DownloadJob> {
    const validated = validateMediaUrl(input.url);
    if (!validated.valid) {
      throw new Error(validated.error);
    }

    const canonicalUrl = normalizeYouTubeShortsUrl(validated.normalizedUrl);
    // For YouTube, eagerly assign the real hqdefault.jpg thumbnail from the 11-char Video ID
    // so hover cards always show the real video cover even if yt-dlp fails before inspect completes.
    // For non-YouTube platforms, stay null until real metadata provides a valid thumbnail.
    const initialThumb =
      validated.platform === "youtube"
        ? getYouTubeFallbackThumbnailUrl(canonicalUrl)
        : null;

    const nowIso = this.nowFn().toISOString();
    const job: DownloadJob = {
      id: crypto.randomUUID(),
      url: canonicalUrl,
      platform: validated.platform,
      format: input.format,
      status: "queued",
      phase: null,
      percent: 0,
      speed: null,
      eta: null,
      title: null,
      uploader: null,
      durationSeconds: null,
      thumbnail: initialThumb,
      thumbnailUrl: initialThumb,
      fileName: null,
      fileSizeBytes: null,
      errorMessage: null,
      createdAt: nowIso,
      startedAt: null,
      completedAt: null,
      expiresAt: null,
    };

    this.jobs.set(job.id, job);
    this.queuedIds.push(job.id);
    await this.persist();
    this.emitJobUpdate(job);
    this.drainQueue();
    return { ...job };
  }

  public async cancelJob(id: string): Promise<DownloadJob | null> {
    const job = this.jobs.get(id);
    if (!job) return null;

    if (isTerminalJobStatus(job.status)) {
      return { ...job };
    }

    this.cancelledIds.add(id);

    const queueIndex = this.queuedIds.indexOf(id);
    if (queueIndex !== -1) {
      this.queuedIds.splice(queueIndex, 1);
    }

    const activeHandle = this.activeHandles.get(id);
    if (activeHandle) {
      activeHandle.cancel();
      this.activeHandles.delete(id);
    }

    job.status = "cancelled";
    job.phase = null;
    job.speed = null;
    job.eta = null;
    job.errorMessage = "Job dibatalkan.";
    job.completedAt = this.nowFn().toISOString();

    await this.cleanupPartialFiles(id);
    await this.persist();
    this.emitJobUpdate(job);
    this.drainQueue();
    return { ...job };
  }

  public async deleteJob(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;

    if (!isTerminalJobStatus(job.status)) {
      await this.cancelJob(id);
    }

    if (job.fileName) {
      const safePath = resolveSafeDownloadPath(this.downloadsDir, job.fileName);
      if (safePath) {
        await fs.unlink(safePath).catch(() => undefined);
      }
    }

    await this.cleanupPartialFiles(id);
    this.jobs.delete(id);
    this.cancelledIds.delete(id);
    await this.persist();
    return true;
  }

  public async getDownloadableFile(id: string): Promise<
    | { ok: true; file: DownloadableFileInfo }
    | { ok: false; status: number; error: string }
  > {
    const job = this.jobs.get(id);
    if (!job) {
      return { ok: false, status: 404, error: "Job tidak ditemukan." };
    }
    if (job.status !== "completed" || !job.fileName) {
      return { ok: false, status: 409, error: "File belum siap diunduh." };
    }
    if (job.expiresAt && new Date(job.expiresAt).getTime() <= this.nowFn().getTime()) {
      return { ok: false, status: 410, error: "File unduhan sudah kedaluwarsa dan dihapus." };
    }

    const safePath = resolveSafeDownloadPath(this.downloadsDir, job.fileName);
    if (!safePath) {
      return {
        ok: false,
        status: 400,
        error: "Nama file tidak valid atau terdeteksi path traversal.",
      };
    }

    try {
      const stat = await fs.stat(safePath);
      if (!stat.isFile()) {
        return { ok: false, status: 404, error: "File unduhan tidak ditemukan." };
      }

      const actualExt = path.extname(job.fileName).toLowerCase();
      const ext = actualExt || (isAudioFormat(job.format) ? ".mp3" : isPhotoFormat(job.format) ? ".jpg" : ".mp4");
      const baseTitle = job.title ? sanitizeDownloadFilename(job.title) : job.id;
      const cleanName = baseTitle.toLowerCase().endsWith(ext)
        ? baseTitle
        : sanitizeDownloadFilename(`${baseTitle}${ext}`);

      const mimeByExt: Record<string, string> = {
        ".mp4": "video/mp4",
        ".mp3": "audio/mpeg",
        ".zip": "application/zip",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".avif": "image/avif",
      };

      return {
        ok: true,
        file: {
          filePath: safePath,
          safeFileName: cleanName,
          mimeType: mimeByExt[ext] ?? "application/octet-stream",
          sizeBytes: stat.size,
        },
      };
    } catch {
      return { ok: false, status: 404, error: "File tidak ditemukan di penyimpanan." };
    }
  }

  public async cleanupExpiredJobs(referenceNow: Date = this.nowFn()): Promise<number> {
    const nowMs = referenceNow.getTime();
    let cleanedCount = 0;

    for (const [id, job] of this.jobs.entries()) {
      if (job.expiresAt && new Date(job.expiresAt).getTime() <= nowMs) {
        if (job.fileName) {
          const safePath = resolveSafeDownloadPath(this.downloadsDir, job.fileName);
          if (safePath) {
            await fs.unlink(safePath).catch(() => undefined);
          }
        }
        await this.cleanupPartialFiles(id);
        this.jobs.delete(id);
        cleanedCount += 1;
      }
    }

    if (cleanedCount > 0) {
      await this.persist();
    }

    return cleanedCount;
  }

  private drainQueue(): void {
    while (this.activeHandles.size < this.maxConcurrentJobs && this.queuedIds.length > 0) {
      const nextId = this.queuedIds.shift();
      if (!nextId) break;
      const job = this.jobs.get(nextId);
      if (!job || job.status !== "queued") continue;

      void this.runJob(job);
    }
  }

  private async runJob(job: DownloadJob): Promise<void> {
    // Reserve concurrency slot immediately with a cancelable placeholder handle
    let cancelFn: () => void = () => undefined;
    const placeholderHandle: DownloadExecutionHandle = {
      promise: Promise.reject(new Error("placeholder")).catch(() => ({
        fileName: "",
        filePath: "",
        fileSizeBytes: 0,
      })),
      cancel: () => cancelFn(),
    };
    this.activeHandles.set(job.id, placeholderHandle);

    job.status = "downloading";
    job.phase = "downloading";
    job.startedAt = this.nowFn().toISOString();
    await this.persist();
    this.emitJobUpdate(job);

    try {
      await fs.mkdir(this.downloadsDir, { recursive: true });

      const targetUrl = normalizeYouTubeShortsUrl(job.url);
      if (targetUrl !== job.url) {
        job.url = targetUrl;
      }

      const runtimeOverrides: MediaRuntimeOverrides = {
        cookiesFilePath: this.cookiesFilePath,
        cookiesDir: this.cookiesDir,
        cookiesTempDir: this.cookiesTempDir,
        ytPotProviderUrl: this.ytPotProviderUrl,
        youtubeProxyUrl: this.youtubeProxyUrl,
      };

      // Step 1: Inspect metadata first (reusing fresh recent inspect cache if available,
      // and always forwarding PO Token provider + cookies config + normalized YouTube URL)
      const metadata = await this.engine.inspect(targetUrl, {
        ...runtimeOverrides,
        preferCache: true,
      });
      if (this.cancelledIds.has(job.id)) {
        await this.cleanupPartialFiles(job.id);
        return;
      }

      job.mediaKind = metadata.mediaKind;
      job.photoCount = metadata.photoCount ?? null;
      job.title = metadata.title;
      job.uploader = metadata.uploader;
      job.durationSeconds = metadata.durationSeconds;
      const resolvedThumb =
        metadata.thumbnail ??
        metadata.preview?.thumbnailUrl ??
        (job.platform === "youtube" ? getYouTubeFallbackThumbnailUrl(targetUrl) : null);
      if (resolvedThumb) {
        job.thumbnail = resolvedThumb;
        job.thumbnailUrl = resolvedThumb;
      }

      if (
        (metadata.mediaKind === "photo" || metadata.mediaKind === "carousel") &&
        !isPhotoFormat(job.format)
      ) {
        throw new Error(
          "Postingan ini hanya berisi foto. Pilih format Foto (Resolusi Asli, JPG, atau PNG)."
        );
      }

      if (
        metadata.durationSeconds !== null &&
        metadata.durationSeconds > this.maxDurationSeconds
      ) {
        throw new Error(
          `Durasi media (${metadata.durationSeconds} detik) melebihi batas maksimal ${this.maxDurationSeconds} detik.`
        );
      }

      this.emitJobUpdate(job);

      // Step 2: Execute bounded download via MediaEngine with the exact same
      // normalized URL, PO Token provider URL, and temp-copy cookies configuration
      const handle = this.engine.startDownload({
        jobId: job.id,
        url: targetUrl,
        format: job.format,
        mediaKind: metadata.mediaKind,
        downloadsDir: this.downloadsDir,
        timeoutMs: this.jobTimeoutMs,
        ...runtimeOverrides,
        onProgress: (progress) => {
          if (this.cancelledIds.has(job.id)) return;
          job.phase = progress.phase;
          job.status = progress.phase;
          job.percent = progress.percent;
          job.speed = progress.speed;
          job.eta = progress.eta;
          this.emitJobUpdate(job);
        },
      });

      cancelFn = handle.cancel;
      this.activeHandles.set(job.id, handle);

      if (this.cancelledIds.has(job.id)) {
        handle.cancel();
        await this.cleanupPartialFiles(job.id);
        return;
      }

      const result = await handle.promise;

      if (this.cancelledIds.has(job.id)) {
        await this.cleanupPartialFiles(job.id);
        return;
      }

      const completedAt = this.nowFn();
      const expiresAt = new Date(completedAt.getTime() + this.fileTtlMinutes * 60 * 1000);

      job.status = "completed";
      job.phase = null;
      job.percent = 100;
      job.speed = null;
      job.eta = "00:00";
      job.fileName = path.basename(result.fileName);
      job.fileSizeBytes = result.fileSizeBytes;
      if (typeof result.photoCount === "number") {
        job.photoCount = result.photoCount;
      }
      job.completedAt = completedAt.toISOString();
      job.expiresAt = expiresAt.toISOString();

      await this.persist();
      this.emitJobUpdate(job);
    } catch (error) {
      if (this.cancelledIds.has(job.id)) {
        await this.cleanupPartialFiles(job.id);
        return;
      }

      job.status = "failed";
      job.phase = null;
      job.speed = null;
      job.eta = null;
      const rawErrorMessage =
        error instanceof Error ? error.message : "Terjadi kesalahan saat mengunduh media.";
      job.errorMessage = redactProxyCredentials(rawErrorMessage, this.youtubeProxyUrl);
      job.completedAt = this.nowFn().toISOString();

      await this.cleanupPartialFiles(job.id);
      await this.persist();
      this.emitJobUpdate(job);
    } finally {
      this.activeHandles.delete(job.id);
      this.drainQueue();
    }
  }

  private async cleanupPartialFiles(jobId: string): Promise<void> {
    try {
      const entries = await fs.readdir(this.downloadsDir);
      const targets = entries.filter((name) => name.startsWith(jobId));
      await Promise.all(
        targets.map((name) => {
          const safe = resolveSafeDownloadPath(this.downloadsDir, name);
          return safe ? fs.rm(safe, { recursive: true, force: true }).catch(() => undefined) : Promise.resolve();
        })
      );
    } catch {
      // Directory might not exist yet
    }
  }

  private emitJobUpdate(job: DownloadJob): void {
    this.emitter.emit(`job:${job.id}`, this.buildSnapshotEvent(job));
  }

  private async persist(): Promise<void> {
    await this.historyStore.save(this.listJobs());
  }
}

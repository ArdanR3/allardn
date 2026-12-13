import "dotenv/config";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { cleanupStaleTempCookies } from "./media/cookiesResolver.js";
import { OnDemandPreviewMuxer } from "./media/previewMuxer.js";
import { PreviewTokenStore } from "./media/previewStore.js";
import { YtDlpMediaEngine } from "./media/ytDlpRunner.js";
import { JobQueueManager } from "./queue/jobQueue.js";

async function main(): Promise<void> {
  const config = loadApiConfig();

  // Sweep any leftover temp cookie files from a prior sudden crash
  await cleanupStaleTempCookies(config.cookiesTempDir);

  const previewMuxer = new OnDemandPreviewMuxer({
    previewTempDir: config.previewTempDir,
    cookiesTempDir: config.cookiesTempDir,
    ytDlpBin: config.ytDlpBin,
    ytPotProviderUrl: config.ytPotProviderUrl,
    youtubeProxyUrl: config.youtubeProxyUrl,
    ttlMs: 15 * 60 * 1000,
  });
  previewMuxer.startCleanupTimer();

  const previewStore = new PreviewTokenStore({
    ttlMs: 15 * 60 * 1000,
    maxEntries: 200,
    onEvict: (token) => {
      void previewMuxer.cleanupFile(token);
    },
  });
  previewStore.startCleanupTimer();

  const engine = new YtDlpMediaEngine({
    ytDlpBin: config.ytDlpBin,
    galleryDlBin: config.galleryDlBin,
    ffmpegBin: config.ffmpegBin,
    maxPhotosPerJob: config.maxPhotosPerJob,
    cookiesFilePath: config.cookiesFilePath,
    cookiesDir: config.cookiesDir,
    cookiesTempDir: config.cookiesTempDir,
    ytPotProviderUrl: config.ytPotProviderUrl,
    youtubeProxyUrl: config.youtubeProxyUrl,
    previewStore,
  });

  const queue = new JobQueueManager({
    engine,
    downloadsDir: config.downloadsDir,
    dataDir: config.dataDir,
    maxConcurrentJobs: config.maxConcurrentJobs,
    maxDurationSeconds: config.maxDurationSeconds,
    fileTtlMinutes: config.fileTtlMinutes,
    jobTimeoutSeconds: config.jobTimeoutSeconds,
    cookiesFilePath: config.cookiesFilePath,
    cookiesDir: config.cookiesDir,
    cookiesTempDir: config.cookiesTempDir,
    ytPotProviderUrl: config.ytPotProviderUrl,
    youtubeProxyUrl: config.youtubeProxyUrl,
    previewStore,
  });

  await queue.init();
  queue.startCleanupTimer();

  const app = await buildApp({
    config,
    engine,
    queue,
    previewStore,
    previewMuxer,
    logger: true,
  });

  const shutdown = async (signal: string) => {
    app.log.info(`Received ${signal}, shutting down AllArdn API...`);
    previewStore.stopCleanupTimer();
    previewMuxer.stopCleanupTimer();
    previewStore.clear();
    await queue.shutdown();
    await cleanupStaleTempCookies(config.cookiesTempDir);
    await app.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    `AllArdn API listening on http://${config.host}:${config.port} (downloads=${config.downloadsDir}, data=${config.dataDir}, preview=${config.previewTempDir}, potProvider=${Boolean(config.ytPotProviderUrl)}, youtubeProxy=${Boolean(config.youtubeProxyUrl)})`
  );
}

main().catch((err) => {
  console.error("Failed to start AllArdn API:", err);
  process.exit(1);
});

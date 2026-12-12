import { expect, test } from "@playwright/test";
import type { DownloadJob, MediaFormat } from "@allardn/shared";

const CORS_HEADERS = {
  "access-control-allow-origin": "http://localhost:3000",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type",
};

test.describe("AllArdn Studio E2E", () => {
  test("loads cleanly with zero console errors, engine diagnostics (yt-dlp/gallery-dl/FFmpeg), and animated Menu overlay", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/", { waitUntil: "networkidle" });

    await expect(page.getByText("AllArdn", { exact: true })).toBeVisible();

    // Verify Engine Status diagnostics popover shows all 3 binaries
    const statusButton = page.locator('header button[aria-haspopup="dialog"]').first();
    await expect(statusButton).toBeVisible();
    await statusButton.click();
    const diagDialog = page.getByRole("dialog", { name: /status engine/i });
    await expect(diagDialog).toBeVisible();
    await expect(diagDialog.getByText("yt-dlp", { exact: true })).toBeVisible();
    await expect(diagDialog.getByText("gallery-dl", { exact: true })).toBeVisible();
    await expect(diagDialog.getByText("FFmpeg", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(diagDialog).toHaveCount(0);

    // Verify Fullscreen Studio Overlay Menu open & Escape close
    await page.getByRole("button", { name: "Menu" }).click();
    const navDialog = page.getByRole("dialog", { name: /Navigasi AllArdn Studio/i });
    await expect(navDialog).toBeVisible();
    await expect(navDialog.getByRole("button", { name: /Capture Workspace/ })).toBeVisible();
    await expect(navDialog.getByRole("button", { name: /Queue & Archive/ })).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(navDialog).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("validates URLs live: rejects foreign domains and detects all 5 whitelisted platforms", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    const urlInput = page.locator("#allardn-url-input");

    await urlInput.fill("https://evil.example.com/watch?v=123");
    await expect(page.locator("#url-validation-error")).toContainText("tidak didukung");

    await urlInput.fill("http://127.0.0.1/internal");
    await expect(page.locator("#url-validation-error")).toContainText("localhost");

    const validPlatforms: Array<{ url: string; label: string }> = [
      { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", label: "YouTube" },
      { url: "https://www.tiktok.com/@creator/photo/7401928371", label: "TikTok" },
      { url: "https://www.instagram.com/p/CxYz12345/", label: "Instagram" },
      { url: "https://x.com/user/status/1234567890", label: "X / Twitter" },
      { url: "https://fb.watch/abc123xyz/", label: "Facebook" },
    ];

    for (const sample of validPlatforms) {
      await urlInput.fill(sample.url);
      await expect(page.locator("#url-helper-status")).toContainText(sample.label);
    }

    await page.getByRole("button", { name: "Bersihkan" }).click();
    await expect(urlInput).toHaveValue("");
  });

  test("completes deterministic Inspect -> MP4 720p, MP3 192k, and Carousel Photo ZIP -> SSE -> Download -> Delete", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const jobs: DownloadJob[] = [];
    let counter = 0;

    await page.route("http://localhost:4000/api/**", async (route) => {
      const req = route.request();
      const method = req.method();
      const url = new URL(req.url());
      const pathname = url.pathname;

      if (pathname === "/api/health") {
        await route.continue();
        return;
      }

      if (method === "OPTIONS") {
        await route.fulfill({ status: 204, headers: CORS_HEADERS });
        return;
      }

      if (pathname === "/api/inspect" && method === "POST") {
        const body = req.postDataJSON() as { url: string };
        const isCarousel = body.url.includes("instagram.com/p/");
        if (isCarousel) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            headers: CORS_HEADERS,
            body: JSON.stringify({
              platform: "instagram",
              normalizedUrl: body.url,
              mediaKind: "carousel",
              photoCount: 4,
              title: "Studio Polaroid Carousel Set",
              uploader: "ardan_visuals",
              durationSeconds: null,
              thumbnail: null,
              availableFormats: [],
              availablePhotoFormats: [
                { format: "photo_original", label: "Resolusi Asli", container: "img", qualityLabel: "Asli" },
                { format: "photo_jpg", label: "JPG Universal", container: "img", qualityLabel: "JPG" },
                { format: "photo_png", label: "PNG Lossless", container: "img", qualityLabel: "PNG" },
              ],
            }),
          });
          return;
        }

        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: CORS_HEADERS,
          body: JSON.stringify({
            platform: "youtube",
            normalizedUrl: body.url,
            mediaKind: "video",
            photoCount: 1,
            title: "AllArdn Deterministic E2E Sample",
            uploader: "AllArdn QA",
            durationSeconds: 325,
            thumbnail: null,
            availableFormats: [
              { format: "mp4_best", label: "MP4 Best", container: "mp4", qualityLabel: "Best" },
              { format: "mp4_1080", label: "MP4 1080p", container: "mp4", qualityLabel: "1080p" },
              { format: "mp4_720", label: "MP4 720p", container: "mp4", qualityLabel: "720p" },
              { format: "mp4_480", label: "MP4 480p", container: "mp4", qualityLabel: "480p" },
              { format: "mp3_320", label: "MP3 320 kbps", container: "mp3", qualityLabel: "320 kbps" },
              { format: "mp3_192", label: "MP3 192 kbps", container: "mp3", qualityLabel: "192 kbps" },
              { format: "mp3_128", label: "MP3 128 kbps", container: "mp3", qualityLabel: "128 kbps" },
            ],
            availablePhotoFormats: [
              { format: "photo_original", label: "Resolusi Asli", container: "img", qualityLabel: "Asli" },
              { format: "photo_jpg", label: "JPG Universal", container: "img", qualityLabel: "JPG" },
              { format: "photo_png", label: "PNG Lossless", container: "img", qualityLabel: "PNG" },
            ],
          }),
        });
        return;
      }

      if (pathname === "/api/jobs" && method === "POST") {
        const body = req.postDataJSON() as { url: string; format: MediaFormat };
        counter += 1;
        const jobId = `00000000-0000-4000-8000-00000000000${counter}`;
        const isCarousel = body.url.includes("instagram.com/p/");
        const job: DownloadJob = {
          id: jobId,
          url: body.url,
          platform: isCarousel ? "instagram" : "youtube",
          format: body.format,
          mediaKind: isCarousel ? "carousel" : "video",
          photoCount: isCarousel ? 4 : 1,
          status: "downloading",
          phase: "downloading",
          percent: 35,
          speed: isCarousel ? null : "3.20MiB/s",
          eta: isCarousel ? null : "00:05",
          title: isCarousel ? "Studio Polaroid Carousel Set" : "AllArdn Deterministic E2E Sample",
          uploader: isCarousel ? "ardan_visuals" : "AllArdn QA",
          durationSeconds: isCarousel ? null : 325,
          thumbnail: null,
          fileName: null,
          fileSizeBytes: null,
          errorMessage: null,
          createdAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
          completedAt: null,
          expiresAt: null,
        };
        jobs.unshift(job);
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          headers: CORS_HEADERS,
          body: JSON.stringify({ jobId, job }),
        });
        return;
      }

      if (pathname === "/api/jobs" && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: CORS_HEADERS,
          body: JSON.stringify({
            jobs,
            stats: {
              activeCount: jobs.filter((j) => j.status !== "completed").length,
              queuedCount: 0,
              maxConcurrent: 2,
            },
          }),
        });
        return;
      }

      if (pathname.startsWith("/api/jobs/") && pathname.endsWith("/events") && method === "GET") {
        const jobId = pathname.split("/")[3]!;
        const target = jobs.find((item) => item.id === jobId);
        const isPhoto = target?.format.startsWith("photo_") ?? false;
        const isMp3 = target?.format.startsWith("mp3_") ?? false;
        const isCarousel = target?.mediaKind === "carousel";
        const midPhase = isMp3 || isPhoto ? "converting" : "merging";
        const fileName = isCarousel
          ? `${jobId}.zip`
          : isPhoto
            ? `${jobId}.jpg`
            : isMp3
              ? `${jobId}.mp3`
              : `${jobId}.mp4`;
        const sizeBytes = isCarousel ? 12_500_000 : isMp3 ? 4_820_000 : 18_400_000;

        if (target) {
          target.status = "completed";
          target.phase = null;
          target.percent = 100;
          target.speed = null;
          target.eta = "00:00";
          target.fileName = fileName;
          target.fileSizeBytes = sizeBytes;
          target.completedAt = new Date().toISOString();
        }

        const frames = [
          {
            jobId,
            status: "downloading",
            phase: "downloading",
            percent: 62,
            speed: isPhoto ? null : "4.10MiB/s",
            eta: isPhoto ? null : "00:03",
            timestamp: new Date().toISOString(),
          },
          {
            jobId,
            status: midPhase,
            phase: midPhase,
            percent: 99,
            speed: null,
            eta: null,
            timestamp: new Date().toISOString(),
          },
          {
            jobId,
            status: "completed",
            phase: null,
            percent: 100,
            speed: null,
            eta: "00:00",
            mediaKind: target?.mediaKind,
            photoCount: target?.photoCount,
            title: target?.title,
            fileName,
            fileSizeBytes: sizeBytes,
            timestamp: new Date().toISOString(),
          },
        ];

        const body = frames.map((f) => `event: progress\ndata: ${JSON.stringify(f)}\n\n`).join("");
        await route.fulfill({
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
          },
          body,
        });
        return;
      }

      if (pathname.startsWith("/api/jobs/") && method === "DELETE") {
        const jobId = pathname.split("/")[3]!;
        const idx = jobs.findIndex((item) => item.id === jobId);
        if (idx !== -1) jobs.splice(idx, 1);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: CORS_HEADERS,
          body: JSON.stringify({ deleted: true, id: jobId }),
        });
        return;
      }

      await route.continue();
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // 1) Inspect YouTube Video -> MP4 720p & MP3 192k
    await page.locator("#allardn-url-input").fill("https://www.youtube.com/watch?v=e2eSample01");
    await page.getByRole("button", { name: "Periksa Media" }).click();
    await expect(page.getByText("AllArdn Deterministic E2E Sample")).toBeVisible();
    await expect(page.getByText("00:00 / 05:25")).toBeVisible();

    await page.getByRole("radio", { name: /720p/ }).click();
    await page.getByRole("button", { name: /Mulai Unduh/ }).click();
    await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(1);
    await expect(page.getByText("MP4 720p")).toBeVisible();

    await page.getByRole("tab", { name: "Audio (MP3)" }).click();
    await page.getByRole("radio", { name: /192 kbps/ }).click();
    await page.getByRole("button", { name: /Mulai Unduh/ }).click();
    await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(2);
    await expect(page.getByText("MP3 192k")).toBeVisible();

    // 2) Inspect Instagram Carousel -> Foto tab auto-selected, Video/Audio disabled, ZIP badge shown
    await page.locator("#allardn-url-input").fill("https://www.instagram.com/p/carousel999/");
    await page.getByRole("button", { name: "Periksa Media" }).click();
    await expect(page.getByText("Studio Polaroid Carousel Set")).toBeVisible();
    await expect(page.getByText("CAROUSEL · 4 FOTO")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Foto (IMG / ZIP)" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(page.getByRole("tab", { name: "Video (MP4)" })).toBeDisabled();
    await expect(page.getByText(/Otomatis dikemas \.ZIP/).first()).toBeVisible();

    await page.getByRole("radio", { name: /JPG/ }).click();
    await page.getByRole("button", { name: /Mulai Unduh/ }).click();
    await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(3);
    await expect(page.getByText("ZIP JPG")).toBeVisible();

    // 3) Delete all 3 jobs and confirm clean empty state
    for (let remaining = 2; remaining >= 0; remaining -= 1) {
      await page.getByRole("button", { name: "Hapus" }).first().click();
      await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(remaining);
    }
    await expect(page.getByText("Belum ada tugas di antrean")).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });
});

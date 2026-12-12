import { expect, test } from "@playwright/test";
import type { DownloadJob, MediaFormat } from "@allardn/shared";

const CORS_HEADERS = {
  "access-control-allow-origin": "http://localhost:3000",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type",
};

test.describe("AllArdn Studio E2E", () => {
  test("loads cleanly with zero console errors and interactive engine diagnostics pill", async ({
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
    const statusButton = page.locator('header button[aria-haspopup="dialog"]');
    await expect(statusButton).toBeVisible();

    await statusButton.click();
    await expect(page.getByRole("dialog", { name: /Diagnostik|status engine/i })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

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
      { url: "https://www.tiktok.com/@creator/video/7401928371", label: "TikTok" },
      { url: "https://www.instagram.com/reel/CxYz12345/", label: "Instagram" },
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

  test("completes deterministic Inspect -> MP4 720p & MP3 192k -> SSE -> Download CTA -> Delete", async ({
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
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: CORS_HEADERS,
          body: JSON.stringify({
            platform: "youtube",
            normalizedUrl: "https://www.youtube.com/watch?v=e2eSample01",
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
          }),
        });
        return;
      }

      if (pathname === "/api/jobs" && method === "POST") {
        const body = req.postDataJSON() as { url: string; format: MediaFormat };
        counter += 1;
        const jobId = `00000000-0000-4000-8000-00000000000${counter}`;
        const job: DownloadJob = {
          id: jobId,
          url: body.url,
          platform: "youtube",
          format: body.format,
          status: "downloading",
          phase: "downloading",
          percent: 35,
          speed: "3.20MiB/s",
          eta: "00:05",
          title: "AllArdn Deterministic E2E Sample",
          uploader: "AllArdn QA",
          durationSeconds: 325,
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
        const isMp3 = target?.format.startsWith("mp3_") ?? false;
        const midPhase = isMp3 ? "converting" : "merging";
        const fileName = isMp3 ? `${jobId}.mp3` : `${jobId}.mp4`;
        const sizeBytes = isMp3 ? 4_820_000 : 18_400_000;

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
            speed: "4.10MiB/s",
            eta: "00:03",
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
            title: "AllArdn Deterministic E2E Sample",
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

    // Inspect media
    await page.locator("#allardn-url-input").fill("https://www.youtube.com/watch?v=e2eSample01");
    await page.getByRole("button", { name: "Periksa Media" }).click();
    await expect(page.getByText("AllArdn Deterministic E2E Sample")).toBeVisible();
    await expect(page.getByText("05:25")).toBeVisible();

    // 1) Select MP4 720p and start download
    await page.getByRole("radio", { name: /720p/ }).click();
    await page.getByRole("button", { name: /Mulai Unduh/ }).click();

    await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(1);
    await expect(page.getByText("MP4 720p")).toBeVisible();

    // 2) Switch to Audio (MP3), select 192 kbps, and start download
    await page.getByRole("tab", { name: "Audio (MP3)" }).click();
    await page.getByRole("radio", { name: /192 kbps/ }).click();
    await page.getByRole("button", { name: /Mulai Unduh/ }).click();

    await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(2);
    await expect(page.getByText("MP3 192k")).toBeVisible();

    // 3) Delete both jobs and verify clean empty state
    await page.getByRole("button", { name: "Hapus" }).first().click();
    await expect(page.getByRole("link", { name: /Simpan ke Perangkat/ })).toHaveCount(1);

    await page.getByRole("button", { name: "Hapus" }).first().click();
    await expect(page.getByText("Belum ada tugas unduhan")).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });
});

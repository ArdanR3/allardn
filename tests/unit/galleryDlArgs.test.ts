import { describe, expect, it } from "vitest";
import {
  buildGalleryDlDownloadArgs,
  buildGalleryDlInspectArgs,
  isLikelyPhotoUrl,
  parseGalleryDlDumpJson,
  shouldFallbackToGalleryDl,
} from "../../apps/api/src/media/galleryDlArgs.js";
import { buildYtDlpThumbnailArgs } from "../../apps/api/src/media/ytDlpArgs.js";

describe("galleryDlArgs & fallback detection", () => {
  const igUrl = "https://www.instagram.com/p/CxYzPhoto01/";

  it("builds safe inspect and download args with '--' immediately before URL and range limit", () => {
    const inspectArgs = buildGalleryDlInspectArgs(igUrl, { maxPhotos: 25 });
    expect(inspectArgs).toContain("--dump-json");
    expect(inspectArgs).toContain("--range");
    expect(inspectArgs).toContain("1-25");
    expect(inspectArgs.slice(-2)).toEqual(["--", igUrl]);

    const dlArgs = buildGalleryDlDownloadArgs({
      url: igUrl,
      targetDir: "/tmp/job-stage",
      maxPhotos: 30,
    });
    expect(dlArgs).toContain("-D");
    expect(dlArgs).toContain("/tmp/job-stage");
    expect(dlArgs).toContain("--range");
    expect(dlArgs).toContain("1-30");
    expect(dlArgs).not.toContain("--cookies");
    expect(dlArgs.slice(-2)).toEqual(["--", igUrl]);
  });

  it("includes --cookies only when configured and file exists", () => {
    const missing = buildGalleryDlDownloadArgs({
      url: igUrl,
      targetDir: "/tmp/stage",
      cookiesFilePath: "/app/cookies.txt",
      cookiesFileExists: () => false,
    });
    expect(missing).not.toContain("--cookies");

    const present = buildGalleryDlDownloadArgs({
      url: igUrl,
      targetDir: "/tmp/stage",
      cookiesFilePath: "/app/cookies.txt",
      cookiesFileExists: () => true,
    });
    const idx = present.indexOf("--cookies");
    expect(idx).toBeGreaterThan(-1);
    expect(present[idx + 1]).toBe("/app/cookies.txt");
    expect(present.slice(-2)).toEqual(["--", igUrl]);

    const thumbArgs = buildYtDlpThumbnailArgs({
      url: "https://youtu.be/dQw4w9WgXcQ",
      outputTemplate: "/tmp/cover.%(ext)s",
      cookiesFilePath: "/app/cookies.txt",
      cookiesFileExists: () => true,
    });
    expect(thumbArgs).toContain("--skip-download");
    expect(thumbArgs).toContain("--write-thumbnail");
    expect(thumbArgs).toContain("--no-exec");
    expect(thumbArgs.slice(-2)).toEqual(["--", "https://youtu.be/dQw4w9WgXcQ"]);
  });

  it("detects photo-specific URLs and yt-dlp no-video fallback errors", () => {
    expect(isLikelyPhotoUrl("https://www.tiktok.com/@creator/photo/7401928371")).toBe(true);
    expect(isLikelyPhotoUrl("https://www.facebook.com/photo/?fbid=12345")).toBe(true);
    expect(isLikelyPhotoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(false);

    expect(shouldFallbackToGalleryDl("ERROR: [Instagram] CxYz: There is no video in this post")).toBe(true);
    expect(shouldFallbackToGalleryDl("ERROR: No video formats found!")).toBe(true);
    expect(shouldFallbackToGalleryDl("ERROR: Unsupported URL: https://x.com/user/status/1")).toBe(true);
    expect(shouldFallbackToGalleryDl("ERROR: Sign in to confirm your age")).toBe(false);
  });

  it("parses gallery-dl --dump-json for single photo and multi-photo carousels", () => {
    const singleDump = JSON.stringify([
      [2, { description: "Sunset over Jakarta", username: "ardan_shot" }],
      [3, "https://cdn.example.com/photo1.jpg", { filename: "photo1" }],
    ]);
    expect(parseGalleryDlDumpJson(singleDump)).toEqual({
      title: "Sunset over Jakarta",
      uploader: "ardan_shot",
      thumbnail: "https://cdn.example.com/photo1.jpg",
      photoCount: 1,
      mediaKind: "photo",
      imageUrls: ["https://cdn.example.com/photo1.jpg"],
      httpHeaders: {},
    });

    const carouselDump = JSON.stringify([
      [2, { caption: "Studio Session Carousel", author: "sweet_ref" }],
      [3, "https://cdn.example.com/slide1.jpg", {}],
      [3, "https://cdn.example.com/slide2.jpg", {}],
      [3, "https://cdn.example.com/slide3.jpg", {}],
    ]);
    expect(parseGalleryDlDumpJson(carouselDump)).toEqual({
      title: "Studio Session Carousel",
      uploader: "sweet_ref",
      thumbnail: "https://cdn.example.com/slide1.jpg",
      photoCount: 3,
      mediaKind: "carousel",
      imageUrls: [
        "https://cdn.example.com/slide1.jpg",
        "https://cdn.example.com/slide2.jpg",
        "https://cdn.example.com/slide3.jpg",
      ],
      httpHeaders: {},
    });
  });
});

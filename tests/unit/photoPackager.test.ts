import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { packageDownloadedPhotos } from "../../apps/api/src/media/photoPackager.js";

describe("photoPackager (single photo vs carousel ZIP)", () => {
  let tmpRoot: string;
  let stageDir: string;
  let downloadsDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "allardn-photo-"));
    stageDir = path.join(tmpRoot, "stage");
    downloadsDir = path.join(tmpRoot, "downloads");
    await fs.mkdir(stageDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("outputs a direct image file when only 1 photo is downloaded (original and converted JPG)", async () => {
    await fs.writeFile(path.join(stageDir, "slide_01.webp"), Buffer.from("webp-raw-bytes"));

    const originalRes = await packageDownloadedPhotos({
      jobId: "job-single-orig",
      sourceDir: stageDir,
      downloadsDir,
      format: "photo_original",
      maxPhotos: 30,
      ffmpegBin: "ffmpeg",
    });

    expect(originalRes.fileName).toBe("job-single-orig.webp");
    expect(originalRes.photoCount).toBe(1);
    expect(originalRes.fileSizeBytes).toBe(14);

    const convertSpy = vi.fn(async ({ outputPath }: { outputPath: string }) => {
      await fs.writeFile(outputPath, Buffer.from("converted-jpg-data"));
    });

    const jpgRes = await packageDownloadedPhotos({
      jobId: "job-single-jpg",
      sourceDir: stageDir,
      downloadsDir,
      format: "photo_jpg",
      maxPhotos: 30,
      ffmpegBin: "ffmpeg",
      convertImage: convertSpy,
    });

    expect(convertSpy).toHaveBeenCalledTimes(1);
    expect(jpgRes.fileName).toBe("job-single-jpg.jpg");
    expect(jpgRes.photoCount).toBe(1);
    expect(jpgRes.fileSizeBytes).toBe(18);
  });

  it("automatically packs multi-photo carousels into a valid .zip archive respecting maxPhotos", async () => {
    await fs.writeFile(path.join(stageDir, "01.jpg"), Buffer.from("img-one"));
    await fs.writeFile(path.join(stageDir, "02.jpg"), Buffer.from("img-two"));
    await fs.writeFile(path.join(stageDir, "03.jpg"), Buffer.from("img-three"));
    await fs.writeFile(path.join(stageDir, "04.jpg"), Buffer.from("img-four"));
    await fs.writeFile(path.join(stageDir, "meta.json"), Buffer.from("{}"));

    const convertSpy = vi.fn(async ({ inputPath, outputPath }: { inputPath: string; outputPath: string }) => {
      const content = await fs.readFile(inputPath);
      await fs.writeFile(outputPath, Buffer.concat([Buffer.from("PNG:"), content]));
    });

    const zipRes = await packageDownloadedPhotos({
      jobId: "job-carousel",
      sourceDir: stageDir,
      downloadsDir,
      format: "photo_png",
      maxPhotos: 3,
      ffmpegBin: "ffmpeg",
      convertImage: convertSpy,
    });

    expect(zipRes.fileName).toBe("job-carousel.zip");
    expect(zipRes.photoCount).toBe(3);
    expect(convertSpy).toHaveBeenCalledTimes(3);

    const zipBytes = await fs.readFile(zipRes.filePath);
    const unzipped = unzipSync(new Uint8Array(zipBytes));
    const names = Object.keys(unzipped).sort();
    expect(names).toEqual(["photo_01.png", "photo_02.png", "photo_03.png"]);
    expect(Buffer.from(unzipped["photo_01.png"]!).toString("utf8")).toBe("PNG:img-one");
  });
});

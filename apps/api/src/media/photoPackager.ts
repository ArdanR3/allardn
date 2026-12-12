import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import { sanitizeDownloadFilename } from "../queue/pathSafety.js";

export type PhotoFormat = "photo_original" | "photo_jpg" | "photo_png";

export interface ConvertImageParams {
  inputPath: string;
  outputPath: string;
  format: "photo_jpg" | "photo_png";
}

export type ConvertImageFn = (params: ConvertImageParams) => Promise<void>;

export interface PackagePhotosParams {
  jobId: string;
  sourceDir: string;
  downloadsDir: string;
  format: PhotoFormat;
  maxPhotos: number;
  ffmpegBin: string;
  convertImage?: ConvertImageFn;
}

export interface PackagedPhotoResult {
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  photoCount: number;
}

const IMAGE_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".avif",
  ".bmp",
]);

export function createFfmpegImageConverter(ffmpegBin: string): ConvertImageFn {
  return ({ inputPath, outputPath, format }) =>
    new Promise<void>((resolve, reject) => {
      const args =
        format === "photo_jpg"
          ? ["-y", "-loglevel", "error", "-i", inputPath, "-frames:v", "1", "-q:v", "2", outputPath]
          : ["-y", "-loglevel", "error", "-i", inputPath, "-frames:v", "1", outputPath];

      let stderr = "";
      const child = spawn(ffmpegBin, args, { shell: false, windowsHide: true });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      child.on("error", (err) => {
        reject(new Error(`Gagal menjalankan FFmpeg untuk konversi foto: ${err.message}`));
      });

      child.on("close", (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(
              stderr.trim() || `FFmpeg gagal mengonversi foto (exit code ${code ?? "unknown"}).`
            )
          );
        }
      });
    });
}

async function collectImages(dir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (IMAGE_EXTENSIONS.has(ext)) {
          results.push(fullPath);
        }
      }
    }
  }

  await walk(dir);
  return results;
}

export async function packageDownloadedPhotos(
  params: PackagePhotosParams
): Promise<PackagedPhotoResult> {
  const converter = params.convertImage ?? createFfmpegImageConverter(params.ffmpegBin);
  const rawImages = (await collectImages(params.sourceDir)).slice(0, Math.max(1, params.maxPhotos));

  if (rawImages.length === 0) {
    throw new Error("Tidak ada file gambar yang berhasil diunduh.");
  }

  const processedDir = path.join(params.sourceDir, "_processed");
  await fs.mkdir(processedDir, { recursive: true });

  const finalFiles: Array<{ archiveName: string; fullPath: string; ext: string }> = [];

  for (let i = 0; i < rawImages.length; i += 1) {
    const inputPath = rawImages[i]!;
    const origExt = path.extname(inputPath).toLowerCase() || ".jpg";
    const paddedIndex = String(i + 1).padStart(2, "0");

    if (params.format === "photo_original") {
      const safeName = sanitizeDownloadFilename(`photo_${paddedIndex}${origExt}`);
      finalFiles.push({ archiveName: safeName, fullPath: inputPath, ext: origExt });
      continue;
    }

    const targetExt = params.format === "photo_jpg" ? ".jpg" : ".png";
    const outName = sanitizeDownloadFilename(`photo_${paddedIndex}${targetExt}`);
    const outPath = path.join(processedDir, outName);

    await converter({
      inputPath,
      outputPath: outPath,
      format: params.format,
    });

    finalFiles.push({ archiveName: outName, fullPath: outPath, ext: targetExt });
  }

  await fs.mkdir(params.downloadsDir, { recursive: true });

  if (finalFiles.length === 1) {
    const single = finalFiles[0]!;
    const fileName = `${params.jobId}${single.ext}`;
    const destPath = path.join(params.downloadsDir, fileName);
    await fs.copyFile(single.fullPath, destPath);
    const stat = await fs.stat(destPath);
    return {
      fileName,
      filePath: destPath,
      fileSizeBytes: stat.size,
      photoCount: 1,
    };
  }

  const zipInput: Record<string, Uint8Array> = {};
  for (const item of finalFiles) {
    const bytes = await fs.readFile(item.fullPath);
    zipInput[item.archiveName] = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  // Store-level ZIP (level: 0) avoids wasting CPU re-compressing already compressed images
  const zippedBytes = zipSync(zipInput, { level: 0 });
  const fileName = `${params.jobId}.zip`;
  const destPath = path.join(params.downloadsDir, fileName);
  await fs.writeFile(destPath, zippedBytes);

  return {
    fileName,
    filePath: destPath,
    fileSizeBytes: zippedBytes.byteLength,
    photoCount: finalFiles.length,
  };
}

import fs from "node:fs";
import { isAudioFormat, isPhotoFormat, type MediaFormat } from "@allardn/shared";

export interface CookiesOptions {
  cookiesFilePath?: string;
  cookiesFileExists?: (filePath: string) => boolean;
}

export interface BuildDownloadArgsParams extends CookiesOptions {
  url: string;
  format: MediaFormat;
  outputTemplate: string;
}

export const PROGRESS_DOWNLOAD_TEMPLATE =
  "download:ALLARDN_PROGRESS|downloading|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s";

export const PROGRESS_POSTPROCESS_TEMPLATE =
  "postprocess:ALLARDN_PROGRESS|postprocess|%(progress.status)s|%(progress.postprocessor)s";

type VideoOrAudioFormat = Exclude<MediaFormat, "photo_original" | "photo_jpg" | "photo_png">;

const FORMAT_ARGS: Record<VideoOrAudioFormat, readonly string[]> = {
  mp4_best: [
    "-f",
    "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_1080: [
    "-f",
    "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_720: [
    "-f",
    "bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_480: [
    "-f",
    "bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp3_320: ["-x", "--audio-format", "mp3", "--audio-quality", "320K"],
  mp3_192: ["-x", "--audio-format", "mp3", "--audio-quality", "192K"],
  mp3_128: ["-x", "--audio-format", "mp3", "--audio-quality", "128K"],
};

function appendCookiesIfPresent(args: string[], options?: CookiesOptions): void {
  const cookiesPath = options?.cookiesFilePath?.trim();
  if (!cookiesPath) return;

  const existsFn = options?.cookiesFileExists ?? fs.existsSync;
  if (existsFn(cookiesPath)) {
    args.push("--cookies", cookiesPath);
  }
}

export function buildInspectArgs(url: string, options?: CookiesOptions): string[] {
  const args: string[] = [
    "--dump-single-json",
    "--no-playlist",
    "--no-exec",
    "--no-warnings",
    "--skip-download",
  ];

  appendCookiesIfPresent(args, options);
  args.push("--", url);
  return args;
}

export function buildDownloadArgs(params: BuildDownloadArgsParams): string[] {
  if (isPhotoFormat(params.format)) {
    throw new Error(`Format foto '${params.format}' tidak diproses oleh buildDownloadArgs video/audio.`);
  }
  const args: string[] = [
    "--no-playlist",
    "--no-exec",
    "--restrict-filenames",
    "--newline",
    "--progress-template",
    PROGRESS_DOWNLOAD_TEMPLATE,
    "--progress-template",
    PROGRESS_POSTPROCESS_TEMPLATE,
    ...FORMAT_ARGS[params.format as VideoOrAudioFormat],
    "-o",
    params.outputTemplate,
    "--print",
    "after_move:ALLARDN_FILE|%(filepath)s",
  ];

  appendCookiesIfPresent(args, params);
  args.push("--", params.url);
  return args;
}

export function buildYtDlpThumbnailArgs(params: {
  url: string;
  outputTemplate: string;
  cookiesFilePath?: string;
  cookiesFileExists?: (filePath: string) => boolean;
}): string[] {
  const args: string[] = [
    "--no-playlist",
    "--no-exec",
    "--restrict-filenames",
    "--skip-download",
    "--write-thumbnail",
    "-o",
    params.outputTemplate,
  ];
  appendCookiesIfPresent(args, params);
  args.push("--", params.url);
  return args;
}

export { isAudioFormat, isPhotoFormat };

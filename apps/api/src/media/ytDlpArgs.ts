import fs from "node:fs";
import { isAudioFormat, isPhotoFormat, type MediaFormat, type Platform } from "@allardn/shared";

export interface CookiesOptions {
  cookiesFilePath?: string;
  cookiesFileExists?: (filePath: string) => boolean;
  platform?: Platform;
  impersonate?: string;
  userAgent?: string;
  extractorArgs?: string[];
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
    "-S",
    "vcodec:h264,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][ext=mp4]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/b[vcodec^=avc1][ext=mp4]/b[ext=mp4]/bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_1080: [
    "-S",
    "vcodec:h264,res:1080,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_720: [
    "-S",
    "vcodec:h264,res:720,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp4_480: [
    "-S",
    "vcodec:h264,res:480,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1][height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
  ],
  mp3_320: ["-x", "--audio-format", "mp3", "--audio-quality", "320K"],
  mp3_192: ["-x", "--audio-format", "mp3", "--audio-quality", "192K"],
  mp3_128: ["-x", "--audio-format", "mp3", "--audio-quality", "128K"],
};

function appendRuntimeOptions(args: string[], options?: CookiesOptions): void {
  if (options?.impersonate) {
    args.push("--impersonate", options.impersonate);
  } else if (options?.platform === "tiktok" && options.impersonate !== "") {
    args.push("--impersonate", "chrome");
  }

  if (options?.userAgent?.trim()) {
    args.push("--user-agent", options.userAgent.trim());
  }

  if (options?.extractorArgs && options.extractorArgs.length > 0) {
    for (const extArg of options.extractorArgs) {
      if (extArg.trim()) {
        args.push("--extractor-args", extArg.trim());
      }
    }
  }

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

  appendRuntimeOptions(args, options);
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

  appendRuntimeOptions(args, params);
  args.push("--", params.url);
  return args;
}

export function buildYtDlpThumbnailArgs(params: {
  url: string;
  outputTemplate: string;
  platform?: Platform;
  impersonate?: string;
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
  appendRuntimeOptions(args, params);
  args.push("--", params.url);
  return args;
}

export { isAudioFormat, isPhotoFormat };

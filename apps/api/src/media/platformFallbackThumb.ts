import zlib from "node:zlib";
import type { Platform } from "@allardn/shared";

const WIDTH = 320;
const HEIGHT = 180;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const PLATFORM_THEMES: Record<Platform, { bgTop: Rgb; bgBottom: Rgb; accent: Rgb; stripe: Rgb }> = {
  youtube: {
    bgTop: { r: 28, g: 12, b: 16 },
    bgBottom: { r: 72, g: 10, b: 22 },
    accent: { r: 220, g: 20, b: 60 },
    stripe: { r: 255, g: 255, b: 255 },
  },
  tiktok: {
    bgTop: { r: 12, g: 18, b: 24 },
    bgBottom: { r: 30, g: 14, b: 30 },
    accent: { r: 0, g: 242, b: 234 },
    stripe: { r: 255, g: 0, b: 80 },
  },
  instagram: {
    bgTop: { r: 34, g: 14, b: 36 },
    bgBottom: { r: 86, g: 24, b: 48 },
    accent: { r: 225, g: 48, b: 108 },
    stripe: { r: 247, g: 119, b: 55 },
  },
  x: {
    bgTop: { r: 15, g: 18, b: 24 },
    bgBottom: { r: 28, g: 36, b: 48 },
    accent: { r: 29, g: 155, b: 240 },
    stripe: { r: 244, g: 244, b: 246 },
  },
  facebook: {
    bgTop: { r: 14, g: 24, b: 46 },
    bgBottom: { r: 24, g: 58, b: 118 },
    accent: { r: 24, g: 119, b: 242 },
    stripe: { r: 218, g: 234, b: 255 },
  },
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function generatePlatformPng(platform: Platform): Buffer {
  const theme = PLATFORM_THEMES[platform];
  const stride = WIDTH * 3 + 1;
  const raw = Buffer.alloc(stride * HEIGHT);

  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;

  for (let y = 0; y < HEIGHT; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: None
    const ty = y / (HEIGHT - 1);

    for (let x = 0; x < WIDTH; x += 1) {
      let r = Math.round(theme.bgTop.r + (theme.bgBottom.r - theme.bgTop.r) * ty);
      let g = Math.round(theme.bgTop.g + (theme.bgBottom.g - theme.bgTop.g) * ty);
      let b = Math.round(theme.bgTop.b + (theme.bgBottom.b - theme.bgTop.b) * ty);

      // Subtle diagonal broadcast studio stripe band
      const diag = x + y * 0.65;
      if (diag > 295 && diag < 325) {
        r = theme.accent.r;
        g = theme.accent.g;
        b = theme.accent.b;
      } else if (diag >= 325 && diag < 337) {
        r = theme.stripe.r;
        g = theme.stripe.g;
        b = theme.stripe.b;
      }

      // Centered broadcast play-circle emblem
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist <= 30 && dist >= 25) {
        r = theme.accent.r;
        g = theme.accent.g;
        b = theme.accent.b;
      } else if (dist < 25) {
        r = Math.min(255, r + 14);
        g = Math.min(255, g + 14);
        b = Math.min(255, b + 14);
        // Play triangle inside circle
        if (dx >= -7 && dx <= 11 && Math.abs(dy) <= ((11 - dx) * 12) / 18) {
          r = 255;
          g = 255;
          b = 255;
        }
      }

      // Crisp bottom accent rule
      if (y >= HEIGHT - 5) {
        r = theme.accent.r;
        g = theme.accent.g;
        b = theme.accent.b;
      }

      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

const CACHE = new Map<Platform, Buffer>();

export function getPlatformFallbackThumbPng(platform: Platform): Buffer {
  const existing = CACHE.get(platform);
  if (existing) return existing;
  const generated = generatePlatformPng(platform);
  CACHE.set(platform, generated);
  return generated;
}

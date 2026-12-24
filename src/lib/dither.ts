/**
 * Build-time dot-matrix dither of an image (refs: dot-matrix posters, 1-bit dithered renders).
 * Runs in Node during `astro build` with sharp and returns a PNG: square dots on a fixed grid,
 * tone by a 4 x 4 ordered (Bayer) threshold, palette colours only: #F8F8F8 for highlights,
 * #888888 for mid-tones, nothing (transparent) in the shadows, so the page's charcoal is the
 * ground. No JS in the page.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import sharp from 'sharp';

export interface DitherOptions {
  /** Dots per row. */
  cols: number;
  /** Rows. */
  rows: number;
  /** Grid pitch in output pixels. */
  pitch: number;
  /** Dot size in output pixels (≤ pitch). */
  dot: number;
  /** Source region in source pixels (default: whole image). Aspect should match cols : rows. */
  region?: { left: number; top: number; width: number; height: number };
  /** Contrast curve on luminance (1 = linear, < 1 lifts shadows). */
  gamma?: number;
  /** Luminance below which a cell stays empty, so shadows read as clean black. */
  floor?: number;
  /**
   * Share (0..1) of strong-edge dots drawn in the accent red, the "breaking edge" marks of the
   * design direction. Deterministic per cell, so builds are stable. 0 = none (default).
   */
  accent?: number;
}

const BAYER8 = [
  0, 32, 8, 40, 2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
];
const HI = [0xf8, 0xf8, 0xf8];
const MID = [0x88, 0x88, 0x88];
const ACCENT = [0xff, 0x1e, 0x00];

/** Stable 0..1 hash of a cell. */
const cellHash = (r: number, c: number) => {
  let h = (r * 374761393 + c * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const cache = new Map<string, Buffer>();

/** `src` is a path relative to the project root (e.g. `src/assets/portrait.jpg`) or absolute. */
export async function ditherPng(src: string, o: DitherOptions): Promise<Buffer> {
  const key = `${src}|${JSON.stringify(o)}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const img = sharp(resolve(process.cwd(), src));
  let region = o.region;
  if (!region) {
    const m = await img.metadata();
    const w = m.width ?? 1;
    const h = m.height ?? 1;
    // Centre crop to cols : rows.
    const want = o.cols / o.rows;
    const cw = Math.min(w, Math.round(h * want));
    const ch = Math.min(h, Math.round(w / want));
    region = { left: Math.round((w - cw) / 2), top: Math.round((h - ch) / 2), width: cw, height: ch };
  }
  const { data } = await img
    .extract(region)
    .resize(o.cols, o.rows, { fit: 'fill' })
    .greyscale()
    .normalise()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const W = o.cols * o.pitch;
  const H = o.rows * o.pitch;
  const out = Buffer.alloc(W * H * 4); // transparent
  const gamma = o.gamma ?? 1;
  const floor = o.floor ?? 0.12;
  const accent = o.accent ?? 0;
  const lum = (r: number, c: number) => data[Math.min(o.rows - 1, Math.max(0, r)) * o.cols + Math.min(o.cols - 1, Math.max(0, c))]! / 255;
  const plot = (px: number, py: number, rgb: number[]) => {
    const i = (py * W + px) * 4;
    out[i] = rgb[0]!;
    out[i + 1] = rgb[1]!;
    out[i + 2] = rgb[2]!;
    out[i + 3] = 255;
  };
  for (let r = 0; r < o.rows; r++) {
    for (let c = 0; c < o.cols; c++) {
      // Subtle local contrast boost (STIIL sharpening feel) so silhouettes read crisply in the backdrop.
      const v = lum(r, c);
      const avg = (lum(r - 1, c) + lum(r + 1, c) + lum(r, c - 1) + lum(r, c + 1)) * 0.25;
      const sharpV = Math.min(1, Math.max(0, v + 0.35 * (v - avg)));
      const l = Math.pow(sharpV, gamma);
      const thr = (BAYER8[(r & 7) * 8 + (c & 7)]! / 64) * 0.92 + 0.04;
      if (l < floor || l < thr) continue;
      let rgb = l > 0.56 ? HI : MID;
      let isEdgeAccent = false;
      if (accent > 0) {
        // Edge strength: how far the cell's tone jumps against its neighbours.
        const e = Math.max(Math.abs(lum(r, c + 2) - lum(r, c - 2)), Math.abs(lum(r + 2, c) - lum(r - 2, c)));
        if (e > 0.38 && cellHash(r, c) < accent) {
          rgb = ACCENT;
          isEdgeAccent = true;
        }
      }
      // STIIL-inspired multi-scale geometric dither:
      // - Highlights & accent edge sparks -> dense solid square mark
      // - Mid-tones -> hollow 1 px concentric square frame (architectural stipple texture)
      // - Low-mids -> compact inner core dot
      const x0 = c * o.pitch;
      const y0 = r * o.pitch;
      if (isEdgeAccent || l > 0.62) {
        for (let y = 0; y < o.dot; y++) {
          for (let x = 0; x < o.dot; x++) plot(x0 + x, y0 + y, rgb);
        }
      } else if (l > 0.36 && o.dot >= 4) {
        for (let y = 0; y < o.dot; y++) {
          for (let x = 0; x < o.dot; x++) {
            if (x === 0 || y === 0 || x === o.dot - 1 || y === o.dot - 1) plot(x0 + x, y0 + y, rgb);
          }
        }
      } else {
        const pad = Math.floor((o.dot - 2) / 2);
        for (let y = 0; y < 2; y++) {
          for (let x = 0; x < 2; x++) plot(x0 + pad + x, y0 + pad + y, rgb);
        }
      }
    }
  }
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } })
    .png({ palette: true, colours: 8, compressionLevel: 9, effort: 10 })
    .toBuffer();
  cache.set(key, png);
  return png;
}

/**
 * A work's cover file on disk, read from the `cover:` line of its index.md
 * (the content layer only exposes the processed image).
 */
export function coverPath(entryFilePath: string): string {
  const md = readFileSync(resolve(process.cwd(), entryFilePath), 'utf8');
  const rel = md.match(/^cover:\s*["']?([^"'\s#]+)/m)?.[1] ?? './cover.jpg';
  return resolve(process.cwd(), dirname(entryFilePath), rel);
}

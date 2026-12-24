/**
 * ASCII scramble field (ref: a canvas technique that redraws a logo as ~10,000 characters).
 * A source (a wordmark or a photo) is painted offscreen and sampled on a grid of cells; each
 * cell's brightness picks a glyph from a density ramp, so the shape is drawn by characters and
 * dark cells stay empty (the page's charcoal is the ground).
 *
 * Kept calm on purpose (sh0d: "quá loạn", "minimal hơn"):
 * - a sparse shimmer: ~4.5 % of lit cells at a time swap to a nearby-density glyph and settle, and a
 *   light sprinkle of faint stray glyphs flickers in the empty cells right around the shape;
 * - the pointer gives a soft local stir: cells near it drift (≤ `push` px, under the 14 px rule)
 *   with a damped spring and scramble a little harder, then settle back;
 * - palette only: #f8f8f8 bright, #888 mid, a very few #ff1e00 glyphs at strong edges.
 *
 * Cost: glyphs are pre-rendered once into an atlas and blitted; at rest only the few changing
 * cells are redrawn, at ~24 fps. Rendering stops while off-screen or the tab is hidden. Under
 * reduced motion it draws one static frame and listens to nothing.
 */

export interface AsciiSource {
  /** Load what the source needs (fonts, an image). */
  prepare?(): Promise<void>;
  /** Paint the source white (text) or in colour (image) into a `w` x `h` css-px context. */
  paint(ctx: CanvasRenderingContext2D, w: number, h: number, canvas: HTMLCanvasElement): void;
  /** Stretch the sampled tones to the full range (photos). */
  normalise?: boolean;
}

export interface AsciiOptions {
  source: AsciiSource;
  /** Cell width in css px (or a function of the box size). Height = width x `aspect`. */
  cell?: number | ((w: number, h: number) => number);
  aspect?: number;
  /** Density ramp, light to dense; index 0 is empty. */
  ramp?: string;
  /** Tone curve (> 1 darkens mids) and the tone below which a cell stays empty. */
  gamma?: number;
  floor?: number;
  /** Local contrast (unsharp mask on the cell grid), so fingers and eyes read in bright skin. */
  sharpen?: number;
  /** Tone above which a glyph is drawn in #f8f8f8 instead of #888. */
  hi?: number;
  /** Share (0..1) of strong-edge cells drawn in the accent. */
  accent?: number;
  /** Share of lit cells scrambling at any moment. */
  shimmer?: number;
  /** Share of the empty cells next to the shape showing a faint stray glyph at any moment. */
  strays?: number;
  /** Pointer stir: radius and max drift in css px. 0 radius = no pointer. */
  radius?: number;
  push?: number;
  /** Scramble-in on mount, ms (0 = none). */
  intro?: number;
  /**
   * Luminance-coupled photo reveal inside the ASCII canvas itself: as the pointer glides over
   * the field, bright/dense ASCII cells decode smoothly into the crisp underlying photo while
   * frontier glyphs softly stir & scramble, leaving a silky fading wake.
   */
  reveal?: {
    radius: number;
    /** Base resting opacity of ASCII glyphs (0..1) when canvas CSS opacity is 1. */
    glyphAlpha?: number;
    /** Residual glyph multiplier (0..1) inside the fully revealed core. */
    glyphInside?: number;
  };
}

export interface Ascii {
  /** Resolves after the first frame is drawn. */
  ready: Promise<void>;
  pause(): void;
  resume(): void;
  /** Scatter and fade every glyph out over `ms`. */
  dissolve(ms: number): Promise<void>;
  destroy(): void;
}

const RAMP = ' .:-=+*#%@';
const MID = '#888888';
const reduceQuery = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Stable 0..1 hash of an integer. */
const hash = (n: number) => {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const cssVar = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** Wait for a font without ever blocking long (fonts are display: optional). */
const loadFont = (font: string) =>
  Promise.race([
    document.fonts.load(font).catch(() => undefined),
    new Promise((r) => setTimeout(r, 1200)),
  ]).then(() => undefined);

const monoFamily = () => cssVar('--font-mono', '') || 'ui-monospace, monospace';

/* ------------------------------------------------------------------------------------------ */
/* Sources                                                                                    */
/* ------------------------------------------------------------------------------------------ */

/**
 * The words of an element (each `[data-word]` span), drawn where the page lays them out, in the
 * element's own font. The canvas is positioned over the element, so the ASCII wordmark sits
 * exactly on the (now transparent) live text.
 */
export function elementTextSource(el: HTMLElement): AsciiSource {
  return {
    async prepare() {
      const cs = getComputedStyle(el);
      await loadFont(`${cs.fontWeight} 100px ${cs.fontFamily}`);
    },
    paint(ctx, _w, _h, canvas) {
      const cs = getComputedStyle(el);
      const box = canvas.getBoundingClientRect();
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'alphabetic';
      const m = ctx.measureText('H');
      el.querySelectorAll<HTMLElement>('[data-word]').forEach((w) => {
        const r = w.getBoundingClientRect();
        // An inline box's content area runs from the font's ascent to its descent.
        const base = r.top - box.top + m.fontBoundingBoxAscent;
        ctx.fillText((w.textContent ?? '').toUpperCase(), r.left - box.left, base);
      });
    },
  };
}

/** One line of text, fitted to `fill` of the box width and centred (the loader). */
export function fitTextSource(text: string, fill = 0.86, maxHeight = 0.5): AsciiSource {
  const family = () => cssVar('--font-sans', '') || 'system-ui, sans-serif';
  return {
    prepare: () => loadFont(`700 100px ${family()}`),
    paint(ctx, w, h) {
      ctx.font = `700 100px ${family()}`;
      ctx.letterSpacing = '-3px'; // -0.03em, as the About title
      const m = ctx.measureText(text);
      const size = Math.min((100 * w * fill) / m.width, (100 * h * maxHeight) / (m.actualBoundingBoxAscent || 72));
      ctx.font = `700 ${size}px ${family()}`;
      ctx.letterSpacing = `${-0.03 * size}px`;
      const n = ctx.measureText(text);
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(text, (w - n.width) / 2, (h + n.actualBoundingBoxAscent) / 2);
    },
  };
}

export interface ImageSourceOptions {
  /** object-position, 0..1 each. */
  position?: [number, number];
  /** Zoom about `origin` (0..1 of the box), as a CSS `scale` on the photo layer. */
  zoom?: () => number;
  origin?: () => [number, number];
}

/** A photo, cropped like `object-fit: cover` at `position`, then zoomed like the photo layer. */
export function imageSource(url: string, o: ImageSourceOptions = {}): AsciiSource {
  const img = new Image();
  img.decoding = 'async';
  return {
    normalise: true,
    async prepare() {
      img.src = url;
      await img.decode();
    },
    paint(ctx, w, h) {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      if (!iw || !ih) return;
      const [px, py] = o.position ?? [0.5, 0.5];
      const s = Math.max(w / iw, h / ih);
      const dw = iw * s, dh = ih * s;
      const z = o.zoom?.() ?? 1;
      const [ox, oy] = o.origin?.() ?? [0.5, 0.5];
      ctx.translate(ox * w, oy * h);
      ctx.scale(z, z);
      ctx.translate(-ox * w, -oy * h);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (w - dw) * px, (h - dh) * py, dw, dh);
    },
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Field                                                                                      */
/* ------------------------------------------------------------------------------------------ */

export function mountAscii(canvas: HTMLCanvasElement, opts: AsciiOptions): Ascii {
  const ctx = canvas.getContext('2d');
  const reduce = reduceQuery();
  const ramp = opts.ramp ?? RAMP;
  const N = ramp.length;
  const aspect = opts.aspect ?? 1.5;
  const gamma = opts.gamma ?? 1;
  const floor = opts.floor ?? 0.08;
  const hiT = opts.hi ?? 0.55;
  const accentShare = opts.accent ?? 0;
  const shimmer = opts.shimmer ?? 0.045;
  const strayShare = reduce ? 0 : (opts.strays ?? 0.03);
  const R = reduce ? 0 : (opts.radius ?? 0);
  const PUSH = opts.push ?? 6;
  const revealCfg = reduce ? undefined : opts.reveal;
  const revealR = revealCfg?.radius ?? 0;
  const glyphAlpha = revealCfg?.glyphAlpha ?? 1;
  const glyphInside = revealCfg?.glyphInside ?? 0.36;
  const interactive = R > 0 || revealR > 0;
  // Tone 3: the faint strays, #888 at 45 %.
  const COLOURS = [MID, cssVar('--text', '#f8f8f8'), cssVar('--accent', '#ff1e00'), 'rgba(136, 136, 136, 0.45)'];

  // Timing (taste): calm shimmer (sh0d asked for "thêm 1 chút noise": 2 % -> 4.5 %, a bit faster),
  // glyph swaps a few times a second, idle loop at ~24 fps.
  const IDLE_MS = 1000 / 24;
  const BUSY_MS = 15;
  const LIFE = 560; // ms a shimmering cell stays scrambled
  const SWAP = 130; // ms between its glyph swaps

  let dpr = 1, W = 0, H = 0, cw = 0, ch = 0, cols = 0, rows = 0, x0 = 0, y0 = 0;
  let base = new Int8Array(0); // ramp index per cell, 0 = empty
  let cur = new Int8Array(0); // glyph shown now
  let tone = new Uint8Array(0); // colour index
  let cellLum = new Float32Array(0); // normalised cell luminance (for luminance-coupled reveal)
  let rev = new Float32Array(0); // per-cell photo reveal strength 0..1
  let until = new Float32Array(0); // scramble end time (ms), 0 = settled
  let swapAt = new Float32Array(0);
  let spread = new Uint8Array(0); // how far from its own density a scramble may wander
  let ox = new Float32Array(0), oy = new Float32Array(0), vx = new Float32Array(0), vy = new Float32Array(0);
  let lit: number[] = [];
  let halo: number[] = []; // empty cells next to the shape, where strays may flicker
  let scrambling = new Set<number>();
  let moving = new Set<number>();
  let revealing = new Set<number>();
  let dirty = new Set<number>();
  let prevBox: [number, number, number, number] | null = null;
  let atlas: HTMLCanvasElement | null = null;
  let photoBuf: HTMLCanvasElement | null = null;
  let sw = 0, sh = 0; // atlas slot, device px
  let colX = new Int32Array(0), rowY = new Int32Array(0);

  let built = false, paused = false, visible = true, destroyed = false;
  let raf = 0, lastTick = 0;
  let introStart = -1, introMs = reduce ? 0 : (opts.intro ?? 0);
  let dissolving: { start: number; ms: number; done: () => void } | null = null;

  const pointer = { x: -1e4, y: -1e4, rx: -1e4, ry: -1e4, vx: 0, vy: 0, speed: 0, energy: 0, t: 0, inside: false };

  /* -- build --------------------------------------------------------------------------- */

  const buildAtlas = () => {
    const font = `500 ${(cw / 0.6) * dpr}px ${monoFamily()}`;
    sw = Math.ceil(cw * dpr) + 1;
    sh = Math.ceil(ch * dpr) + 1;
    atlas = document.createElement('canvas');
    atlas.width = sw * N;
    atlas.height = sh * COLOURS.length;
    const a = atlas.getContext('2d');
    if (!a) return;
    a.font = font;
    a.textAlign = 'center';
    a.textBaseline = 'middle';
    COLOURS.forEach((c, k) => {
      a.fillStyle = c;
      for (let g = 1; g < N; g++) {
        a.save();
        a.beginPath();
        a.rect(g * sw, k * sh, sw, sh);
        a.clip();
        a.fillText(ramp[g]!, g * sw + sw / 2, k * sh + sh / 2);
        a.restore();
      }
    });
  };

  const build = () => {
    if (!ctx) return;
    const box = canvas.getBoundingClientRect();
    W = box.width;
    H = box.height;
    if (W < 4 || H < 4) return;
    dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const c = opts.cell;
    cw = typeof c === 'function' ? c(W, H) : (c ?? 7);
    ch = cw * aspect;
    cols = Math.floor(W / cw);
    rows = Math.floor(H / ch);
    x0 = (W - cols * cw) / 2;
    y0 = (H - rows * ch) / 2;
    colX = Int32Array.from({ length: cols + 1 }, (_, i) => Math.round((x0 + i * cw) * dpr));
    rowY = Int32Array.from({ length: rows + 1 }, (_, i) => Math.round((y0 + i * ch) * dpr));

    // Sample the source at 2 x 2 per cell, then average.
    const S = 2;
    const off = document.createElement('canvas');
    off.width = cols * S;
    off.height = rows * S;
    const o = off.getContext('2d', { willReadFrequently: true });
    if (!o) return;
    o.scale((cols * S) / (cols * cw), (rows * S) / (rows * ch));
    o.translate(-x0, -y0);
    opts.source.paint(o, W, H, canvas);
    const px = o.getImageData(0, 0, off.width, off.height).data;
    const n = cols * rows;
    const lum = new Float32Array(n);
    for (let r = 0; r < rows; r++)
      for (let q = 0; q < cols; q++) {
        let s = 0;
        for (let j = 0; j < S; j++)
          for (let i = 0; i < S; i++) {
            const k = ((r * S + j) * off.width + q * S + i) * 4;
            const a = px[k + 3]! / 255;
            s += a * (0.2126 * px[k]! + 0.7152 * px[k + 1]! + 0.0722 * px[k + 2]!) / 255;
          }
        lum[r * cols + q] = s / (S * S);
      }
    if (opts.source.normalise) {
      // Stretch 2nd..98th percentile to 0..1 (like sharp's normalise on the old dither).
      const sorted = Float32Array.from(lum).sort();
      const lo = sorted[Math.floor(n * 0.02)] ?? 0, hi = sorted[Math.floor(n * 0.98)] ?? 1;
      for (let i = 0; i < n; i++) lum[i] = Math.min(1, Math.max(0, (lum[i]! - lo) / Math.max(1e-3, hi - lo)));
    }
    const sharpen = opts.sharpen ?? 0;
    if (sharpen > 0) {
      const src = Float32Array.from(lum);
      const at = (r: number, q: number) => src[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, q))]!;
      for (let r = 0; r < rows; r++)
        for (let q = 0; q < cols; q++) {
          let b = 0;
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) b += at(r + j, q + i);
          const v = at(r, q);
          lum[r * cols + q] = Math.min(1, Math.max(0, v + sharpen * (v - b / 9)));
        }
    }
    for (let i = 0; i < n; i++) lum[i] = Math.pow(lum[i]!, gamma);
    cellLum = lum;
    rev = new Float32Array(n);
    revealing = new Set();

    // Full-resolution monochrome photo buffer aligned pixel-for-pixel with the ASCII grid.
    if (revealR > 0) {
      photoBuf = document.createElement('canvas');
      photoBuf.width = canvas.width;
      photoBuf.height = canvas.height;
      const pctx = photoBuf.getContext('2d');
      if (pctx) {
        pctx.save();
        pctx.scale(dpr, dpr);
        pctx.filter = 'grayscale(1) contrast(0.98) brightness(0.94)';
        opts.source.paint(pctx, W, H, canvas);
        pctx.restore();
      }
    } else {
      photoBuf = null;
    }

    base = new Int8Array(n);
    tone = new Uint8Array(n);
    lit = [];
    const L = (r: number, q: number) => lum[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, q))]!;
    for (let r = 0; r < rows; r++)
      for (let q = 0; q < cols; q++) {
        const i = r * cols + q;
        const v = lum[i]!;
        if (v <= floor) continue;
        const t = (v - floor) / (1 - floor);
        base[i] = Math.max(1, Math.min(N - 1, Math.round(t * (N - 1))));
        tone[i] = v > hiT ? 1 : 0;
        // Strong edge: the tone drops sharply to a neighbour. Only a hashed few turn red.
        const g = Math.max(Math.abs(v - L(r, q - 1)), Math.abs(v - L(r, q + 1)), Math.abs(v - L(r - 1, q)), Math.abs(v - L(r + 1, q)));
        if (accentShare > 0 && g > 0.35 && hash(i * 7 + 3) < accentShare) tone[i] = 2;
        lit.push(i);
      }
    // The halo: empty cells within 2 columns / 1 row of a lit cell.
    const near = new Uint8Array(n);
    for (const i of lit) {
      const q = i % cols, r = (i / cols) | 0;
      for (let j = -1; j <= 1; j++)
        for (let k = -2; k <= 2; k++) {
          const rr = r + j, qq = q + k;
          if (rr >= 0 && rr < rows && qq >= 0 && qq < cols) near[rr * cols + qq] = 1;
        }
    }
    halo = [];
    for (let i = 0; i < n; i++) if (near[i] && !base[i]) { halo.push(i); tone[i] = 3; }
    cur = Int8Array.from(base);
    until = new Float32Array(n);
    swapAt = new Float32Array(n);
    spread = new Uint8Array(n);
    ox = new Float32Array(n); oy = new Float32Array(n); vx = new Float32Array(n); vy = new Float32Array(n);
    scrambling = new Set();
    moving = new Set();
    dirty = new Set();
    prevBox = null;
    buildAtlas();
    built = true;
    drawAll(performance.now());
  };

  /* -- draw ---------------------------------------------------------------------------- */

  const blit = (i: number, g: number, dx = 0, dy = 0) => {
    if (!ctx) return;
    const rv = revealR > 0 ? rev[i]! : 0;
    const q = i % cols, r = (i / cols) | 0;
    if (rv > 0.005 && photoBuf) {
      const px0 = colX[q]!, py0 = rowY[r]!;
      const pw = colX[q + 1]! - px0, ph = rowY[r + 1]! - py0;
      ctx.globalAlpha = rv * 0.94;
      ctx.drawImage(photoBuf, px0, py0, pw, ph, px0, py0, pw, ph);
    }
    if (g > 0 && atlas) {
      const a = glyphAlpha * (1 - rv * (1 - glyphInside));
      if (a > 0.01) {
        ctx.globalAlpha = a;
        ctx.drawImage(atlas, g * sw, tone[i]! * sh, sw, sh, colX[q]! + Math.round(dx * dpr), rowY[r]! + Math.round(dy * dpr), sw, sh);
      }
    }
    ctx.globalAlpha = 1;
  };
  const clearCell = (i: number) => {
    const q = i % cols, r = (i / cols) | 0;
    ctx!.clearRect(colX[q]!, rowY[r]!, colX[q + 1]! - colX[q]!, rowY[r + 1]! - rowY[r]!);
  };

  /** Full redraw: the intro and the dissolve (short), and after a rebuild. */
  const drawAll = (now: number) => {
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;
    if (introMs > 0 && introStart !== -2) {
      if (introStart < 0) introStart = now;
      const t = (now - introStart) / introMs;
      for (const i of lit) {
        // Each cell resolves at its own time: a soft left-to-right sweep with jitter.
        const q = i % cols;
        const at = 0.55 * (q / cols) + 0.35 * hash(i);
        if (t < at - 0.12) continue;
        blit(i, t < at ? 1 + ((hash(i + Math.floor(now / 70)) * (N - 1)) | 0) : base[i]!);
      }
      if (t >= 1) introStart = -2; // done
      return;
    }
    if (dissolving) {
      const t = (now - dissolving.start) / dissolving.ms;
      const cx = cols / 2, cy = rows / 2;
      for (const i of lit) {
        const s = 0.5 * hash(i * 3 + 1); // start, 0..0.5
        const k = Math.min(1, Math.max(0, (t - s) / 0.5));
        if (k >= 1) continue;
        const q = i % cols, r = (i / cols) | 0;
        const ax = q - cx + (hash(i + 5) - 0.5) * 6, ay = (r - cy) * aspect + (hash(i + 9) - 0.5) * 6;
        const d = Math.hypot(ax, ay) || 1;
        const e = 1 - (1 - k) * (1 - k); // ease-out
        ctx.globalAlpha = 1 - k;
        blit(i, k > 0 && hash(i + Math.floor(now / 80)) < 0.5 ? 1 + ((hash(i * 11 + Math.floor(now / 80)) * (N - 1)) | 0) : cur[i]!, (ax / d) * 12 * e, (ay / d) * 12 * e);
      }
      ctx.globalAlpha = 1;
      return;
    }
    for (const i of lit) blit(i, cur[i]!, ox[i]!, oy[i]!);
  };

  /* -- step ---------------------------------------------------------------------------- */

  const scramble = (i: number, now: number, life: number, wide: number) => {
    if (!scrambling.has(i)) scrambling.add(i);
    until[i] = now + life;
    swapAt[i] = 0;
    spread[i] = Math.max(spread[i]!, wide);
  };

  const pickNear = (i: number) => {
    if (!base[i]) return 1 + ((Math.random() * 2) | 0); // a stray: '.' or ':' (ramp[1..2])
    const b = base[i]!, w = spread[i]! || 2;
    const lo = Math.max(1, b - w), hi = Math.min(N - 1, b + w);
    return lo + ((Math.random() * (hi - lo + 1)) | 0);
  };

  const step = (now: number, dt: number) => {
    // Shimmer: start a few new scrambles in proportion to the elapsed time.
    const starts = (lit.length * shimmer * dt) / LIFE;
    let k = Math.floor(starts) + (Math.random() < starts % 1 ? 1 : 0);
    while (k-- > 0 && lit.length) scramble(lit[(Math.random() * lit.length) | 0]!, now, LIFE * (0.6 + 0.8 * Math.random()), 2);
    // Strays: faint glyphs blinking in and out just outside the shape.
    const strays = (halo.length * strayShare * dt) / LIFE;
    k = Math.floor(strays) + (Math.random() < strays % 1 ? 1 : 0);
    while (k-- > 0 && halo.length) scramble(halo[(Math.random() * halo.length) | 0]!, now, LIFE * (0.5 + 0.8 * Math.random()), 1);

    // Luminance-coupled ASCII-to-photo reveal: bright/dense ASCII cells resolve first along the
    // portrait's actual anatomy, stirring and scrambling frontier glyphs into a silky fading wake.
    if (revealR > 0) {
      const f60 = Math.min(3, dt / 16.67);
      const targetEnergy = pointer.inside ? 1 : 0;
      pointer.energy += (targetEnergy - pointer.energy) * Math.min(1, (pointer.inside ? 0.16 : 0.09) * f60);
      if (pointer.energy < 0.004) pointer.energy = 0;

      if (pointer.inside) {
        if (pointer.rx < -1000) {
          pointer.rx = pointer.x;
          pointer.ry = pointer.y;
        } else {
          pointer.rx += (pointer.x - pointer.rx) * Math.min(1, 0.2 * f60);
          pointer.ry += (pointer.y - pointer.ry) * Math.min(1, 0.2 * f60);
        }
      }

      const touchSet = new Set<number>(revealing);
      if (pointer.energy > 0.004) {
        const reach = revealR * 1.32;
        const q0 = Math.max(0, Math.floor((pointer.rx - x0 - reach) / cw));
        const q1 = Math.min(cols - 1, Math.floor((pointer.rx - x0 + reach) / cw));
        const r0 = Math.max(0, Math.floor((pointer.ry - y0 - reach) / ch));
        const r1 = Math.min(rows - 1, Math.floor((pointer.ry - y0 + reach) / ch));
        for (let r = r0; r <= r1; r++)
          for (let q = q0; q <= q1; q++) touchSet.add(r * cols + q);
      }

      const sp = Math.min(1, pointer.speed / 1.4);
      for (const i of touchSet) {
        const q = i % cols, r = (i / cols) | 0;
        const cx = x0 + (q + 0.5) * cw, cy = y0 + (r + 0.5) * ch;
        let target = 0;
        if (pointer.energy > 0.004) {
          const dx = cx - pointer.rx, dy = cy - pointer.ry;
          const d = Math.hypot(dx, dy);
          const l = cellLum[i]!;
          // Only portrait cells (not empty dark ground) catch the reveal, shaped by real luminance.
          if (l > floor * 0.65 || base[i]! > 0) {
            const wave = Math.sin(cx * 0.022 + now * 0.0011) * 9 + Math.cos(cy * 0.025 - now * 0.0008) * 9;
            const effR = revealR * (0.58 + 0.62 * l) + wave;
            if (d < effR) {
              const u = 1 - d / Math.max(24, effR);
              target = u * u * (3 - 2 * u) * pointer.energy;
            }
          }
        }
        const prev = rev[i]!;
        const rate = target > prev ? 0.2 : 0.075;
        let next = prev + (target - prev) * Math.min(1, rate * f60);
        if (next < 0.004 && target === 0) next = 0;
        rev[i] = next;

        if (next > 0) {
          revealing.add(i);
          // Frontier interaction: cells actively decoding or re-encoding gently scramble & breathe.
          const delta = Math.abs(target - prev);
          if (base[i]! > 0 && next > 0.06 && next < 0.82 && (delta > 0.025 || sp > 0.06)) {
            if (Math.random() < (0.04 + 0.08 * sp) * f60) scramble(i, now, 220 + 200 * Math.random(), 2);
            if (sp > 0.06) {
              const dx = cx - pointer.rx, dy = cy - pointer.ry;
              const d = Math.hypot(dx, dy) || 1;
              const wf = (1 - next) * sp * 0.22 * f60;
              vx[i] = vx[i]! + (pointer.vx * 0.45 + (dx / d) * 0.25) * wf;
              vy[i] = vy[i]! + (pointer.vy * 0.45 + (dy / d) * 0.25) * wf;
              moving.add(i);
            }
          }
        } else {
          revealing.delete(i);
        }
      }
    }

    // Pointer stir.
    if (R > 0 && pointer.inside) {
      const sp = Math.min(1, pointer.speed / 1.2); // only a moving pointer stirs
      const q0 = Math.max(0, Math.floor((pointer.x - x0 - R) / cw)), q1 = Math.min(cols - 1, Math.floor((pointer.x - x0 + R) / cw));
      const r0 = Math.max(0, Math.floor((pointer.y - y0 - R) / ch)), r1 = Math.min(rows - 1, Math.floor((pointer.y - y0 + R) / ch));
      const f60 = dt / 16.67;
      if (sp > 0.02)
        for (let r = r0; r <= r1; r++)
          for (let q = q0; q <= q1; q++) {
            const i = r * cols + q;
            if (!base[i]) continue;
            const dx = x0 + (q + 0.5) * cw - pointer.x, dy = y0 + (r + 0.5) * ch - pointer.y;
            const d = Math.hypot(dx, dy);
            if (d >= R) continue;
            const f = (1 - d / R) * (1 - d / R) * sp;
            // Swirl: drag along the pointer's path plus a light push outward, like stirring.
            vx[i] = vx[i]! + (pointer.vx * 0.9 + (dx / (d || 1)) * 0.5) * f * f60;
            vy[i] = vy[i]! + (pointer.vy * 0.9 + (dy / (d || 1)) * 0.5) * f * f60;
            moving.add(i);
            if (Math.random() < 0.12 * f * f60) scramble(i, now, 260 + 300 * Math.random(), 4);
          }
    }

    // Springs settle back home (slightly under-damped: a liquid wobble, not a bounce).
    if (moving.size) {
      const f = Math.min(3, dt / 16.67);
      for (const i of moving) {
        const ax = -0.06 * ox[i]! - 0.16 * vx[i]!;
        const ay = -0.06 * oy[i]! - 0.16 * vy[i]!;
        vx[i] = vx[i]! + ax * f;
        vy[i] = vy[i]! + ay * f;
        let x = ox[i]! + vx[i]! * f, y = oy[i]! + vy[i]! * f;
        const m = Math.hypot(x, y);
        if (m > PUSH) { x *= PUSH / m; y *= PUSH / m; vx[i] = vx[i]! * 0.5; vy[i] = vy[i]! * 0.5; }
        ox[i] = x; oy[i] = y;
        if (Math.abs(x) + Math.abs(y) < 0.05 && Math.abs(vx[i]!) + Math.abs(vy[i]!) < 0.02) {
          ox[i] = oy[i] = vx[i] = vy[i] = 0;
          moving.delete(i);
        }
      }
    }

    // Scrambling cells swap now and then, and settle when their time is up.
    for (const i of scrambling) {
      if (now >= until[i]!) {
        scrambling.delete(i);
        spread[i] = 0;
        if (cur[i] !== base[i]) { cur[i] = base[i]!; dirty.add(i); }
      } else if (now >= swapAt[i]!) {
        swapAt[i] = now + SWAP * (0.6 + 0.8 * Math.random());
        const g = pickNear(i);
        if (g !== cur[i]) { cur[i] = g; dirty.add(i); }
      }
    }
  };

  /** Redraw only what changed: the stirred/revealed box (with its margin) and single shimmer cells. */
  const drawDirty = () => {
    if (!ctx) return;
    let box: [number, number, number, number] | null = null;
    if (moving.size || revealing.size) {
      let a = cols, b = rows, c = -1, d = -1;
      for (const i of moving) {
        const q = i % cols, r = (i / cols) | 0;
        if (q < a) a = q; if (q > c) c = q; if (r < b) b = r; if (r > d) d = r;
      }
      for (const i of revealing) {
        const q = i % cols, r = (i / cols) | 0;
        if (q < a) a = q; if (q > c) c = q; if (r < b) b = r; if (r > d) d = r;
      }
      const mq = moving.size ? Math.ceil(PUSH / cw) + 1 : 0;
      const mr = moving.size ? Math.ceil(PUSH / ch) + 1 : 0;
      box = [Math.max(0, a - mq), Math.max(0, b - mr), Math.min(cols - 1, c + mq), Math.min(rows - 1, d + mr)];
    }
    const u = box && prevBox
      ? [Math.min(box[0], prevBox[0]), Math.min(box[1], prevBox[1]), Math.max(box[2], prevBox[2]), Math.max(box[3], prevBox[3])]
      : (box ?? prevBox);
    prevBox = box;
    if (u) {
      ctx.clearRect(colX[u[0]!]!, rowY[u[1]!]!, colX[u[2]! + 1]! - colX[u[0]!]!, rowY[u[3]! + 1]! - rowY[u[1]!]!);
      for (let r = u[1]!; r <= u[3]!; r++)
        for (let q = u[0]!; q <= u[2]!; q++) {
          const i = r * cols + q;
          blit(i, cur[i]!, ox[i]!, oy[i]!);
          dirty.delete(i);
        }
    }
    for (const i of dirty) {
      clearCell(i);
      blit(i, cur[i]!);
    }
    dirty.clear();
  };

  /* -- loop ---------------------------------------------------------------------------- */

  const running = () => built && !paused && visible && !document.hidden && !destroyed && !reduce;

  const frame = (now: number) => {
    raf = 0;
    if (!running()) return;
    if (dissolving) {
      drawAll(now);
      if (now - dissolving.start >= dissolving.ms) {
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        const done = dissolving.done;
        dissolving = null;
        paused = true;
        done();
        return;
      }
    } else if (introStart !== -2 && introMs > 0) {
      drawAll(now);
    } else {
      // At rest (no pointer, nothing settling) step at ~24 fps; while stirred or revealing, up to ~60 fps.
      const busy = moving.size > 0 || revealing.size > 0 || pointer.energy > 0.004 || (pointer.inside && pointer.speed > 0.02);
      if (now - lastTick >= (busy ? BUSY_MS : IDLE_MS)) {
        step(now, Math.min(120, now - (lastTick || now)));
        lastTick = now;
        drawDirty();
      }
      // The pointer's speed decays when it stops sending moves.
      pointer.speed *= 0.85;
      pointer.vx *= 0.85;
      pointer.vy *= 0.85;
    }
    raf = requestAnimationFrame(frame);
  };
  const kick = () => {
    if (!raf && running()) {
      lastTick = performance.now();
      raf = requestAnimationFrame(frame);
    }
  };

  /* -- events -------------------------------------------------------------------------- */

  const onMove = (e: PointerEvent) => {
    if (revealR > 0 && e.pointerType !== 'mouse') return;
    const b = canvas.getBoundingClientRect();
    const x = e.clientX - b.left, y = e.clientY - b.top;
    const pad = revealR > 0 ? 0 : R;
    const inside = x >= -pad && y >= -pad && x <= b.width + pad && y <= b.height + pad;
    if (inside && pointer.inside && e.type === 'pointermove') {
      const dt = Math.max(8, e.timeStamp - pointer.t);
      // Smoothed velocity in px per 60 Hz frame, capped so a flick stays a stir.
      const k = 16.67 / dt;
      pointer.vx = pointer.vx * 0.5 + Math.max(-12, Math.min(12, (x - pointer.x) * k)) * 0.5;
      pointer.vy = pointer.vy * 0.5 + Math.max(-12, Math.min(12, (y - pointer.y) * k)) * 0.5;
      pointer.speed = Math.hypot(pointer.vx, pointer.vy) / 4;
    }
    if (!inside && pointer.inside) pointer.rx = pointer.rx;
    pointer.x = x; pointer.y = y; pointer.t = e.timeStamp; pointer.inside = inside;
    if (inside || revealing.size > 0) kick();
  };
  const onLeave = () => {
    pointer.inside = false;
    if (revealing.size > 0) kick();
  };
  const onVis = () => (document.hidden ? undefined : kick());

  const io = new IntersectionObserver(([e]) => {
    visible = !!e?.isIntersecting;
    if (visible) kick();
  });
  let rz = 0;
  const ro = new ResizeObserver(([e]) => {
    if (!built || !e) return;
    // Observing fires once at the start; only a real size change rebuilds.
    const { width, height } = e.contentRect;
    if (Math.abs(width - W) < 0.5 && Math.abs(height - H) < 0.5) return;
    cancelAnimationFrame(rz);
    rz = requestAnimationFrame(() => {
      introMs = 0;
      introStart = -2;
      build();
      kick();
    });
  });

  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));

  (async () => {
    await Promise.all([document.fonts.ready, loadFont(`500 12px ${monoFamily()}`), opts.source.prepare?.()]);
    if (destroyed) return;
    build();
    resolveReady();
    if (reduce) {
      introStart = -2;
      drawAll(performance.now());
      ro.observe(canvas);
      return;
    }
    io.observe(canvas);
    ro.observe(canvas);
    document.addEventListener('visibilitychange', onVis);
    if (interactive) {
      addEventListener('pointermove', onMove, { passive: true });
      addEventListener('pointerdown', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }
    kick();
  })().catch(() => resolveReady());

  return {
    ready,
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      kick();
    },
    dissolve(ms) {
      if (reduce || !built) return Promise.resolve();
      return new Promise<void>((done) => {
        dissolving = { start: performance.now(), ms, done };
        paused = false;
        kick();
      });
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerdown', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    },
  };
}

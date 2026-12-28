/**
 * Dot-matrix and camera-tracker backdrop, drawn straight to a 2D canvas (no library).
 *
 * - Sparse 2 px dots drift slowly: value noise + an ordered 4 x 4 Bayer dither.
 * - Mouse movement wakes the nearby dots like an After Effects / Nuke 3D camera tracker: a gentle
 *   displacement, 1 px tethers between the closest ones, and one '+' with a red pip on the nearest.
 * - Runs only as often as it must: ~10 fps at rest (a timer, no animation frames), 30 to 50 fps
 *   while the pointer moves, not at all when hidden, one still frame under reduced motion.
 */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (c: number, r: number) => BAYER[(r & 3) * 4 + (c & 3)]! / 16;
const RADIUS = 165;
const REST_MS = 100;
const FRAME_MS = 20;

/** Two-octave value noise with cosine easing, 0..0.75. */
const SIZE = 4095;
const table = Float32Array.from({ length: SIZE + 1 }, () => Math.random());
const ease = (f: number) => 0.5 * (1 - Math.cos(f * Math.PI));
const octave = (x: number, y: number) => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = ease(x - xi);
  const at = xi + (yi << 4);
  const a = table[at & SIZE]!;
  const b = table[(at + 16) & SIZE]!;
  const top = a + u * (table[(at + 1) & SIZE]! - a);
  const bottom = b + u * (table[(at + 17) & SIZE]! - b);
  return top + ease(y - yi) * (bottom - top);
};
const noise = (x: number, y: number) => {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  return octave(ax, ay) * 0.5 + octave(ax * 2, ay * 2) * 0.25;
};

const white = (alpha: number) => `rgb(248 248 248 / ${alpha / 255})`;

export function mountTrackerField(host: HTMLElement) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.style.cssText = 'display:block;width:100%;height:100%';
  host.append(canvas);

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const track = matchMedia('(hover: hover) and (pointer: fine)').matches && !reduce;
  const strength = document.documentElement.dataset.page === 'home' ? 0.45 : 1;

  let cols = 0;
  let rows = 0;
  let pitch = 24;
  let tx = 0;
  let ty = 0;
  let px = 0;
  let py = 0;
  let seen = false;
  let energy = 0;
  let lastMove = 0;
  let last = performance.now();
  let raf = 0;
  let timer = 0;

  const resize = () => {
    const ratio = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(innerWidth * ratio);
    canvas.height = Math.round(innerHeight * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineCap = 'round';
    pitch = innerWidth < 640 ? 30 : 24;
    cols = Math.ceil(innerWidth / pitch) + 1;
    rows = Math.ceil(innerHeight / pitch) + 1;
  };

  const line = (x0: number, y0: number, x1: number, y1: number, alpha: number) => {
    ctx.strokeStyle = white(alpha);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  };

  const draw = (now: number) => {
    const t = now * 0.00012;
    const awake = energy > 0.01;
    const near: { x: number; y: number; d: number; w: number }[] = [];
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    const rest = white(17);
    ctx.fillStyle = rest;

    for (let r = 0; r < rows; r++) {
      const y = r * pitch;
      const ny = r * 0.11 - t * 0.72;
      for (let c = 0; c < cols; c++) {
        const x = c * pitch;
        const tone = (noise(c * 0.11 + t, ny) - 0.44) / 0.28;
        const on = tone > bayer(c, r);
        const d = awake ? Math.hypot(x - px, y - py) : RADIUS;
        if (d >= RADIUS) {
          if (on) ctx.fillRect(x - 1, y - 1, 2, 2);
          continue;
        }
        const w = (1 - d / RADIUS) ** 2 * energy;
        const angle = noise(c * 0.18 + t * 2.4, r * 0.18 + 9.3) * Math.PI * 2;
        const dx = x + Math.cos(angle) * 7 * w;
        const dy = y + Math.sin(angle) * 7 * w;
        const alpha = Math.max(on ? 17 : 0, Math.round((14 + 44 * w) * strength));
        ctx.fillStyle = white(alpha);
        ctx.fillRect(dx - 1, dy - 1, 2, 2);
        ctx.fillStyle = rest;
        if (d > 14 && tone > 0.12) near.push({ x: dx, y: dy, d, w });
      }
    }

    if (energy <= 0.015 || near.length === 0) return;
    near.sort((a, b) => a.d - b.d);
    near.length = Math.min(6, near.length);
    near.forEach((a, i) => {
      const b = near[i + 1];
      if (b && Math.hypot(a.x - b.x, a.y - b.y) < pitch * 3.4) line(a.x, a.y, b.x, b.y, Math.round(24 * a.w * strength));
      if (i < 2) line(a.x, a.y, px, py, Math.round(16 * a.w * strength));
    });
    const best = near[0]!;
    const cross = Math.round(78 * best.w * strength);
    if (cross > 2) {
      line(best.x - 3.5, best.y, best.x + 3.5, best.y, cross);
      line(best.x, best.y - 3.5, best.x, best.y + 3.5, cross);
      ctx.fillStyle = `rgb(255 30 0 / ${(165 * best.w * strength) / 255})`;
      ctx.fillRect(best.x - 1, best.y - 1, 2, 2);
    }
  };

  const stop = () => {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = timer = 0;
  };
  const tick = () => {
    stop();
    const now = performance.now();
    if (energy > 0 && now - last < FRAME_MS) {
      raf = requestAnimationFrame(tick);
      return;
    }
    // Same easing at any refresh rate; the constants are per 1/45 s.
    const step = Math.min((now - last) / 22.2, 4.5);
    last = now;
    if (energy > 0) {
      if (now - lastMove > 140) energy *= 0.91 ** step;
      if (energy < 0.004) energy = 0;
      const follow = 1 - 0.78 ** step;
      px += (tx - px) * follow;
      py += (ty - py) * follow;
    }
    draw(now);
    if (reduce || document.hidden) return;
    if (energy > 0) raf = requestAnimationFrame(tick);
    else timer = window.setTimeout(tick, REST_MS);
  };

  if (track) {
    addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType !== 'mouse') return;
        if (!seen) {
          seen = true;
          px = e.clientX;
          py = e.clientY;
        }
        tx = e.clientX;
        ty = e.clientY;
        energy = Math.min(1, energy + 0.35);
        lastMove = performance.now();
        if (!raf && !document.hidden) {
          stop();
          raf = requestAnimationFrame(tick);
        }
      },
      { passive: true },
    );
  }
  addEventListener('resize', () => {
    resize();
    draw(performance.now());
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else tick();
  });

  resize();
  tick();
}

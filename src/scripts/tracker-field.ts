/**
 * Interactive VFX Dot-Matrix & Camera-Tracker Backdrop powered by p5.js (Instance Mode).
 *
 * Keeps S_Portfolio's whisper-quiet dark terminal aesthetic:
 * - Sparse 2 px dot-matrix clusters drift slowly across #0C0C0C via p5 2D Perlin noise +
 *   ordered 4 x 4 Bayer dither (alpha <= ~0.08).
 * - On desktop pointer movement, nearby nodes wake up like an AE / Nuke 3D Camera Tracker:
 *   gentle Perlin vector displacement, faint 1 px hairline tethers between closest nodes,
 *   and a single crisp '+' cross with a 2 px #FF1E00 lock pip on the nearest point.
 * - Adaptive frame rate: ~45 fps while tracking the pointer, ~10 fps calm drift at rest,
 *   paused when hidden, single static frame under `prefers-reduced-motion`.
 */
import p5 from 'p5';

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (c: number, r: number) => BAYER[(r & 3) * 4 + (c & 3)]! / 16;

interface TrackNode {
  x: number;
  y: number;
  d: number;
  w: number;
}

export function mountTrackerField(host: HTMLElement) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const isHome = document.documentElement.dataset.page === 'home';
  const tetherScale = isHome ? 0.45 : 1;

  let tx = -9999;
  let ty = -9999;
  let px = -9999;
  let py = -9999;
  let energy = 0;
  let lastMove = 0;
  let activeFps = false;

  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    if (px < -1000) {
      px = e.clientX;
      py = e.clientY;
    }
    tx = e.clientX;
    ty = e.clientY;
    energy = Math.min(1, energy + 0.35);
    lastMove = performance.now();
  };

  const onLeave = () => {
    lastMove = 0;
  };

  if (fine && !reduce) {
    addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave, { passive: true });
  }

  let cols = 0;
  let rows = 0;
  let pitch = 24;

  const instance = new p5((p: p5) => {
    const computeGrid = () => {
      pitch = innerWidth < 640 ? 30 : 24;
      cols = Math.ceil(innerWidth / pitch) + 1;
      rows = Math.ceil(innerHeight / pitch) + 1;
    };

    p.setup = () => {
      p.pixelDensity(Math.min(devicePixelRatio || 1, 1.5));
      const cnv = p.createCanvas(innerWidth, innerHeight);
      cnv.style('display', 'block');
      cnv.style('width', '100%');
      cnv.style('height', '100%');
      p.noiseDetail(2, 0.5);
      p.rectMode(p.CENTER);
      computeGrid();
      if (reduce) {
        p.noLoop();
        p.redraw();
      } else {
        p.frameRate(10);
      }
    };

    p.windowResized = () => {
      p.resizeCanvas(innerWidth, innerHeight);
      computeGrid();
      if (reduce) p.redraw();
    };

    p.draw = () => {
      p.clear();
      const now = performance.now();
      const t = now * 0.00012;

      // Decay pointer activity smoothly when the mouse stops moving.
      if (fine && !reduce) {
        if (now - lastMove > 140) energy *= 0.91;
        if (energy < 0.004) energy = 0;
        px += (tx - px) * 0.22;
        py += (ty - py) * 0.22;

        const wantActive = energy > 0.015;
        if (wantActive !== activeFps) {
          activeFps = wantActive;
          p.frameRate(wantActive ? 45 : 10);
        }
      }

      const radius = 165;
      const radiusSq = radius * radius;
      const locked: TrackNode[] = [];

      p.noStroke();
      for (let r = 0; r < rows; r++) {
        const gy = r * pitch;
        for (let c = 0; c < cols; c++) {
          const gx = c * pitch;

          // Base Perlin noise + ordered Bayer threshold: calm dot-matrix clouds.
          const n = p.noise(c * 0.11 + t, r * 0.11 - t * 0.72);
          const tone = (n - 0.44) / 0.28;
          let drawX = gx;
          let drawY = gy;
          let alpha = tone > bayer(c, r) ? 17 : 0;

          if (fine && energy > 0.01) {
            const dx = gx - px;
            const dy = gy - py;
            const dSq = dx * dx + dy * dy;
            if (dSq < radiusSq) {
              const d = Math.sqrt(dSq);
              const w = (1 - d / radius) * (1 - d / radius) * energy;
              // Gentle Perlin vector flow displacement around the pointer.
              const ang = p.noise(c * 0.18 + t * 2.4, r * 0.18 + 9.3) * p.TWO_PI;
              drawX += Math.cos(ang) * 7 * w;
              drawY += Math.sin(ang) * 7 * w;
              alpha = Math.max(alpha, Math.round((14 + 44 * w) * tetherScale));
              if (d > 14 && tone > 0.12) {
                locked.push({ x: drawX, y: drawY, d, w });
              }
            }
          }

          if (alpha > 1) {
            p.fill(248, 248, 248, alpha);
            p.rect(drawX, drawY, 2, 2);
          }
        }
      }

      // Faint AE / Nuke 3D Camera Tracker constellation on the closest active nodes.
      if (locked.length > 0 && energy > 0.015) {
        locked.sort((a, b) => a.d - b.d);
        const count = Math.min(6, locked.length);

        p.strokeWeight(1);
        for (let i = 0; i < count; i++) {
          const a = locked[i]!;
          // Faint hairline tether toward the next closest tracking node.
          if (i + 1 < count) {
            const b = locked[i + 1]!;
            if (Math.hypot(a.x - b.x, a.y - b.y) < pitch * 3.4) {
              p.stroke(248, 248, 248, Math.round(24 * a.w * tetherScale));
              p.line(a.x, a.y, b.x, b.y);
            }
          }
          // Even fainter radial tether from the closest 2 nodes toward the pointer.
          if (i < 2) {
            p.stroke(248, 248, 248, Math.round(16 * a.w * tetherScale));
            p.line(a.x, a.y, px, py);
          }
        }

        // Single closest locked node gets a crisp 6 px '+' registration cross + 2 px #FF1E00 pip.
        const best = locked[0]!;
        const crossAlpha = Math.round(78 * best.w * tetherScale);
        if (crossAlpha > 2) {
          p.stroke(248, 248, 248, crossAlpha);
          p.line(best.x - 3.5, best.y, best.x + 3.5, best.y);
          p.line(best.x, best.y - 3.5, best.x, best.y + 3.5);
          p.noStroke();
          p.fill(255, 30, 0, Math.round(165 * best.w * tetherScale));
          p.rect(best.x, best.y, 2, 2);
        }
      }
    };
  }, host);

  const onVis = () => {
    if (reduce) return;
    if (document.hidden) instance.noLoop();
    else instance.loop();
  };
  document.addEventListener('visibilitychange', onVis);

  const destroy = () => {
    if (fine && !reduce) {
      removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
    }
    document.removeEventListener('visibilitychange', onVis);
    instance.remove();
  };

  addEventListener('pagehide', destroy, { once: true });
  return destroy;
}

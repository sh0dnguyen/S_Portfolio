/**
 * VFX Camera Reticle & Drag Telemetry overlay powered by Two.js (Canvas2D renderer).
 *
 * Minimal dark-terminal behaviour:
 * - Invisible over normal text/nav/empty canvas so it never distracts from reading.
 * - Hovering interactive artwork (Home slider, Showcase tiles, Work stills/clips, Breakdowns,
 *   About portrait) draws 4 razor-thin 1 px corner L-brackets via After Effects-style Trim Paths
 *   (`beginning` / `ending`) with a tiny #FF1E00 registration pip.
 * - Dragging on Home Focus/Gallery or Before/After breakdowns morphs the brackets into a
 *   velocity-reactive drag telemetry vector (`‹ — · — ›` or 2D crosshair in Gallery).
 * - Zero CPU at rest: the rAF loop sleeps completely once faded out and wakes on `pointermove`.
 */
import Two from 'two.js';

type Mode = 'idle' | 'artwork' | 'drag-x' | 'drag-2d';

const ARTWORK_SELECTOR =
  '[data-sc-tile] .tile-media, [data-clip], .stills-grid img, .stills img, [data-still], .yt';
const IGNORE_SELECTOR = '.hud, .controls, .caption, dialog[open], a.skip-link';

export function mountReticle(host: HTMLElement) {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return () => {};
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};

  const two = new Two({
    type: Two.Types.canvas,
    width: innerWidth,
    height: innerHeight,
    autostart: false,
    ratio: Math.min(devicePixelRatio || 1, 2),
  });
  two.appendTo(host);

  const canvas = two.renderer.domElement as HTMLCanvasElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';

  const HI = '#f8f8f8';
  const MUTED = '#a3a3a3';
  const ACCENT = '#ff1e00';

  const root = two.makeGroup();
  root.opacity = 0;

  // 4 corner L-brackets drawn from outer tip -> corner -> inner tip so `ending` animates
  // symmetrically like AE Trim Paths.
  const makeCorner = () => {
    const p = new Two.Path(
      [new Two.Anchor(0, 0), new Two.Anchor(0, 0), new Two.Anchor(0, 0)],
      false,
      false,
      false,
    );
    p.noFill();
    p.stroke = HI;
    p.linewidth = 1;
    p.cap = 'square';
    p.join = 'miter';
    p.ending = 0;
    return p;
  };
  const corners = [makeCorner(), makeCorner(), makeCorner(), makeCorner()] as const;

  // Subtle N / E / S / W outer hairline ticks when locked on artwork.
  const makeLine = (stroke: string, opacity = 1) => {
    const p = new Two.Path([new Two.Anchor(0, 0), new Two.Anchor(0, 0)], false, false, false);
    p.noFill();
    p.stroke = stroke;
    p.linewidth = 1;
    p.cap = 'square';
    p.opacity = opacity;
    p.ending = 0;
    return p;
  };
  const ticks = [makeLine(MUTED, 0.42), makeLine(MUTED, 0.42), makeLine(MUTED, 0.42), makeLine(MUTED, 0.42)] as const;

  // Drag telemetry chevrons + horizontal/vertical velocity arms.
  const makeChevron = () => {
    const p = new Two.Path(
      [new Two.Anchor(0, 0), new Two.Anchor(0, 0), new Two.Anchor(0, 0)],
      false,
      false,
      false,
    );
    p.noFill();
    p.stroke = HI;
    p.linewidth = 1;
    p.cap = 'square';
    p.join = 'miter';
    p.ending = 0;
    return p;
  };
  const leftChev = makeChevron();
  const rightChev = makeChevron();
  const topChev = makeChevron();
  const botChev = makeChevron();
  const dragAxisX = makeLine(MUTED, 0.5);
  const dragAxisY = makeLine(MUTED, 0.5);

  // Tiny 2.5 px accent pip at the exact pointer focus.
  const pip = two.makeRectangle(0, 0, 2.5, 2.5);
  pip.fill = ACCENT;
  pip.noStroke();
  pip.opacity = 0;

  root.add(
    ...corners,
    ...ticks,
    dragAxisX,
    dragAxisY,
    leftChev,
    rightChev,
    topChev,
    botChev,
    pip,
  );

  // ---------------- reactive state ----------------
  let mode: Mode = 'idle';
  let dragging = false;
  let pressed = false;
  let inWindow = false;

  let tx = innerWidth / 2;
  let ty = innerHeight / 2;
  let rx = tx;
  let ry = ty;
  let lastX = tx;
  let lastY = ty;
  let vx = 0;
  let vy = 0;

  // Animated values (0..1)
  let vis = 0;
  let bracketTrim = 0;
  let dragTrim = 0;
  let drag2dMix = 0;
  let radius = 18;
  let pipAlpha = 0;

  let raf = 0;
  let lastNow = performance.now();

  const detectMode = (target: EventTarget | null): Mode => {
    if (!(target instanceof Element)) return 'idle';
    if (target.closest(IGNORE_SELECTOR)) return 'idle';
    if (target.closest('.ba-stage')) return 'drag-x';
    const stage = target.closest('[data-stage]');
    if (stage) {
      const slider = stage.closest<HTMLElement>('[data-slider]');
      return slider?.dataset.view === 'gallery' ? 'drag-2d' : 'drag-x';
    }
    if (target.closest(ARTWORK_SELECTOR)) return 'artwork';
    return 'idle';
  };

  const wake = () => {
    if (raf || document.hidden) return;
    lastNow = performance.now();
    raf = requestAnimationFrame(loop);
  };

  const setCorner = (
    p: ReturnType<typeof makeCorner>,
    sx: number,
    sy: number,
    r: number,
    arm: number,
    trim: number,
  ) => {
    const v = p.vertices;
    v[0]!.set(sx * (r - arm), sy * r);
    v[1]!.set(sx * r, sy * r);
    v[2]!.set(sx * r, sy * (r - arm));
    p.ending = trim;
    p.opacity = trim > 0.01 ? 0.88 : 0;
  };

  const setChevron = (
    p: ReturnType<typeof makeChevron>,
    cx: number,
    cy: number,
    dx: number,
    dy: number,
    size: number,
    trim: number,
  ) => {
    const v = p.vertices;
    // Tip points along (dx, dy)
    const px = -dy;
    const py = dx;
    v[0]!.set(cx - dx * size + px * size, cy - dy * size + py * size);
    v[1]!.set(cx, cy);
    v[2]!.set(cx - dx * size - px * size, cy - dy * size - py * size);
    p.ending = trim;
    p.opacity = trim > 0.01 ? 0.92 : 0;
  };

  const setSeg = (
    p: ReturnType<typeof makeLine>,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    trim: number,
    alpha: number,
  ) => {
    p.vertices[0]!.set(x0, y0);
    p.vertices[1]!.set(x1, y1);
    p.ending = trim;
    p.opacity = trim > 0.01 ? alpha : 0;
  };

  const loop = (now: number) => {
    raf = 0;
    const dt = Math.min((now - lastNow) / 16.667, 3);
    lastNow = now;
    const f = 1 - Math.pow(0.76, dt);
    const fast = 1 - Math.pow(0.68, dt);

    // Smooth pointer follow & velocity decay
    rx += (tx - rx) * fast;
    ry += (ty - ry) * fast;
    vx *= Math.pow(0.84, dt);
    vy *= Math.pow(0.84, dt);

    const active = inWindow && mode !== 'idle';
    const isDragState = active && dragging && (mode === 'drag-x' || mode === 'drag-2d');
    const is2d = mode === 'drag-2d';

    const targetVis = active ? 1 : 0;
    const targetBracket = active && !isDragState ? 1 : 0;
    const targetDrag = isDragState ? 1 : 0;
    const target2d = isDragState && is2d ? 1 : 0;
    const speedMag = Math.hypot(vx, vy);
    const targetRadius = isDragState
      ? 22 + Math.min(14, speedMag * 0.42)
      : pressed
        ? 13
        : mode === 'drag-x' || mode === 'drag-2d'
          ? 20
          : 17;
    const targetPip = active ? (pressed || isDragState ? 0.95 : 0.72) : 0;

    vis += (targetVis - vis) * f;
    bracketTrim += (targetBracket - bracketTrim) * f;
    dragTrim += (targetDrag - dragTrim) * f;
    drag2dMix += (target2d - drag2dMix) * f;
    radius += (targetRadius - radius) * f;
    pipAlpha += (targetPip - pipAlpha) * f;

    root.translation.set(rx, ry);
    root.opacity = vis;

    // 1. Corner L-brackets (AE Trim Paths)
    const arm = 6.5;
    setCorner(corners[0], -1, -1, radius, arm, bracketTrim);
    setCorner(corners[1], 1, -1, radius, arm, bracketTrim);
    setCorner(corners[2], 1, 1, radius, arm, bracketTrim);
    setCorner(corners[3], -1, 1, radius, arm, bracketTrim);

    // 2. Subtle outer registration ticks when in artwork hover
    const t0 = radius + 3;
    const t1 = radius + 6;
    const tickTrim = Math.max(0, (bracketTrim - 0.35) / 0.65);
    setSeg(ticks[0], 0, -t0, 0, -t1, tickTrim, 0.38);
    setSeg(ticks[1], t0, 0, t1, 0, tickTrim, 0.38);
    setSeg(ticks[2], 0, t0, 0, t1, tickTrim, 0.38);
    setSeg(ticks[3], -t0, 0, -t1, 0, tickTrim, 0.38);

    // 3. Drag telemetry vector (horizontal in Focus / BeforeAfter, 2D in Gallery)
    const stretchX = radius + Math.min(18, Math.abs(vx) * 0.55);
    const stretchY = radius + Math.min(18, Math.abs(vy) * 0.55);
    setSeg(dragAxisX, -(stretchX - 6), 0, stretchX - 6, 0, dragTrim, 0.35);
    setChevron(leftChev, -stretchX, 0, -1, 0, 4.5, dragTrim);
    setChevron(rightChev, stretchX, 0, 1, 0, 4.5, dragTrim);

    const vTrim = dragTrim * drag2dMix;
    setSeg(dragAxisY, 0, -(stretchY - 6), 0, stretchY - 6, vTrim, 0.35);
    setChevron(topChev, 0, -stretchY, 0, -1, 4.5, vTrim);
    setChevron(botChev, 0, stretchY, 0, 1, 4.5, vTrim);

    // 4. Center accent pip
    pip.opacity = pipAlpha;
    const pipScale = pressed || isDragState ? 1.15 : 1;
    pip.scale = pipScale;

    two.update();

    // Sleep when settled & hidden (0% CPU at rest).
    const moving =
      Math.abs(tx - rx) > 0.25 ||
      Math.abs(ty - ry) > 0.25 ||
      Math.abs(targetVis - vis) > 0.005 ||
      Math.abs(targetBracket - bracketTrim) > 0.005 ||
      Math.abs(targetDrag - dragTrim) > 0.005 ||
      Math.abs(targetRadius - radius) > 0.1 ||
      speedMag > 0.2;

    if (moving || active) {
      raf = requestAnimationFrame(loop);
    }
  };

  // ---------------- events ----------------
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    if (!inWindow) {
      rx = e.clientX;
      ry = e.clientY;
      lastX = rx;
      lastY = ry;
    }
    inWindow = true;
    tx = e.clientX;
    ty = e.clientY;
    vx = vx * 0.5 + (tx - lastX) * 0.5;
    vy = vy * 0.5 + (ty - lastY) * 0.5;
    lastX = tx;
    lastY = ty;
    if (!dragging) mode = detectMode(e.target);
    wake();
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    pressed = true;
    mode = detectMode(e.target);
    if (mode === 'drag-x' || mode === 'drag-2d') dragging = true;
    wake();
  };

  const onUp = () => {
    if (!pressed && !dragging) return;
    pressed = false;
    dragging = false;
    wake();
  };

  const onLeave = () => {
    inWindow = false;
    pressed = false;
    dragging = false;
    mode = 'idle';
    wake();
  };

  const onResize = () => {
    two.renderer.setSize(innerWidth, innerHeight);
    if (vis > 0.01) two.update();
  };

  const onVis = () => {
    if (document.hidden && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!document.hidden && inWindow && mode !== 'idle') {
      wake();
    }
  };

  addEventListener('pointermove', onMove, { passive: true });
  addEventListener('pointerdown', onDown, { passive: true });
  addEventListener('pointerup', onUp, { passive: true });
  addEventListener('pointercancel', onUp, { passive: true });
  document.addEventListener('pointerleave', onLeave, { passive: true });
  addEventListener('blur', onLeave);
  addEventListener('resize', onResize, { passive: true });
  document.addEventListener('visibilitychange', onVis);

  const destroy = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    removeEventListener('pointermove', onMove);
    removeEventListener('pointerdown', onDown);
    removeEventListener('pointerup', onUp);
    removeEventListener('pointercancel', onUp);
    document.removeEventListener('pointerleave', onLeave);
    removeEventListener('blur', onLeave);
    removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVis);
    canvas.remove();
  };

  addEventListener('pagehide', destroy, { once: true });
  return destroy;
}

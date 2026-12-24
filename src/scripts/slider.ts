/**
 * Home Works slider: an infinite horizontal strip in WebGL (OGL).
 * Focus view: the active work is large and clean, the rest are thin, dark, liquid slices.
 * Scroll, drag, swipe and arrow keys move it; it snaps to a work after 220 ms idle. Every card
 * is a "slot" s of one endless sequence (work = s mod n); meshes come from a small pool, one per
 * slot in range; textures are one per work, shared by every repeat.
 *
 * Gallery view: a separate scene of the works' stills only (no clips, no text): an endless brick
 * grid (alternate columns half a card lower) seen through a convex fisheye, so the centre card is
 * the largest (1.65x) and cards shrink toward every edge. It drags freely in 2D with a throw
 * and glides to a stop without snapping. The two views crossfade; each keeps its own position.
 */
import { Renderer, Camera, Transform, Plane, Program, Mesh, Texture } from 'ogl';
import { COVER_SMALL, STILL_SMALL, workTransitionName, type SliderArt, type SliderItem, type SliderStill } from '../lib/slider';

type View = 'focus' | 'gallery';

const vertex = /* glsl */ `
  attribute vec3 position;
  attribute vec2 uv;
  uniform mat4 modelViewMatrix;
  uniform mat4 projectionMatrix;
  uniform float uHalfW;  // half the stage width, px
  uniform float uRowY;   // centre line of the strip (focus) or of the card (gallery), px
  uniform float uBend;   // how much taller the strip gets at the screen edges
  uniform vec2 uPlane;   // card size, px
  uniform float uPad;    // px of margin drawn around the card (gallery corner marks), 0 = none
  varying vec2 vUv;
  void main() {
    // The quad grows by uPad on every side so the corner marks can straddle the corners; vUv
    // still runs 0..1 over the card itself and goes past it in the margin.
    vec2 grow = 1.0 + 2.0 * uPad / uPlane;
    vUv = (uv - 0.5) * grow + 0.5;
    // Curved strip (concave screen): the further from the centre, the taller.
    vec4 mv = modelViewMatrix * vec4(position.xy * grow, position.z, 1.0);
    float t = clamp(mv.x / uHalfW, -1.4, 1.4);
    mv.y = uRowY + (mv.y - uRowY) * (1.0 + uBend * t * t);
    gl_Position = projectionMatrix * mv;
  }
`;

const fragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tMap;
  uniform sampler2D tVideo;
  uniform vec2 uPlane;   // plane size, px
  uniform vec2 uImage;   // texture size, px
  uniform vec2 uFocus;   // the point of the image a crop keeps, 0..1 from its bottom left
  uniform float uWarp;   // edge warp strength: 0 on art that must stay whole
  uniform vec2 uVideo;
  uniform float uActive; // 1 = active and clean, 0 = slice
  uniform float uVideoMix;
  uniform float uTime;
  uniform float uVelocity;
  uniform float uCell;       // dot-matrix pitch, px (pixel blocks are 2 x 2 dots)
  uniform float uScale;      // card size vs the focus card: keeps the edge warp light on small cards
  uniform float uAlpha;      // card fade (repeats fade through the focus <-> gallery morph)
  uniform float uTrans;      // 0..1, STIIL telescoping square dissolve during focus/view transitions
  uniform vec2 uDir;         // unit direction the motion comes from (+x = the strip moving left)
  uniform float uPad;        // > 0 on gallery cards: thin + marks centred on the four corners
  varying vec2 vUv;

  // The palette, 60 / 30 / 10: near-black ground, grey + white dots, one red-orange accent.
  const vec3 C_BG = vec3(0.047);   // #0C0C0C
  const vec3 C_MID = vec3(0.533);  // #888888
  const vec3 C_HI = vec3(0.973);   // #F8F8F8
  const vec3 ACCENT = vec3(1.0, 0.118, 0.0); // #FF1E00

  vec2 coverUv(vec2 uv, vec2 plane, vec2 image) {
    vec2 ratio = vec2(
      min((plane.x / plane.y) / (image.x / image.y), 1.0),
      min((plane.y / plane.x) / (image.y / image.x), 1.0)
    );
    return uv * ratio + (1.0 - ratio) * uFocus;
  }

  // cheap value noise
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float f = 0.5 * noise(p);
    p = p * 2.03 + 17.1;
    f += 0.25 * noise(p);
    p = p * 2.01 + 31.7;
    f += 0.125 * noise(p);
    return f / 0.875;
  }
  // Domain-warped fBm (after Inigo Quilez, "warp"): curling, ink-like fronts instead of blobs.
  float warped(vec2 p, float t) {
    vec2 q = vec2(fbm(p + vec2(0.0, t * 0.12)), fbm(p + vec2(5.2, 1.3) - t * 0.09));
    return fbm(p + 1.7 * q);
  }
  // 4 x 4 ordered dither threshold in [0, 1)
  float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
  float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }

  vec3 sampleSrc(vec2 uv) {
    vec3 c = texture2D(tMap, coverUv(uv, uPlane, uImage)).rgb;
    if (uVideoMix > 0.001) c = mix(c, texture2D(tVideo, coverUv(uv, uPlane, uVideo)).rgb, uVideoMix);
    return c;
  }
  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  // Closed slice: a dim 3 px Bayer stipple of the cover, drifting calmly along a 2D flow field.
  vec3 closedLook(vec2 px) {
    vec2 dc = floor(px / 3.0);
    vec2 dUv = (dc + 0.5) * 3.0 / uPlane;
    vec2 flow = vec2(
      noise(vec2(dUv.x * 3.2, dUv.y * 4.2 + uTime * 0.11)) - 0.5,
      noise(vec2(dUv.y * 4.8 - uTime * 0.08, dUv.x * 2.4)) - 0.5
    );
    dUv += 0.032 * flow;
    vec3 sc = sampleSrc(dUv);
    float lum = luma(sc);
    vec2 g = fract(px / 3.0) * 3.0;
    float inDot = step(g.x, 1.0) * step(g.y, 1.0);
    float on = step(bayer4(dc) * 0.9 + 0.05, lum * 1.32 + 0.08);
    vec3 ink = mix(vec3(0.42), sc * 1.28 + 0.06, 0.48) * (0.34 + 0.34 * lum);
    vec3 col = mix(C_BG, ink, on * inDot);
    return col;
  }

  // STIIL-inspired telescoping square dissolve (ref: Drifter Glitch + Cutout Fusion):
  // nested concentric square frames sample the image along a 2D flow offset and shrink into
  // the crisp final frame as strength falls to 0. Skipped completely at rest.
  vec3 stiilTransition(vec2 uv, vec2 px, vec3 baseColor, float strength) {
    float cell = mix(10.0, 26.0, strength) * max(0.65, uScale);
    vec2 cid = floor(px / cell);
    vec2 f = fract(px / cell) * 2.0 - 1.0; // -1..1 inside each square tile
    float seed = hash(cid + 13.7);
    // Slight per-tile seeded offset + subtle flow drift (STIIL Color Offset).
    vec2 flow = vec2(
      noise(cid * 0.22 + vec2(0.0, uTime * 0.18)) - 0.5,
      noise(cid * 0.22 + vec2(7.3, -uTime * 0.14)) - 0.5
    );
    // 3 concentric telescoping square shells (outer -> mid -> inner core).
    float ring = max(abs(f.x), abs(f.y));
    float stepIdx = floor(ring * 3.0); // 0 = core, 1 = mid, 2 = outer
    vec2 sampleOff = flow * (0.016 + 0.022 * stepIdx) * strength + (seed - 0.5) * 0.008 * strength;
    vec2 tileUv = clamp((cid + 0.5) * cell / uPlane + sampleOff, 0.0, 1.0);
    vec3 tc = sampleSrc(tileUv);
    // Subtle risograph/posterized tonal quantization (Cutout Fusion feel).
    vec3 poster = floor(tc * 6.0 + 0.5) / 6.0;
    tc = mix(tc, poster, 0.32 * strength);
    // Crisp dark hairline separating concentric telescoping square shells.
    float shellEdge = smoothstep(0.04, 0.14, abs(fract(ring * 3.0) - 0.5) * 2.0);
    tc = mix(C_BG, tc, mix(1.0, 0.38 + 0.62 * shellEdge, strength * 0.85));
    // Sparse accent glint on < 2.5 % of high-contrast tile borders.
    float hiBorder = step(0.84, ring) * step(0.45, luma(tc)) * step(0.976, hash(cid + floor(uTime * 2.0) * 0.11));
    tc = mix(tc, ACCENT * 0.85, hiBorder * strength);
    // Ordered Bayer gate so tiles crystallize organically across the card instead of popping uniformly.
    float gate = smoothstep(0.0, 1.0, clamp((strength * 1.35 - bayer4(cid) * 0.72), 0.0, 1.0));
    return mix(baseColor, tc, gate * 0.82);
  }

  // Open work: the clean image, which breaks down only with motion:
  // clean -> pixel blocks -> a dithered dot matrix on near-black (refs: dot-matrix posters,
  // 1-bit dithered renders). Fronts come from domain-warped fBm, per block so they stay square.
  vec3 openLook(vec2 uv, vec2 px, vec2 aspect) {
    vec3 color = sampleSrc(uv);
    float B = uCell * 2.0;
    vec2 blk = floor(px / B);
    vec2 blkUv = (blk + 0.5) * B / uPlane;
    float amount = min(abs(uVelocity) * 2.0, 0.75);
    float depth = -1.0;
    // The fronts only exist above amount 0.1: at rest, skip the costly warped fBm entirely.
    if (amount > 0.1) {
      float wf = warped(blkUv * aspect * 2.4, uTime);
      // The edge moving first breaks first, in whatever direction the cards move.
      float lead = dot(blkUv - 0.5, uDir) + 0.5;
      depth = min((amount - (0.1 + 0.6 * wf + 0.3 * lead)) / 0.28, 0.55);
    }
    // STIIL telescoping square transition during Focus/Gallery morphs or card opening.
    if (uTrans > 0.02) {
      color = stiilTransition(uv, px, color, uTrans);
    }
    float z = clamp(depth, 0.0, 1.0);
    if (z < 0.001) return color;

    // 1. Pixelate: blocks switch on by ordered dither across the outer band.
    if (bayer4(blk) * 0.3 < z) {
      color = sampleSrc(blkUv);
      // Pixel sort while moving: some 2 px rows smear into sorted streaks behind the motion.
      // Sideways streaks only, so they fade out as the motion turns vertical.
      float sp = clamp(abs(uVelocity) * 4.0, 0.0, 1.0) * abs(uDir.x);
      float row = floor(px.y / 2.0);
      if (sp > 0.05 && z < 0.75 && hash(vec2(row, 9.1)) < 0.05 * sp) {
        float L = 30.0 + 80.0 * hash(vec2(row, 3.3)) * sp;
        float dir = uDir.x >= 0.0 ? -1.0 : 1.0;
        float off = hash(vec2(row, 5.7)) * L;
        float x = px.x * dir + off;
        float f = fract(x / L);
        float xs = (floor(x / L) * L - off + L * f * f * f) * dir;
        vec3 sc = sampleSrc(vec2(xs, (row + 0.5) * 2.0) / uPlane);
        if (luma(sc) > 0.12) color = mix(sc, vec3(luma(sc)), 0.5) * (0.75 + 0.35 * f);
      }
    }
    // 2. Dot matrix: square dots on a fixed grid, tone by ordered dither, palette colours only.
    vec2 dc = floor(px / uCell);
    float dz = (z - 0.3) / 0.45;
    if (dz > 0.0 && bayer4(dc + 2.0) * 0.94 + 0.03 < dz) {
      float l = luma(sampleSrc((dc + 0.5) * uCell / uPlane)) * 1.7;
      vec2 g = fract(px / uCell) * uCell;
      float inDot = step(g.x, uCell - 2.0) * step(g.y, uCell - 2.0);
      float on = step(bayer4(dc) * 0.92 + 0.06, l) * step(0.12, l); // shadows stay clean black
      // Dim dots over a darkened copy of the image: the breakdown reads as texture on the
      // work, not as a bright patch on black.
      vec3 ink = (l > 0.55 ? C_HI : C_MID) * 0.55;
      // Accent only on a few dots at the breaking edge.
      ink = mix(ink, ACCENT * 0.8, step(dz, 0.5) * step(hash(dc + floor(uTime * 3.0) * 0.17), 0.04));
      vec3 ground = mix(C_BG, color, 0.35);
      color = mix(ground, ink, on * inDot);
    }
    return color;
  }

  // A tiny, hairline + centred on the nearest corner (sh0d: "siêu nhỏ siêu mỏng", half the
  // first size): ~0.8 px arms about 3 px long, light grey (sh0d: "dày hơn chút").
  float cornerMark() {
    vec2 c = vec2(vUv.x < 0.5 ? 0.0 : 1.0, vUv.y < 0.5 ? 0.0 : 1.0);
    vec2 d = abs((vUv - c) * uPlane);
    float arm = 3.25 * clamp(uScale / 0.6, 0.6, 1.0);
    float h = (1.0 - smoothstep(0.25, 0.65, d.y)) * (1.0 - smoothstep(arm - 0.5, arm + 0.5, d.x));
    float v = (1.0 - smoothstep(0.25, 0.65, d.x)) * (1.0 - smoothstep(arm - 0.5, arm + 0.5, d.y));
    return max(h, v) * 0.6 * uAlpha;
  }

  void main() {
    float mark = uPad > 0.0 ? cornerMark() : 0.0;
    if (vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0) {
      // The margin around a gallery card: only the marks.
      if (mark < 0.002) discard;
      gl_FragColor = vec4(C_HI * mark, mark);
      return;
    }
    vec2 aspect = vec2(uPlane.x / uPlane.y, 1.0);
    float sp = clamp(abs(uVelocity) * 4.0, 0.0, 1.0);
    float open = smoothstep(0.0, 1.0, uActive);

    // Edge warp, on every card: near the left / right edges the image refracts and stretches
    // toward the edge, and the edge itself ripples. Both grow while the strip moves.
    float W = min(uPlane.x * 0.5, 70.0 * uScale);
    float ex = min(vUv.x, 1.0 - vUv.x) * uPlane.x;  // px to the nearest side edge
    float side = vUv.x < 0.5 ? -1.0 : 1.0;
    float e = 1.0 - smoothstep(0.0, W, ex);
    e *= e;
    float wn = noise(vec2(vUv.y * uPlane.y / (70.0 * uScale) + side * 9.0, uTime * 0.35));
    vec2 uv = vUv;
    uv.x -= uWarp * side * e * (6.0 + 12.0 * sp) * uScale * (0.5 + wn) / uPlane.x;
    uv.y += uWarp * e * (wn - 0.5) * (6.0 + 8.0 * sp) * uScale / uPlane.y;
    // Ripple: the edge is cut along a slowly moving noise line, a few px deep.
    float rip = noise(vec2(vUv.y * uPlane.y / (46.0 * uScale) + side * 3.0, uTime * 0.5 - side)) * (1.5 + 3.0 * sp) * uScale;
    float alpha = smoothstep(rip, rip + 1.2, ex);

    vec2 px = uv * uPlane;
    // Closed <-> open is a continuous crossfade, so a card coming into focus fades up from
    // the dot grid instead of switching at a threshold.
    vec3 color;
    if (open < 0.001) color = closedLook(px);
    else if (open > 0.999) color = openLook(uv, px, aspect);
    else color = mix(closedLook(px), openLook(uv, px, aspect), open);

    alpha *= uAlpha;
    gl_FragColor = vec4(color * alpha, alpha) * (1.0 - mark) + vec4(C_HI * mark, mark);
  }
`;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Compile + link the shaders on the driver's worker threads (KHR_parallel_shader_compile) and
 * wait for them across frames. OGL's own synchronous link of the same sources is then a cache
 * hit (~1 ms instead of a ~100–700 ms main-thread stall on phones).
 */
async function prewarmProgram(gl: WebGLRenderingContext | WebGL2RenderingContext, vs: string, fs: string) {
  const ext = gl.getExtension('KHR_parallel_shader_compile');
  if (!ext) return;
  const prog = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ].map(([type, src]) => {
    const sh = gl.createShader(type as number)!;
    gl.shaderSource(sh, src as string);
    gl.compileShader(sh);
    gl.attachShader(prog, sh);
    return sh;
  });
  gl.linkProgram(prog);
  const t0 = performance.now();
  while (!gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR) && performance.now() - t0 < 4000) {
    await new Promise((r) => requestAnimationFrame(r));
  }
  shaders.forEach((sh) => gl.deleteShader(sh));
  gl.deleteProgram(prog);
}

export async function mountSlider(root: HTMLElement, items: SliderItem[], stills: SliderStill[] = []) {
  const stage = root.querySelector<HTMLElement>('[data-stage]')!;
  const strip = root.querySelector<HTMLElement>('[data-strip]')!;
  const caption = root.querySelector<HTMLElement>('[data-caption]')!;
  const captionTitle = root.querySelector<HTMLElement>('[data-caption-title]')!;
  const captionMeta = root.querySelector<HTMLElement>('[data-caption-meta]')!;
  const captionMetaRow = captionMeta.parentElement!;
  const live = root.querySelector<HTMLElement>('[data-slider-live]');
  let captionShown = -1;
  const counter = root.querySelector<HTMLElement>('[data-counter]')!;
  const counterBox = counter.parentElement!;
  const stillsLabel = root.querySelector<HTMLElement>('[data-caption-stills]')!;
  const stillsTitle = root.querySelector<HTMLElement>('[data-stills-title]')!;
  const stillsCount = root.querySelector<HTMLElement>('[data-stills-count]')!;
  const views = root.querySelector<HTMLElement>('[data-views]')!;
  const viewsBar = root.querySelector<HTMLElement>('[data-views-bar]');
  const timeline = root.querySelector<HTMLElement>('[data-timeline]')!;
  const cells = [...timeline.querySelectorAll<HTMLElement>('[data-cell]')];
  const n = items.length;

  // Cards are axis-aligned rectangles, so MSAA buys nothing; a 1.5 DPR cap keeps the fill
// rate sane on phones (the clip is 1280 px wide anyway).
  const renderer = new Renderer({ dpr: Math.min(devicePixelRatio, 1.5), alpha: true, premultipliedAlpha: true, antialias: false });
  const gl = renderer.gl;
  // Transparent: the page background shows between the cards.
  gl.clearColor(0, 0, 0, 0);
  stage.prepend(gl.canvas);

  const camera = new Camera(gl, { left: -1, right: 1, top: 1, bottom: -1, near: 0.1, far: 10 });
  camera.position.z = 1;
  const scene = new Transform();
  const geometry = new Plane(gl, { widthSegments: 32, heightSegments: 1 });

  // One shared video element plays sh0d's clip on the active work.
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  const videoTexture = new Texture(gl, { generateMipmaps: false });
  let videoFor = -1;
  let videoReady = false;
  video.addEventListener('playing', () => (videoReady = true));
  // Upload a video frame only when the decoder has a new one (30 fps clip, 60+ Hz render loop).
  let videoFrameNew = true;
  const rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  if (rvfc) {
    const onFrame = () => {
      videoFrameNew = true;
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }

  const canWebm = video.canPlayType('video/webm; codecs="vp9"') !== '';

  /** A texture with its source size. `at` = when its image reached the GPU (0 = not yet). */
  interface Tex {
    tex: Texture;
    w: number;
    h: number;
    large: boolean;
    asked: boolean;
    at: number;
    focus: [number, number]; // kept point of a crop, y up (GL)
    /** Covers: the art this texture shows (16 : 9 or square), so a resize can swap it. */
    art?: SliderArt;
    largeAsked?: boolean;
  }
  interface Card {
    mesh: Mesh;
    slot: number; // the focus slot this mesh shows (NaN = none yet)
    item: number;
    t: Tex;
    gallery: boolean;
    active: number;
    plane: number[];
    videoMix: number;
    scale: number;
    cell: number;
    alpha: number;
    trans: number;
    rowY: number;
    bend: number;
    tag: { el: HTMLSpanElement; shown: number } | null;
  }

  // Decoded images wait here and go to the GPU one per frame, so start-up never stacks
  // several texture uploads into one long frame.
  const uploads: (() => void)[] = [];
  // Decoded off the main thread and already flipped (OGL textures default to flipY, which
  // WebGL ignores for ImageBitmap), so the upload is a plain copy. Falls back to <img>.
  const loadTexture = (src: string, tex: Texture, done?: () => void, wanted = () => true) => {
    const viaImg = () => {
      const img = new Image();
      img.decoding = 'async';
      img.crossOrigin = 'anonymous';
      img.src = src;
      img.decode().then(
        () =>
          uploads.push(() => {
            if (!wanted()) return;
            tex.image = img;
            done?.();
          }),
        () => {},
      );
    };
    if (!('createImageBitmap' in window)) return viaImg();
    fetch(src)
      .then((r) => (r.ok ? r.blob() : Promise.reject(r.status)))
      .then((b) => createImageBitmap(b, { imageOrientation: 'flipY', premultiplyAlpha: 'none' }))
      .then(
        (bmp) =>
          uploads.push(() => {
            if (!wanted()) return bmp.close();
            tex.image = bmp as unknown as HTMLImageElement;
            done?.();
          }),
        viaImg,
      );
  };

  const glFocus = ([x, y]: [number, number]): [number, number] => [x, 1 - y];
  // Covers: requested only once Focus shows them (see askCover).
  const textures: Tex[] = items.map((it) => ({
    tex: new Texture(gl, { generateMipmaps: false }),
    w: it.w,
    h: it.h,
    large: false,
    asked: false,
    at: 0,
    focus: glFocus(it.focus),
  }));
  // Gallery stills: requested only as their cards come into view (see the loop).
  const stillTex: Tex[] = stills.map((st) => ({
    tex: new Texture(gl, { generateMipmaps: false }),
    w: st.w,
    h: st.h,
    large: false,
    asked: false,
    at: 0,
    focus: glFocus(items[st.work]!.focus),
  }));

  // One shader program for every card (one compile); per-card values are set just before each draw.
  await prewarmProgram(gl, vertex, fragment);
  const program = new Program(gl, {
    vertex,
    fragment,
    // Premultiplied output (the canvas is premultipliedAlpha): rippled edges blend onto the page.
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tMap: { value: textures[0]!.tex },
      tVideo: { value: videoTexture },
      uPlane: { value: [1, 1] },
      uImage: { value: [1, 1] },
      uFocus: { value: [0.5, 0.5] },
      uWarp: { value: 1 },
      uVideo: { value: [1280, 720] },
      uActive: { value: 0 },
      uVideoMix: { value: 0 },
      uTime: { value: 0 },
      uVelocity: { value: 0 },
      uCell: { value: 5 },
      uScale: { value: 1 },
      uAlpha: { value: 1 },
      uTrans: { value: 0 },
      uDir: { value: [1, 0] },
      uHalfW: { value: 1 },
      uRowY: { value: 0 },
      uBend: { value: 0.2 },
      uPad: { value: 0 },
    },
  });
  const u = program.uniforms;

  // Small vertical name tags on the closed slices, so each one says what it is. DOM, not
  // WebGL, so the text stays crisp; each frame only moves them (transform + opacity).
  const tagLayer = document.createElement('div');
  tagLayer.className = 'slice-tags';
  tagLayer.setAttribute('aria-hidden', 'true');
  stage.append(tagLayer);

  // Per-frame values the shader reads for each scene.
  const fx = { vel: 0, dir: [1, 0] as number[] };
  const gfx = { vel: 0, dir: [1, 0] as number[] };

  const makeCard = (gallery = false) => {
    const mesh = new Mesh(gl, { geometry, program });
    let tag: Card['tag'] = null;
    if (!gallery) {
      const el = document.createElement('span');
      el.className = 'slice-tag mono';
      el.style.opacity = '0';
      tagLayer.append(el);
      tag = { el, shown: 0 };
    }
    const card: Card = {
      mesh, slot: NaN, item: 0, t: textures[0]!, gallery, active: 0, plane: [1, 1], videoMix: 0,
      scale: 1, cell: 5, alpha: 1, trans: 0, rowY: 0, bend: 0.2, tag,
    };
    mesh.visible = false;
    mesh.onBeforeRender(() => {
      const t = card.t;
      const f = card.gallery ? gfx : fx;
      u.tMap!.value = t.tex;
      u.uImage!.value = [t.w, t.h];
      u.uFocus!.value = t.focus;
      // Lettering runs to the very edge of whole art: the warp would push it off the card.
      u.uWarp!.value = !card.gallery && items[card.item]!.square ? 0 : 1;
      u.uPlane!.value = card.plane;
      u.uActive!.value = card.active;
      u.uVideoMix!.value = card.videoMix;
      u.uScale!.value = card.scale;
      u.uCell!.value = card.cell;
      u.uAlpha!.value = card.alpha;
      u.uTrans!.value = card.trans;
      u.uRowY!.value = card.rowY;
      u.uBend!.value = card.bend;
      u.uPad!.value = card.gallery ? 5 : 0;
      u.uVelocity!.value = f.vel;
      u.uDir!.value = f.dir;
    });
    mesh.setParent(scene);
    return card;
  };
  // Focus mesh pool: slot s uses pool[s mod pool.length]; the pool is kept larger than the
  // range of slots drawn in a frame, so a mesh (and its smoothed state) stays with its slot.
  const pool: Card[] = [];
  const ensurePool = (size: number) => {
    if (pool.length >= size) return;
    while (pool.length < size) pool.push(makeCard());
    pool.forEach((c) => (c.slot = NaN)); // the mapping changed: every mesh re-binds
  };
  // Gallery meshes: re-bound to grid cells every frame (no per-cell state).
  const gcards: Card[] = [];

  // ---------------- state ----------------
  const url = new URL(location.href);
  const narrow = () => innerWidth < 640;
  const M = stills.length;
  let view: View = (url.searchParams.get('view') as View) || (narrow() ? 'gallery' : 'focus');
  if (view !== 'focus' && view !== 'gallery') view = 'focus';
  if (!M) view = 'focus';
  let viewMix = view === 'gallery' ? 1 : 0; // animated 0 = focus, 1 = gallery
  let viewFrom = viewMix;
  let viewStart = 0;

  // Focus strip
  let current = 0; // position, in cards
  let target = 0;
  let speed = 0; // cards per frame (spring state)
  let shaderVel = 0; // smoothed speed for the dither / pixel-sort effect
  let dragVel = 0; // cards per frame while dragging, for the throw on release
  let hoveredSlot: number | null = null; // closed slice under the pointer (brightens its tag)
  let lastInput = 0;
  let activeIndex = -1;
  let prevSlot = 0;

  // Gallery globe: a free 2D offset in grid cells (x = columns, y = rows), no snapping.
  const gPos = [0, 0];
  const gTarget = [0, 0];
  const gSpeed = [0, 0];
  const gDragVel = [0, 0];
  // Momentum (sh0d: "has the momentum if fast swipe"): the release speed, measured over the last
  // ~90 ms of the drag, keeps pushing the target and decays with friction, so a fast swipe glides
  // far and a slow release barely drifts.
  const gGlide = [0, 0]; // cells per frame
  const GLIDE_FRICTION = 0.955; // per 60 Hz frame: travel ≈ v / (1 - f) ≈ 22 v
  const GLIDE_MAX = 1.1; // cells per frame
  const gSamples: { t: number; x: number; y: number }[] = [];
  let gVelS = 0; // smoothed speed for the breakdown, cells per frame
  let gActive: [number, number] = [0, 0]; // the cell the label names
  let gShown = -1;

  let width = 0;
  let height = 0;
  let running = true;

  const layout = () => {
    const isNarrow = narrow();
    // The active card is taller than the clip (≈ 4 : 3 on desktop, portrait on phones);
    // the shader crops the cover / clip to fill it.
    const activeW = Math.min(width * (isNarrow ? 0.86 : 0.58), height * 1.45);
    // Taller windows get a taller card (4 : 3 on wide screens, up to ≈ 4 : 5 on square-ish ones).
    const tall = Math.min(Math.max((height / width) * 0.95, 0.8), 1.25);
    // The card fills the space between the HUD and the caption + timeline.
    const top = isNarrow ? 92 : 104;
    const bottom = isNarrow ? 184 : 196;
    const room = Math.max(160, height - top - bottom);
    const rowH = Math.min(room, activeW * (isNarrow ? 1.3 : tall));
    const y = height / 2 - (top + room / 2);
    const sliceW = Math.max(isNarrow ? 10 : 18, width * (isNarrow ? 0.02 : 0.03));
    const gap = isNarrow ? 6 : 10;
    // Gallery: a flat brick grid of 16 : 9 stills, endless both ways, mapped through a
    // fisheye: screen pos = B * sin(u) * n / u, size = A * cos(u) * base, where n is the flat position
    // over the sphere radius and u = |n|. Gaps shrink with the cards, so nothing overlaps;
    // cards past u = pi/2 are behind the sphere and culled.
    const A = 1.65; // centre card vs base size
    const U_ROW = 0.62; // fisheye angle one row from the centre: lower = a flatter, calmer ball
    const Bx = (width / 2) * 1.08; // the screen edge falls where cards are ~0.6x
    let galleryW: number;
    let galleryH: number;
    let rowStep: number;
    let By: number;
    if (isNarrow) {
      // Phones: the centre card is ~62 % of the screen width.
      galleryW = (width * 0.62) / A;
      galleryH = galleryW * (9 / 16);
      rowStep = galleryH + gap;
      By = (A * rowStep) / U_ROW;
    } else {
      By = height * 0.36; // the sphere's vertical radius: clears the HUD and the caption
      rowStep = (By * U_ROW) / A;
      galleryH = rowStep - gap;
      galleryW = Math.min(galleryH * (16 / 9), width * 0.26);
      galleryH = galleryW * (9 / 16);
    }
    const pitchX = galleryW + gap;
    const Ax = Bx / A;
    const Ay = By / A;
    // Drag units: one cell as it moves through the middle of the sphere, so the centre card
    // stays under the finger.
    const unitX = A * pitchX;
    const unitY = A * rowStep;
    const grows = Math.ceil((Ay * (Math.PI / 2)) / rowStep) + 1; // rows each side, up to the rim
    const gcols = Math.ceil((Ax * (Math.PI / 2)) / pitchX) + 1; // columns each side, up to the rim
    // Focus slots drawn each side of the centre.
    const firstX = activeW / 2 + gap + sliceW / 2;
    // Art that must stay whole: the square version wherever it comes out larger than the 16 : 9.
    const wideW = Math.min(activeW, rowH * (16 / 9));
    const square = Math.min(activeW, rowH) ** 2 > wideW * wideW * (9 / 16);
    const reach = Math.ceil((width / 2 - firstX) / (sliceW + gap)) + 3;
    return { activeW, rowH, square, sliceW, gap, galleryW, galleryH, y, unitX, unitY, rowStep, grows, reach, A, Bx, By, Ax, Ay, pitchX, gcols };
  };
  let L = layout();

  const resize = () => {
    width = stage.clientWidth;
    height = stage.clientHeight;
    renderer.setSize(width, height);
    camera.left = -width / 2;
    camera.right = width / 2;
    camera.top = height / 2;
    camera.bottom = -height / 2;
    camera.orthographic();
    u.uHalfW!.value = width / 2;
    L = layout();
    ensurePool(2 * L.reach + 6);
    tagLayer.style.setProperty('--tag-max', `${Math.max(0, L.rowH - 24)}px`);
  };

  const mod = (a: number, b: number) => ((a % b) + b) % b;
  /** The work index of a focus slot. */
  const itemOf = (s: number) => mod(s, n);
  const snap = (t: number) => Math.round(t);

  // Gallery cell (col, row) shows still (row + col * stride) mod M. Stills arrive dealt one work
  // at a time, so the rows already alternate works; the stride is picked so the cells around
  // any card (1 above / below, stride - 1 .. stride + 1 beside) never repeat its still and,
  // where the counts allow, never show the same work.
  const stride = (() => {
    if (M < 4) return 1;
    let best = 2;
    let bestCost = Infinity;
    for (let k = 2; k <= M - 2; k++) {
      let cost = Math.abs(k - M / 3) * 0.01;
      for (const d of [1, k - 1, k, k + 1]) {
        if (mod(d, M) === 0) cost += 1000;
        for (let i = 0; i < M; i++) if (stills[i]!.work === stills[mod(i + d, M)]!.work) cost += 1;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = k;
      }
    }
    return best;
  })();
  const stillOf = (col: number, row: number) => mod(row + col * stride, M);

  /** Gallery place of grid cell (col, row): brick stagger, then the convex fisheye. */
  const gplace = (col: number, row: number) => {
    // Odd columns sit half a card lower; the whole grid slides with the free 2D offset.
    const fxx = (col - gPos[0]!) * L.pitchX;
    const fyy = -(row - gPos[1]!) * L.rowStep - (mod(col, 2) ? L.rowStep / 2 : 0);
    const nx = fxx / L.Ax;
    const ny = fyy / L.Ay;
    const uu = Math.hypot(nx, ny);
    if (uu >= Math.PI / 2 - 0.02) return { x: 0, y: L.y, k: 0, fade: 0, r: uu };
    const f = uu < 1e-4 ? 1 : Math.sin(uu) / uu;
    const k = L.A * Math.cos(uu);
    // Cards near the rim fade out before they get speck-small.
    return { x: L.Bx * f * nx, y: L.y + L.By * f * ny, k, fade: smooth(clamp((k - 0.22) / 0.18, 0, 1)), r: uu };
  };
  /** Flat distance (px) of cell (col, row) from the centre: the label names the nearest. */
  const cellDist = (col: number, row: number) =>
    Math.hypot((col - gPos[0]!) * L.pitchX, (row - gPos[1]! + (mod(col, 2) ? 0.5 : 0)) * L.rowStep);
  const nearestCell = (): [number, number] => {
    let best: [number, number] = [0, 0];
    let bd = Infinity;
    for (const col of [Math.floor(gPos[0]!), Math.ceil(gPos[0]!)]) {
      const row = Math.round(gPos[1]! - (mod(col, 2) ? 0.5 : 0));
      const d = cellDist(col, row);
      if (d < bd) {
        bd = d;
        best = [col, row];
      }
    }
    return best;
  };

  // A work with square art has its title across the art, so its open card is never cropped: the
  // card takes the art's own shape instead of the art filling the card.
  const artOf = (i: number): SliderArt => (L.square && items[i]!.square) || items[i]!;
  const openSize = (i: number): [number, number] => {
    if (!items[i]!.square) return [L.activeW, L.rowH];
    const { w, h } = artOf(i);
    const cw = Math.min(L.activeW, (L.rowH * w) / h);
    return [cw, (cw * h) / w];
  };
  const firstCover = strip.querySelector('img');
  /** Load a cover's small file once; the open card's large one when small would be upscaled. */
  const askCover = (i: number, open = false) => {
    const t = textures[i]!;
    const art = artOf(i);
    if (t.art !== art) Object.assign(t, { art, w: art.w, h: art.h, asked: false, large: false, largeAsked: false, at: 0 });
    const load = (src: string, large: boolean) =>
      loadTexture(
        src,
        t.tex,
        () => {
          t.at ||= performance.now();
          if (large) t.large = true;
        },
        () => t.art === art && (large || !t.large),
      );
    const [w, h] = openSize(i);
    const needed = Math.max(w, (h * art.w) / art.h) * renderer.dpr;
    const large = open && needed > Math.min(COVER_SMALL, art.w) * 1.05 && art.large !== art.small;
    if (!t.asked) {
      t.asked = true;
      // The strip may already have the large file of the first cover: skip the small one.
      const have = i === 0 && firstCover?.complete ? firstCover.currentSrc : '';
      if (!(large && have.endsWith(art.large))) load(art.small, false);
    }
    if (large && !t.largeAsked) {
      t.largeAsked = true;
      load(art.large, true);
    }
  };

  /** Focus place of slot s: the open card in the middle, thin slices either side. */
  const place = (s: number) => {
    const d = s - current;
    const a = Math.abs(d);
    const first = L.activeW / 2 + L.gap + L.sliceW / 2;
    const x = Math.sign(d) * (a < 1 ? a * first : first + (a - 1) * (L.sliceW + L.gap));
    const item = itemOf(s);
    const [ow, oh] = openSize(item);
    const w = a < 1 ? mix(ow, L.sliceW, smooth(a)) : L.sliceW;
    const h = a < 1 ? mix(oh, L.rowH, smooth(a)) : L.rowH;
    return { d, item, x, y: L.y, w, h };
  };
  interface Hit {
    x: number;
    y: number;
    w: number;
    h: number;
    d: number;
    slot: number;
    item: number;
    still: number;
  }
  let drawn: Hit[] = [];

  const setActive = (index: number) => {
    if (index === activeIndex) return;
    const first = activeIndex === -1;
    activeIndex = index;
    const it = items[index]!;
    // The index flips halfway between two cards, where the caption is hidden (see the
    // loop: it follows how far the centred card has opened), so the text swaps unseen.
    if (!first) {
      captionTitle.textContent = it.title;
      captionMeta.textContent = `${it.year} · ${it.cats}`;
      if (live && root.classList.contains('is-touched')) {
        live.textContent = `${it.title} (${index + 1} / ${n})`;
      }
      // Subtle 5 px vertical counter tick in the direction of scroll.
      const dir = Math.round(current) >= prevSlot ? 1 : -1;
      counter.animate?.(
        [
          { opacity: 0.25, transform: `translate3d(0, ${dir * 5}px, 0)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    }
    prevSlot = Math.round(current);
    counter.textContent = pad(index + 1);
    cells.forEach((c, i) => c.classList.toggle('is-now', i === index));

    // Swap the clip after the strip settles a little.
    videoReady = false;
    videoFor = it.mp4 ? index : -1;
    video.pause();
    if (!it.mp4) return; // no clip: the cover stays
    video.src = canWebm && it.webm ? it.webm : it.mp4;
    videoTexture.image = video;
    if (!videoHeld) video.play().catch(() => {});
  };
  // The clip pauses while the gallery covers the focus scene.
  let videoHeld = false;

  // ---------------- input ----------------
  // The "drag or scroll" hint goes away after the first real interaction, for the session.
  const touched = () => {
    if (root.classList.contains('is-touched')) return;
    root.classList.add('is-touched');
    try {
      sessionStorage.setItem('sh0d:touched', '1');
    } catch {}
  };
  try {
    if (sessionStorage.getItem('sh0d:touched')) root.classList.add('is-touched');
  } catch {}

  const nudge = (delta: number) => {
    target += delta;
    lastInput = performance.now();
    touched();
  };
  const gNudge = (dx: number, dy: number) => {
    gTarget[0] = gTarget[0]! + dx;
    gTarget[1] = gTarget[1]! + dy;
    lastInput = performance.now();
    touched();
  };

  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? height : 1;
      if (view === 'gallery') {
        // Wheel: up / down; shift + wheel or a trackpad's sideways swipe: left / right.
        const sx = e.deltaX || (e.shiftKey ? e.deltaY : 0);
        const sy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        gNudge(clamp((sx * unit) / L.unitX, -0.6, 0.6), clamp((sy * unit) / L.unitY, -0.6, 0.6));
        return;
      }
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      nudge(clamp((d * unit) / 420, -0.6, 0.6));
    },
    { passive: false },
  );

  let dragX: number | null = null;
  let dragY = 0;
  let dragMoved = 0;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragX = e.clientX;
    dragY = e.clientY;
    dragMoved = 0;
    hoveredSlot = null;
    // Catch the globe: a touch stops any glide where it is.
    gGlide[0] = 0;
    gGlide[1] = 0;
    gTarget[0] = gPos[0]!;
    gTarget[1] = gPos[1]!;
    gSamples.length = 0;
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (dragX === null) {
      // Focus: active opens, slices select; Gallery: every still opens its work.
      const h = hit(e);
      const onActive = Boolean(h && view === 'focus' && Math.abs(h.d) < 0.5);
      stage.style.cursor = h ? 'pointer' : 'grab';
      hoveredSlot = h && view === 'focus' && !onActive && e.pointerType === 'mouse' ? h.slot : null;
      return;
    }
    stage.style.cursor = 'grabbing';
    const dx = e.clientX - dragX;
    const dy = e.clientY - dragY;
    dragX = e.clientX;
    dragY = e.clientY;
    dragMoved += Math.hypot(dx, dy);
    if (view === 'gallery') {
      // Free drag: the globe follows the pointer both ways.
      const sx = -dx / L.unitX;
      const sy = -dy / L.unitY;
      gDragVel[0] = mix(gDragVel[0]!, sx, 0.4);
      gDragVel[1] = mix(gDragVel[1]!, sy, 0.4);
      const t = performance.now();
      gSamples.push({ t, x: sx, y: sy });
      while (gSamples.length && t - gSamples[0]!.t > 90) gSamples.shift();
      gNudge(sx, sy);
      return;
    }
    const step = -dx / (L.sliceW + L.gap + 60);
    dragVel = mix(dragVel, step, 0.4);
    nudge(step);
  });
  const endDrag = (e: PointerEvent) => {
    if (dragX === null) return;
    dragX = null;
    if (dragMoved < 6) click(e);
    else if (view === 'gallery') {
      // Throw: release speed over the last ~90 ms, in cells per frame. A finger that stopped
      // before lifting (no move in the last 60 ms) throws nothing.
      const now = performance.now();
      const recent = gSamples.filter((s) => now - s.t < 90);
      if (recent.length && now - recent[recent.length - 1]!.t < 60) {
        const span = Math.max(16, now - recent[0]!.t + 8);
        let vx = 0;
        let vy = 0;
        for (const s of recent) {
          vx += s.x;
          vy += s.y;
        }
        vx = (vx / span) * 16.667;
        vy = (vy / span) * 16.667;
        const len = Math.hypot(vx, vy);
        const cap = len > GLIDE_MAX ? GLIDE_MAX / len : 1;
        gGlide[0] = vx * cap;
        gGlide[1] = vy * cap;
        lastInput = now;
      }
      gSamples.length = 0;
    }
    // Throw: carry the drag speed on, then snap (capped at ~1.5 cards).
    else target += clamp(dragVel * 14, -1.5, 1.5);
    dragVel = 0;
    gDragVel[0] = 0;
    gDragVel[1] = 0;
  };
  stage.addEventListener('pointerup', (e) => {
    stage.style.cursor = '';
    endDrag(e);
  });
  stage.addEventListener('pointercancel', () => (dragX = null));
  stage.addEventListener('pointerleave', () => {
    hoveredSlot = null;
  });

  const openHref = (href: string, e?: MouseEvent | PointerEvent) => {
    if (e && (e.metaKey || e.ctrlKey || e.button === 1)) {
      window.open(href, '_blank', 'noopener');
    } else {
      location.href = href;
    }
  };

  /** The card under the pointer (as drawn last frame). */
  const hit = (e: MouseEvent) => {
    const rect = stage.getBoundingClientRect();
    const px = e.clientX - rect.left - width / 2;
    const py = rect.top + height / 2 - e.clientY;
    for (const p of drawn) {
      if (Math.abs(px - p.x) <= p.w / 2 && Math.abs(py - p.y) <= p.h / 2) return p;
    }
    return null;
  };

  const click = (e: PointerEvent) => {
    const h = hit(e);
    if (!h) return;
    if (view === 'gallery') {
      if (h.still >= 0) openHref(items[stills[h.still]!.work]!.href, e);
    } else if (Math.abs(h.d) < 0.5) openHref(items[h.item]!.href, e);
    else nudge(h.d);
  };

  // Middle-click opens the card's project in a new tab.
  stage.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const h = hit(e);
    if (!h) return;
    e.preventDefault();
    if (view === 'gallery') {
      if (h.still >= 0) openHref(items[stills[h.still]!.work]!.href, e);
    } else {
      openHref(items[h.item]!.href, e);
    }
  });

  // Clicking the bottom-left caption opens the active work (or centred gallery still's work).
  caption.addEventListener('click', (e) => {
    if (view === 'gallery') {
      const st = stills[gShown];
      if (st) openHref(items[st.work]!.href, e);
    } else if (activeIndex >= 0) {
      openHref(items[activeIndex]!.href, e);
    }
  });

  // Cross-document view transition: the caption title morphs into the project's
  // heading, which carries the same view-transition-name.
  addEventListener('pageswap', (e: Event) => {
    const ev = e as Event & { viewTransition?: unknown; activation?: { entry?: { url?: string } } };
    const to = ev.activation?.entry?.url;
    if (!ev.viewTransition || !to || view !== 'focus') return;
    const it = items[activeIndex];
    if (it && new URL(to).pathname === new URL(it.href, location.href).pathname) {
      captionTitle.style.viewTransitionName = workTransitionName(it.href);
    }
  });

  // Arrow keys & Enter anywhere on Home (except in form fields, controls and the reel dialog).
  addEventListener('keydown', (e) => {
    if (e.target instanceof Element && e.target.closest('input, textarea, select, dialog[open]')) return;
    if (e.key === 'Enter') {
      if (e.target instanceof Element && e.target.closest('a, button, [tabindex]:not([tabindex="-1"])')) return;
      if (view === 'gallery') {
        const st = stills[gShown];
        if (st) openHref(items[st.work]!.href);
      } else if (activeIndex >= 0) {
        openHref(items[activeIndex]!.href);
      }
      return;
    }
    if (view === 'gallery') {
      // One cell each way.
      const k = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
      if (!k) return;
      e.preventDefault();
      gNudge(k[0]!, k[1]!);
      return;
    }
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    target = snap(target) + step;
    lastInput = performance.now();
    touched();
  });

  // Tabbing through the hidden link list moves the strip to that work.
  strip.addEventListener('focusin', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
    if (!li) return;
    goTo(Number(li.dataset.i));
  });
  timeline.addEventListener('click', (e) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    if (!cell) return;
    cell.blur();
    goTo(Number(cell.dataset.cell));
    touched();
  });
  /** Move the strip to a work, the short way round. */
  function goTo(index: number) {
    const now = Math.round(current);
    const base = now - (((now % n) + n) % n);
    let next = base + index;
    if (next - current > n / 2) next -= n;
    if (current - next > n / 2) next += n;
    target = next;
    lastInput = performance.now();
  }

  // View toggle, kept in ?view=. The two views are separate scenes that crossfade; each keeps
  // its own position.
  views.hidden = !M;
  const placeViewBar = (animate: boolean) => {
    if (!viewsBar || views.hidden) return;
    const active = views.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!active) return;
    const vr = views.getBoundingClientRect();
    const br = active.getBoundingClientRect();
    if (!br.width) return;
    if (!animate) viewsBar.style.transition = 'none';
    viewsBar.style.transform = `translate3d(${(br.left - vr.left).toFixed(1)}px, 0, 0) scaleX(${(br.width / 100).toFixed(4)})`;
    viewsBar.style.opacity = '1';
    if (!animate) {
      viewsBar.getBoundingClientRect();
      viewsBar.style.transition = '';
    }
  };
  const setView = (next: View, animate = true) => {
    view = next;
    viewFrom = viewMix;
    viewStart = animate ? performance.now() : 0;
    if (!animate) viewMix = next === 'gallery' ? 1 : 0;
    views.querySelectorAll<HTMLButtonElement>('[data-set-view]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.setView === next));
    });
    root.dataset.view = next;
    placeViewBar(animate);
    if (!animate) return; // initial state: leave the URL alone
    const u = new URL(location.href);
    if (next === 'gallery') u.searchParams.set('view', 'gallery');
    else u.searchParams.delete('view');
    history.replaceState(null, '', u);
  };
  views.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-set-view]');
    if (b && b.dataset.setView !== view) setView(b.dataset.setView as View);
  });
  setView(view, false);
  document.fonts?.ready.then(() => placeViewBar(false));
  new ResizeObserver(() => placeViewBar(false)).observe(views);

  // ---------------- loop ----------------
  let last = performance.now();
  let lastRender = 0;
  // Adaptive resolution: if frames run long while moving, lower the DPR (down to 1).
  let dpr = renderer.dpr;
  let slowAcc = 0;
  let slowN = 0;
  let labelShown = -1;
  let controlsShown = -1;

  /** One step of the damped spring (fixed 1-frame steps, so a slow frame never overshoots). */
  const spring = (pos: number, tgt: number, vel: number, k: number, dt: number): [number, number] => {
    const c = 2 * Math.sqrt(k) * 1.05; // just over critical: no bounce
    for (let left = dt; left > 0; left -= 1) {
      const h = Math.min(1, left);
      vel += ((tgt - pos) * k - vel * c) * h;
      pos += vel * h;
    }
    if (Math.abs(tgt - pos) < 1e-4 && Math.abs(vel) < 1e-4) return [tgt, 0];
    return [pos, vel];
  };

  const frame = (now: number) => {
    if (!running) return;
    uploads.shift()?.();
    const dt = Math.min((now - last) / 16.667, 4);
    last = now;

    // Focus: snap to the nearest card after 220 ms idle; the spring makes the move smooth.
    // Tighter while dragging so the strip stays under the finger, softer otherwise.
    if (now - lastInput > 220 && dragX === null) target = snap(target);
    const k = dragX === null ? 0.022 : 0.14;
    [current, speed] = spring(current, target, speed, k, dt);
    shaderVel = mix(shaderVel, speed, 1 - Math.pow(0.82, dt));
    // Gallery: the same spring per axis, no snapping; the soft one is the throw's glide.
    // Momentum glide: push the target with the decaying release speed; the spring stays tight
    // while gliding so the globe rides the momentum instead of lagging behind it.
    const gliding = Math.hypot(gGlide[0]!, gGlide[1]!) > 0.002;
    if (gliding) {
      const f = Math.pow(GLIDE_FRICTION, dt);
      for (const a of [0, 1]) {
        gTarget[a] = gTarget[a]! + gGlide[a]! * dt;
        gGlide[a] = gGlide[a]! * f;
      }
    } else {
      gGlide[0] = 0;
      gGlide[1] = 0;
    }
    const gk = gliding ? 0.14 : k;
    for (const a of [0, 1]) [gPos[a], gSpeed[a]] = spring(gPos[a]!, gTarget[a]!, gSpeed[a]!, gk, dt);
    const gs = Math.hypot(gSpeed[0]!, gSpeed[1]!);
    gVelS = mix(gVelS, gs, 1 - Math.pow(0.82, dt));
    const velocity = clamp(shaderVel, -1, 1);
    fx.vel = velocity;
    fx.dir = [velocity >= 0 ? 1 : -1, 0];
    // Breakdown in the gallery: gentler, and led by the edge facing the drag.
    gfx.vel = clamp(gVelS * 0.7, 0, 1);
    if (gs > 1e-4) {
      const dx = gSpeed[0]! * L.pitchX;
      const dy = -gSpeed[1]! * L.rowStep;
      const len = Math.hypot(dx, dy);
      gfx.dir = [dx / len, dy / len];
    }

    if (viewStart) {
      const p = clamp((now - viewStart) / 480, 0, 1);
      viewMix = mix(viewFrom, view === 'gallery' ? 1 : 0, 1 - Math.pow(1 - p, 3));
      if (p >= 1) viewStart = 0;
    }
    // Crossfade: the old scene fades out a little ahead of the new one, both with a slight scale.
    const fA = 1 - smooth(clamp(viewMix / 0.6, 0, 1));
    const gA = smooth(clamp((viewMix - 0.4) / 0.6, 0, 1));
    const viewWave = Math.sin(clamp(viewMix, 0, 1) * Math.PI); // peaks mid-morph Focus <-> Gallery
    const fS = 1 - 0.03 * smooth(viewMix);
    const gS = 0.96 + 0.04 * smooth(viewMix);

    if (fA <= 0 && !videoHeld) {
      videoHeld = true;
      video.pause();
    } else if (fA > 0 && videoHeld) {
      videoHeld = false;
      if (videoFor >= 0) video.play().catch(() => {});
    }

    setActive(itemOf(Math.round(current)));

    // Caption follows the centred card opening: as its vertical name tag fades, the
    // horizontal title rises in, then the info line; closing plays it backwards.
    const open = 1 - clamp(Math.abs(current - Math.round(current)) * 2, 0, 1);
    const q = Math.round(smooth(clamp((open - 0.45) / 0.4, 0, 1)) * fA * 50) / 50;
    const metaVis = Math.round(smooth(clamp((open - 0.65) / 0.35, 0, 1)) * fA * 50) / 50;
    if (q * 100 + metaVis !== captionShown) {
      captionShown = q * 100 + metaVis;
      captionTitle.style.opacity = String(q);
      captionTitle.style.transform = `translate3d(0, ${((1 - q) * 10).toFixed(1)}px, 0)`;
      captionMetaRow.style.opacity = String(metaVis);
      captionMetaRow.style.transform = `translate3d(0, ${((1 - metaVis) * 6).toFixed(1)}px, 0)`;
    }
    const lq = Math.round(gA * 50) / 50;
    if (lq !== labelShown) {
      labelShown = lq;
      stillsLabel.style.opacity = String(lq);
      stillsLabel.style.transform = `translate3d(0, ${((1 - lq) * 6).toFixed(1)}px, 0)`;
    }
    const cq = Math.round(fA * 50) / 50;
    if (cq !== controlsShown) {
      controlsShown = cq;
      counterBox.style.opacity = String(cq);
    }

    if (!videoHeld && videoReady && video.readyState >= 2 && (!rvfc || videoFrameNew)) {
      videoTexture.needsUpdate = true;
      videoFrameNew = false;
    }

    pool.forEach((c) => (c.mesh.visible = false));
    gcards.forEach((c) => (c.mesh.visible = false));
    drawn = [];
    let busy = false;
    const onScreen = (x: number, y: number, w: number, h: number) =>
      w > 2 && Math.abs(x) - w / 2 < width / 2 + 20 && Math.abs(y - L.y) - h / 2 < height / 2 + 20;

    // ---- focus scene ----
    // Covers load while Focus is up: the open one first, then the rest, one request per frame.
    if (view === 'focus') {
      askCover(activeIndex, true);
      if (textures[activeIndex]!.at) {
        const next = textures.findIndex((t, i) => !t.asked || t.art !== artOf(i));
        if (next >= 0) askCover(next);
      }
    }
    const s0 = Math.floor(current) - L.reach;
    for (let s = s0; s <= s0 + 2 * L.reach + 1; s++) {
      const card = pool[mod(s, pool.length)]!;
      const tag = card.tag!;
      const p = place(s);
      if (card.slot !== s) {
        card.slot = s;
        card.item = p.item;
        card.t = textures[p.item]!;
        card.videoMix = 0;
        tag.el.textContent = `${pad(card.item + 1)} ${items[card.item]!.title}`;
      }
      const x = p.x * fS;
      const y = L.y;
      const w = p.w * fS;
      const h = p.h * fS;
      const on = fA > 0.01 && onScreen(x, y, w, h);
      card.mesh.visible = on;
      if (!on) {
        if (tag.shown !== 0) {
          tag.el.style.opacity = '0';
          tag.shown = 0;
        }
        continue;
      }
      if (view === 'focus') drawn.push({ x, y, w, h, d: p.d, slot: s, item: p.item, still: -1 });
      card.mesh.position.set(x, y, 0);
      card.mesh.renderOrder = 0;
      card.mesh.scale.set(w, h, 1);
      card.plane = [w, h];
      const cf = card.t.at ? clamp((now - card.t.at) / 250, 0, 1) : 0;
      if (cf < 1) busy = true;
      card.alpha = fA * smooth(cf);
      card.rowY = L.y;
      card.bend = narrow() ? 0.1 : 0.2;
      card.scale = 1;
      card.cell = 5;
      card.active = 1 - clamp(Math.abs(p.d) * 2, 0, 1);
      // STIIL telescoping dissolve blooms only while a card is opening/closing or morphing views.
      const openWave = Math.sin(card.active * Math.PI);
      card.trans = clamp(openWave * 0.65 + viewWave * 0.85, 0, 0.95);
      const isVideo = card.item === videoFor && Math.abs(p.d) < 0.5 && videoReady;
      card.videoMix = mix(card.videoMix, isVideo ? 1 : 0, 1 - Math.pow(0.88, dt));

      // Name tag: top of the slice, centred on it; fades out as the slice opens.
      const isHoveredSlice = hoveredSlot === s;
      const o = (isHoveredSlice ? 0.95 : 0.5) * clamp(1 - card.active * 2.5, 0, 1) * fA;
      const tq = Math.round(o * 20) / 20;
      tag.el.classList.toggle('is-hover', isHoveredSlice);
      if (tq !== tag.shown) {
        tag.el.style.opacity = String(tq);
        tag.shown = tq;
      }
      if (tq > 0) {
        const tx = width / 2 + x - 6; // 12 px line box
        const ty = height / 2 - y - h / 2 + 10;
        tag.el.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
      }
    }

    // ---- gallery scene: stills on the free globe ----
    if (gA > 0.001 && M) {
      const need = (2 * L.gcols + 1) * (2 * L.grows + 3);
      while (gcards.length < need) gcards.push(makeCard(true));
      const c0 = Math.round(gPos[0]!);
      const r0 = Math.round(gPos[1]!);
      let e = 0;
      let asked = false;
      for (let col = c0 - L.gcols; col <= c0 + L.gcols; col++) {
        for (let row = r0 - L.grows - 1; row <= r0 + L.grows + 1; row++) {
          const g = gplace(col, row);
          if (g.fade <= 0) continue;
          const x = g.x * gS;
          const y = L.y + (g.y - L.y) * gS;
          const w = L.galleryW * g.k * gS;
          const h = L.galleryH * g.k * gS;
          if (!onScreen(x, y, w, h)) continue;
          const si = stillOf(col, row);
          const st = stillTex[si]!;
          // Small sizes load as their cards come into view, one request per frame; the
          // decoded images then go to the GPU one per frame (see `uploads`).
          if (!st.asked) {
            if (asked) continue;
            asked = true;
            st.asked = true;
            loadTexture(stills[si]!.small, st.tex, () => (st.at = performance.now()));
            continue;
          }
          if (!st.at) continue;
          const lf = clamp((now - st.at) / 350, 0, 1);
          if (lf < 1) busy = true;
          const card = gcards[e++]!;
          card.t = st;
          card.mesh.visible = true;
          card.mesh.position.set(x, y, 0);
          card.mesh.renderOrder = 0;
          card.mesh.scale.set(w, h, 1);
          card.plane = [w, h];
          card.alpha = gA * g.fade * smooth(lf);
          card.trans = clamp(viewWave * 0.85 + (1 - lf) * 0.45, 0, 0.9);
          card.rowY = y;
          card.bend = -0.06; // a slight convex foreshortening of each card
          card.scale = 0.5 * g.k;
          card.cell = g.k > 1.2 ? 4 : 3;
          card.active = 1;
          card.videoMix = 0;
          if (view === 'gallery') drawn.push({ x, y, w, h, d: 99, slot: -1, item: -1, still: si });
        }
      }
      if (asked) busy = true;
      // Once the stills are in, fetch the open cover's small file so Focus is ready to fade in.
      else if (!busy && e > 0 && !textures[activeIndex]!.asked) askCover(activeIndex);

      // The label names the still nearest the centre; it only moves on once another is clearly
      // nearer, so a slow drag never makes it flick.
      const nc = nearestCell();
      if ((nc[0] !== gActive[0] || nc[1] !== gActive[1]) && cellDist(nc[0], nc[1]) < cellDist(gActive[0], gActive[1]) * 0.8) {
        gActive = nc;
      }
      const si = stillOf(gActive[0], gActive[1]);
      if (si !== gShown) {
        gShown = si;
        stillsTitle.textContent = items[stills[si]!.work]!.title;
        stillsCount.textContent = pad(si + 1);
      }
      // At rest, the centred still swaps to its large size (once), where the small one would be
      // upscaled (never on phones).
      const st = stillTex[si]!;
      if (gs === 0 && dragX === null && st.at && !st.large && L.A * L.galleryW * renderer.dpr > STILL_SMALL * 1.05) {
        st.large = true;
        loadTexture(stills[si]!.large, st.tex);
      }
    }
    u.uTime!.value = now / 1000;
    if (videoReady) u.uVideo!.value = [video.videoWidth || 1280, video.videoHeight || 720];

    // At rest (nothing moving, no view change) the only motion is the slow slice
    // drift and the 25 fps clip, so ~30 fps is enough and halves the GPU load.
    const settled =
      dragX === null && speed === 0 && gs === 0 && !busy && !viewStart &&
      Math.abs(velocity) < 0.002 && gVelS < 0.002;
    if (!settled || now - lastRender > 30) {
      renderer.render({ scene, camera });
      lastRender = now;
    }
    if (!settled) {
      slowAcc += dt;
      if (++slowN === 90) {
        if (slowAcc / slowN > 1.35 && dpr > 1) {
          dpr = Math.max(1, dpr - 0.25);
          renderer.dpr = dpr;
          resize();
        }
        slowAcc = 0;
        slowN = 0;
      }
    }
    requestAnimationFrame(frame);
  };

  // Pause when the tab is hidden.
  document.addEventListener('visibilitychange', () => {
    running = !document.hidden;
    if (running) {
      last = performance.now();
      requestAnimationFrame(frame);
      if (!videoHeld && videoFor >= 0) video.play().catch(() => {});
    } else {
      video.pause();
    }
  });

  // Fall back to the CSS scroll-snap strip if the GPU context is lost.
  gl.canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    running = false;
    video.pause();
    root.classList.remove('is-gl', 'gl-soon');
  });

  new ResizeObserver(resize).observe(stage);
  resize();
  root.classList.add('is-gl');
  requestAnimationFrame(frame);
}

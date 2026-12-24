/**
 * /dither/<slug>.png — each work's cover as a dot-matrix dither, generated at build time.
 * Shown on /works while the real cover resolves in behind it.
 * Separate files instead of inline data URIs so the list page stays light and they cache.
 */
import type { APIRoute, GetStaticPaths } from 'astro';
import { getWorks } from '../../lib/works';
import { coverPath, ditherPng } from '../../lib/dither';

/** 16 : 9, 6 px pitch: 1440 px wide, so dots land near 1 : 1 on a laptop screen. */
export const DITHER_COVER = { cols: 240, rows: 135, pitch: 6, dot: 4 } as const;

export const getStaticPaths = (async () => {
  const works = await getWorks('en');
  return works.map((w) => ({ params: { slug: w.slug }, props: { file: w.entry.filePath! } }));
}) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ props }) => {
  // Subtle red edge sparks (3.5 %) + 8x8 geometric hollow/solid dither for Works hover backdrops.
  const png = await ditherPng(coverPath(props.file as string), { ...DITHER_COVER, gamma: 0.9, accent: 0.035 });
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
};

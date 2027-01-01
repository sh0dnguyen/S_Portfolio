import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { youtubeId } from './lib/youtube';

export const CATEGORIES = ['MV', 'CG', 'Compositing', 'Motion', 'Artwork'] as const;

const folderId = ({ entry }: { entry: string }) => entry.split('/')[0]!;

const youtubeUrl = z
  .string()
  .refine((url) => youtubeId(url) !== null, { message: 'Not a YouTube URL with a video ID' });

/** One folder per work: src/content/works/<slug>/index.md (EN). */
const works = defineCollection({
  loader: glob({ pattern: '*/index.md', base: './src/content/works', generateId: folderId }),
  schema: ({ image }) =>
    z.object({
      title: z.string().min(1),
      artist: z.string().optional(),
      client: z.string().optional(),
      director: z.string().optional(),
      year: z.number().int().min(2000).max(2100),
      category: z.array(z.enum(CATEGORIES)).min(1),
      role: z.array(z.string()).min(1),
      tools: z.array(z.string()).default([]),
      /** The artist's original MV, not sh0d's upload. */
      youtube: youtubeUrl.optional(),
      cover: image(),
      /**
       * Square version of a cover whose title fills the art. Setting it means "never crop this
       * art": Focus gives the open card the art's own shape (this one on tall screens, the 16:9
       * cover on wide ones) and the pages show the cover whole. Can point at a still.
       */
      coverSquare: image().optional(),
      /** Point of the art [x, y] (0..1 from the top left) the slider keeps when it crops this work. */
      focus: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).default([0.5, 0.5]),
      /** sh0d's own clip, ≤ 10 s, no audio. clip.webm must sit next to it. Without one the cover stands in. */
      clip: z.string().regex(/^\.\/[\w.-]+\.mp4$/, 'clip must be ./<name>.mp4 next to index.md').optional(),
      featured: z.boolean().default(false),
      order: z.number().default(100),
      draft: z.boolean().default(false),
      summary: z.string().optional(),
      breakdown: z
        .array(
          z.object({
            before: image(),
            after: image(),
            label: z.string(),
            /** What the left side is, when it is not a plate: "Clay", "Previs"… */
            before_label: z.string().optional(),
          }),
        )
        .default([]),
      /**
       * Breakdown videos, instead of or next to the before / after pairs: ≤ 60 s, no audio, ≤ 8 MB
       * per file. The .webm with the same name must sit next to the .mp4.
       */
      breakdown_videos: z
        .array(
          z.object({
            video: z.string().regex(/^\.\/breakdown\/[\w.-]+\.mp4$/, 'video must be ./breakdown/<name>.mp4'),
            poster: image(),
            label: z.string(),
          }),
        )
        .default([]),
      credits: z.array(z.object({ role: z.string(), name: z.string() })).default([]),
    }),
});

/** Vietnamese copy for each work: src/content/works/<slug>/index.vi.md. */
const worksVi = defineCollection({
  loader: glob({ pattern: '*/index.vi.md', base: './src/content/works', generateId: folderId }),
  schema: z.object({
    title_vi: z.string().optional(),
    summary_vi: z.string().optional(),
    breakdown_labels_vi: z.array(z.string()).optional(),
    breakdown_video_labels_vi: z.array(z.string()).optional(),
  }),
});

export const collections = { works, worksVi };

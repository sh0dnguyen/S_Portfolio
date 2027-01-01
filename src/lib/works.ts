import { getCollection, type CollectionEntry } from 'astro:content';
import type { ImageMetadata } from 'astro';
import type { Lang } from '../i18n/t';

type Entry = CollectionEntry<'works'>;

/** Every video file in a work folder (clip, breakdown videos), keyed by its full path. */
const videoFiles = import.meta.glob<string>(['/src/content/works/*/clip.{mp4,webm}', '/src/content/works/*/breakdown/*.{mp4,webm}'], {
  query: '?url',
  import: 'default',
  eager: true,
});

/** Stills, sorted by file name. */
const stillFiles = import.meta.glob<ImageMetadata>(
  '/src/content/works/*/stills/*.{jpg,jpeg,png,webp,avif}',
  { import: 'default', eager: true },
);

const key = (path: string) => path.replace('/src/content/works/', '');

export interface Work {
  slug: string;
  entry: Entry;
  data: Entry['data'];
  title: string;
  summary?: string;
  /** Undefined for still-only works (cover artworks): pages show the cover instead. */
  clip?: { mp4: string; webm?: string };
  stills: ImageMetadata[];
  breakdown: { before: ImageMetadata; after: ImageMetadata; label: string; before_label?: string }[];
  breakdownVideos: { mp4: string; webm?: string; poster: ImageMetadata; label: string }[];
  /** The VI entry when lang is "vi" (for its rendered body). */
  viEntry?: CollectionEntry<'worksVi'>;
}

function videoFor(slug: string, file: string) {
  const name = file.replace(/^\.\//, '');
  const mp4 = videoFiles[`/src/content/works/${slug}/${name}`];
  if (!mp4) throw new Error(`[works] ${slug}: video "${file}" not found`);
  const webm = videoFiles[`/src/content/works/${slug}/${name.replace(/\.mp4$/, '.webm')}`];
  return { mp4, webm };
}

function stillsFor(slug: string) {
  return Object.entries(stillFiles)
    .filter(([path]) => key(path).startsWith(`${slug}/stills/`))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, img]) => img);
}

/** Published works in display order: featured first, then `order`, then newest. */
export async function getWorks(lang: Lang): Promise<Work[]> {
  const [entries, viEntries] = await Promise.all([getCollection('works'), getCollection('worksVi')]);
  const vi = new Map(viEntries.map((e) => [e.id, e]));

  return entries
    // SHOW_DRAFTS=1 npm run build → preview drafts locally; never set on Vercel.
    .filter((e) => !e.data.draft || process.env.SHOW_DRAFTS === "1")
    .map((entry) => {
      const viEntry = vi.get(entry.id);
      if (!viEntry) throw new Error(`[works] ${entry.id}: index.vi.md is missing (every work needs EN + VI)`);
      const d = entry.data;
      const labelsVi = viEntry.data.breakdown_labels_vi ?? [];
      const videoLabelsVi = viEntry.data.breakdown_video_labels_vi ?? [];
      return {
        slug: entry.id,
        entry,
        data: d,
        title: lang === 'vi' ? (viEntry.data.title_vi ?? d.title) : d.title,
        summary: lang === 'vi' ? (viEntry.data.summary_vi ?? d.summary) : d.summary,
        clip: d.clip ? videoFor(entry.id, d.clip) : undefined,
        stills: stillsFor(entry.id),
        breakdown: d.breakdown.map((b, i) => ({
          ...b,
          label: lang === 'vi' ? (labelsVi[i] ?? b.label) : b.label,
        })),
        breakdownVideos: d.breakdown_videos.map((b, i) => ({
          ...videoFor(entry.id, b.video),
          poster: b.poster,
          label: lang === 'vi' ? (videoLabelsVi[i] ?? b.label) : b.label,
        })),
        viEntry: lang === 'vi' ? viEntry : undefined,
      } satisfies Work;
    })
    .sort(
      (a, b) =>
        Number(b.data.featured) - Number(a.data.featured) ||
        a.data.order - b.data.order ||
        b.data.year - a.data.year,
    );
}

/** Instagram link for "@handle" names; null for plain names. */
export function handleUrl(name: string): string | null {
  const m = name.trim().match(/^@([A-Za-z0-9._]{1,30})$/);
  return m ? `https://www.instagram.com/${m[1]}/` : null;
}

/**
 * Site-wide settings. Empty strings hide the matching link until sh0d provides it.
 * TODO(sh0d): email and showreel are still missing (see the rebuild plan, "Inputs").
 */
export const SITE = {
  name: 'Shod Nguyen',
  /** Legal name, from the old site (v1-cra). Shown on About and in structured data. */
  realName: 'Nguyen Minh Tung',
  role: { en: 'VFX / 3D Artist', vi: 'VFX / 3D Artist' },
  location: { en: 'Hanoi, Vietnam', vi: 'Hà Nội, Việt Nam' },
  email: '',
  instagram: 'shod.fx', // handle without @
  /** Other profiles, carried over from the old site and Instagram bio. Shown on About and in the footer. */
  socials: [
    { label: 'Threads', url: 'https://www.threads.com/@shod.fx' },
    { label: 'LinkedIn', url: 'https://www.linkedin.com/in/tungnguyen252/' },
    { label: 'Facebook', url: 'https://www.facebook.com/shodydosh/' },
  ],
  /** Studio & collective affiliations from @shod.fx bio. */
  affiliations: [
    { label: 'Antiantiart', handle: 'antiantiart_' },
    { label: 'AAA Postproduction', handle: 'aaa.postproduction' },
    { label: 'Điên Nặng Collective', handle: 'diennang.club' },
  ],
  /** sh0d's showreel on YouTube (can be unlisted). Opens full-screen from "Reel". */
  showreel: '',
  available: true,
} as const;

export const instagramUrl = (handle: string) =>
  `https://www.instagram.com/${handle.replace(/^@/, '')}/`;

/** Every public profile, in display order, for links and schema.org `sameAs`. */
export const profiles = (): { label: string; url: string }[] => [
  ...(SITE.instagram ? [{ label: 'Instagram', url: instagramUrl(SITE.instagram) }] : []),
  ...SITE.socials,
];

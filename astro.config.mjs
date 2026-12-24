// @ts-check
import { defineConfig, fontProviders } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import pruneBuild from './src/integrations/prune-build';

// Production URL used for canonical, hreflang, OG and the sitemap.
// Change this when a custom domain is added.
const SITE = 'https://get-to-know-me.vercel.app';

export default defineConfig({
  site: SITE,
  output: 'static',
  trailingSlash: 'ignore',
  i18n: {
    defaultLocale: 'en',
    locales: ['en', 'vi'],
    routing: { prefixDefaultLocale: false },
  },
  integrations: [
    sitemap({
      filter: (page) => !page.includes('/styleguide'),
      i18n: { defaultLocale: 'en', locales: { en: 'en', vi: 'vi' } },
    }),
    pruneBuild(),
  ],
  fonts: [
    {
      provider: fontProviders.fontsource(),
      name: 'Inter Tight',
      cssVariable: '--font-sans',
      weights: ['300 700'],
      styles: ['normal'],
      subsets: ['latin', 'vietnamese'], // latin-ext overlaps vietnamese (Đ Ơ Ư) and was fetched for nothing
      fallbacks: ['Arial', 'sans-serif'],
      // Preloaded, so it is there for first paint; if late, keep the fallback (no swap shift).
      display: 'optional',
    },
    {
      provider: fontProviders.fontsource(),
      name: 'JetBrains Mono',
      cssVariable: '--font-mono',
      weights: ['400 500'],
      styles: ['normal'],
      subsets: ['latin', 'vietnamese'], // latin-ext overlaps vietnamese (Đ Ơ Ư) and was fetched for nothing
      fallbacks: ['ui-monospace', 'monospace'],
      display: 'optional',
    },
  ],
  build: {
    inlineStylesheets: 'always',
  },
  image: {
    responsiveStyles: false,
  },
});

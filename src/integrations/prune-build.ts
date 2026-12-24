import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';

const TEXT = new Set(['.html', '.css', '.js', '.json', '.xml', '.svg', '.webmanifest']);

/**
 * After the build: removes /styleguide (internal, still there in `astro dev`), then every file in
 * _astro that no page, style or script names. Astro copies the original of each image and clip
 * in the works folders, drafts included, even when only resized versions are used.
 */
export default function pruneBuild(): AstroIntegration {
  return {
    name: 'prune-build',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        await rm(join(root, 'styleguide'), { recursive: true, force: true });

        const files = (await readdir(root, { recursive: true, withFileTypes: true }))
          .filter((f) => f.isFile())
          .map((f) => join(f.parentPath, f.name));
        const text = (await Promise.all(files.filter((f) => TEXT.has(extname(f))).map((f) => readFile(f, 'utf8')))).join('\n');

        const assets = join(root, '_astro');
        let count = 0;
        let bytes = 0;
        for (const file of files) {
          // Scripts and styles are left alone: only media can be an unused original.
          if (!file.startsWith(assets) || TEXT.has(extname(file)) || extname(file) === '.woff2') continue;
          const name = file.slice(assets.length + 1).replaceAll('\\', '/');
          if (text.includes(name) || text.includes(encodeURI(name))) continue;
          bytes += (await stat(file)).size;
          await rm(file);
          count++;
        }
        logger.info(`removed ${count} unused media files (${(bytes / 1e6).toFixed(1)} MB)`);
      },
    },
  };
}

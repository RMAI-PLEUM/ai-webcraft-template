#!/usr/bin/env node
/**
 * Finishes the public demo build (dist-demo, see vite.config.ts):
 * - writes `_headers` so every static file may be framed by this site only;
 * - when DEMO_EXTRA_ASSETS names a folder, copies that folder into dist-demo under its own
 *   name (a folder called `gallery` is served at /gallery). The folder must live outside this
 *   repository: extra pages such as a shop owner's gallery are deployed, never committed.
 */
import { cpSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(web, '..', '..');
const dist = join(web, 'dist-demo');

if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist-demo/index.html is missing: run `vite build --mode demo` first.');
  process.exit(1);
}

writeFileSync(
  join(dist, '_headers'),
  "/*\n  Content-Security-Policy: frame-ancestors 'self'\n  X-Frame-Options: SAMEORIGIN\n  X-Robots-Tag: noindex, nofollow\n",
  'utf8',
);

function count(dir) {
  return readdirSync(dir).reduce((total, name) => {
    const path = join(dir, name);
    return total + (statSync(path).isDirectory() ? count(path) : 1);
  }, 0);
}

const extra = process.env.DEMO_EXTRA_ASSETS?.trim();
if (extra) {
  const source = resolve(extra);
  const inside = relative(repo, source);
  if (!inside.startsWith('..') && !isAbsolute(inside)) {
    console.error('DEMO_EXTRA_ASSETS must be a folder outside this repository.');
    process.exit(1);
  }
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    console.error('DEMO_EXTRA_ASSETS must name an existing folder.');
    process.exit(1);
  }
  const target = join(dist, basename(source));
  if (existsSync(target)) {
    console.error(`dist-demo/${basename(source)} already exists: rename the extra folder.`);
    process.exit(1);
  }
  cpSync(source, target, { recursive: true });
  console.log(`Added ${count(target)} extra files at /${basename(source)}/`);
}
console.log('Demo build is ready in apps/web/dist-demo.');

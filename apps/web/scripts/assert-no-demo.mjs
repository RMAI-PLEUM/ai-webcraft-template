#!/usr/bin/env node
/**
 * Fails the production build if any local template-preview code reached the bundle: the
 * password-free sample sign-in and the simulated checkout exist in dev builds only.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const markers = ['/shop/demo-session', '/api/local-demo/', 'demo-checkout', 'ไม่มีการตัดเงินจริง'];

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const found = files(dist)
  .filter((path) => /\.(js|css|html)$/.test(path))
  .flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    return markers.filter((marker) => text.includes(marker)).map((marker) => `${path}: ${marker}`);
  });

if (found.length) {
  console.error('Local preview code found in the production bundle:\n' + found.join('\n'));
  process.exit(1);
}
console.log('Production bundle has no local preview code.');

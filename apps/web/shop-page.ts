import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ShopConfig } from '@lms/shop';
import type { Plugin } from 'vite';

type PageShop = Pick<ShopConfig, 'shopName' | 'shortName' | 'tagline' | 'logo'>;

const CONFIG = new URL('../../shop.config.json', import.meta.url);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Puts the shop's own name, tagline and icon into the page, whatever is written there now. */
export function shopPage(html: string, shop: PageShop): string {
  const name = escapeHtml(shop.shopName);
  const values: Array<[RegExp, string]> = [
    [/(<title>)[^<]*(<\/title>)/, name],
    [/(<meta name="description" content=")[^"]*(")/, escapeHtml(shop.tagline || shop.shopName)],
    [
      /(<meta name="apple-mobile-web-app-title" content=")[^"]*(")/,
      escapeHtml(shop.shortName || shop.shopName),
    ],
    [/(<link rel="icon"[^>]* href=")[^"]*(")/, escapeHtml(shop.logo.appIcon192)],
  ];
  return values.reduce(
    (page, [pattern, value]) =>
      page.replace(pattern, (_match, before: string, after: string) => before + value + after),
    html,
  );
}

/** What a phone shows when someone adds the shop to the home screen. */
export function shopManifest(shop: PageShop): string {
  const icon = (src: string, size: number, purpose: string) => ({
    src,
    sizes: `${size}x${size}`,
    type: 'image/png',
    purpose,
  });
  const manifest = {
    name: shop.shopName,
    short_name: shop.shortName || shop.shopName,
    description: shop.tagline || shop.shopName,
    lang: 'th',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [
      icon(shop.logo.appIcon192, 192, 'any'),
      icon(shop.logo.appIcon512, 512, 'any'),
      icon(shop.logo.appIcon512, 512, 'maskable'),
    ],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Whether shop.config.json still shows the template's sample pictures (`/sample/...`). Once it does
 * not, the build leaves the folder out, so the sample art is not published with the owner's shop.
 */
export function usesSamplePictures(configText: string): boolean {
  return /"\/sample\//.test(configText);
}

/** Reads shop.config.json, so the page and the home-screen icon never keep the template's name. */
export function shopDetails(): Plugin {
  const read = () => JSON.parse(readFileSync(CONFIG, 'utf8')) as PageShop;
  let outDir = '';
  return {
    name: 'shop-details',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (outDir && !usesSamplePictures(readFileSync(CONFIG, 'utf8')))
        rmSync(resolve(outDir, 'sample'), { recursive: true, force: true });
    },
    transformIndexHtml: (html) => shopPage(html, read()),
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (_request, response) => {
        response.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        response.end(shopManifest(read()));
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: shopManifest(read()),
      });
    },
  };
}

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { shopManifest, shopPage, usesSamplePictures } from '../shop-page';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const shop = {
  shopName: 'ครัว "แม่" & $1 <ลูก>',
  shortName: 'ครัวแม่',
  tagline: 'ทำอาหารง่าย ๆ ที่บ้าน',
  logo: {
    mark: '/brand/logo.svg',
    emailMark: '/brand/email-logo.png',
    appIcon192: '/app-icons/mine-192.png',
    appIcon512: '/app-icons/mine-512.png',
  },
};

describe('the shop name outside the app', () => {
  it('fills the tab, the description, the phone name and the icon from the shop config', () => {
    const html = shopPage(page, shop);
    expect(html).toContain('<title>ครัว &quot;แม่&quot; &amp; $1 &lt;ลูก&gt;</title>');
    expect(html).toContain('name="description" content="ทำอาหารง่าย ๆ ที่บ้าน"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="ครัวแม่"');
    expect(html).toContain('href="/app-icons/mine-192.png"');
    expect(html).toContain('href="/apple-touch-icon.png"');
  });

  it('replaces a name someone typed into the page by hand', () => {
    const typed = page.replace(/<title>[^<]*/, '<title>ชื่อเก่า');
    expect(shopPage(typed, shop)).not.toContain('ชื่อเก่า');
  });

  it('names the home-screen app after the shop', () => {
    const manifest = JSON.parse(shopManifest(shop)) as {
      name: string;
      short_name: string;
      icons: Array<{ src: string }>;
    };
    expect(manifest.name).toBe(shop.shopName);
    expect(manifest.short_name).toBe('ครัวแม่');
    expect(manifest.icons.map((icon) => icon.src)).toEqual([
      '/app-icons/mine-192.png',
      '/app-icons/mine-512.png',
      '/app-icons/mine-512.png',
    ]);
  });

  it('leaves the sample pictures out once the shop no longer shows any of them', () => {
    expect(
      usesSamplePictures(
        readFileSync(new URL('../../../shop.config.json', import.meta.url), 'utf8'),
      ),
    ).toBe(true);
    expect(usesSamplePictures('{"courses":{"mine":{"cover":"/sample/covers/a.webp"}}}')).toBe(true);
    expect(usesSamplePictures('{"courses":{"mine":{"cover":"/courses/mine.webp"}}}')).toBe(false);
    expect(usesSamplePictures('{"tagline":"a sample/ of my work"}')).toBe(false);
  });
});

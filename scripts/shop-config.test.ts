import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { activeTheme, shop, validateShopConfig, type ShopConfig } from '../packages/shop/src/index';

const realFile = new URL('../shop.config.json', import.meta.url);

describe('shop.config.json', () => {
  it('is a valid shop with a known template', () => {
    const config = validateShopConfig(JSON.parse(readFileSync(realFile, 'utf8')) as ShopConfig);
    expect(activeTheme(config).code).toBe(config.theme);
    expect(config.shopName.trim()).not.toBe('');
  });

  it('is not what the other tests read: they use the fixed sample shop', () => {
    expect(shop.shopName).toBe('ทำเป็น');
    expect(shop.theme).toBe('A1');
  });
});

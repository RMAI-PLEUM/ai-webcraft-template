import { describe, expect, it } from 'vitest';

import { activeTheme, checkoutBrand, shop, THEME_CODES, validateShopConfig } from './index';
import type { ShopConfig } from './types';

function brandFor(changes: Partial<ShopConfig>) {
  const config = { ...shop, ...changes };
  return checkoutBrand(config, activeTheme(config));
}

function contrastOnWhite(color: string): number {
  const channels = [1, 3, 5].map((at) => {
    const value = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]! + 0.05);
}

describe('payment page look', () => {
  it('follows the shop theme when nothing is set', () => {
    expect(brandFor({ theme: 'B3', checkout: undefined })).toEqual({
      displayName: shop.shopName,
      backgroundColor: '#f6f0e6',
      buttonColor: '#b04e34',
      corners: 'rounded',
      font: null,
      iconPath: shop.logo.appIcon192,
      message: null,
    });
    // A dark-first theme gives a dark order panel; serif headings get Stripe's Thai serif.
    expect(brandFor({ theme: 'B1' })).toMatchObject({ backgroundColor: '#111111', font: 'pridi' });
    expect(brandFor({ theme: 'E1' }).corners).toBe('rounded');
    expect(brandFor({ theme: 'F1' }).corners).toBe('pill');
  });

  it('uses the brand colour and font the owner put on the shop', () => {
    const brand = brandFor({
      theme: 'D2',
      colorOverrides: { accent: '#0f766e' },
      fontOverride: 'Chakra Petch',
    });
    expect(brand).toMatchObject({ buttonColor: '#0f766e', font: 'chakra_petch' });
  });

  it('keeps the pay button visible on the white form for every theme and a pale brand colour', () => {
    for (const theme of THEME_CODES)
      expect(contrastOnWhite(brandFor({ theme }).buttonColor), theme).toBeGreaterThanOrEqual(3);
    const pale = brandFor({ colorOverrides: { accent: '#f7d774' } }).buttonColor;
    expect(pale).not.toBe('#f7d774');
    expect(contrastOnWhite(pale)).toBeGreaterThanOrEqual(3);
    expect(brandFor({ colorOverrides: { accent: '#ffffff' } }).buttonColor).toMatch(
      /^#[0-9a-f]{6}$/,
    );
  });

  it('lets the owner design the payment page apart from the theme', () => {
    expect(
      brandFor({
        checkout: {
          backgroundColor: '#fff6ec',
          buttonColor: '#be4732',
          corners: 'pill',
          font: 'roboto',
          message: ' จ่ายแล้วเข้าเรียนได้ทันที ',
        },
      }),
    ).toMatchObject({
      backgroundColor: '#fff6ec',
      buttonColor: '#be4732',
      corners: 'pill',
      font: 'roboto',
      message: 'จ่ายแล้วเข้าเรียนได้ทันที',
    });
  });

  it('checks the promo picture path and the length of the course details', () => {
    const withCourse = (extras: ShopConfig['courses'][string]) => () =>
      validateShopConfig({ ...shop, courses: { demo: extras } });
    expect(
      withCourse({ checkoutImage: '/media/pay.webp', checkoutDetails: 'ก'.repeat(500) }),
    ).not.toThrow();
    expect(withCourse({ checkoutImage: 'pay.webp', checkoutDetails: 'ก'.repeat(501) })).toThrow(
      /demo\.checkoutImage.*demo\.checkoutDetails/s,
    );
  });

  it('accepts older configs without the block and refuses values Stripe would reject', () => {
    expect(() => validateShopConfig({ ...shop, checkout: undefined })).not.toThrow();
    const broken = {
      backgroundColor: 'red',
      corners: 'round',
      font: 'Kanit',
      message: 'ก'.repeat(201),
    } as unknown as ShopConfig['checkout'];
    expect(() => validateShopConfig({ ...shop, checkout: broken })).toThrow(
      /checkout\.backgroundColor.*checkout\.corners.*checkout\.font.*checkout\.message/s,
    );
  });
});

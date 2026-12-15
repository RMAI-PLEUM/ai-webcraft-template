import { describe, expect, it } from 'vitest';

import {
  activeTheme,
  formatPrice,
  fromMinorUnits,
  shop,
  THEME_CODES,
  themes,
  toMinorUnits,
  validateShopConfig,
} from './index';

describe('shop config', () => {
  it('ships a valid sample config with a known theme', () => {
    expect(THEME_CODES).toContain(shop.theme);
    expect(shop.currency).toMatch(/^[A-Z]{3}$/);
  });

  it('has 21 templates: 5 families x 4 variants plus the original F1, each with both schemes', () => {
    expect(Object.keys(themes)).toHaveLength(21);
    expect(THEME_CODES).toEqual([
      ...['A', 'B', 'C', 'D', 'E'].flatMap((family) => [1, 2, 3, 4].map((n) => `${family}${n}`)),
      'F1',
    ]);
    for (const code of THEME_CODES) {
      const theme = themes[code];
      expect(theme.code).toBe(code);
      expect(theme.family.id).toBe(code[0]);
      expect(theme.variant.id).toBe(code.slice(1));
      expect(['light', 'dark']).toContain(theme.tokens.scheme);
      for (const scheme of [theme.tokens.light, theme.tokens.dark])
        for (const value of Object.values(scheme)) expect(value).toMatch(/^#[0-9a-f]{6}$/);
      expect(theme.tokens.fontFamily.length).toBeGreaterThan(2);
    }
  });

  it('makes every variant differ from its siblings in at least 3 structural choices', () => {
    const keys = ['nav', 'hero', 'card', 'grid', 'lessons', 'progress'] as const;
    for (const a of THEME_CODES)
      for (const b of THEME_CODES) {
        if (a >= b || a[0] !== b[0]) continue;
        const differences = keys.filter(
          (key) => themes[a].structure[key] !== themes[b].structure[key],
        );
        expect(differences.length, `${a} vs ${b}`).toBeGreaterThanOrEqual(3);
      }
  });

  it('turns the community module on in the sample shop and validates course art paths', () => {
    expect(shop.features.community).toBe(true);
    expect(() =>
      validateShopConfig({
        ...shop,
        courses: { demo: { poster: 'https://elsewhere.example/p.webp' } },
      }),
    ).toThrow(/courses.demo.poster/);
  });

  it('takes an empty contact email or a real one, and the two new switches as true or false', () => {
    const legal = (contactEmail: string) => ({ ...shop, legal: { ...shop.legal, contactEmail } });
    expect(() => validateShopConfig(legal(''))).not.toThrow();
    expect(() => validateShopConfig(legal('hello@shop.example'))).not.toThrow();
    expect(() => validateShopConfig(legal('line: @shop'))).toThrow(/legal.contactEmail/);
    expect(() =>
      validateShopConfig({ ...shop, legal: { ...shop.legal, reviewed: 'yes' as never } }),
    ).toThrow(/legal.reviewed/);
    expect(() =>
      validateShopConfig({
        ...shop,
        features: { ...shop.features, certificates: 'on' as never },
      }),
    ).toThrow(/features.certificates/);
  });

  it('applies colour and font overrides on top of the theme', () => {
    const theme = activeTheme({
      ...shop,
      theme: 'C4',
      colorOverrides: { accent: '#00aa77' },
      fontOverride: 'Sarabun',
    });
    expect(theme.tokens.light.accent).toBe('#00aa77');
    expect(theme.tokens.dark.accent).toBe('#00aa77');
    expect(theme.tokens.fontFamily).toBe('Sarabun');
    expect(theme.tokens.fontStylesheet).toContain('family=Sarabun');
  });

  it('lets dark mode have its own override, and leaves light mode alone', () => {
    const { light, dark } = activeTheme({
      ...shop,
      theme: 'A3',
      colorOverrides: {
        accent: '#17171a',
        accentInk: '#ffffff',
        dark: { accent: '#ffffff', accentInk: '#111111' },
      },
    }).tokens;
    expect([light.accent, light.accentInk]).toEqual(['#17171a', '#ffffff']);
    expect([dark.accent, dark.accentInk]).toEqual(['#ffffff', '#111111']);
    expect(light).not.toHaveProperty('dark');
    expect(dark).not.toHaveProperty('dark');
  });

  it('converts prices to and from Stripe minor units', () => {
    expect(toMinorUnits(1490, 'THB')).toBe(149000);
    expect(toMinorUnits(1490, 'JPY')).toBe(1490);
    expect(fromMinorUnits(149000, 'THB')).toBe(1490);
    expect(formatPrice(1490, { currency: 'THB', locale: 'th-TH' })).toContain('1,490');
  });
});

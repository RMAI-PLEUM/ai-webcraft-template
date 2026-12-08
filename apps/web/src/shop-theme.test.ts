import { themes } from '@lms/shop';
import { describe, expect, it } from 'vitest';

import { BASE_FONT, shopThemeVariables } from './shop-theme';

describe('shop theme fonts', () => {
  it('uses the bundled Noto Sans Thai as the base font for every theme', () => {
    for (const theme of Object.values(themes)) {
      expect(shopThemeVariables(theme)['--shop-font']).toBe(BASE_FONT);
    }
    expect(BASE_FONT).toContain('Noto Sans Thai Variable');
  });

  it("keeps each style's own font for headings", () => {
    for (const theme of Object.values(themes)) {
      expect(shopThemeVariables(theme)['--shop-heading-font']).toBe(`'${theme.tokens.fontFamily}'`);
    }
  });
});

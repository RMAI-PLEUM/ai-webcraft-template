import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { activeTheme, themes } from '@lms/shop';
import {
  ThemeProvider,
  ThemeToggle,
  nextTheme,
  readPreferredTheme,
  themeStorageKey,
  themeStorageKeyFor,
} from './Theme';

const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');
function luminance(color: string) {
  const hex =
    color.slice(1).length === 3
      ? color
          .slice(1)
          .split('')
          .map((c) => c + c)
          .join('')
      : color.slice(1);
  const channels = [0, 2, 4].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}
function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
describe('explicit light/dark presentation', () => {
  it("opens in the template's own scheme when no choice is saved, with a named control", () => {
    const html = renderToStaticMarkup(
      createElement(ThemeProvider, null, createElement(ThemeToggle)),
    );
    const dark = activeTheme().tokens.scheme === 'dark';
    expect(html).toContain(`aria-label="${dark ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}"`);
    expect(html).toContain(`aria-pressed="${dark}"`);
    expect(html).toContain('aria-hidden="true"');
    expect(css).not.toContain('prefers-color-scheme');
  });
  it('restores the last valid choice and ignores invalid or unavailable storage', () => {
    expect(
      readPreferredTheme({ getItem: (key) => (key === themeStorageKey ? 'dark' : null) }),
    ).toBe('dark');
    expect(readPreferredTheme({ getItem: () => 'light' })).toBe('light');
    expect(readPreferredTheme({ getItem: () => 'invalid' })).toBe('light');
    expect(
      readPreferredTheme({
        getItem: () => {
          throw new Error('Storage is blocked');
        },
      }),
    ).toBe('light');
  });
  it('remembers the choice per template and falls back to the template scheme', () => {
    const store = { getItem: (key: string) => (key === themeStorageKeyFor('B3') ? 'dark' : null) };
    expect(readPreferredTheme(store, 'light', themeStorageKeyFor('B3'))).toBe('dark');
    expect(readPreferredTheme(store, 'dark', themeStorageKeyFor('A1'))).toBe('dark');
    expect(readPreferredTheme(store, 'light', themeStorageKeyFor('C1'))).toBe('light');
  });
  it('toggles in both directions without a third mode', () => {
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('light');
  });
  for (const [name, palette] of Object.values(themes).flatMap(
    (theme) =>
      [
        [`${theme.code} light`, theme.tokens.light],
        [`${theme.code} dark`, theme.tokens.dark],
      ] as const,
  )) {
    it.each([
      ['ink', 'surface'],
      ['muted', 'surface'],
      ['ink', 'page'],
      ['muted', 'page'],
      ['accentInk', 'accent'],
      ['accent', 'surface'],
    ] as const)(
      `${name} shop theme %s / %s meets normal-text AA contrast`,
      (foreground, background) => {
        expect(contrast(palette[foreground], palette[background])).toBeGreaterThanOrEqual(4.5);
      },
    );
  }
});

import type { ColorScheme, ThemeDefinition } from '@lms/shop';

import { currentTheme } from './shop-layout';

/** Base font for all body text, bundled with the app (no Google Fonts request). */
export const BASE_FONT = "'Noto Sans Thai Variable', 'Noto Sans Thai'";

/** CSS variable suffix for each colour token of a theme scheme. */
const colorVariables: Record<keyof ColorScheme, string> = {
  page: 'page',
  surface: 'surface',
  ink: 'ink',
  muted: 'muted',
  line: 'line',
  soft: 'soft',
  accent: 'accent',
  accentInk: 'accent-ink',
};

/**
 * Every custom property the active theme defines. Both schemes are always set
 * (`--shop-light-*` and `--shop-dark-*`); shop-theme.css maps the scheme that
 * matches `html[data-theme]` onto the plain `--shop-*` names the UI uses.
 */
export function shopThemeVariables(theme: ThemeDefinition): Record<string, string> {
  const variables: Record<string, string> = {
    '--shop-radius': theme.tokens.radius,
    // Body text always uses the bundled Noto Sans Thai, the same base font as the reference LMS.
    '--shop-font': BASE_FONT,
    // The style's own font is kept for headings and titles only.
    '--shop-heading-font': `'${theme.tokens.fontFamily.replace(/'/g, '')}'`,
  };
  for (const scheme of ['light', 'dark'] as const) {
    for (const [key, name] of Object.entries(colorVariables) as [keyof ColorScheme, string][]) {
      variables[`--shop-${scheme}-${name}`] = theme.tokens[scheme][key];
    }
  }
  return variables;
}

/** Family letter, variant digit and arrangement exposed as `data-*` attributes on <html>. */
export function shopThemeAttributes(theme: ThemeDefinition): Record<string, string> {
  return {
    family: theme.family.id,
    variant: theme.variant.id,
    template: theme.code,
    nav: theme.structure.nav,
  };
}

/** Applies the configured theme to `<html>`: variables, layout/style attributes and font. */
export function applyShopTheme(
  root: HTMLElement = document.documentElement,
  theme: ThemeDefinition = currentTheme(),
): void {
  for (const [name, value] of Object.entries(shopThemeVariables(theme))) {
    root.style.setProperty(name, value);
  }
  for (const [name, value] of Object.entries(shopThemeAttributes(theme)))
    root.dataset[name] = value;
  const href = theme.tokens.fontStylesheet;
  if (href && !root.ownerDocument.querySelector(`link[data-shop-font]`)) {
    const link = root.ownerDocument.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.shopFont = 'true';
    root.ownerDocument.head.append(link);
  }
}

/** Status-bar colour for the installed app, following the theme page colour. */
export function shopThemeColor(scheme: 'light' | 'dark', theme = currentTheme()): string {
  return theme.tokens[scheme].page;
}

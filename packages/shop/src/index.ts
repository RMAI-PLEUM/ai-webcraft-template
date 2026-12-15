import rawShop from '../../../shop.config.json';

import { CHECKOUT_DETAILS_MAX, checkoutProblems } from './checkout';
import { THEME_CODES, themes, type ThemeCode } from './themes';
import type { ColorScheme, ShopConfig, ThemeDefinition } from './types';

export type {
  CheckoutConfig,
  ColorScheme,
  CourseExtras,
  FamilyId,
  ShopConfig,
  ThemeDefinition,
  ThemeStructure,
} from './types';
export { checkoutBrand, type CheckoutBrand } from './checkout';
export { THEME_CODES, themes, type ThemeCode } from './themes';

export function isThemeCode(value: string): value is ThemeCode {
  return (THEME_CODES as readonly string[]).includes(value);
}

export function validateShopConfig(input: ShopConfig): ShopConfig {
  const problems: string[] = [];
  if (!input.shopName.trim()) problems.push('shopName is empty');
  if (!isThemeCode(input.theme)) problems.push(`theme must be one of ${THEME_CODES.join(', ')}`);
  if (!/^[A-Z]{3}$/.test(input.currency)) problems.push('currency must be a 3-letter code');
  // Empty is allowed: a shop without its own address yet shows no email instead of a made-up one.
  const contactEmail = input.legal.contactEmail.trim();
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))
    problems.push('legal.contactEmail must be an email address or empty');
  if (typeof input.features?.community !== 'boolean')
    problems.push('features.community must be true or false');
  if (!['boolean', 'undefined'].includes(typeof input.features?.certificates))
    problems.push('features.certificates must be true or false');
  if (!['boolean', 'undefined'].includes(typeof input.legal.reviewed))
    problems.push('legal.reviewed must be true or false');
  if (!input.instructor?.name?.trim()) problems.push('instructor.name is empty');
  for (const [slug, extras] of Object.entries(input.courses ?? {})) {
    for (const key of ['poster', 'cover', 'checkoutImage', 'longPoster'] as const) {
      const path = extras[key];
      if (path !== undefined && !/^\/[^/]/.test(path))
        problems.push(`courses.${slug}.${key} must be a site path starting with /`);
    }
    if ((extras.checkoutDetails ?? '').length > CHECKOUT_DETAILS_MAX)
      problems.push(
        `courses.${slug}.checkoutDetails must be at most ${CHECKOUT_DETAILS_MAX} characters`,
      );
  }
  problems.push(...checkoutProblems(input.checkout));
  if (problems.length) throw new Error(`shop.config.json: ${problems.join('; ')}`);
  return input;
}

export const shop: ShopConfig = validateShopConfig(rawShop as ShopConfig);

/** The active theme with shop-level colour and font overrides applied. */
export function activeTheme(config: ShopConfig = shop): ThemeDefinition {
  const base = themes[isThemeCode(config.theme) ? config.theme : 'A1'];
  const { dark: darkOverrides, ...overrides } = config.colorOverrides ?? {};
  const fontFamily = config.fontOverride?.trim() || base.tokens.fontFamily;
  return {
    ...base,
    tokens: {
      ...base.tokens,
      fontFamily,
      fontStylesheet:
        fontFamily === base.tokens.fontFamily
          ? base.tokens.fontStylesheet
          : `https://fonts.googleapis.com/css2?family=${fontFamily.replace(/ /g, '+')}:wght@400;500;600;700&display=swap`,
      light: { ...base.tokens.light, ...overrides } as ColorScheme,
      dark: { ...base.tokens.dark, ...overrides, ...darkOverrides } as ColorScheme,
    },
  };
}

// Stripe treats these currencies as having no minor unit (amount 100 means 100, not 1.00).
const ZERO_DECIMAL = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

/** Converts a whole-unit shop price (e.g. 1490 THB) to Stripe's smallest unit (149000 satang). */
export function toMinorUnits(amount: number, currency: string = shop.currency): number {
  return ZERO_DECIMAL.has(currency.toUpperCase()) ? amount : Math.round(amount * 100);
}

/** Converts Stripe's smallest unit back to whole shop units. */
export function fromMinorUnits(amount: number, currency: string = shop.currency): number {
  return ZERO_DECIMAL.has(currency.toUpperCase()) ? amount : amount / 100;
}

export function formatPrice(
  amount: number,
  config: Pick<ShopConfig, 'currency' | 'locale'> = shop,
): string {
  return new Intl.NumberFormat(config.locale, {
    style: 'currency',
    currency: config.currency,
    maximumFractionDigits: ZERO_DECIMAL.has(config.currency) || Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}

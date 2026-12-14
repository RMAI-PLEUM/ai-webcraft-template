import type { CheckoutCorners, CheckoutFont, ShopConfig, ThemeDefinition } from './types';

export const CHECKOUT_CORNERS = ['rectangular', 'rounded', 'pill'] as const;
/** The only Stripe Checkout fonts whose supported languages include Thai, plus Stripe's own. */
export const CHECKOUT_FONTS = ['default', 'chakra_petch', 'pridi', 'roboto'] as const;
export const CHECKOUT_MESSAGE_MAX = 200;

/** How Stripe's payment page looks for this shop. Images are site paths; callers add the origin. */
export type CheckoutBrand = {
  displayName: string;
  backgroundColor: string;
  buttonColor: string;
  corners: CheckoutCorners;
  /** Null when the heading font has no close Thai match on Stripe: the Dashboard font applies. */
  font: CheckoutFont | null;
  iconPath: string;
  /** Shown above the pay button. */
  message: string | null;
};

const HEX = /^#[0-9a-f]{6}$/i;
const THAI_SERIFS = /^(noto serif thai|taviraj|trirong|pridi|maitree)/i;

function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The pay button sits on Stripe's white form whatever background the shop picks, so a pale
 * brand colour is darkened, keeping its hue, until it stands out at 3:1.
 */
export function visibleOnWhite(color: string): string {
  let current = color;
  while (1.05 / (luminance(current) + 0.05) < 3) {
    const channels = [1, 3, 5].map((at) =>
      Math.floor(Number.parseInt(current.slice(at, at + 2), 16) * 0.96),
    );
    current = `#${channels.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  }
  return current;
}

function themeCorners(radius: string): CheckoutCorners {
  const pixels = Number.parseFloat(radius);
  if (pixels <= 2) return 'rectangular';
  return pixels >= 18 ? 'pill' : 'rounded';
}

function themeFont(fontFamily: string): CheckoutFont | null {
  if (/^chakra petch/i.test(fontFamily)) return 'chakra_petch';
  return THAI_SERIFS.test(fontFamily) ? 'pridi' : null;
}

/** The shop's look on Stripe Checkout: `checkout` in shop.config.json, else the theme. */
export function checkoutBrand(
  config: Pick<ShopConfig, 'shopName' | 'logo' | 'checkout'>,
  theme: ThemeDefinition,
): CheckoutBrand {
  const own = config.checkout ?? {};
  const { tokens } = theme;
  return {
    displayName: config.shopName.trim(),
    backgroundColor: own.backgroundColor ?? tokens[tokens.scheme].page,
    buttonColor: own.buttonColor ?? visibleOnWhite(tokens.light.accent),
    corners: own.corners ?? themeCorners(tokens.radius),
    font: own.font ?? themeFont(tokens.fontFamily),
    iconPath: config.logo.appIcon192,
    message: own.message?.trim() || null,
  };
}

/** Longest `courses.<slug>.checkoutDetails`, so the pay button stays within reach on a phone. */
export const CHECKOUT_DETAILS_MAX = 500;

export function checkoutProblems(checkout: ShopConfig['checkout']): string[] {
  if (!checkout) return [];
  const problems: string[] = [];
  for (const key of ['backgroundColor', 'buttonColor'] as const) {
    const value = checkout[key];
    if (value != null && !HEX.test(value))
      problems.push(`checkout.${key} must be a colour like #0f766e, or null`);
  }
  if (checkout.corners != null && !CHECKOUT_CORNERS.includes(checkout.corners))
    problems.push(`checkout.corners must be one of ${CHECKOUT_CORNERS.join(', ')}, or null`);
  if (checkout.font != null && !CHECKOUT_FONTS.includes(checkout.font))
    problems.push(`checkout.font must be one of ${CHECKOUT_FONTS.join(', ')}, or null`);
  if ((checkout.message ?? '').length > CHECKOUT_MESSAGE_MAX)
    problems.push(`checkout.message must be at most ${CHECKOUT_MESSAGE_MAX} characters`);
  return problems;
}

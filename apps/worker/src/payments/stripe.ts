// Minimal Stripe client for Workers: Checkout Session creation and webhook signature checks.
// No Stripe SDK is needed; both calls follow Stripe's documented HTTP API.
const STRIPE_API = 'https://api.stripe.com/v1';
const STRIPE_API_VERSION = '2024-06-20';
const SIGNATURE_TOLERANCE_SECONDS = 300;

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1)
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

/** Stripe's documented scheme: HMAC-SHA256 of `${t}.${rawBody}`; any `v1` entry may match. */
export async function verifyStripeSignature(input: {
  rawBody: string;
  header: string | null;
  secret: string;
  nowSeconds?: number;
}): Promise<boolean> {
  if (!input.header) return false;
  const fields = input.header.split(',').map((part) => part.trim().split('=', 2));
  const timestamp = Number(fields.find(([key]) => key === 't')?.[1]);
  const signatures = fields.filter(([key]) => key === 'v1').map(([, value]) => value ?? '');
  if (!Number.isSafeInteger(timestamp) || !signatures.length) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(input.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const expected = hex(
    await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(`${timestamp}.${input.rawBody}`),
    ),
  );
  return signatures.some((signature) => timingSafeEqualHex(signature, expected));
}

// Locales Stripe Checkout accepts; anything else falls back to the visitor's browser language.
const STRIPE_LOCALES = new Set([
  'bg',
  'cs',
  'da',
  'de',
  'el',
  'en',
  'en-GB',
  'es',
  'es-419',
  'et',
  'fi',
  'fil',
  'fr',
  'fr-CA',
  'hr',
  'hu',
  'id',
  'it',
  'ja',
  'ko',
  'lt',
  'lv',
  'ms',
  'mt',
  'nb',
  'nl',
  'pl',
  'pt',
  'pt-BR',
  'ro',
  'ru',
  'sk',
  'sl',
  'sv',
  'th',
  'tr',
  'vi',
  'zh',
  'zh-HK',
  'zh-TW',
]);

export function stripeLocale(locale: string): string {
  if (STRIPE_LOCALES.has(locale)) return locale;
  const language = locale.split('-')[0]?.toLowerCase() ?? '';
  return STRIPE_LOCALES.has(language) ? language : 'auto';
}

export type CheckoutRequest = {
  secretKey: string;
  /** Amount in the currency's smallest unit (satang for THB, cents for USD). */
  unitAmount: number;
  currency: string;
  locale: string;
  productName: string;
  successUrl: string;
  cancelUrl: string;
  metadata: Record<string, string>;
  customerEmail?: string;
};

export function checkoutForm(input: Omit<CheckoutRequest, 'secretKey'>): URLSearchParams {
  const form = new URLSearchParams({
    mode: 'payment',
    locale: stripeLocale(input.locale),
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': input.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(input.unitAmount),
    'line_items[0][price_data][product_data][name]': input.productName.slice(0, 250),
  });
  for (const [key, value] of Object.entries(input.metadata)) {
    form.set(`metadata[${key}]`, value);
    form.set(`payment_intent_data[metadata][${key}]`, value);
  }
  if (input.customerEmail) form.set('customer_email', input.customerEmail);
  return form;
}

export async function createStripeCheckout(input: CheckoutRequest): Promise<string> {
  const response = await fetch(`${STRIPE_API}/checkout/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': STRIPE_API_VERSION,
    },
    body: checkoutForm(input),
    signal: AbortSignal.timeout(15_000),
  });
  const result = (await response.json().catch(() => null)) as { url?: unknown } | null;
  if (!response.ok || typeof result?.url !== 'string') {
    throw new Error(`STRIPE_CHECKOUT_${response.status}`);
  }
  if (!result.url.startsWith('https://checkout.stripe.com/')) throw new Error('STRIPE_URL');
  return result.url;
}

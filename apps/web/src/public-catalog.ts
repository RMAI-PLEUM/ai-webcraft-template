import { formatPrice, shop, type ShopConfig } from '@lms/shop';

import { courseExtras } from './course-art';

/**
 * Display-only storefront data returned by /api/public/courses. Prices are whole units of
 * the shop currency (shop.config.json); the server always recomputes the checkout amount.
 */
export type PublicStorefront = {
  hasCover?: boolean;
  category?: string | null;
  badge?: string | null;
  price?: number | null;
  compareAtPrice?: number | null;
  comingSoon?: boolean;
  checkoutAvailable?: boolean;
};

export type PublicCatalogCourse = PublicStorefront & {
  slug: string;
  title: string;
  subtitle: string | null;
  description: string;
};

export const allCategories = 'ทั้งหมด';

/** Shop-currency price label; a zero price reads as free. */
export function priceLabel(value: number): string {
  return value === 0 ? 'ฟรี' : formatPrice(value);
}

/** Whole-number discount, shown only when the full price is genuinely higher. */
export function discountPercent(course: PublicStorefront): number | null {
  const { price, compareAtPrice } = course;
  if (price == null || compareAtPrice == null || compareAtPrice <= price) return null;
  const percent = Math.round((1 - price / compareAtPrice) * 100);
  return percent > 0 ? percent : null;
}

/** A course can be bought here only when Checkout is configured and it is not "coming soon". */
export function canBuy(course: PublicStorefront): boolean {
  return Boolean(course.checkoutAvailable) && !course.comingSoon;
}

export type CheckoutStatus = 'success' | 'cancel';

/** Stripe Checkout returns to /courses/:slug?checkout=success or ?checkout=cancel. */
export function readCheckoutStatus(search: string): CheckoutStatus | null {
  const value = new URLSearchParams(search).get('checkout');
  return value === 'success' || value === 'cancel' ? value : null;
}

/** Back from Stripe after paying. The practice payment page takes no money and opens no course. */
export function returnedFromPayment(search: string): boolean {
  return readCheckoutStatus(search) === 'success' && !new URLSearchParams(search).has('practice');
}

const paidCoursesKey = 'shop-paid-courses';

function paidCourses(storage: Pick<Storage, 'getItem'>): string[] {
  const saved: unknown = JSON.parse(storage.getItem(paidCoursesKey) ?? '[]');
  return Array.isArray(saved) ? saved.filter((slug) => typeof slug === 'string') : [];
}

/**
 * Courses paid for in this browser. A signed-out page can't know who is looking, so this only
 * decides which button comes first; access always comes from the server after signing in.
 */
export function paidInThisBrowser(
  slug: string,
  storage: () => Pick<Storage, 'getItem'> = () => window.localStorage,
): boolean {
  try {
    return paidCourses(storage()).includes(slug);
  } catch {
    return false;
  }
}

export function rememberPaidCourse(
  slug: string,
  storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => window.localStorage,
): void {
  try {
    const store = storage();
    store.setItem(paidCoursesKey, JSON.stringify([...new Set([...paidCourses(store), slug])]));
  } catch {
    /* optional: without storage the page shows both buttons, as before */
  }
}

/** Creates a Stripe Checkout session for the course and returns its hosted URL. */
export async function createCheckout(slug: string, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(`/api/public/courses/${encodeURIComponent(slug)}/checkout`, {
    method: 'POST',
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error('CHECKOUT_UNAVAILABLE');
  const body = (await response.json().catch(() => null)) as { url?: unknown } | null;
  if (!body || typeof body.url !== 'string' || !isCheckoutUrl(body.url))
    throw new Error('CHECKOUT_UNAVAILABLE');
  return body.url;
}

/** Stripe-hosted Checkout is always https; plain http is accepted only for local development. */
function isCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
    );
  } catch {
    return false;
  }
}

export function catalogCategories(courses: PublicCatalogCourse[]): string[] {
  const seen = new Set<string>();
  for (const course of courses) if (course.category) seen.add(course.category);
  return [...seen];
}

export function filterCatalog(
  courses: PublicCatalogCourse[],
  query: string,
  category: string,
): PublicCatalogCourse[] {
  const needle = query.trim().toLocaleLowerCase('th');
  return courses.filter((course) => {
    if (category !== allCategories && course.category !== category) return false;
    if (!needle) return true;
    return [course.title, course.subtitle ?? '', course.description, course.category ?? '']
      .join(' ')
      .toLocaleLowerCase('th')
      .includes(needle);
  });
}

export function publicCoverUrl(slug: string): string {
  return `/api/public/courses/${encodeURIComponent(slug)}/cover`;
}

/**
 * The storefront picture of a course: its designed landscape art from shop.config.json
 * (`courses.<slug>.cover`, with the title in the art), else the teacher's uploaded cover.
 */
export function publicCourseArtUrl(
  course: Pick<PublicCatalogCourse, 'slug' | 'hasCover'>,
  config: Pick<ShopConfig, 'courses'> = shop,
): string | null {
  return (
    courseExtras(course.slug, config).cover ??
    (course.hasCover ? publicCoverUrl(course.slug) : null)
  );
}

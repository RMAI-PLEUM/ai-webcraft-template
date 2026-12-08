import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { formatPrice } from '@lms/shop';

import { CoursePrice, PublicDiscovery } from './PublicDiscovery';
import {
  allCategories,
  canBuy,
  catalogCategories,
  createCheckout,
  discountPercent,
  filterCatalog,
  priceLabel,
  publicCourseArtUrl,
  readCheckoutStatus,
  type PublicCatalogCourse,
} from './public-catalog';

const starter: PublicCatalogCourse = {
  slug: 'starter',
  title: 'คอร์สพื้นฐานสำหรับผู้เริ่มต้น',
  subtitle: 'เริ่มจากศูนย์',
  description: 'คอร์สตัวอย่าง',
  hasCover: true,
  category: 'พื้นฐาน',
  badge: 'ราคาเปิดตัว',
  price: 1490,
  compareAtPrice: 2980,
  checkoutAvailable: true,
  comingSoon: false,
};
const soon: PublicCatalogCourse = {
  slug: 'advanced',
  title: 'คอร์สขั้นสูง',
  subtitle: null,
  description: 'เร็ว ๆ นี้',
  category: 'ขั้นสูง',
  price: 990,
  checkoutAvailable: true,
  comingSoon: true,
};

describe('public storefront helpers', () => {
  it('formats prices with the shop currency and computes a genuine discount only', () => {
    expect(priceLabel(1490)).toBe(formatPrice(1490));
    expect(priceLabel(0)).toBe('ฟรี');
    expect(discountPercent(starter)).toBe(50);
    expect(discountPercent({ price: 1490, compareAtPrice: 1490 })).toBeNull();
    expect(discountPercent({ price: 1490 })).toBeNull();
  });

  it('offers checkout only when configured and never for coming-soon courses', () => {
    expect(canBuy(starter)).toBe(true);
    expect(canBuy(soon)).toBe(false);
    expect(canBuy({ ...starter, checkoutAvailable: false })).toBe(false);
  });

  it('reads only known checkout return states', () => {
    expect(readCheckoutStatus('?checkout=success')).toBe('success');
    expect(readCheckoutStatus('?checkout=cancel')).toBe('cancel');
    expect(readCheckoutStatus('?checkout=other')).toBeNull();
    expect(readCheckoutStatus('')).toBeNull();
  });

  it('creates checkout sessions and rejects unsafe or failed responses', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_1' })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'javascript:alert(1)' })))
      .mockResolvedValueOnce(new Response('{}', { status: 503 }));
    await expect(createCheckout('starter', fetcher)).resolves.toBe(
      'https://checkout.stripe.com/c/pay/cs_test_1',
    );
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/public/courses/starter/checkout');
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    await expect(createCheckout('starter', fetcher)).rejects.toThrow();
    await expect(createCheckout('starter', fetcher)).rejects.toThrow();
  });

  it('prefers the designed titled art, then the uploaded cover', () => {
    const config = { courses: { starter: { cover: '/sample/covers/starter-landscape.webp' } } };
    expect(publicCourseArtUrl(starter, config)).toBe('/sample/covers/starter-landscape.webp');
    expect(publicCourseArtUrl(soon, config)).toBeNull();
    expect(publicCourseArtUrl({ slug: 'advanced', hasCover: true }, config)).toBe(
      '/api/public/courses/advanced/cover',
    );
  });

  it('filters by category and Thai search text', () => {
    const courses = [starter, soon];
    expect(catalogCategories(courses)).toEqual(['พื้นฐาน', 'ขั้นสูง']);
    expect(filterCatalog(courses, '', allCategories)).toHaveLength(2);
    expect(filterCatalog(courses, '', 'ขั้นสูง')).toEqual([soon]);
    expect(filterCatalog(courses, 'ผู้เริ่มต้น', allCategories)).toEqual([starter]);
    expect(filterCatalog(courses, 'ไม่มีคำนี้', allCategories)).toEqual([]);
  });
});

describe('public storefront', () => {
  it('renders the catalog shell with search and sign-in, without promising free enrollment early', () => {
    const html = renderToStaticMarkup(createElement(PublicDiscovery));
    expect(html).toContain('คอร์ส');
    expect(html).toContain('ค้นหาคอร์ส');
    expect(html).toContain('/login?next=%2Fcourses');
    expect(html).toContain('กำลังโหลดคอร์ส');
    expect(html).not.toContain('สมัครสมาชิกฟรี');
  });

  it('shows sale and full price, or coming soon instead of a price', () => {
    const priced = renderToStaticMarkup(createElement(CoursePrice, { course: starter }));
    expect(priced).toContain(formatPrice(1490));
    expect(priced).toContain(formatPrice(2980));
    const upcoming = renderToStaticMarkup(createElement(CoursePrice, { course: soon }));
    expect(upcoming).toContain('เร็ว ๆ นี้');
    expect(upcoming).not.toContain(formatPrice(990));
  });
});

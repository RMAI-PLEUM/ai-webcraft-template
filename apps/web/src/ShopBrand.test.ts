import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { shop } from '@lms/shop';

import { ShopBrand } from './ShopBrand';

const nextStyles = readFileSync(new URL('./lms-next.css', import.meta.url), 'utf8');
const adminStyles = readFileSync(new URL('./lms-next-admin.css', import.meta.url), 'utf8');

describe('shop brand lockup', () => {
  it('renders the configured logo and shop name as a local link', () => {
    const html = renderToStaticMarkup(createElement(ShopBrand));
    expect(html).toContain('href="/courses"');
    expect(html).toContain(`aria-label="${shop.shopName} คอร์สเรียน"`);
    expect(html).toContain(`src="${shop.logo.mark}"`);
    expect(html).toContain('class="shop-brand-logo"');
    expect(html).toContain(`<strong>${shop.shopName}</strong>`);
  });

  it('keeps the shop name visible in mobile learner and admin headers', () => {
    for (const styles of [nextStyles, adminStyles]) {
      expect(styles).not.toMatch(/[^{}]*\.shop-brand-name\s*\{[^}]*display:\s*none/);
    }
    expect(nextStyles).toContain('.learner-header .shop-brand-name strong');
  });

  it('keeps hover and focus feedback with a reduced-motion fallback', () => {
    expect(nextStyles).toContain("html[data-lms-next='true'] .shop-brand");
    expect(nextStyles).toContain(':is(:hover, :focus-visible, :active)');
    expect(nextStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.shop-brand/);
  });
});

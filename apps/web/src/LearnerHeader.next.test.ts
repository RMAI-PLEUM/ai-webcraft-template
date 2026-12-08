import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LearnerHeader } from './LearnerHeader';

describe('learner header account navigation', () => {
  it('opens the account menu from the header instead of navigating directly', () => {
    const html = renderToStaticMarkup(createElement(LearnerHeader));

    expect(html).toContain('class="account-link next-account-menu-trigger"');
    expect(html).toContain('aria-label="บัญชีของฉัน"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('href="/account/profile"');
  });

  it('shows the shop brand, the community module when enabled, and no article tabs', () => {
    const html = renderToStaticMarkup(createElement(LearnerHeader));

    expect(html).toContain('class="shop-brand site-brand course-brand"');
    expect(html).toContain('href="/courses"');
    expect(html).toContain('href="/community"');
    expect(html).not.toContain('/articles');
  });
});

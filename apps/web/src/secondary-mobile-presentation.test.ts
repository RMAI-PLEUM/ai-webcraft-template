import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shop } from '@lms/shop';

import { PasswordRecovery } from './PasswordRecovery';
import { AccountSecurity } from './AccountSecurity';
import { AccountEntry } from './AccountEntry';
import { ProvisioningStudio } from './ProvisioningStudio';

const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
afterEach(() => vi.unstubAllGlobals());

describe('secondary mobile presentation without account-flow changes', () => {
  it('keeps account action text readable and wrapping without resizing unrelated buttons', () => {
    const secondary = source('./account-secondary.css');
    const next = source('./lms-next.css');
    for (const [css, selector] of [
      [secondary, '.account-secondary-page :is(.primary-button, .secondary-button)'],
      [next, '.next-auth-card .primary-button'],
      [next, '.next-google-button'],
    ] as const) {
      const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
      expect(block).toContain('font-size: 18px');
      expect(block).toContain('line-height: 1.5');
      expect(block).toContain('white-space: normal');
      expect(block).toContain('padding: 12px 18px');
    }
  });

  it('keeps recovery branded, labelled and disabled until a challenge token exists', () => {
    for (const mode of ['request', 'activation'] as const) {
      const html = renderToStaticMarkup(createElement(PasswordRecovery, { mode }));
      expect(html).toContain('account-secondary-page');
      expect(html).toContain('shop-brand');
      expect(html).toContain(shop.shopName);
      expect(html).toContain('recovery-email');
      expect(html).toContain('type="submit" disabled=""');
      expect(html).toContain('href="/login"');
    }
  });

  it('preserves the missing reset-token failure path', () => {
    vi.stubGlobal('window', { location: { href: 'https://example.test/reset-password' } });
    const html = renderToStaticMarkup(createElement(PasswordRecovery, { mode: 'reset' }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('href="/forgot-password"');
    expect(html).not.toContain('type="submit"');
  });

  it('uses the same brand on security and activation', () => {
    vi.stubGlobal('window', { location: { href: 'https://example.test/activate', search: '' } });
    for (const element of [
      createElement(AccountSecurity),
      createElement(AccountEntry, { mode: 'activate' }),
    ]) {
      const html = renderToStaticMarkup(element);
      expect(html).toContain('shop-brand');
      expect(html).toContain(shop.shopName);
    }
  });

  it('does not duplicate the application brand inside Dashboard', () => {
    const props = { onBack: () => undefined };
    const embedded = renderToStaticMarkup(
      createElement(ProvisioningStudio, { ...props, embedded: true }),
    );
    expect(embedded).toContain('สถานะรับสิทธิ์เรียน');
    expect(embedded).toContain('เลือกคำสั่งซื้อ');
    expect(embedded).not.toContain('brand-mark');
    expect(embedded).not.toContain('shop-brand');
    expect(renderToStaticMarkup(createElement(ProvisioningStudio, props))).toContain('shop-brand');
  });

  it('uses the documented compact widget without changing validation or lifecycle', () => {
    const tsx = source('./RecoveryChallenge.tsx');
    expect(tsx).toContain("size: 'compact'");
    expect(tsx).not.toContain('ResizeObserver');
    expect(tsx).toContain("fetch('/api/account/recovery-config'");
    expect(tsx).toContain("'expired-callback'");
    expect(tsx).toContain("'error-callback'");
    expect(tsx).toContain("'timeout-callback'");
    expect(tsx).toContain('if (widget) window.turnstile?.remove(widget)');
    expect(tsx).toContain('[attempt, retry, onToken]');
    expect(source('./account-secondary.css')).not.toContain('overflow: hidden');
  });

  it('uses theme tokens and preserves 44px touch targets', () => {
    const css = source('./account-secondary.css');
    expect(css).toContain('background: var(--next-surface)');
    expect(css).toContain("[data-theme='dark']");
    expect(css).toContain(':focus-visible');
    for (const file of ['./lms-next.css', './lms-next-admin.css']) {
      expect(source(file)).not.toMatch(/min-height: 42px/);
      expect(source(file)).toContain('min-height: 44px');
    }
    expect(source('./ProvisioningStudio.tsx')).toContain("value: 'FAILED_RETRYABLE'");
    expect(source('./ProvisioningStudio.tsx')).toContain('`/api/admin/provisioning${query}`');
  });
});

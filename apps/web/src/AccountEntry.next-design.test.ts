import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountEntry } from './AccountEntry';

afterEach(() => vi.unstubAllGlobals());

describe('login design', () => {
  it('shows the centered brand and larger login heading without the old intro', () => {
    vi.stubGlobal('window', {
      location: { href: 'https://lms-next.example.test/login', search: '' },
    });

    const html = renderToStaticMarkup(createElement(AccountEntry, { mode: 'login' }));
    expect(html).toContain('next-auth-card');
    expect(html).toContain('shop-brand login-brand-lockup');
    expect(html).toContain('theme-toggle');
    expect(html).toContain('เข้าสู่ระบบเรียน');
    expect(html).toContain('autoComplete="email"');
    expect(html).toContain('autoComplete="current-password"');
  });

  it('sends a signed-in browser straight to its destination from the login page', () => {
    const source = readFileSync(new URL('./AccountEntry.tsx', import.meta.url), 'utf8');
    expect(source).toMatch(
      /loadSelfAccount\(controller\.signal\)[\s\S]*?window\.location\.replace\(nextPath\)/,
    );
  });

  it('keeps Google as an alternative after the email/password form', () => {
    const source = readFileSync(new URL('./AccountEntry.tsx', import.meta.url), 'utf8');
    const loginForm = source.indexOf('onSubmit={(event) => void submit(event)}');
    const googleButton = source.lastIndexOf('{googleButton}');
    const support = source.indexOf('className="login-support"');

    expect(loginForm).toBeGreaterThan(0);
    expect(googleButton).toBeGreaterThan(loginForm);
    expect(support).toBeGreaterThan(googleButton);
    // Sign-up leads with Google because it is the quickest way to an account.
    expect(source.indexOf('{googleButton}')).toBeLessThan(
      source.indexOf('onSubmit={(event) => void submitFreeRegistration(event)}'),
    );
    expect(source).toContain("'/api/auth/sign-in/email'");
    expect(source).toContain("'/api/auth/sign-in/social'");
  });
});

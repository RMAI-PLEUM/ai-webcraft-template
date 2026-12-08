import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PasswordRecovery } from './PasswordRecovery';
import { LearnerInvitation } from './LearnerInvitation';
import {
  readRecoveryToken,
  RecoveryError,
  submitRecovery,
  requestActivationLink,
} from './password-recovery';
afterEach(() => vi.unstubAllGlobals());
const token = 'T'.repeat(24);
describe('recovery UI and transport', () => {
  it('requests a fresh activation using only email and verified challenge, without a password', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        message:
          "If this email has an account eligible for activation, we'll send new instructions.",
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(requestActivationLink('pending@example.test', '')).rejects.toBeInstanceOf(
      RecoveryError,
    );
    expect(fetcher).not.toHaveBeenCalled();
    await requestActivationLink(' pending@example.test ', 'challenge');
    const [path, request] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(path).toBe('/api/account/activation/resend');
    expect(request.credentials).toBe('same-origin');
    expect(JSON.parse(String(request.body))).toEqual({
      email: 'pending@example.test',
      turnstileToken: 'challenge',
    });
  });
  it('renders activation reissue without credential entry or account creation', () => {
    const html = renderToStaticMarkup(createElement(PasswordRecovery, { mode: 'activation' }));
    expect(html).toContain('ขอลิงก์เปิดใช้งานใหม่');
    expect(html).toContain('type="email"');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('สร้างบัญชี');
  });
  it('reads only valid tokens and rejects callback errors', () => {
    expect(readRecoveryToken(new URL(`https://learn.example/reset-password#token=${token}`))).toBe(
      token,
    );
    expect(
      readRecoveryToken(
        new URL(`https://learn.example/reset-password?error=INVALID_TOKEN#token=${token}`),
      ),
    ).toBe('');
    expect(readRecoveryToken(new URL('https://learn.example/reset-password?token=bad'))).toBe('');
  });
  it('does not request recovery without a verified challenge', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(submitRecovery({ email: 'owner@example.test' }, '')).rejects.toBeInstanceOf(
      RecoveryError,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('uses same-origin reset destination, cookie transport and fresh challenge header', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://learn.example' } });
    const fetcher = vi.fn(async () => Response.json({ status: true }));
    vi.stubGlobal('fetch', fetcher);
    await submitRecovery({ email: ' student@example.test ' }, 'challenge');
    const [path, request] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(path).toBe('/api/auth/request-password-reset');
    expect(request.credentials).toBe('same-origin');
    expect(request.cache).toBe('no-store');
    expect(new Headers(request.headers).get('x-turnstile-token')).toBe('challenge');
    expect(JSON.parse(String(request.body))).toEqual({
      email: 'student@example.test',
      redirectTo: 'https://learn.example/reset-password',
    });
  });
  it('requires affirmative response, never puts password in a URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({})),
    );
    await expect(
      submitRecovery({ token, newPassword: 'fixture-password' }, 'challenge'),
    ).rejects.toBeInstanceOf(RecoveryError);
  });
  it('renders minimum-only password guidance with no token echo or composition restriction', () => {
    vi.stubGlobal('window', {
      location: { href: `https://learn.example/reset-password#token=${token}` },
    });
    const html = renderToStaticMarkup(createElement(PasswordRecovery, { mode: 'reset' }));
    expect(html).toContain('อย่างน้อย 6 ตัวอักษร');
    expect(html).toContain('autoComplete="new-password"');
    expect(html).not.toContain('pattern=');
    expect(html).not.toContain(token);
    expect(html).toContain('disabled=""');
  });
  it('shows invalid-link recovery instead of allowing a reset with no token', () => {
    vi.stubGlobal('window', { location: { href: 'https://learn.example/reset-password' } });
    const html = renderToStaticMarkup(createElement(PasswordRecovery, { mode: 'reset' }));
    expect(html).toContain('/forgot-password');
    expect(html).not.toContain('type="password"');
  });
  it('invites a learner without role selection, password entry or automatic course access', () => {
    const html = renderToStaticMarkup(createElement(LearnerInvitation, { onCreated: () => {} }));
    expect(html).toContain('สร้างบัญชีผู้เรียน');
    expect(html).toContain('ไม่เพิ่มสิทธิ์คอร์สอัตโนมัติ');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('<select');
  });
});

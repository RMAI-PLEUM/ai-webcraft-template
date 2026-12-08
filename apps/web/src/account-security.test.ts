import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  loadSelfAccount,
  changeAccountPassword,
  signOutAccount,
  startTotpEnrollment,
  verifySecondFactor,
} from './account-security';
import { AccountSecurity } from './AccountSecurity';
import { SecondFactorForm } from './SecondFactorForm';
import { PasswordChangeForm } from './PasswordChangeForm';
import { AccountMenu } from './AccountMenu';

afterEach(() => vi.unstubAllGlobals());

describe('profile Settings password boundary', () => {
  const account = {
    id: 'student-fixture',
    email: 'student@example.test',
    role: 'student',
    twoFactorEnabled: false,
    passwordOnlyAuthentication: true,
  };
  it('verifies both self views and rotates other sessions without returning a token', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ account }))
      .mockResolvedValueOnce(
        Response.json({ user: { id: account.id }, token: 'synthetic-response-token' }),
      )
      .mockResolvedValueOnce(Response.json({ account }));
    vi.stubGlobal('fetch', fetcher);
    await expect(changeAccountPassword('fixture-old', 'fixture-new')).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      '/api/auth/change-password',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          currentPassword: 'fixture-old',
          newPassword: 'fixture-new',
          revokeOtherSessions: true,
        }),
      }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(3, '/api/account/me', expect.any(Object));
  });
  it('never confirms failed, malformed or wrong-user mutations', async () => {
    for (const response of [
      new Response(null, { status: 400 }),
      new Response('invalid-json'),
      Response.json({}),
      Response.json({ user: { id: 'other-user' } }),
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce(Response.json({ account })).mockResolvedValueOnce(response),
      );
      await expect(changeAccountPassword('fixture-old', 'fixture-new')).rejects.toThrow();
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ account }))
        .mockResolvedValueOnce(Response.json({ user: { id: account.id } }))
        .mockResolvedValueOnce(Response.json({ account: { ...account, id: 'other-user' } })),
    );
    await expect(changeAccountPassword('fixture-old', 'fixture-new')).rejects.toThrow(
      'PASSWORD_CHANGE_NOT_CONFIRMED',
    );
  });
  it('does not submit credentials without an authenticated self view', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(changeAccountPassword('fixture-old', 'fixture-new')).rejects.toThrow(
      'SIGN_IN_REQUIRED',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('renders an accessible disclosure and ordinary password fields, not MFA or URL settings', () => {
    const menu = renderToStaticMarkup(createElement(AccountMenu));
    expect(menu).toContain('aria-label="บัญชีของฉัน"');
    expect(menu).toContain('aria-expanded="false"');
    const form = renderToStaticMarkup(createElement(PasswordChangeForm));
    expect(form.match(/type="password"/g)).toHaveLength(3);
    expect(form).toContain('autoComplete="current-password"');
    expect(form).toContain('autoComplete="new-password"');
    expect(form).toContain('minLength="6"');
    expect(form).not.toMatch(/TOTP|Authenticator|one-time-code|fixture-old/);
  });
});

describe('self-service MFA client boundary', () => {
  it('accepts the safe password-only policy and rejects malformed policy values', async () => {
    const account = {
      email: 'test@example.test',
      id: 'test-user',
      role: 'super_admin',
      twoFactorEnabled: false,
      passwordOnlyAuthentication: true,
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ account })));
    await expect(loadSelfAccount()).resolves.toEqual(account);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ account: { ...account, passwordOnlyAuthentication: 'true' } }),
        ),
    );
    await expect(loadSelfAccount()).rejects.toThrow('ACCOUNT_RESPONSE_INVALID');
  });
  it('loads only the authenticated safe self-view, with no caching', async () => {
    const account = {
      email: 'test@example.test',
      id: 'test-user',
      role: 'admin',
      twoFactorEnabled: false,
    };
    const fetcher = vi.fn().mockResolvedValue(Response.json({ account }));
    vi.stubGlobal('fetch', fetcher);
    await expect(loadSelfAccount()).resolves.toEqual(account);
    expect(fetcher).toHaveBeenCalledWith(
      '/api/account/me',
      expect.objectContaining({
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
  });
  it('never treats unauthenticated or malformed self-state as enabled MFA', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    await expect(loadSelfAccount()).rejects.toThrow('SIGN_IN_REQUIRED');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ account: { twoFactorEnabled: 'true' } })),
    );
    await expect(loadSelfAccount()).rejects.toThrow('ACCOUNT_RESPONSE_INVALID');
  });
  it('signs out through the normal API and confirms the safe self-view is unauthenticated', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(signOutAccount()).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      '/api/auth/sign-out',
      expect.objectContaining({
        method: 'POST',
        body: '{}',
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(2, '/api/account/me', expect.any(Object));
  });
  it('never assumes sign-out when the response is failed, malformed or unauthentication is uncertain', async () => {
    for (const response of [
      new Response(null, { status: 403 }),
      Response.json({ success: false }),
      Response.json({}),
      new Response('invalid-json'),
    ]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
      await expect(signOutAccount()).rejects.toThrow();
    }
    for (const selfResponse of [
      new Response(null, { status: 500 }),
      Response.json({
        account: {
          id: 'fixture',
          email: 'fixture@example.test',
          role: 'super_admin',
          twoFactorEnabled: true,
        },
      }),
    ]) {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(Response.json({ success: true }))
          .mockResolvedValueOnce(selfResponse),
      );
      await expect(signOutAccount()).rejects.toThrow('SIGN_OUT_NOT_CONFIRMED');
    }
  });
  it('uses the password-protected official TOTP enrollment endpoint and keeps enrollment in memory', async () => {
    const totpURI = 'otpauth://totp/Fixture?secret=JBSWY3DPEHPK3PXP&issuer=Fixture';
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ method: 'totp', totpURI, backupCodes: ['test-recovery'] }),
      );
    vi.stubGlobal('fetch', fetcher);
    await expect(startTotpEnrollment('fixture-password')).resolves.toEqual({
      totpURI,
      backupCodes: ['test-recovery'],
      manualKey: 'JBSWY3DPEHPK3PXP',
    });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/two-factor/enable',
      expect.objectContaining({
        body: JSON.stringify({ password: 'fixture-password', method: 'totp' }),
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
  });
  it('rejects malformed enrollment without leaking the response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          totpURI: 'https://secret.example/private-key',
          backupCodes: ['private-code'],
        }),
      ),
    );
    await expect(startTotpEnrollment('fixture-password')).rejects.toThrow(
      /^ENROLLMENT_RESPONSE_INVALID$/,
    );
  });
  it('verifies TOTP without trusting a device or returning a session token', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ token: 'test-session-token', user: { id: 'test-user' } }));
    vi.stubGlobal('fetch', fetcher);
    await expect(verifySecondFactor('012345')).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/two-factor/verify-totp',
      expect.objectContaining({
        body: JSON.stringify({ code: '012345', trustDevice: false }),
      }),
    );
  });
  it('supports backup-code login through the same cookie-owned API', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ token: 'test-session-token', user: { id: 'test-user' } }));
    vi.stubGlobal('fetch', fetcher);
    await verifySecondFactor(' fixture-backup ', 'backup');
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/two-factor/verify-backup-code',
      expect.objectContaining({
        body: JSON.stringify({ code: 'fixture-backup', trustDevice: false, disableSession: false }),
      }),
    );
  });
  it('fails closed for error, malformed and negative verification responses', async () => {
    for (const response of [
      new Response(null, { status: 401 }),
      Response.json({ status: false }),
      Response.json({}),
      new Response('not-json'),
    ]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
      await expect(verifySecondFactor('012345')).rejects.toThrow();
    }
  });
});

describe('accessible MFA forms', () => {
  it('keeps codes as text to preserve leading zeroes, supports paste/autofill and labels', () => {
    const html = renderToStaticMarkup(createElement(SecondFactorForm, { onVerified: () => {} }));
    expect(html).toContain('type="text"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain('for="second-factor-code"');
    expect(html).toContain('ใช้รหัสกู้คืนแทน');
  });
  it('requires recovery-code acknowledgement before enrollment verification', () => {
    const html = renderToStaticMarkup(
      createElement(SecondFactorForm, { enrollment: true, onVerified: () => {} }),
    );
    expect(html).toContain('for="recovery-saved"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('type="submit" disabled');
    expect(html).not.toContain('ใช้รหัสกู้คืนแทน');
  });
  it('does not render secrets or assume account access before the server self-check', () => {
    const html = renderToStaticMarkup(createElement(AccountSecurity));
    expect(html).toContain('role="status"');
    expect(html).not.toContain('otpauth:');
    expect(html).not.toContain('security-qr');
  });
});

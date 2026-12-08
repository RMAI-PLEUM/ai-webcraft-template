import { afterEach, describe, expect, it, vi } from 'vitest';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { communicationTestDatabase } from '../communication/test-database';
import { createAuth } from './better-auth';
import { protectOAuthWrite, revokeGoogleForErasure } from './oauth-storage';
import type { RuntimeConfig } from '@lms/config';

const secret = 'fixture-only-oauth-storage-key-at-least-32-characters';
const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.sqlite.close()));

describe('OAuth storage and erasure transport', () => {
  it('encrypts real adapter INSERT/UPDATE tokens while dropping ID tokens and preserving password accounts', async () => {
    const f = communicationTestDatabase();
    fixtures.push(f);
    const config: RuntimeConfig = {
      appName: 'Fixture',
      betterAuthSecret: secret,
      environment: 'staging',
      logLevel: 'error',
      publicAppUrl: new URL('https://staging.example.com'),
      resourceNamespace: 'course-shop-staging',
      turnstileMode: 'test',
      turnstileSecretKey: 'fixture',
      passwordOnlyAuthentication: true,
      googleOAuth: { clientId: 'fixture', clientSecret: 'fixture' },
    };
    const auth = createAuth(f.database, config);
    const context = await auth.$context;
    const { user } = await auth.api.createUser({
      body: { name: 'Fixture', email: 'fixture@example.test', role: 'student' },
    });
    const a = await context.internalAdapter.createAccount({
      userId: user.id,
      providerId: 'google',
      accountId: 'fixture-sub',
      accessToken: 'fake-access',
      refreshToken: 'fake-refresh',
      idToken: 'fake-id-jwt',
    });
    expect(a).toBeTruthy();
    let row = f.sqlite
      .prepare('SELECT accessToken,refreshToken,idToken FROM account WHERE id=?')
      .get(a.id)!;
    expect(JSON.stringify(row)).not.toContain('fake-');
    expect(row.idToken).toBeNull();
    expect(await symmetricDecrypt({ key: secret, data: String(row.accessToken) })).toBe(
      'fake-access',
    );
    expect(await symmetricDecrypt({ key: secret, data: String(row.refreshToken) })).toBe(
      'fake-refresh',
    );
    const preEncrypted = await symmetricEncrypt({ key: secret, data: 'rotated-access' });
    await context.internalAdapter.updateAccount(a.id, {
      accessToken: preEncrypted,
      idToken: 'rotated-id',
    });
    row = f.sqlite
      .prepare('SELECT accessToken,refreshToken,idToken FROM account WHERE id=?')
      .get(a.id)!;
    expect(await symmetricDecrypt({ key: secret, data: String(row.accessToken) })).toBe(
      'rotated-access',
    );
    expect(row.idToken).toBeNull();
    expect(await symmetricDecrypt({ key: secret, data: String(row.refreshToken) })).toBe(
      'fake-refresh',
    );
    const passwordAccount = await context.internalAdapter.createAccount({
      userId: user.id,
      providerId: 'credential',
      accountId: user.id,
      password: 'fixture-password-hash',
    });
    await context.internalAdapter.updateAccount(passwordAccount.id, {
      password: 'fixture-new-hash',
    });
    expect(
      f.sqlite.prepare('SELECT password FROM account WHERE id=?').get(passwordAccount.id)?.password,
    ).toBe('fixture-new-hash');
  });
  it('rejects malformed envelopes and does not double-encrypt valid tokens', async () => {
    const first = await protectOAuthWrite(
      { accessToken: 'fake-token', idToken: 'fake-id' },
      secret,
    );
    const second = await protectOAuthWrite(first, secret);
    expect(await symmetricDecrypt({ key: secret, data: second.accessToken! })).toBe('fake-token');
    await expect(protectOAuthWrite({ accessToken: '$ba$broken' }, secret)).rejects.toThrow(
      'OAUTH_TOKEN_STORAGE_INVALID',
    );
    expect(await protectOAuthWrite({ accessToken: null }, secret)).toEqual({ accessToken: null });
  });
  it('uses a POST body, fixed provider, no redirects and an explicit mocked transport', async () => {
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://oauth2.googleapis.com/revoke');
      expect(url).not.toContain('fixture-token');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('error');
      expect(init.body).toBe('token=fixture-token');
      expect(init.signal).toBeTruthy();
      return new Response(null, { status: 200 });
    });
    expect(await revokeGoogleForErasure('fixture-token', transport)).toBe('REVOKED');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it.each([429, 500, 503])('keeps erasure pending on provider %s', async (status) => {
    expect(await revokeGoogleForErasure('fake', async () => new Response(null, { status }))).toBe(
      'RETRY',
    );
  });
  it('does not treat a bad request, malformed token or provider error as completed revocation', async () => {
    expect(
      await revokeGoogleForErasure('fake', async () => new Response(null, { status: 400 })),
    ).toBe('REVIEW');
    expect(
      await revokeGoogleForErasure('fake', async () => {
        throw Error('private fake token');
      }),
    ).toBe('RETRY');
    const transport = vi.fn();
    expect(await revokeGoogleForErasure('', transport)).toBe('REVIEW');
    expect(transport).not.toHaveBeenCalled();
  });
});

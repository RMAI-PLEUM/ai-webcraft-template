import { describe, expect, it } from 'vitest';

import type { RuntimeConfig } from '@lms/config';
import type { BetterAuthOptions } from 'better-auth/types';

import { activationBody, createAuthOptions, freeRegistrationAllowed } from './better-auth';

const database = {} as D1Database;

function config(environment: 'local' | 'production'): RuntimeConfig {
  return {
    appName: 'Course Shop',
    betterAuthSecret: 'test-secret-that-is-longer-than-thirty-two-characters',
    ...(environment === 'local' ? { developmentProvisionKey: 'test-provision-key-long' } : {}),
    environment,
    logLevel: 'error',
    publicAppUrl: new URL(
      environment === 'local' ? 'http://localhost:5173' : 'https://learn.example.com',
    ),
    resourceNamespace: `course-shop-${environment}`,
    turnstileMode: environment === 'local' ? 'test' : 'cloudflare',
    turnstileSecretKey: 'test-turnstile-key',
  };
}

describe('Better Auth policy configuration', () => {
  it('allows free registration only when it and outbound mail are enabled', () => {
    const enabled = {
      ...config('production'),
      freeRegistrationEnabled: true,
      mailSendEnabled: true,
    };
    expect(freeRegistrationAllowed(enabled)).toBe(true);
    expect(freeRegistrationAllowed({ ...enabled, mailSendEnabled: false })).toBe(false);
    expect(freeRegistrationAllowed({ ...enabled, freeRegistrationEnabled: false })).toBe(false);
  });
  it('pins the locked password and session policy', () => {
    const options = createAuthOptions(database, config('local'));
    expect(options.emailAndPassword).toMatchObject({
      disableSignUp: true,
      enabled: true,
      maxPasswordLength: 128,
      minPasswordLength: 6,
      revokeSessionsOnPasswordReset: true,
    });
    expect(options.session).toMatchObject({
      cookieCache: { enabled: false },
      expiresIn: 604_800,
      updateAge: 86_400,
    });
  });

  it('validates initial passwords with the same length-only policy', () => {
    const token = 'a'.repeat(32);
    for (const password of ['123456', 'abcdef', 'ab12!?', '  ab  ', 'a'.repeat(128)]) {
      const result = activationBody.safeParse({ password, token });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.password).toBe(password);
    }
    expect(activationBody.safeParse({ password: '12345', token }).success).toBe(false);
    expect(activationBody.safeParse({ password: 'a'.repeat(129), token }).success).toBe(false);
  });

  it('accepts a safe optional activation avatar and rejects remote or executable images', () => {
    const base = {
      password: '123456',
      token: 'a'.repeat(32),
      profile: {
        bio: '',
        displayName: 'Learner Name',
        firstName: 'Learner',
        lastName: 'Name',
      },
    };
    const avatar = `data:image/png;base64,${btoa('\x89PNG\r\n\x1a\nfixture')}`;
    expect(
      activationBody.safeParse({ ...base, profile: { ...base.profile, avatar } }).success,
    ).toBe(true);
    for (const unsafe of ['https://example.test/profile.png', 'data:image/svg+xml;base64,PHN2Zy8+'])
      expect(
        activationBody.safeParse({ ...base, profile: { ...base.profile, avatar: unsafe } }).success,
      ).toBe(false);
  });

  it('uses one exact origin and never enables origin or CSRF bypasses', () => {
    const options = createAuthOptions(database, config('production'));
    const advanced: BetterAuthOptions['advanced'] = options.advanced;
    expect(options.trustedOrigins).toEqual(['https://learn.example.com']);
    expect(advanced?.disableCSRFCheck).toBe(false);
    expect(advanced?.disableOriginCheck).toBe(false);
  });

  it('uses secure host-only cookies in production and no cookie cache', () => {
    const options = createAuthOptions(database, config('production'));
    const advanced: BetterAuthOptions['advanced'] = options.advanced;
    expect(advanced?.useSecureCookies).toBe(true);
    expect(advanced?.crossSubDomainCookies?.enabled).not.toBe(true);
    expect(options.session?.cookieCache?.enabled).toBe(false);
  });

  it('loads admin, TOTP and shop account plugins', () => {
    const ids = createAuthOptions(database, config('local')).plugins?.map((plugin) => plugin.id);
    expect(ids).toEqual(expect.arrayContaining(['admin', 'two-factor', 'shop-account']));
  });
  it('omits the two-factor plugin for the explicitly enabled password-only policy', () => {
    const ids = createAuthOptions(database, {
      ...config('local'),
      passwordOnlyAuthentication: true,
    }).plugins.map((plugin) => plugin.id);
    expect(ids).toEqual(['admin', 'shop-account']);
  });

  it('uses database-backed rate limiting', () => {
    const options = createAuthOptions(database, config('production'));
    expect(options.rateLimit).toMatchObject({ enabled: true, storage: 'database' });
  });
});

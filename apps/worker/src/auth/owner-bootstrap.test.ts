import { describe, expect, it } from 'vitest';

import type { Bindings } from '../types';
import { communicationTestDatabase } from '../communication/test-database';
import { bootstrapOwner, ownerBootstrapScope } from './owner-bootstrap';

const values = {
  APP_ENV: 'production',
  APP_NAME: 'Production Fixture',
  RESOURCE_NAMESPACE: 'course-shop-production',
  PUBLIC_APP_URL: 'https://shop.example.com',
  AUTH_PASSWORD_ONLY_ENABLED: 'true',
  BETTER_AUTH_SECRET: 'test-only-encryption-secret-000000000000000',
  TURNSTILE_MODE: 'cloudflare',
  TURNSTILE_SECRET_KEY: 'fixture-only-key',
  LOG_LEVEL: 'error',
  OWNER_BOOTSTRAP_EMAIL: 'owner@example.test',
  OWNER_BOOTSTRAP_APPROVAL_ID: 'owner-approved-production-fixture',
};
const envFor = (database: D1Database) =>
  ({
    ...values,
    DB: database,
    OWNER_BOOTSTRAP_EXPIRES_AT: new Date(Date.now() + 1_800_000).toISOString(),
  }) as Bindings;

describe('one-use isolated production Owner bootstrap', () => {
  it('requires exact production scope, valid one-email approval and at most one hour', () => {
    const now = Date.now();
    const env = {
      ...values,
      OWNER_BOOTSTRAP_EXPIRES_AT: new Date(now + 1_800_000).toISOString(),
    };
    expect(ownerBootstrapScope(env, now)?.email).toBe(values.OWNER_BOOTSTRAP_EMAIL);
    for (const override of [
      { APP_ENV: 'local' },
      { OWNER_BOOTSTRAP_EMAIL: 'one@example.test,two@example.test' },
      { OWNER_BOOTSTRAP_APPROVAL_ID: '' },
      { OWNER_BOOTSTRAP_EXPIRES_AT: new Date(now - 1).toISOString() },
      { OWNER_BOOTSTRAP_EXPIRES_AT: new Date(now + 3_600_001).toISOString() },
    ])
      expect(ownerBootstrapScope({ ...env, ...override }, now)).toBeNull();
  });
  it('creates exactly one passwordless pending Owner and production activation, no credentials/sessions/grants', async () => {
    const f = communicationTestDatabase();
    const env = envFor(f.database);
    await bootstrapOwner(env);
    await bootstrapOwner(env);
    expect(f.sqlite.prepare('SELECT role FROM "user"').get()?.role).toBe('super_admin');
    expect(f.sqlite.prepare('SELECT status FROM app_account').get()?.status).toBe(
      'PENDING_ACTIVATION',
    );
    for (const table of ['user', 'activation_token', 'communication_job', 'security_audit_event'])
      expect(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n).toBe(1);
    for (const table of ['account', 'session', 'entitlement'])
      expect(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n).toBe(0);
    expect(
      f.sqlite.prepare('SELECT recipient_email FROM communication_job').get()?.recipient_email,
    ).toBe(values.OWNER_BOOTSTRAP_EMAIL);
    f.sqlite.close();
  });
  it('refuses existing students/other Owners instead of promoting or resetting them', async () => {
    for (const role of ['student', 'admin', 'super_admin']) {
      const f = communicationTestDatabase();
      const iso = new Date().toISOString();
      f.sqlite
        .prepare('INSERT INTO "user" (id,name,email,role,createdAt,updatedAt) VALUES (?,?,?,?,?,?)')
        .run('existing', 'Existing', 'someone-else@example.test', role, iso, iso);
      await expect(bootstrapOwner(envFor(f.database))).rejects.toThrow(
        'OWNER_BOOTSTRAP_NONEMPTY_IDENTITY_REQUIRES_REVIEW',
      );
      expect(f.sqlite.prepare('SELECT role FROM "user"').get()?.role).toBe(role);
      expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM activation_token').get()?.n).toBe(0);
      f.sqlite.close();
    }
  });
  it('expiry or missing capability never writes a production identity', async () => {
    const f = communicationTestDatabase();
    await bootstrapOwner({
      ...envFor(f.database),
      OWNER_BOOTSTRAP_EXPIRES_AT: '2000-01-01T00:00:00.000Z',
    });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM "user"').get()?.n).toBe(0);
    f.sqlite.close();
  });
});

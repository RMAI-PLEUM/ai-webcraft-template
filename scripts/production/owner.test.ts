import { describe, expect, it } from 'vitest';

import { bootstrapOwner } from '../../apps/worker/src/auth/owner-bootstrap';
import { communicationTestDatabase } from '../../apps/worker/src/communication/test-database';
import type { Bindings } from '../../apps/worker/src/types';
import { CHANGE_OWNER_EMAIL, CLOSE_OWNER_LINKS } from '../staging/lib.mjs';

const WRONG = 'tpyo@example.test';
const RIGHT = 'owner@example.test';

/** The shop's real tables and its real owner sign-up, with fixture values. */
function shop() {
  const { database, sqlite } = communicationTestDatabase();
  const invite = (email: string, id: string) =>
    bootstrapOwner({
      APP_ENV: 'production',
      APP_NAME: 'Production Fixture',
      RESOURCE_NAMESPACE: 'course-shop-production',
      PUBLIC_APP_URL: 'https://shop.example.com',
      AUTH_PASSWORD_ONLY_ENABLED: 'true',
      BETTER_AUTH_SECRET: 'test-only-encryption-secret-000000000000000',
      TURNSTILE_MODE: 'cloudflare',
      TURNSTILE_SECRET_KEY: 'fixture-only-key',
      LOG_LEVEL: 'error',
      OWNER_BOOTSTRAP_EMAIL: email,
      OWNER_BOOTSTRAP_APPROVAL_ID: `setup-fixture-${id}`,
      OWNER_BOOTSTRAP_EXPIRES_AT: new Date(Date.now() + 1_800_000).toISOString(),
      DB: database,
    } as Bindings);
  const correct = () => {
    sqlite.prepare(CLOSE_OWNER_LINKS).run(new Date().toISOString(), WRONG);
    sqlite.prepare(CHANGE_OWNER_EMAIL).run(RIGHT, WRONG);
  };
  const emails = () =>
    sqlite
      .prepare('SELECT email FROM "user" ORDER BY email')
      .all()
      .map((row) => row.email);
  const openLinks = () =>
    sqlite.prepare('SELECT COUNT(*) AS n FROM activation_token WHERE invalidated_at IS NULL').get()
      ?.n;
  return { correct, emails, invite, openLinks, sqlite };
}

describe('a mistyped owner email', () => {
  it('is corrected in the real tables, and the first link stops working', async () => {
    const { correct, emails, invite, openLinks, sqlite } = shop();
    await invite(WRONG, 'first');
    await expect(invite(RIGHT, 'second')).rejects.toThrow('REQUIRES_REVIEW');
    correct();
    expect(openLinks()).toBe(0);
    await invite(RIGHT, 'third');
    expect(emails()).toEqual([RIGHT]);
    expect(openLinks()).toBe(1);
    expect(
      sqlite
        .prepare('SELECT recipient_email FROM communication_job ORDER BY rowid DESC LIMIT 1')
        .get()?.recipient_email,
    ).toBe(RIGHT);
    sqlite.close();
  });

  it('is left alone once the owner has signed in or other accounts exist', async () => {
    for (const change of [
      `UPDATE app_account SET status = 'ACTIVE'`,
      `INSERT INTO "user" (id, name, email, createdAt, updatedAt)
       VALUES ('student', 'Student', 'student@example.test', '2026-12-12', '2026-12-12')`,
    ]) {
      const { correct, emails, invite, openLinks, sqlite } = shop();
      await invite(WRONG, 'first');
      sqlite.exec(change);
      correct();
      expect(emails()).toContain(WRONG);
      expect(openLinks()).toBe(1);
      sqlite.close();
    }
  });
});

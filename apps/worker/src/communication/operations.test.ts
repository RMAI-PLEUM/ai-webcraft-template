import { afterEach, describe, expect, it } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';
import { app } from '../app';
import { createAuth, createActivation, initializeProvisionedAccount } from '../auth/better-auth';
import type { Bindings } from '../types';
import { communicationTestDatabase } from './test-database';
import {
  listCommunications,
  queueCommunicationRetry,
  MAX_MAIL_ATTEMPTS,
  detectCommunicationIssues,
} from './operations';

const now = Date.parse('2026-09-29T10:00:00Z');
const iso = new Date(now).toISOString();
const databases: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((f) => f.sqlite.close()));
function fixture() {
  const f = communicationTestDatabase();
  databases.push(f);
  f.sqlite
    .prepare('INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)')
    .run('student-test', 'Fixture', 'fixture@example.test', iso, iso);
  f.sqlite
    .prepare(
      `INSERT INTO communication_job
    (id,kind,recipient_user_id,recipient_email,payload_ciphertext,status,available_at,created_at,
    attempt_count,last_error_code,first_provider_attempt_at,provider_request_hash)
    VALUES ('mail-test','COURSE_UNLOCKED','student-test','fixture@example.test','secret-payload',
    'FAILED',?, ?,1,'MAIL_PROVIDER_RETRYABLE',?,'unchanged-request-hash')`,
    )
    .run(new Date(now + 60_000).toISOString(), iso, iso);
  const input = {
    jobId: 'mail-test',
    userId: 'student-test',
    actorUserId: 'student-test',
    reason: 'Reviewed transient provider failure',
    requestId: 'request-fixture',
  };
  return {
    ...f,
    input,
    row: () => f.sqlite.prepare("SELECT * FROM communication_job WHERE id='mail-test'").get()!,
  };
}
describe('communication metadata and bounded audited retry', () => {
  it('opens one safe attention case after repeated failure, deduplicated across scheduled runs', async () => {
    const f = fixture();
    expect((await detectCommunicationIssues(f.database, new Date(now))).openedCases).toBe(0);
    f.sqlite.exec('UPDATE communication_job SET attempt_count=3');
    expect((await detectCommunicationIssues(f.database, new Date(now))).openedCases).toBe(1);
    expect((await detectCommunicationIssues(f.database, new Date(now))).openedCases).toBe(0);
    const cases = f.sqlite.prepare('SELECT * FROM provisioning_reconciliation_case').all();
    expect(cases).toHaveLength(1);
    expect(cases[0]?.case_type).toBe('COMMUNICATION_PROVIDER_ATTENTION');
    expect(String(cases[0]?.details_json)).not.toMatch(
      /secret-payload|fixture@example|ciphertext|token/,
    );
    expect(f.row().status).toBe('FAILED');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
  });
  it('flags terminal review immediately and provider configuration only after ten minutes', async () => {
    const f = fixture();
    f.sqlite.exec("UPDATE communication_job SET status='BLOCKED_PROVIDER_CONFIG'");
    expect((await detectCommunicationIssues(f.database, new Date(now + 599_999))).openedCases).toBe(
      0,
    );
    expect((await detectCommunicationIssues(f.database, new Date(now + 600_000))).openedCases).toBe(
      1,
    );
    f.sqlite.exec("UPDATE communication_job SET status='FAILED',delivery_review_required=1");
    expect((await detectCommunicationIssues(f.database, new Date(now))).newAttentionJobs).toBe(0);
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM provisioning_reconciliation_case').get()?.n,
    ).toBe(1);
  });
  it('returns safe metadata only and distinguishes provider acceptance from inbox receipt', async () => {
    const f = fixture();
    const items = await listCommunications(f.database, 'student-test', now);
    expect(items[0]?.canRetry).toBe(true);
    const text = JSON.stringify(items);
    expect(text).not.toMatch(
      /secret-payload|unchanged-request-hash|fixture@example|ciphertext|token|lease/,
    );
    expect(items[0]?.providerAcceptedAt).toBeNull();
  });
  it('queues once with atomic audit, unchanged provider key/count/body and no access writes', async () => {
    const f = fixture();
    const before = f.row();
    const results = await Promise.allSettled([
      queueCommunicationRetry(f.database, f.input, now),
      queueCommunicationRetry(f.database, f.input, now),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(f.row().status).toBe('PENDING');
    expect(f.row().lease_owner).toBeNull();
    for (const field of [
      'attempt_count',
      'provider_request_hash',
      'first_provider_attempt_at',
      'payload_ciphertext',
    ])
      expect(f.row()[field]).toBe(before[field]);
    expect(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM security_audit_event WHERE event_type='COMMUNICATION_RETRY_QUEUED'",
        )
        .get()?.n,
    ).toBe(1);
    for (const table of [
      'entitlement',
      'account',
      'purchase_provisioning',
      'purchase_financial_state',
    ])
      expect(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
  });
  it.each([
    'accepted',
    'leased',
    'terminal',
    'review',
    'exhausted',
    'old',
    'invalid-age',
    'future-age',
    'other-kind',
  ])('does not retry %s jobs', async (mode) => {
    const f = fixture();
    const updates: Record<string, string> = {
      accepted: "status='SENT'",
      leased: `lease_expires_at='${new Date(now + 60_000).toISOString()}'`,
      terminal: "last_error_code='MAIL_PROVIDER_422_REQUIRES_REVIEW'",
      review: 'delivery_review_required=1',
      exhausted: `attempt_count=${MAX_MAIL_ATTEMPTS}`,
      old: `first_provider_attempt_at='${new Date(now - 23 * 3600000).toISOString()}'`,
      'invalid-age': "first_provider_attempt_at='invalid'",
      'future-age': `first_provider_attempt_at='${new Date(now + 60_000).toISOString()}'`,
      'other-kind': "kind='EMAIL_CHANGE_VERIFY'",
    };
    f.sqlite.exec(`UPDATE communication_job SET ${updates[mode]}`);
    expect((await listCommunications(f.database, 'student-test', now))[0]?.canRetry).toBe(false);
    await expect(queueCommunicationRetry(f.database, f.input, now)).rejects.toMatchObject({
      code: 'MAIL_RETRY_NOT_SAFE',
    });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM security_audit_event').get()?.n).toBe(0);
  });
  it('does not retry another recipient and rolls back a queued retry if audit fails', async () => {
    const f = fixture();
    await expect(
      queueCommunicationRetry(f.database, { ...f.input, userId: 'other' }, now),
    ).rejects.toMatchObject({ code: 'MAIL_JOB_NOT_FOUND' });
    f.sqlite.exec(
      "CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON security_audit_event BEGIN SELECT RAISE(ABORT,'fixture'); END",
    );
    await expect(queueCommunicationRetry(f.database, f.input, now)).rejects.toThrow();
    expect(f.row().status).toBe('FAILED');
    expect(f.row().lease_owner).toBeNull();
  });
});

async function authenticatedFixture(role: 'admin' | 'student') {
  const f = communicationTestDatabase();
  databases.push(f);
  const env: Bindings = {
    APP_ENV: 'local',
    APP_NAME: 'Mail Fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: f.database,
    BETTER_AUTH_SECRET: 'local-only-fixture-secret-at-least-32-characters',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
    DEV_PROVISION_KEY: 'local-only-fixture-provision-key-000',
  };
  const config = parseRuntimeConfig(env);
  const auth = createAuth(f.database, config);
  const { user } = await auth.api.createUser({
    body: { email: 'actor@example.test', name: 'Fixture', role },
  });
  await initializeProvisionedAccount(f.database, { userId: user.id, displayName: 'Fixture' });
  const token = await createActivation(f.database, config, user);
  const activation = await app.request(
    'http://localhost:5173/api/auth/shop/activate',
    {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password: 'fixture-only-password' }),
    },
    env,
  );
  expect(activation.status).toBe(200);
  const cookie = activation.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { ...f, env, user, cookie };
}
describe('communication HTTP boundaries with normal fixture cookies', () => {
  it('authenticated admin queues one transient failure and cannot replay an already queued job', async () => {
    const f = await authenticatedFixture('admin');
    const at = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO communication_job
      (id,kind,recipient_user_id,recipient_email,status,attempt_count,available_at,created_at,
      first_provider_attempt_at,last_error_code) VALUES
      ('retry-route-test','COURSE_UNLOCKED',?,'actor@example.test','FAILED',1,?,?,?,'MAIL_PROVIDER_RETRYABLE')`,
      )
      .run(f.user.id, at, at, at);
    const url = `/api/admin/users/${f.user.id}/communications/retry-route-test/retry`;
    const init = {
      method: 'POST',
      headers: {
        Cookie: f.cookie,
        Origin: 'http://localhost:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        reason: 'Reviewed transient provider failure',
        typedConfirmation: 'RETRY MAIL',
      }),
    };
    const first = await app.request(url, init, f.env);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ queued: true, id: 'retry-route-test' });
    expect((await app.request(url, init, f.env)).status).toBe(409);
    expect(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM security_audit_event WHERE event_type='COMMUNICATION_RETRY_QUEUED'",
        )
        .get()?.n,
    ).toBe(1);
    f.sqlite.exec("UPDATE app_account SET status='DISABLED'");
    expect(
      (
        await app.request(
          `/api/admin/users/${f.user.id}/communications`,
          { headers: { Cookie: f.cookie } },
          f.env,
        )
      ).status,
    ).toBe(403);
  });
  it('requires an authenticated ACTIVE administrator for metadata and retry', async () => {
    const f = await authenticatedFixture('student');
    for (const cookie of ['', f.cookie]) {
      const response = await app.request(
        `/api/admin/users/${f.user.id}/communications`,
        { headers: { Cookie: cookie } },
        f.env,
      );
      expect(response.status).toBe(cookie ? 403 : 401);
    }
    const response = await app.request(
      `/api/admin/users/${f.user.id}/communications/mail-test/retry`,
      {
        method: 'POST',
        headers: {
          Cookie: f.cookie,
          Origin: 'http://localhost:5173',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reason: 'Reviewed fixture failure',
          typedConfirmation: 'RETRY MAIL',
        }),
      },
      f.env,
    );
    expect(response.status).toBe(403);
  });
  it('admin metadata has no payload; retry rejects cross-origin and missing confirmation', async () => {
    const f = await authenticatedFixture('admin');
    const response = await app.request(
      `/api/admin/users/${f.user.id}/communications`,
      { headers: { Cookie: f.cookie } },
      f.env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(JSON.stringify(await response.json())).not.toMatch(/ciphertext|token|recipient_email/);
    for (const [origin, body, status] of [
      [
        'https://attacker.example',
        { reason: 'Reviewed fixture failure', typedConfirmation: 'RETRY MAIL' },
        403,
      ],
      ['http://localhost:5173', { reason: 'Reviewed fixture failure' }, 400],
    ] as const) {
      expect(
        (
          await app.request(
            `/api/admin/users/${f.user.id}/communications/mail-test/retry`,
            {
              method: 'POST',
              headers: { Cookie: f.cookie, Origin: origin, 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
            f.env,
          )
        ).status,
      ).toBe(status);
    }
  });
});

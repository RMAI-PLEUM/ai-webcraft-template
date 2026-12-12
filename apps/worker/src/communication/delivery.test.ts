import { describe, expect, it, vi } from 'vitest';
import { activeTheme, shop } from '@lms/shop';

import { sealCommunicationPayload, sha256 } from '../auth/security';
import type { Bindings } from '../types';
import { deliverCommunications, mailConfiguration, passwordResetPayload } from './delivery';
import { communicationTestDatabase } from './test-database';
import {
  detectCommunicationIssues,
  listCommunications,
  queueCommunicationRetry,
} from './operations';

const at = Date.parse('2026-09-27T16:00:00.000Z');
const iso = new Date(at).toISOString();
// All provider calls are mocked. Staging excludes reserved domains (example.*, *.test), so the
// fixture recipient is the mail provider's documented test sink rather than a reserved address.
const recipient = 'delivered@resend.dev';
const token = 'A'.repeat(43);
const courseId = '11111111-1111-4111-8111-111111111111';
const baseEnv = {
  APP_ENV: 'staging',
  APP_NAME: 'Course Shop Staging',
  BETTER_AUTH_SECRET: 'test-only-encryption-secret-000000000000000',
  RESOURCE_NAMESPACE: 'course-shop-staging',
  LOG_LEVEL: 'error',
  PUBLIC_APP_URL: 'https://staging.learn.example.com',
  TURNSTILE_MODE: 'cloudflare',
  TURNSTILE_SECRET_KEY: 'test-only-key',
  MAIL_SEND_ENABLED: 'true',
  MAIL_TEST_RECIPIENT_EMAIL: recipient,
  MAIL_FROM: 'Course Shop <staging@example.test>',
  RESEND_API_KEY: 're_local_fixture',
};
const productionEnv = {
  ...baseEnv,
  APP_ENV: 'production',
  APP_NAME: 'Course Shop',
  RESOURCE_NAMESPACE: 'course-shop-production',
  PUBLIC_APP_URL: 'https://learn.example.com',
  MAIL_TEST_RECIPIENT_EMAIL: '',
  MAIL_FROM: 'Course Shop <mail@example.com>',
};
type SentMail = { to: string[]; subject: string; text: string; html: string };

async function fixture(kind = 'COURSE_UNLOCKED') {
  const f = communicationTestDatabase();
  f.sqlite
    .prepare('INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)')
    .run('user-test', 'Learner', recipient, iso, iso);
  const payload =
    kind === 'ACCOUNT_ACTIVATION'
      ? `${baseEnv.PUBLIC_APP_URL}/activate?token=${token}`
      : JSON.stringify({ courseIds: [courseId] });
  f.sqlite
    .prepare(
      `INSERT INTO communication_job (id,kind,recipient_user_id,recipient_email,payload_ciphertext,status,available_at,created_at)
    VALUES ('job-test',?,'user-test',?,?,'PENDING',?,?)`,
    )
    .run(
      kind,
      recipient,
      await sealCommunicationPayload(payload, baseEnv.BETTER_AUTH_SECRET),
      iso,
      iso,
    );
  if (kind === 'ACCOUNT_ACTIVATION')
    f.sqlite
      .prepare(
        `INSERT INTO activation_token (id,user_id,purpose,token_hash,expires_at,created_at)
    VALUES ('activation-test','user-test','ACCOUNT_ACTIVATION',?,?,?)`,
      )
      .run(await sha256(token), new Date(at + 86_400_000).toISOString(), iso);
  return {
    ...f,
    env: { ...baseEnv, DB: f.database } as Bindings,
    row: () => f.sqlite.prepare('SELECT * FROM communication_job WHERE id=?').get('job-test')!,
  };
}

/** Records every provider request so assertions run outside the delivery try/catch. */
function recordingFetcher(id = 'provider-message-test-123') {
  const mails: SentMail[] = [];
  const keys: (string | null)[] = [];
  const urls: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    urls.push(String(url));
    mails.push(JSON.parse(String(init?.body)) as SentMail);
    keys.push(new Headers(init?.headers).get('Idempotency-Key'));
    return Response.json({ id });
  });
  return { fetcher, mails, keys, urls };
}

function insertCompletedProvisioning(
  f: Awaited<ReturnType<typeof fixture>>,
  purchaseId: string,
  email: string,
  userId: string | null = null,
) {
  f.sqlite
    .prepare(
      `INSERT INTO purchase_provisioning
       (id,purchase_id,order_id,order_reference,correlation_id,purchaser_email,
        recipient_email,recipient_user_id,offer_code,status,expected_resource_count,
        granted_resource_count,attempt_count,account_created,activation_requested,
        completed_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,'course:fixture','COMPLETED',1,1,1,1,1,?,?,?)`,
    )
    .run(
      `provisioning-${purchaseId}`,
      purchaseId,
      `order-${purchaseId}`,
      `ORDER-${purchaseId.toUpperCase()}`,
      `correlation-${purchaseId}`,
      email,
      email,
      userId,
      iso,
      iso,
      iso,
    );
}

describe('mail configuration', () => {
  it('is disabled for local runs, a sender that is not exactly enabled or an invalid test recipient', () => {
    for (const override of [
      { APP_ENV: 'local' },
      { MAIL_SEND_ENABLED: 'false' },
      { MAIL_SEND_ENABLED: 'TRUE' },
      { MAIL_TEST_RECIPIENT_EMAIL: 'not-an-email' },
    ]) {
      expect(mailConfiguration({ ...baseEnv, ...override })).toBeNull();
      expect(mailConfiguration({ ...productionEnv, ...override })).toBeNull();
    }
  });

  it('selects real recipients without a test recipient and narrows to one when set', () => {
    expect(mailConfiguration(productionEnv)).toMatchObject({ recipient: null, ready: true });
    expect(
      mailConfiguration({ ...productionEnv, MAIL_TEST_RECIPIENT_EMAIL: ' QA@Example.TEST ' }),
    ).toMatchObject({ recipient: 'qa@example.test', ready: true });
    expect(mailConfiguration(baseEnv)).toMatchObject({ recipient, ready: true });
    expect(mailConfiguration({ ...baseEnv, MAIL_TEST_RECIPIENT_EMAIL: '' })).toMatchObject({
      recipient: null,
      ready: true,
    });
  });

  it('is not ready without a Resend key and a single-line sender address', () => {
    for (const override of [
      { RESEND_API_KEY: '' },
      { RESEND_API_KEY: 'sk_not_resend' },
      { MAIL_FROM: '' },
      { MAIL_FROM: 'Course Shop' },
      { MAIL_FROM: 'Course Shop\r\nBcc: <mail@example.com>' },
    ])
      expect(mailConfiguration({ ...productionEnv, ...override })?.ready).toBe(false);
  });

  it('does not read or claim jobs when mail is disabled', async () => {
    const f = await fixture();
    const before = f.row();
    const fetcher = vi.fn<typeof fetch>();
    for (const override of [{ MAIL_SEND_ENABLED: 'false' }, { APP_ENV: 'local' }])
      expect(
        await deliverCommunications({ ...f.env, ...override }, { now: () => at, fetcher }),
      ).toEqual({ accepted: 0, failed: 0, blocked: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.row()).toEqual(before);
    f.sqlite.close();
  });
});

describe('communication delivery policy', () => {
  it.each(['cron', 'immediate', 'no-test-recipient'])(
    'excludes reserved recipients on staging before claiming the %s queue',
    async (path) => {
      const f = await fixture();
      f.sqlite.exec(`UPDATE communication_job SET recipient_email='Fixture@EXAMPLE.COM',
      logical_key='purchase:synthetic:course-unlocked'`);
      insertCompletedProvisioning(f, 'synthetic', 'Fixture@EXAMPLE.COM');
      const before = f.row();
      const fetcher = vi.fn<typeof fetch>();
      const env = {
        ...f.env,
        MAIL_TEST_RECIPIENT_EMAIL: path === 'no-test-recipient' ? '' : 'Fixture@EXAMPLE.COM',
      };
      expect(
        await deliverCommunications(env, {
          now: () => at,
          fetcher,
          ...(path === 'immediate' ? { purchaseId: 'synthetic' } : {}),
        }),
      ).toEqual({ accepted: 0, failed: 0, blocked: 0 });
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.row()).toEqual(before);
      f.sqlite.close();
    },
  );

  it.each([undefined, 'synthetic'])(
    'blocks explicit financial fixtures on staging even at a deliverable test address (purchase %s)',
    async (purchaseId) => {
      const f = await fixture();
      f.sqlite.exec(
        "UPDATE communication_job SET logical_key='purchase:synthetic:course-unlocked'",
      );
      insertCompletedProvisioning(f, 'synthetic', recipient);
      f.sqlite
        .prepare(
          `INSERT INTO purchase_financial_state
      (purchase_id,order_id,state,aggregate_version,last_event_id,provider_reference,occurred_at,updated_at)
      VALUES ('synthetic','order-synthetic','PAID',1,'e','fixture-not-a-real-payment',?,?)`,
        )
        .run(iso, iso);
      const before = f.row();
      const fetcher = vi.fn<typeof fetch>();
      await deliverCommunications(f.env, {
        now: () => at,
        fetcher,
        ...(purchaseId ? { purchaseId } : {}),
      });
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.row()).toEqual(before);
      f.sqlite.close();
    },
  );

  it('preserves reviewed historical jobs and alerts without releasing them', async () => {
    const f = await fixture();
    f.sqlite.exec(
      "UPDATE communication_job SET status='FAILED',delivery_review_required=1,last_error_code='MAIL_PROVIDER_422_REQUIRES_REVIEW'",
    );
    await detectCommunicationIssues(f.database, new Date(at));
    const before = f.row();
    const cases = f.sqlite.prepare('SELECT * FROM provisioning_reconciliation_case').all();
    const fetcher = vi.fn<typeof fetch>();
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.row()).toEqual(before);
    expect(f.sqlite.prepare('SELECT * FROM provisioning_reconciliation_case').all()).toEqual(cases);
    f.sqlite.close();
  });

  it('stores a safe recipient diagnosis without provider response text', async () => {
    const f = await fixture();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          name: 'validation_error',
          message: `Invalid \`to\` field. private-person@example.com ${token}`,
        },
        { status: 422 },
      ),
    );
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(f.row().last_error_code).toBe('MAIL_PROVIDER_RECIPIENT_INVALID_REQUIRES_REVIEW');
    expect(f.row().delivery_review_required).toBe(1);
    expect(JSON.stringify(f.row())).not.toMatch(/private-person|Invalid `to`/);
    expect(JSON.stringify(f.row())).not.toContain(token);
    await deliverCommunications(f.env, { now: () => at + 600_000, fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    f.sqlite.close();
  });

  it('exhausted retry budget stops provider calls and preserves access', async () => {
    const f = await fixture();
    f.sqlite.exec('UPDATE communication_job SET attempt_count=12');
    const fetcher = vi.fn<typeof fetch>();
    const result = await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
    expect(f.row().last_error_code).toBe('MAIL_RETRY_BUDGET_EXHAUSTED');
    expect(f.row().delivery_review_required).toBe(1);
    expect(f.row().attempt_count).toBe(12);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
    f.sqlite.close();
  });

  it.each(['ACCOUNT_ACTIVATION', 'COURSE_UNLOCKED'])(
    'delivers production %s mail to the real recipient with shop branding and the namespace key',
    async (kind) => {
      const f = await fixture(kind);
      const payload =
        kind === 'ACCOUNT_ACTIVATION'
          ? `${productionEnv.PUBLIC_APP_URL}/activate?token=${token}`
          : JSON.stringify({ courseIds: [courseId] });
      f.sqlite
        .prepare('UPDATE communication_job SET payload_ciphertext=?')
        .run(await sealCommunicationPayload(payload, productionEnv.BETTER_AUTH_SECRET));
      const before = f.sqlite.prepare('SELECT * FROM entitlement').all();
      const { fetcher, mails, keys } = recordingFetcher('production-provider-message-123');
      const result = await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
        now: () => at,
        fetcher,
      });
      expect(result).toEqual({ accepted: 1, failed: 0, blocked: 0 });
      const [mail] = mails;
      expect(mail?.to).toEqual([recipient]);
      expect(mail?.subject).not.toMatch(/staging/i);
      expect(mail?.subject).toContain(shop.email.brandName);
      expect(mail?.text).not.toMatch(/staging|ไม่ใช่การซื้อเงินจริง/i);
      expect(mail?.text).toContain('https://learn.example.com/');
      expect(mail?.text).toContain(shop.email.footer);
      expect(mail?.html).toContain('<meta name="viewport"');
      expect(mail?.html).toContain(shop.email.brandName);
      expect(mail?.html).toContain(new URL(shop.logo.emailMark, productionEnv.PUBLIC_APP_URL).href);
      expect(mail?.html).toContain(`background:${activeTheme().tokens.light.accent}`);
      expect(mail?.html).toContain('หากปุ่มด้านบนกดไม่ได้');
      expect(mail?.html).not.toContain('LMS staging');
      expect(keys).toEqual(['course-shop-production/communication/job-test']);
      expect(f.row()).toMatchObject({
        status: 'SENT',
        provider_message_id: 'production-provider-message-123',
      });
      expect(f.sqlite.prepare('SELECT * FROM entitlement').all()).toEqual(before);
      f.sqlite.close();
    },
  );

  it('a test recipient narrows production delivery to that one address', async () => {
    const f = await fixture();
    f.sqlite
      .prepare(
        `INSERT INTO communication_job (id,kind,recipient_email,payload_ciphertext,status,available_at,created_at)
         VALUES ('other-job','COURSE_UNLOCKED','learner@example.test',?,'PENDING',?,?)`,
      )
      .run(
        await sealCommunicationPayload(
          JSON.stringify({ courseIds: [courseId] }),
          baseEnv.BETTER_AUTH_SECRET,
        ),
        iso,
        new Date(at - 1).toISOString(),
      );
    const { fetcher, mails } = recordingFetcher();
    const result = await deliverCommunications(
      { ...productionEnv, MAIL_TEST_RECIPIENT_EMAIL: recipient, DB: f.database } as Bindings,
      { now: () => at, fetcher },
    );
    expect(result.accepted).toBe(1);
    expect(mails.map((mail) => mail.to)).toEqual([[recipient]]);
    expect(f.row().status).toBe('SENT');
    expect(
      f.sqlite
        .prepare('SELECT status,attempt_count FROM communication_job WHERE id=?')
        .get('other-job'),
    ).toEqual({ status: 'PENDING', attempt_count: 0 });
    f.sqlite.close();
  });

  it('immediately delivers only the communication tied to the completed purchase', async () => {
    const f = await fixture('ACCOUNT_ACTIVATION');
    const purchaseId = 'purchase-immediate';
    f.sqlite
      .prepare(
        `UPDATE communication_job
         SET logical_key=?, payload_ciphertext=?
         WHERE id='job-test'`,
      )
      .run(
        `purchase:${purchaseId}:activation:communication`,
        await sealCommunicationPayload(
          `${productionEnv.PUBLIC_APP_URL}/activate?token=${token}`,
          productionEnv.BETTER_AUTH_SECRET,
        ),
      );
    insertCompletedProvisioning(f, purchaseId, recipient, 'user-test');
    f.sqlite
      .prepare(
        `INSERT INTO communication_job
         (id,kind,recipient_email,status,available_at,created_at)
         VALUES ('unrelated-job','COURSE_UNLOCKED',?,'PENDING',?,?)`,
      )
      .run(recipient, iso, new Date(at - 1).toISOString());

    const { fetcher, mails } = recordingFetcher('provider-message-immediate-123');
    const env = { ...productionEnv, DB: f.database } as Bindings;
    const missing = await deliverCommunications(env, {
      fetcher,
      now: () => at,
      purchaseId: 'purchase-other',
    });
    expect(missing).toEqual({ accepted: 0, failed: 0, blocked: 0 });
    expect(fetcher).not.toHaveBeenCalled();

    const result = await deliverCommunications(env, { fetcher, now: () => at, purchaseId });
    expect(result).toEqual({ accepted: 1, blocked: 0, failed: 0 });
    expect(mails.map((mail) => mail.to)).toEqual([[recipient]]);
    expect(f.row().status).toBe('SENT');
    expect(
      f.sqlite.prepare('SELECT status FROM communication_job WHERE id=?').get('unrelated-job')
        ?.status,
    ).toBe('PENDING');
    f.sqlite.close();
  });

  it.each([
    ['ACCOUNT_ACTIVATION', 'ตั้งรหัสผ่านและเข้าเรียน', courseId],
    ['COURSE_UNLOCKED', 'เข้าเรียนได้เลย', courseId],
    // The sample courses have short IDs.
    ['ACCOUNT_ACTIVATION', 'ตั้งรหัสผ่านและเข้าเรียน', 'c-voice'],
    ['COURSE_UNLOCKED', 'เข้าเรียนได้เลย', 'c-voice'],
  ] as const)(
    'renders the selected course in an accessible responsive %s email with button and fallback link (%#)',
    async (kind, action, selectedCourseId) => {
      const f = await fixture(kind);
      const courseTitle = 'คอร์สตัวอย่าง <Basics>';
      const payload =
        kind === 'ACCOUNT_ACTIVATION'
          ? JSON.stringify({
              version: 2,
              url: `${productionEnv.PUBLIC_APP_URL}/activate?token=${token}`,
              courses: [{ id: selectedCourseId, title: courseTitle }],
            })
          : JSON.stringify({
              version: 2,
              courseIds: [selectedCourseId],
              courses: [{ id: selectedCourseId, title: courseTitle }],
            });
      f.sqlite
        .prepare('UPDATE communication_job SET payload_ciphertext=?')
        .run(await sealCommunicationPayload(payload, productionEnv.BETTER_AUTH_SECRET));
      const { fetcher, mails } = recordingFetcher(`selected-course-${kind.toLowerCase()}-123`);
      await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
        now: () => at,
        fetcher,
      });
      expect(f.row().status).toBe('SENT');
      const [mail] = mails;
      expect(mail?.subject).toBe(
        `เข้าสู่ระบบ ${shop.email.brandName} เพื่อเรียนคลาส ${courseTitle}`,
      );
      expect(mail?.text).toContain(`เพื่อใช้เรียนคลาส ${courseTitle}`);
      expect(mail?.text).toContain(action);
      expect(mail?.text).toContain('คัดลอกลิงก์ด้านบนไปวางใน Browser');
      expect(mail?.html).toContain('<meta name="viewport"');
      expect(mail?.html).toContain('width="100%"');
      expect(mail?.html).toContain(action);
      expect(mail?.html).toContain('หากปุ่มด้านบนกดไม่ได้');
      expect(mail?.html).toContain('คอร์สตัวอย่าง &lt;Basics&gt;');
      expect(mail?.html).not.toContain(courseTitle);
      f.sqlite.close();
    },
  );

  it('rejects mismatched versioned course identifiers before contacting the provider', async () => {
    const f = await fixture();
    f.sqlite.prepare('UPDATE communication_job SET payload_ciphertext=?').run(
      await sealCommunicationPayload(
        JSON.stringify({
          version: 2,
          courseIds: [courseId],
          courses: [{ id: '22222222-2222-4222-8222-222222222222', title: 'Wrong course' }],
        }),
        productionEnv.BETTER_AUTH_SECRET,
      ),
    );
    const fetcher = vi.fn<typeof fetch>();
    const result = await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
      now: () => at,
      fetcher,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
    expect(f.row().attempt_count).toBe(0);
    expect(f.row().last_error_code).toBe('MAIL_PAYLOAD_REQUIRES_REVIEW');
    f.sqlite.close();
  });

  it('never sends an activation URL for another origin (a staging token on production)', async () => {
    const f = await fixture('ACCOUNT_ACTIVATION');
    const fetcher = vi.fn<typeof fetch>();
    const result = await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
      now: () => at,
      fetcher,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
    expect(f.row().delivery_review_required).toBe(1);
    expect(f.row().last_error_code).toBe('MAIL_PAYLOAD_REQUIRES_REVIEW');
    f.sqlite.close();
  });

  it('does not enable unrelated security-mail kinds without their own reviewed adapter', async () => {
    const f = await fixture('EMAIL_CHANGE_VERIFY');
    const fetcher = vi.fn<typeof fetch>();
    await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
      now: () => at,
      fetcher,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.row().status).toBe('PENDING');
    f.sqlite.close();
  });
});

async function recoveryFixture(expiry: string | number = new Date(at + 3_600_000).toISOString()) {
  const f = await fixture('PASSWORD_RESET');
  const resetToken = 'R'.repeat(24);
  f.sqlite
    .prepare(
      `INSERT INTO app_account (user_id,status,created_at,updated_at) VALUES ('user-test','ACTIVE',?,?)`,
    )
    .run(iso, iso);
  f.sqlite
    .prepare(
      `INSERT INTO verification (id,identifier,value,expiresAt,createdAt,updatedAt) VALUES ('reset-test',?,'user-test',?,?,?)`,
    )
    .run(`reset-password:${resetToken}`, expiry, iso, iso);
  const payload = JSON.stringify({
    token: resetToken,
    url: `${productionEnv.PUBLIC_APP_URL}/api/auth/reset-password/${resetToken}?callbackURL=${encodeURIComponent(`${productionEnv.PUBLIC_APP_URL}/reset-password`)}`,
  });
  f.sqlite
    .prepare('UPDATE communication_job SET payload_ciphertext=?')
    .run(await sealCommunicationPayload(payload, baseEnv.BETTER_AUTH_SECRET));
  return { ...f, resetToken, payload };
}

describe('password recovery mail delivery', () => {
  it('leases a reset job only once when immediate delivery races the scheduler', async () => {
    const f = await recoveryFixture();
    const env = { ...productionEnv, DB: f.database } as Bindings;
    const { fetcher } = recordingFetcher('concurrent-reset-message-123');
    const counts = await Promise.all([
      deliverCommunications(env, { now: () => at, fetcher, passwordResetJobId: 'job-test' }),
      deliverCommunications(env, { now: () => at, fetcher }),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(counts.reduce((sum, result) => sum + result.accepted, 0)).toBe(1);
    expect(f.row().attempt_count).toBe(1);
    f.sqlite.close();
  });

  it('keeps failed immediate recovery durable with the same provider key for scheduled retry', async () => {
    const f = await recoveryFixture();
    const env = { ...productionEnv, DB: f.database } as Bindings;
    const keys: string[] = [];
    expect(
      (
        await deliverCommunications(env, {
          now: () => at,
          passwordResetJobId: 'job-test',
          fetcher: async (_url, init) => {
            keys.push(new Headers(init?.headers).get('Idempotency-Key')!);
            return new Response('', { status: 503 });
          },
        })
      ).failed,
    ).toBe(1);
    expect(f.row().status).toBe('FAILED');
    expect(
      (
        await deliverCommunications(env, {
          now: () => at + 61_000,
          fetcher: async (_url, init) => {
            keys.push(new Headers(init?.headers).get('Idempotency-Key')!);
            return Response.json({ id: 'retried-reset-message-123' });
          },
        })
      ).accepted,
    ).toBe(1);
    expect(keys).toEqual([
      'course-shop-production/communication/job-test',
      'course-shop-production/communication/job-test',
    ]);
    expect(f.row().attempt_count).toBe(2);
    f.sqlite.close();
  });

  it.each(['iso', 'milliseconds'] as const)(
    'delivers only unexpired ACTIVE account recovery (%s) with a fragment link',
    async (format) => {
      const f = await recoveryFixture(
        format === 'iso' ? new Date(at + 3_600_000).toISOString() : at + 3_600_000,
      );
      const before = f.sqlite.prepare('SELECT * FROM entitlement').all();
      const { fetcher, mails } = recordingFetcher('reset-provider-message-123');
      const result = await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
        now: () => at,
        fetcher,
      });
      expect(result.accepted).toBe(1);
      expect(f.row().status).toBe('SENT');
      const link = `https://learn.example.com/reset-password#token=${f.resetToken}`;
      const [mail] = mails;
      expect(mail?.subject).toBe(`ตั้งรหัสผ่านใหม่ — ${shop.email.brandName}`);
      expect(mail?.text).toContain(link);
      expect(mail?.text).not.toContain('/api/auth/reset-password/');
      expect(mail?.html).toContain('ตั้งรหัสผ่านใหม่');
      expect(mail?.html).toContain('<meta name="viewport"');
      expect(mail?.html).toContain('ภายใน 1 ชั่วโมง');
      expect(mail?.html).toContain(link);
      expect(mail?.html).not.toContain('/api/auth/reset-password/');
      expect(f.sqlite.prepare('SELECT * FROM entitlement').all()).toEqual(before);
      f.sqlite.close();
    },
  );

  it.each(['expired', 'used', 'blocked', 'wrong-recipient'] as const)(
    'does not send %s recovery links',
    async (failure) => {
      const f = await recoveryFixture();
      if (failure === 'expired')
        f.sqlite.prepare('UPDATE verification SET expiresAt=?').run(new Date(at - 1).toISOString());
      if (failure === 'used') f.sqlite.exec('DELETE FROM verification');
      if (failure === 'blocked') f.sqlite.exec("UPDATE app_account SET status='SECURITY_BLOCKED'");
      if (failure === 'wrong-recipient')
        f.sqlite.exec("UPDATE communication_job SET recipient_email='other@example.test'");
      const fetcher = vi.fn<typeof fetch>();
      const result = await deliverCommunications({ ...productionEnv, DB: f.database } as Bindings, {
        now: () => at,
        fetcher,
      });
      expect(fetcher).not.toHaveBeenCalled();
      expect(result.failed).toBe(1);
      expect(f.row().last_error_code).toBe('MAIL_RECOVERY_STALE');
      expect(f.row().attempt_count).toBe(0);
      f.sqlite.close();
    },
  );

  it('rejects cross-origin, cross-path, token-mismatched or extra-parameter reset payloads', async () => {
    const f = await recoveryFixture();
    const valid = JSON.parse(f.payload) as { token: string; url: string };
    expect(passwordResetPayload(JSON.stringify(valid), productionEnv.PUBLIC_APP_URL)).toEqual({
      token: valid.token,
      link: `https://learn.example.com/reset-password#token=${valid.token}`,
    });
    for (const url of [
      valid.url.replace('learn.example.com', 'attacker.example'),
      valid.url.replace('/api/auth/reset-password/', '/activate/'),
      valid.url.replace('R'.repeat(24), 'X'.repeat(24)),
      `${valid.url}&extra=value`,
      valid.url.replace(encodeURIComponent('/reset-password'), encodeURIComponent('/login')),
    ]) {
      expect(() =>
        passwordResetPayload(JSON.stringify({ ...valid, url }), productionEnv.PUBLIC_APP_URL),
      ).toThrow();
    }
    f.sqlite.close();
  });
});

describe('staging communication delivery', () => {
  it('records missing provider configuration without attempting mail or changing access', async () => {
    const f = await fixture();
    const fetcher = vi.fn<typeof fetch>();
    const result = await deliverCommunications(
      { ...f.env, RESEND_API_KEY: '' },
      { now: () => at, fetcher },
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.blocked).toBe(1);
    expect(f.row().status).toBe('BLOCKED_PROVIDER_CONFIG');
    expect(f.row().attempt_count).toBe(0);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
    f.sqlite.close();
  });

  it.each(['ACCOUNT_ACTIVATION', 'COURSE_UNLOCKED'])(
    'accepts %s once with a stable key, staging wording and no secrets in the body',
    async (kind) => {
      const f = await fixture(kind);
      const { fetcher, mails, keys, urls } = recordingFetcher();
      const result = await deliverCommunications(f.env, { now: () => at, fetcher });
      expect(result.accepted).toBe(1);
      expect(urls).toEqual(['https://api.resend.com/emails']);
      expect(keys).toEqual(['course-shop-staging/communication/job-test']);
      const [mail] = mails;
      expect(mail?.to).toEqual([recipient]);
      expect(mail?.subject.startsWith('[Staging] ')).toBe(true);
      expect(mail?.text).toContain('อีเมลทดสอบระบบ LMS staging');
      expect(mail?.html).toContain('อีเมลทดสอบระบบ LMS staging');
      expect(JSON.stringify(mail)).not.toContain(baseEnv.RESEND_API_KEY);
      expect(f.row().status).toBe('SENT');
      expect(f.row().provider_message_id).toBe('provider-message-test-123');
      await deliverCommunications(f.env, { now: () => at, fetcher });
      expect(fetcher).toHaveBeenCalledTimes(1);
      f.sqlite.close();
    },
  );

  it('never processes recipients other than the test recipient', async () => {
    const f = await fixture();
    f.sqlite.exec("UPDATE communication_job SET recipient_email='someone-else@resend.dev'");
    const fetcher = vi.fn<typeof fetch>();
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.row().status).toBe('PENDING');
    expect(f.row().attempt_count).toBe(0);
    f.sqlite.close();
  });

  it('without a test recipient delivers to real (non-reserved) recipients with staging wording', async () => {
    const f = await fixture('ACCOUNT_ACTIVATION');
    const realRecipient = 'delivered+learner@resend.dev';
    f.sqlite.prepare('UPDATE "user" SET email=? WHERE id=?').run(realRecipient, 'user-test');
    f.sqlite
      .prepare("UPDATE communication_job SET recipient_email=? WHERE id='job-test'")
      .run(realRecipient);
    const { fetcher, mails } = recordingFetcher('provider-message-learner-123');
    const result = await deliverCommunications(
      { ...f.env, MAIL_TEST_RECIPIENT_EMAIL: '' },
      { now: () => at, fetcher },
    );
    expect(result.accepted).toBe(1);
    expect(mails.map((mail) => mail.to)).toEqual([[realRecipient]]);
    expect(mails[0]?.subject.startsWith('[Staging] ')).toBe(true);
    expect(f.row().status).toBe('SENT');
    f.sqlite.close();
  });

  it('retries ambiguous provider failures with identical bytes and the same idempotency key', async () => {
    const f = await fixture();
    const bodies: unknown[] = [];
    const keys: (string | null)[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      bodies.push(init?.body);
      keys.push(new Headers(init?.headers).get('Idempotency-Key'));
      if (bodies.length === 1) throw new Error(`${baseEnv.RESEND_API_KEY} ${token}`);
      return Response.json({ id: 'provider-message-test-123' });
    };
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(f.row().last_error_code).toBe('MAIL_PROVIDER_RETRYABLE');
    expect(JSON.stringify(f.row())).not.toContain(token);
    await deliverCommunications(f.env, { now: () => at + 60_001, fetcher });
    expect(f.row().status).toBe('SENT');
    expect(bodies[1]).toBe(bodies[0]);
    expect(keys[1]).toBe(keys[0]);
    f.sqlite.close();
  });

  it.each(['expiry', 'changed'])(
    'stops retrying after the provider dedup window or a request-body change (%s)',
    async (mode) => {
      const f = await fixture();
      await deliverCommunications(f.env, {
        now: () => at,
        fetcher: async () => new Response(null, { status: 503 }),
      });
      const fetcher = vi.fn<typeof fetch>();
      await deliverCommunications(
        mode === 'changed' ? { ...f.env, MAIL_FROM: 'Different <changed@example.test>' } : f.env,
        { now: () => (mode === 'expiry' ? at + 23 * 3_600_000 : at + 60_001), fetcher },
      );
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.row().delivery_review_required).toBe(1);
      expect(f.row().last_error_code).toBe(
        mode === 'expiry'
          ? 'MAIL_IDEMPOTENCY_WINDOW_EXPIRED'
          : 'MAIL_REQUEST_CHANGED_REQUIRES_REVIEW',
      );
      f.sqlite.close();
    },
  );

  it.each([
    ["UPDATE activation_token SET used_at='used'", 'MAIL_ACTIVATION_USED'],
    ["UPDATE activation_token SET invalidated_at='replaced'", 'MAIL_ACTIVATION_SUPERSEDED'],
    [
      "UPDATE activation_token SET expires_at='2000-01-01T00:00:00.000Z'",
      'MAIL_ACTIVATION_EXPIRED',
    ],
    ['UPDATE communication_job SET recipient_user_id=NULL', 'MAIL_ACTIVATION_STALE'],
  ] as const)('does not send a stale activation (%s)', async (change, expected) => {
    const f = await fixture('ACCOUNT_ACTIVATION');
    f.sqlite.exec(change);
    const fetcher = vi.fn<typeof fetch>();
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.row().last_error_code).toBe(expected);
    expect(f.row().delivery_review_required).toBe(1);
    f.sqlite.close();
  });

  it('terminal provider rejection requires review; raw response is never stored', async () => {
    const f = await fixture();
    f.sqlite
      .prepare(
        `INSERT INTO entitlement
      (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_at,updated_at)
      VALUES ('existing-grant','user-test','COURSE',?,'PURCHASE','existing-purchase','ACTIVE',?,?,?,?)`,
      )
      .run(courseId, iso, iso, iso, iso);
    const grantBefore = f.sqlite.prepare('SELECT * FROM entitlement').get();
    await deliverCommunications(f.env, {
      now: () => at,
      fetcher: async () => new Response(`${token} confidential provider body`, { status: 422 }),
    });
    expect(f.row().last_error_code).toBe('MAIL_PROVIDER_422_REQUIRES_REVIEW');
    expect(f.row().delivery_review_required).toBe(1);
    expect(JSON.stringify(f.row())).not.toContain(token);
    expect(f.sqlite.prepare('SELECT * FROM entitlement').get()).toEqual(grantBefore);
    f.sqlite.close();
  });

  it.each([
    ['changed request', JSON.stringify({ name: 'invalid_idempotent_request', message: token })],
    ['unknown conflict', JSON.stringify({ name: 'unexpected_conflict', message: token })],
    ['unstructured conflict', `${token} confidential provider body`],
    ['missing conflict name', JSON.stringify({ message: token })],
  ])('409 %s stops for review instead of retrying blindly', async (_description, body) => {
    const f = await fixture();
    f.sqlite
      .prepare(
        `INSERT INTO entitlement
      (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_at,updated_at)
      VALUES ('existing-grant','user-test','COURSE',?,'PURCHASE','existing-purchase','ACTIVE',?,?,?,?)`,
      )
      .run(courseId, iso, iso, iso, iso);
    const grantBefore = f.sqlite.prepare('SELECT * FROM entitlement').get();
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      return new Response(body, { status: 409 });
    };
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(f.row().status).toBe('FAILED');
    expect(f.row().attempt_count).toBe(1);
    expect(f.row().last_error_code).toBe('MAIL_PROVIDER_409_REQUIRES_REVIEW');
    expect(f.row().delivery_review_required).toBe(1);
    expect(f.row().lease_owner).toBeNull();
    const metadata = await listCommunications(f.database, 'user-test', at + 60_001);
    expect(metadata[0]?.canRetry).toBe(false);
    await expect(
      queueCommunicationRetry(
        f.database,
        {
          userId: 'user-test',
          jobId: 'job-test',
          actorUserId: 'actor-test',
          reason: 'Local regression only',
          requestId: 'request-test',
        },
        at + 60_001,
      ),
    ).rejects.toMatchObject({ code: 'MAIL_RETRY_NOT_SAFE' });
    await deliverCommunications(f.env, { now: () => at + 600_001, fetcher });
    expect(calls).toBe(1);
    expect(await detectCommunicationIssues(f.database, new Date(at + 600_001))).toEqual({
      newAttentionJobs: 1,
      openedCases: 1,
    });
    const review = f.sqlite
      .prepare('SELECT details_json FROM provisioning_reconciliation_case')
      .get();
    expect(JSON.stringify({ row: f.row(), metadata, review })).not.toContain(token);
    expect(f.sqlite.prepare('SELECT * FROM entitlement').get()).toEqual(grantBefore);
    f.sqlite.close();
  });

  it.each(['concurrent_idempotent_requests', 'resource_locked'])(
    '409 %s retries the same request and idempotency key safely',
    async (name) => {
      const f = await fixture();
      const bodies: unknown[] = [];
      const keys: (string | null)[] = [];
      const fetcher: typeof fetch = async (_url, init) => {
        bodies.push(init?.body);
        keys.push(new Headers(init?.headers).get('Idempotency-Key'));
        return bodies.length === 1
          ? Response.json({ name, message: token }, { status: 409 })
          : Response.json({ id: 'provider-message-test-123' });
      };
      await deliverCommunications(f.env, { now: () => at, fetcher });
      expect(f.row().last_error_code).toBe('MAIL_PROVIDER_RETRYABLE');
      expect(f.row().delivery_review_required).toBe(0);
      expect((await listCommunications(f.database, 'user-test', at + 60_001))[0]?.canRetry).toBe(
        true,
      );
      await deliverCommunications(f.env, { now: () => at + 60_001, fetcher });
      expect(f.row().status).toBe('SENT');
      expect(f.row().attempt_count).toBe(2);
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toBe(bodies[0]);
      expect(keys[1]).toBe(keys[0]);
      expect(JSON.stringify(f.row())).not.toContain(token);
      f.sqlite.close();
    },
  );

  it('a live lease prevents a duplicate concurrent send and a stale lease can recover safely', async () => {
    const f = await fixture();
    f.sqlite.exec(
      `UPDATE communication_job SET lease_owner='old-worker',lease_expires_at='${new Date(at + 120_000).toISOString()}'`,
    );
    const fetcher = vi.fn<typeof fetch>();
    await deliverCommunications(f.env, { now: () => at, fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.row().attempt_count).toBe(0);
    await deliverCommunications(f.env, {
      now: () => at + 120_001,
      fetcher: async () => Response.json({ id: 'provider-message-test-123' }),
    });
    expect(f.row().status).toBe('SENT');
    f.sqlite.close();
  });

  it('a worker whose lease expired cannot overwrite another delivery result', async () => {
    const f = await fixture();
    let clock = at;
    await deliverCommunications(f.env, {
      now: () => clock,
      leaseOwner: 'slow-worker',
      fetcher: async () => {
        clock += 120_001;
        f.sqlite
          .prepare(
            "UPDATE communication_job SET lease_owner='new-worker',lease_expires_at=?,status='SENT',provider_message_id='new-worker-message-123'",
          )
          .run(new Date(clock + 120_000).toISOString());
        return Response.json({ id: 'slow-worker-message-123' });
      },
    });
    expect(f.row().provider_message_id).toBe('new-worker-message-123');
    expect(f.row().status).toBe('SENT');
    f.sqlite.close();
  });
});

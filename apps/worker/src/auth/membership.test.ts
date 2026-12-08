import { createHmac } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';
import { shop } from '@lms/shop';

import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import { deliverCommunications } from '../communication/delivery';
import { openCommunicationPayload } from './security';
import {
  activateVerifiedGoogleLearner,
  createAuthOptions,
  freeRegistrationAllowed,
} from './better-auth';
import type { Bindings } from '../types';

const courseId = '11111111-1111-4111-8111-111111111111';
const webhookSecret = 'whsec_fixture_only_membership';
const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.sqlite.close());
  vi.unstubAllGlobals();
});

function fixture() {
  const f = communicationTestDatabase();
  fixtures.push(f);
  const env: Bindings = {
    APP_ENV: 'production',
    APP_NAME: 'Course Shop',
    PUBLIC_APP_URL: 'https://learn.example.com',
    RESOURCE_NAMESPACE: 'course-shop-production',
    DB: f.database,
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'fixture-only-production-membership-not-a-real-secret',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-turnstile',
    LOG_LEVEL: 'error',
    FREE_REGISTRATION_ENABLED: 'true',
    MAIL_SEND_ENABLED: 'true',
    MAIL_FROM: 'Course Shop <mail@example.com>',
    RESEND_API_KEY: 're_fixture_only',
    GOOGLE_OAUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'fixture-only-google',
    STRIPE_SECRET_KEY: 'sk_test_fixture_only',
    STRIPE_WEBHOOK_SECRET: webhookSecret,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
        throw Error('Unexpected network request');
      return Response.json({ success: true, hostname: 'learn.example.com' });
    }),
  );
  const request = (path: string, body: unknown) =>
    app.request(
      env.PUBLIC_APP_URL + path,
      {
        method: 'POST',
        headers: { Origin: env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
  const count = (table: string) =>
    (f.sqlite.prepare(`SELECT COUNT(*) n FROM "${table}"`).get() as { n: number }).n;
  return { ...f, env, request, count };
}

function insertCourse(f: ReturnType<typeof fixture>, slug = 'sample-course') {
  const now = new Date().toISOString();
  f.sqlite
    .prepare(
      `INSERT INTO course (id,slug,title,description,status,visibility,created_at,updated_at)
       VALUES (?,?,'Sample course','','PUBLISHED','LISTED',?,?)`,
    )
    .run(courseId, slug, now, now);
}

function checkoutCompleted(email: string, namespace = 'course-shop-production') {
  return JSON.stringify({
    id: 'event-fixture-1',
    type: 'checkout.session.completed',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: 'checkout-session-fixture-1',
        payment_intent: 'payment-intent-fixture-1',
        payment_status: 'paid',
        amount_total: 149000,
        currency: 'thb',
        metadata: { lms_namespace: namespace, lms_course_id: courseId },
        customer_details: { email, name: 'Free learner' },
      },
    },
  });
}

function postWebhook(f: ReturnType<typeof fixture>, body: string, secret = webhookSecret) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return app.request(
    f.env.PUBLIC_APP_URL + '/api/integrations/stripe/webhook',
    {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${timestamp},v1=${signature}`,
      },
    },
    f.env,
  );
}

describe('membership boundary (local database and mocked network only)', () => {
  it('exposes Google with the shop callback and guarded same-account linking', async () => {
    const f = fixture();
    const config = parseRuntimeConfig(f.env);
    expect(freeRegistrationAllowed(config)).toBe(true);
    expect(createAuthOptions(f.database, config).account?.accountLinking?.enabled).toBe(true);
    const r = await f.request('/api/auth/sign-in/social', {
      provider: 'google',
      disableRedirect: true,
      callbackURL: '/courses',
    });
    expect(r.status).toBe(200);
    const url = new URL(((await r.json()) as { url: string }).url);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://learn.example.com/api/auth/callback/google',
    );
    expect(f.count('user')).toBe(0);
  });

  it('allows free registration on any https host only while outbound mail is enabled', () => {
    const f = fixture();
    expect(
      freeRegistrationAllowed(
        parseRuntimeConfig({ ...f.env, PUBLIC_APP_URL: 'https://courses.example.net' }),
      ),
    ).toBe(true);
    expect(
      freeRegistrationAllowed(parseRuntimeConfig({ ...f.env, FREE_REGISTRATION_ENABLED: 'false' })),
    ).toBe(false);
    expect(() => parseRuntimeConfig({ ...f.env, MAIL_SEND_ENABLED: 'false' })).toThrow(
      'Free registration requires outbound email',
    );
    expect(() => parseRuntimeConfig({ ...f.env, RESEND_API_KEY: '' })).toThrow(
      'Free registration requires a configured mail provider',
    );
  });

  it('returns not found for free registration when it is disabled', async () => {
    const f = fixture();
    f.env.FREE_REGISTRATION_ENABLED = 'false';
    const response = await f.request('/api/auth/shop/free-register', {
      displayName: 'Free learner',
      email: 'free@example.test',
      turnstileToken: 'fixture-pass',
    });
    expect(response.status).toBe(404);
    expect(f.count('user')).toBe(0);
    expect(f.count('communication_job')).toBe(0);
  });

  it('preserves student linking but rejects unproven Owner linking and unverified identities', async () => {
    const f = fixture();
    const now = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO "user" (id,name,email,emailVerified,role,createdAt,updatedAt)
         VALUES ('student','Paid learner','paid@example.test',1,'student',?,?),
                ('owner','Owner','owner@example.test',1,'super_admin',?,?)`,
      )
      .run(now, now, now, now);
    const validate = createAuthOptions(f.database, parseRuntimeConfig(f.env)).user.validateUserInfo;
    const source = {
      action: 'link-account' as const,
      method: 'oauth' as const,
      oauth: { providerId: 'google', profile: {} },
    };
    expect(
      await validate({ user: { email: 'paid@example.test', emailVerified: true }, source }),
    ).toBeUndefined();
    expect(
      await validate({ user: { email: 'owner@example.test', emailVerified: true }, source }),
    ).toMatchObject({ error: 'GOOGLE_ACCOUNT_LINK_NOT_ALLOWED' });
    expect(
      await validate({ user: { email: 'paid@example.test', emailVerified: false }, source }),
    ).toMatchObject({ error: 'GOOGLE_EMAIL_NOT_VERIFIED' });
    expect(f.count('account')).toBe(0);
  });

  it('activates a free student but denies lesson video and creates no entitlement', async () => {
    const f = fixture();
    expect(
      (
        await f.request('/api/auth/shop/free-register', {
          displayName: 'Free learner',
          email: 'free@example.test',
          turnstileToken: 'fixture-pass',
        })
      ).status,
    ).toBe(200);
    const job = f.sqlite.prepare('SELECT payload_ciphertext FROM communication_job').get() as {
      payload_ciphertext: string;
    };
    const link = new URL(
      await openCommunicationPayload(job.payload_ciphertext, f.env.BETTER_AUTH_SECRET),
    );
    expect(link.origin + link.pathname).toBe('https://learn.example.com/activate');
    const activated = await f.request('/api/auth/shop/activate', {
      token: link.searchParams.get('token'),
      password: 'fixture-password-123',
    });
    expect(activated.status).toBe(200);
    insertCourse(f);
    const cookie = activated.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    expect(cookie).toContain('shop.session_token');
    const denied = await app.request(
      f.env.PUBLIC_APP_URL + '/api/learning/courses/sample-course/lessons/locked/video-playback',
      { headers: { Cookie: cookie } },
      f.env,
    );
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain('X-Amz-Signature');
    expect(f.count('entitlement')).toBe(0);
    expect(f.sqlite.prepare('SELECT role FROM "user"').get()).toMatchObject({ role: 'student' });
  });

  it('uses free-member email wording on production, not a paid-course invitation', async () => {
    const f = fixture();
    expect(
      (
        await f.request('/api/auth/shop/free-register', {
          displayName: 'Free learner',
          email: 'free@example.test',
          turnstileToken: 'fixture-pass',
        })
      ).status,
    ).toBe(200);
    const job = f.sqlite.prepare('SELECT id,logical_key FROM communication_job').get() as {
      id: string;
      logical_key: string;
    };
    expect(job.logical_key).toMatch(/^free-registration:.+:communication$/);
    const mails: { to: string[]; subject: string; text: string; html: string }[] = [];
    const keys: (string | null)[] = [];
    const result = await deliverCommunications(f.env, {
      freeRegistrationKey: job.logical_key,
      fetcher: async (_url, init) => {
        mails.push(JSON.parse(String(init?.body)));
        keys.push(new Headers(init?.headers).get('Idempotency-Key'));
        return Response.json({ id: 'mock-provider-accepted' });
      },
    });
    expect(result).toMatchObject({ accepted: 1, failed: 0 });
    const [mail] = mails;
    expect(mail?.to).toEqual(['free@example.test']);
    expect(mail?.subject).toBe(`ยืนยันอีเมลเพื่อสมัครสมาชิก ${shop.email.brandName}`);
    expect(mail?.html).toContain('สมัครสมาชิกฟรี');
    expect(mail?.text).toContain('คอร์สที่มีค่าใช้จ่ายยังต้องสมัครเรียนแยกต่างหาก');
    expect(mail?.text).toContain('https://learn.example.com/activate?token=');
    expect(mail?.text).not.toContain('[Staging]');
    expect(mail?.text).not.toContain('เพื่อเรียนคลาส');
    expect(keys).toEqual([`course-shop-production/communication/${job.id}`]);
    expect(f.count('entitlement')).toBe(0);
  });

  it('reuses a free Google identity when paid, granting one course even on webhook replay', async () => {
    const f = fixture();
    const now = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO user (id,name,email,emailVerified,role,createdAt,updatedAt)
      VALUES ('free-google','Free learner','free-google@example.test',1,'student',?,?)`,
      )
      .run(now, now);
    f.sqlite
      .prepare(
        `INSERT INTO account (id,accountId,providerId,userId,createdAt,updatedAt)
      VALUES ('google-account','fixture-google-sub','google','free-google',?,?)`,
      )
      .run(now, now);
    await activateVerifiedGoogleLearner(f.database, 'free-google');
    expect(f.count('entitlement')).toBe(0);
    insertCourse(f);
    const body = checkoutCompleted('free-google@example.test');
    for (let replay = 0; replay < 2; replay++) {
      const response = await postWebhook(f, body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'COMPLETED' });
    }
    expect(f.count('user')).toBe(1);
    expect(f.count('entitlement')).toBe(1);
    expect(
      f.sqlite.prepare('SELECT user_id,resource_id,status FROM entitlement').get(),
    ).toMatchObject({ user_id: 'free-google', resource_id: courseId, status: 'ACTIVE' });
    expect(f.count('account')).toBe(1);
    expect(f.sqlite.prepare('SELECT purchase_id,status FROM purchase_provisioning').all()).toEqual([
      { purchase_id: 'stripe_payment-intent-fixture-1', status: 'COMPLETED' },
    ]);
    expect(f.sqlite.prepare('SELECT kind,logical_key FROM communication_job').all()).toEqual([
      {
        kind: 'COURSE_UNLOCKED',
        logical_key: 'purchase:stripe_payment-intent-fixture-1:course-unlocked',
      },
    ]);
  });

  it('grants nothing for a webhook with a bad signature or another shop namespace', async () => {
    const f = fixture();
    insertCourse(f);
    const rejected = await postWebhook(f, checkoutCompleted('buyer@example.test'), 'whsec_wrong');
    expect(rejected.status).toBe(401);
    const ignored = await postWebhook(
      f,
      checkoutCompleted('buyer@example.test', 'other-shop-production'),
    );
    expect(ignored.status).toBe(200);
    expect(await ignored.json()).toEqual({ ignored: true });
    expect(f.count('user')).toBe(0);
    expect(f.count('entitlement')).toBe(0);
    expect(f.count('purchase_provisioning')).toBe(0);
    expect(f.count('communication_job')).toBe(0);
  });

  it('does not replace an existing paid identity or enqueue a free activation for it', async () => {
    const f = fixture();
    const now = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO user (id,name,email,emailVerified,role,createdAt,updatedAt)
      VALUES ('existing','Existing learner','existing@example.test',1,'student',?,?)`,
      )
      .run(now, now);
    f.sqlite
      .prepare(
        `INSERT INTO app_account (user_id,status,created_at,updated_at)
      VALUES ('existing','ACTIVE',?,?)`,
      )
      .run(now, now);
    expect(
      (
        await f.request('/api/auth/shop/free-register', {
          displayName: 'Replacement name',
          email: 'existing@example.test',
          turnstileToken: 'fixture-pass',
        })
      ).status,
    ).toBe(409);
    expect(f.count('user')).toBe(1);
    expect(f.sqlite.prepare('SELECT name FROM user').get()).toMatchObject({
      name: 'Existing learner',
    });
    expect(f.count('communication_job')).toBe(0);
  });
});

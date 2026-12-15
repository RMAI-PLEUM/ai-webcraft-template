import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';
import { activeTheme, checkoutBrand, shop } from '@lms/shop';

import { app } from '../app';
import { createActivation, createAuth, initializeProvisionedAccount } from '../auth/better-auth';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';
import { checkoutForm, publicImageUrl, stripeLocale, verifyStripeSignature } from './stripe';

type Fixture = ReturnType<typeof communicationTestDatabase>;
const fixtures: Fixture[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((fixture) => fixture.sqlite.close());
  vi.unstubAllGlobals();
});

const at = '2026-11-12T00:00:00.000Z';
const origin = 'https://learn.example.com';
const webhookSecret = 'whsec_fixture_only_not_a_real_secret';
const courseId = '6f1c2b8e-5d4a-4c3b-9a2e-1f0e9d8c7b6a';
const namespace = 'course-shop-production';

function course(fixture: Fixture, id: string, slug: string, price: number | null, comingSoon = 0) {
  const run = (sql: string, ...values: Array<string | number | null>) =>
    fixture.sqlite.prepare(sql).run(...values);
  run(
    `INSERT INTO course (id,slug,title,description,status,visibility,published_publication_id,created_at,updated_at)
     VALUES (?,?,?,'d','PUBLISHED','LISTED',?,?,?)`,
    id,
    slug,
    slug,
    `p-${id}`,
    at,
    at,
  );
  run(
    `INSERT INTO course_revision (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at)
     VALUES (?,?,1,'[]','fixture','owner',?)`,
    `r-${id}`,
    id,
    at,
  );
  run(
    `INSERT INTO course_publication
     (id,course_id,course_revision_id,publication_number,slug,title,subtitle,description,visibility,reason,published_by_user_id,published_at)
     VALUES (?,?,?,1,?,?,NULL,'d','LISTED','fixture','owner',?)`,
    `p-${id}`,
    id,
    `r-${id}`,
    slug,
    `Course ${slug}`,
    at,
  );
  run(
    `INSERT INTO course_storefront (course_id,price,coming_soon,updated_at) VALUES (?,?,?,?)`,
    id,
    price,
    comingSoon,
    at,
  );
}

function setup() {
  const fixture = communicationTestDatabase();
  fixtures.push(fixture);
  fixture.sqlite
    .prepare(
      `INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES ('owner','O','o@example.test',?,?)`,
    )
    .run(at, at);
  course(fixture, courseId, 'sample-course', 1490);
  course(fixture, '7a2d3c9f-6e5b-4d4c-8b3f-2a1f0e9d8c7b', 'free-course', null);
  course(fixture, '8b3e4d0a-7f6c-4e5d-9c4a-3b2a1f0e9d8c', 'soon-course', 990, 1);
  return fixture;
}

function bindings(fixture: Fixture, overrides: Partial<Bindings> = {}): Bindings {
  return {
    APP_ENV: 'production',
    APP_NAME: 'Course Shop',
    PUBLIC_APP_URL: origin,
    RESOURCE_NAMESPACE: namespace,
    DB: fixture.database,
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'fixture-only-payments-not-a-real-secret-value',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-turnstile',
    LOG_LEVEL: 'error',
    STRIPE_SECRET_KEY: 'sk_test_fixture_only',
    STRIPE_WEBHOOK_SECRET: webhookSecret,
    ...overrides,
  };
}

async function sign(body: string, secret = webhookSecret, t = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${t},v1=${hex}`;
}

function paidSession(
  id = 'evt_paid_000001',
  paymentIntent = 'payment-intent-fixture-1',
  paidCourse = { id: courseId, slug: 'sample-course' },
) {
  return {
    id,
    type: 'checkout.session.completed',
    created: 1_762_905_600,
    data: {
      object: {
        id: 'checkout-session-fixture',
        payment_intent: paymentIntent,
        payment_status: 'paid',
        amount_total: 149_000,
        currency: 'thb',
        metadata: {
          lms_course_id: paidCourse.id,
          lms_course_slug: paidCourse.slug,
          lms_environment: 'production',
          lms_namespace: namespace,
          price: '1490',
        },
        customer_details: { email: 'Buyer@Example.test', name: 'ผู้ซื้อ ทดสอบ' },
      },
    },
  };
}

async function webhook(fixture: Fixture, event: unknown, signature?: string) {
  const body = JSON.stringify(event);
  return app.request(
    `${origin}/api/integrations/stripe/webhook`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': signature ?? (await sign(body)),
      },
      body,
    },
    bindings(fixture),
  );
}

function checkout(fixture: Fixture, slug: string, overrides: Partial<Bindings> = {}) {
  return app.request(
    `${origin}/api/public/courses/${slug}/checkout`,
    { method: 'POST', headers: { Origin: origin } },
    bindings(fixture, overrides),
  );
}

/** Stubs Stripe with one answer per attempt. */
function stripeAnswers(statuses: number[]) {
  const answers = [...statuses];
  const mock = vi.fn(async () => {
    const status = answers.shift() ?? 500;
    return new Response(
      JSON.stringify(
        status === 200
          ? { url: 'https://checkout.stripe.com/c/pay/fixture' }
          : { error: { param: 'branding_settings' } },
      ),
      { status },
    );
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function stripeCall(mock: ReturnType<typeof stripeAnswers>, index: number) {
  const [, init] = mock.mock.calls[index] as unknown as [string, RequestInit];
  return {
    form: init.body as URLSearchParams,
    version: (init.headers as Record<string, string>)['Stripe-Version'],
  };
}

const localOrigin = 'http://localhost:5173';
const local: Partial<Bindings> = {
  APP_ENV: 'local',
  PUBLIC_APP_URL: localOrigin,
  RESOURCE_NAMESPACE: 'course-shop-local',
  TURNSTILE_MODE: 'test',
  DEV_PROVISION_KEY: 'local-only-fixture-provision-key-000',
  STRIPE_SECRET_KEY: '',
  STRIPE_WEBHOOK_SECRET: '',
};

function localRequest(fixture: Fixture, path: string, init: RequestInit, overrides = local) {
  return app.request(`${localOrigin}${path}`, init, bindings(fixture, overrides));
}

/** Row counts of every table except the rate limiter, to prove a request wrote nothing. */
function tableCounts(fixture: Fixture): Record<string, number> {
  const tables = fixture.sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .all() as { name: string }[];
  return Object.fromEntries(
    tables
      .filter(({ name }) => name !== 'app_rate_limit')
      .map(({ name }) => [
        name,
        (fixture.sqlite.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n,
      ]),
  );
}

describe('simulated checkout for local template previews', () => {
  it('sends a local shop without Stripe keys to the in-app page and records nothing', async () => {
    const fixture = setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const before = tableCounts(fixture);
    const response = await localRequest(fixture, '/api/public/courses/sample-course/checkout', {
      method: 'POST',
      headers: { Origin: localOrigin },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: `${localOrigin}/demo-checkout/sample-course` });
    const summary = await localRequest(fixture, '/api/local-demo/checkout/sample-course', {});
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({
      course: { slug: 'sample-course', title: 'Course sample-course', price: 1490 },
      simulated: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tableCounts(fixture)).toEqual(before);
  });

  it('lists local courses as buyable and still refuses unsellable ones', async () => {
    const fixture = setup();
    const response = await localRequest(fixture, '/api/public/courses', {});
    const { courses } = (await response.json()) as {
      courses: { slug: string; checkoutAvailable: boolean }[];
    };
    expect(courses.find((course) => course.slug === 'sample-course')?.checkoutAvailable).toBe(true);
    expect(courses.find((course) => course.slug === 'soon-course')?.checkoutAvailable).toBe(false);
    for (const slug of ['free-course', 'soon-course', 'missing-course'])
      expect((await localRequest(fixture, `/api/local-demo/checkout/${slug}`, {})).status).toBe(
        404,
      );
  });

  it('keeps the real Stripe test Checkout when local test keys are configured', async () => {
    const fixture = setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ url: 'https://checkout.stripe.com/c/pay/fixture' })),
    );
    const keys = {
      ...local,
      STRIPE_SECRET_KEY: 'sk_test_fixture_only',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
    };
    const response = await localRequest(
      fixture,
      '/api/public/courses/sample-course/checkout',
      { method: 'POST', headers: { Origin: localOrigin } },
      keys,
    );
    expect(await response.json()).toEqual({ url: 'https://checkout.stripe.com/c/pay/fixture' });
    expect(
      (await localRequest(fixture, '/api/local-demo/checkout/sample-course', {}, keys)).status,
    ).toBe(404);
  });

  it('borrows the demo site pictures for a local test Checkout, and only there', async () => {
    const fixture = setup();
    fixture.sqlite.exec('PRAGMA foreign_keys = OFF');
    fixture.sqlite.exec(`UPDATE course_publication SET thumbnail_media_id = 'cover-fixture'`);
    const fetchMock = stripeAnswers([200, 200, 200, 200]);
    const demo = 'https://demo.example.com';
    const keys = {
      ...local,
      STRIPE_SECRET_KEY: 'sk_test_fixture_only',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
    };
    const post = (overrides: Partial<Bindings>) =>
      localRequest(
        fixture,
        '/api/public/courses/sample-course/checkout',
        { method: 'POST', headers: { Origin: localOrigin } },
        overrides,
      );
    expect((await post(keys)).status).toBe(200);
    expect((await post({ ...keys, CHECKOUT_IMAGE_SITE_URL: demo })).status).toBe(200);
    expect((await post({ ...keys, CHECKOUT_IMAGE_SITE_URL: 'not a url' })).status).toBe(200);
    expect(
      (await checkout(fixture, 'sample-course', { CHECKOUT_IMAGE_SITE_URL: demo })).status,
    ).toBe(200);
    const [none, borrowed, broken, live] = [0, 1, 2, 3].map(
      (index) => stripeCall(fetchMock, index).form,
    );
    const image = 'line_items[0][price_data][product_data][images][0]';
    expect(none!.has('branding_settings[icon][url]')).toBe(false);
    expect(none!.has(image)).toBe(false);
    expect(borrowed!.get('branding_settings[icon][url]')).toBe(`${demo}${shop.logo.appIcon192}`);
    expect(borrowed!.get(image)).toBe(`${demo}/api/public/courses/sample-course/cover`);
    expect(broken!.has('branding_settings[icon][url]')).toBe(false);
    expect(live!.get('branding_settings[icon][url]')).toBe(`${origin}${shop.logo.appIcon192}`);
  });

  it.each(['staging', 'production'])(
    'does not exist on %s, with or without Stripe',
    async (env) => {
      const fixture = setup();
      vi.stubGlobal('fetch', vi.fn());
      for (const keys of [{}, { STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' }]) {
        const overrides = { APP_ENV: env, RESOURCE_NAMESPACE: `course-shop-${env}`, ...keys };
        const summary = await app.request(
          `${origin}/api/local-demo/checkout/sample-course`,
          {},
          bindings(fixture, overrides),
        );
        expect(summary.status).toBe(404);
      }
      const unconfigured = {
        APP_ENV: env,
        RESOURCE_NAMESPACE: `course-shop-${env}`,
        STRIPE_SECRET_KEY: '',
        STRIPE_WEBHOOK_SECRET: '',
      };
      expect((await checkout(fixture, 'sample-course', unconfigured)).status).toBe(404);
      const catalog = await app.request(
        `${origin}/api/public/courses`,
        {},
        bindings(fixture, unconfigured),
      );
      const { courses } = (await catalog.json()) as { courses: { checkoutAvailable: boolean }[] };
      expect(courses.every((course) => !course.checkoutAvailable)).toBe(true);
    },
  );
});

describe('Stripe helpers', () => {
  it('verifies Stripe signatures and their age', async () => {
    const body = '{"id":"evt_1"}';
    const header = await sign(body, webhookSecret, 1_000);
    await expect(
      verifyStripeSignature({ rawBody: body, header, secret: webhookSecret, nowSeconds: 1_100 }),
    ).resolves.toBe(true);
    await expect(
      verifyStripeSignature({ rawBody: body, header, secret: webhookSecret, nowSeconds: 2_000 }),
    ).resolves.toBe(false);
    await expect(
      verifyStripeSignature({
        rawBody: `${body} `,
        header,
        secret: webhookSecret,
        nowSeconds: 1_100,
      }),
    ).resolves.toBe(false);
  });

  it('builds a one-item Checkout form in the shop currency and language', () => {
    const form = checkoutForm({
      unitAmount: 149_000,
      currency: 'THB',
      locale: 'th-TH',
      productName: 'Sample course',
      successUrl: `${origin}/courses/sample-course?checkout=success`,
      cancelUrl: `${origin}/courses/sample-course?checkout=cancel`,
      metadata: { lms_course_id: courseId },
    });
    expect(form.get('line_items[0][price_data][currency]')).toBe('thb');
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('149000');
    expect(form.get('locale')).toBe('th');
    expect(form.get('metadata[lms_course_id]')).toBe(courseId);
    expect(form.get('payment_intent_data[metadata][lms_course_id]')).toBe(courseId);
    expect(stripeLocale('pt-BR')).toBe('pt-BR');
    expect(stripeLocale('xx-YY')).toBe('auto');
  });
});

describe('course checkout', () => {
  it('creates a Stripe Checkout Session at the course price', async () => {
    const fixture = setup();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/fixture' }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const response = await checkout(fixture, 'sample-course');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: 'https://checkout.stripe.com/c/pay/fixture' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    const form = init.body as URLSearchParams;
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('149000');
    expect(form.get('line_items[0][price_data][product_data][name]')).toBe('Course sample-course');
    expect(form.get('metadata[lms_namespace]')).toBe(namespace);
    expect(form.get('success_url')).toBe(`${origin}/courses/sample-course?checkout=success`);
  });

  it("dresses Stripe's page in the shop's name, colours and public images", async () => {
    const fixture = setup();
    fixture.sqlite.exec('PRAGMA foreign_keys = OFF');
    fixture.sqlite.exec(`UPDATE course_publication SET thumbnail_media_id = 'cover-fixture'`);
    const fetchMock = stripeAnswers([200]);
    expect((await checkout(fixture, 'sample-course')).status).toBe(200);
    const { form, version } = stripeCall(fetchMock, 0);
    expect(version).toBe('2025-09-30.clover');
    const brand = checkoutBrand(shop, activeTheme());
    expect(form.get('branding_settings[display_name]')).toBe(shop.shopName);
    expect(form.get('branding_settings[background_color]')).toBe(brand.backgroundColor);
    expect(form.get('branding_settings[button_color]')).toBe(brand.buttonColor);
    expect(form.get('branding_settings[border_style]')).toBe(brand.corners);
    expect(form.get('branding_settings[icon][type]')).toBe('url');
    expect(form.get('branding_settings[icon][url]')).toBe(`${origin}${shop.logo.appIcon192}`);
    expect(form.get('line_items[0][price_data][product_data][images][0]')).toBe(
      `${origin}/api/public/courses/sample-course/cover`,
    );
  });

  it('shows the promo picture and what the buyer gets, and sells without them if refused', async () => {
    const before = shop.courses;
    shop.courses = {
      'sample-course': {
        cover: '/sample/cover.webp',
        checkoutImage: '/sample/pay.webp',
        checkoutDetails: ' จ่ายครั้งเดียว\n• 10 บท ',
      },
    };
    try {
      const fetchMock = stripeAnswers([400, 400, 200]);
      expect((await checkout(setup(), 'sample-course')).status).toBe(200);
      const [full, noImages, plain] = [0, 1, 2].map((index) => stripeCall(fetchMock, index).form);
      const product = 'line_items[0][price_data][product_data]';
      expect(full!.get(`${product}[images][0]`)).toBe(`${origin}/sample/pay.webp`);
      expect(full!.get(`${product}[description]`)).toBe('จ่ายครั้งเดียว\n• 10 บท');
      expect(noImages!.has(`${product}[images][0]`)).toBe(false);
      expect(noImages!.has(`${product}[description]`)).toBe(true);
      expect(plain!.has(`${product}[description]`)).toBe(false);
    } finally {
      shop.courses = before;
    }
  });

  it('still sells when Stripe refuses the images, then the whole look', async () => {
    const fixture = setup();
    const fetchMock = stripeAnswers([400, 400, 200]);
    const response = await checkout(fixture, 'sample-course');
    expect(response.status).toBe(200);
    const [full, noImages, plain] = [0, 1, 2].map((index) => stripeCall(fetchMock, index));
    expect(full!.form.has('branding_settings[icon][url]')).toBe(true);
    expect(noImages!.form.has('branding_settings[icon][url]')).toBe(false);
    expect(noImages!.form.has('branding_settings[button_color]')).toBe(true);
    expect(
      [...plain!.form.keys()].filter((key) => /branding|images|custom_text/.test(key)),
    ).toEqual([]);
    expect(plain!.version).toBe('2024-06-20');
    for (const { form } of [full!, noImages!, plain!]) {
      expect(form.get('line_items[0][price_data][unit_amount]')).toBe('149000');
      expect(form.get('metadata[lms_course_id]')).toBe(courseId);
    }
  });

  it('gives up after the plain order is refused too, and does not retry other failures', async () => {
    const refused = stripeAnswers([400, 400, 400]);
    expect((await checkout(setup(), 'sample-course')).status).toBe(503);
    expect(refused).toHaveBeenCalledTimes(3);
    const badKey = stripeAnswers([401]);
    expect((await checkout(setup(), 'sample-course')).status).toBe(503);
    expect(badKey).toHaveBeenCalledTimes(1);
  });

  it('sends Stripe only image addresses it can reach', () => {
    expect(publicImageUrl('/app-icons/icon-192.png', origin)).toBe(
      `${origin}/app-icons/icon-192.png`,
    );
    expect(publicImageUrl('/app-icons/icon-192.png', 'http://localhost:5173')).toBeUndefined();
    expect(publicImageUrl('/app-icons/icon-192.png', 'https://localhost:5173')).toBeUndefined();
    expect(publicImageUrl(undefined, origin)).toBeUndefined();
  });

  it.each(['free-course', 'soon-course', 'missing-course'])(
    'refuses %s without contacting Stripe',
    async (slug) => {
      const fixture = setup();
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      expect((await checkout(fixture, slug)).status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('is unavailable until both Stripe secrets are configured', async () => {
    const fixture = setup();
    vi.stubGlobal('fetch', vi.fn());
    expect((await checkout(fixture, 'sample-course', { STRIPE_SECRET_KEY: '' })).status).toBe(404);
    expect((await checkout(fixture, 'sample-course', { STRIPE_WEBHOOK_SECRET: '' })).status).toBe(
      404,
    );
  });

  it('reports a Stripe failure without leaking it', async () => {
    const fixture = setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":{}}', { status: 401 })),
    );
    const response = await checkout(fixture, 'sample-course');
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain('sk_test');
  });

  it('lists checkout availability on the public catalog', async () => {
    const fixture = setup();
    const response = await app.request(`${origin}/api/public/courses`, {}, bindings(fixture));
    const { courses } = (await response.json()) as {
      courses: { slug: string; price: number | null; checkoutAvailable: boolean }[];
    };
    expect(courses.find((course) => course.slug === 'sample-course')).toMatchObject({
      price: 1490,
      checkoutAvailable: true,
    });
    expect(courses.find((course) => course.slug === 'free-course')?.checkoutAvailable).toBe(false);
    expect(courses.find((course) => course.slug === 'soon-course')?.checkoutAvailable).toBe(false);
  });
});

describe('Stripe webhook', () => {
  it('rejects an unsigned event without granting anything', async () => {
    const fixture = setup();
    const response = await webhook(fixture, paidSession(), 't=1,v1=00');
    expect(response.status).toBe(401);
    expect(fixture.sqlite.prepare('SELECT COUNT(*) n FROM entitlement').get()).toEqual({ n: 0 });
  });

  it('grants the course once, then removes it on a full refund', async () => {
    const fixture = setup();
    const first = await webhook(fixture, paidSession());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: 'COMPLETED' });
    const replay = await webhook(fixture, paidSession());
    expect(replay.status).toBe(200);
    const granted = fixture.sqlite
      .prepare(
        `SELECT e.status, u.email FROM entitlement e JOIN "user" u ON u.id = e.user_id
         WHERE e.resource_id = ?`,
      )
      .all(courseId);
    expect(granted).toEqual([{ status: 'ACTIVE', email: 'buyer@example.test' }]);
    expect(
      fixture.sqlite
        .prepare(`SELECT kind FROM communication_job WHERE recipient_email = 'buyer@example.test'`)
        .all(),
    ).toEqual([{ kind: 'ACCOUNT_ACTIVATION' }]);

    const refund = await webhook(fixture, {
      id: 'evt_refund_000001',
      type: 'charge.refunded',
      created: 1_762_909_200,
      data: {
        object: {
          payment_intent: 'payment-intent-fixture-1',
          refunded: true,
          amount_refunded: 149_000,
          currency: 'thb',
        },
      },
    });
    expect(refund.status).toBe(200);
    const after = fixture.sqlite
      .prepare('SELECT status FROM entitlement WHERE resource_id = ?')
      .get(courseId) as { status: string };
    expect(after.status).not.toBe('ACTIVE');
  });

  it('opens, and on a full refund closes, every course that pnpm seed:sample creates', async () => {
    const seed = readFileSync(
      new URL('../../../../scripts/sample-data/samples.mjs', import.meta.url),
      'utf8',
    );
    const sampleCourses = [
      ...seed.matchAll(/^ {4}id: '(c-[a-z]+)',\r?\n {4}slug: '([a-z-]+)',/gm),
    ].map((match) => ({ id: match[1]!, slug: match[2]! }));
    expect(sampleCourses).toHaveLength(9);
    const fixture = setup();
    const status = (id: string) =>
      (
        fixture.sqlite.prepare('SELECT status FROM entitlement WHERE resource_id = ?').get(id) as
          { status: string } | undefined
      )?.status;
    for (const [index, sample] of sampleCourses.entries()) {
      course(fixture, sample.id, sample.slug, 790);
      const paymentIntent = `payment-intent-sample-${index}`;
      const paid = await webhook(
        fixture,
        paidSession(`evt_sample_paid_${index}`, paymentIntent, sample),
      );
      expect([sample.id, paid.status, await paid.json()]).toEqual([
        sample.id,
        200,
        { status: 'COMPLETED' },
      ]);
      expect(status(sample.id)).toBe('ACTIVE');
      const refund = await webhook(fixture, {
        id: `evt_sample_refund_${index}`,
        type: 'charge.refunded',
        created: 1_762_909_200,
        data: {
          object: {
            payment_intent: paymentIntent,
            refunded: true,
            amount_refunded: 149_000,
            currency: 'thb',
          },
        },
      });
      expect(refund.status).toBe(200);
      expect(status(sample.id)).not.toBe('ACTIVE');
    }
  });

  it('keeps access after a partial refund', async () => {
    const fixture = setup();
    await webhook(fixture, paidSession());
    const partial = await webhook(fixture, {
      id: 'evt_refund_000002',
      type: 'charge.refunded',
      created: 1_762_909_200,
      data: {
        object: {
          payment_intent: 'payment-intent-fixture-1',
          refunded: false,
          amount_refunded: 50_000,
        },
      },
    });
    expect(await partial.json()).toEqual({ ignored: true });
    expect(
      fixture.sqlite.prepare('SELECT status FROM entitlement WHERE resource_id = ?').get(courseId),
    ).toEqual({ status: 'ACTIVE' });
  });

  it('ignores sessions of other shops/environments and unpaid sessions', async () => {
    const fixture = setup();
    const otherShop = paidSession('evt_paid_000002');
    otherShop.data.object.metadata.lms_namespace = 'course-shop-staging';
    const unpaid = paidSession('evt_paid_000003');
    unpaid.data.object.payment_status = 'unpaid';
    for (const event of [otherShop, unpaid, { ...paidSession(), type: 'invoice.paid' }]) {
      const response = await webhook(fixture, event);
      expect(await response.json()).toEqual({ ignored: true });
    }
    expect(fixture.sqlite.prepare('SELECT COUNT(*) n FROM entitlement').get()).toEqual({ n: 0 });
  });

  it('rejects a paid session for an unknown course so Stripe retries it', async () => {
    const fixture = setup();
    const event = paidSession();
    event.data.object.metadata.lms_course_id = '00000000-0000-4000-8000-000000000000';
    expect((await webhook(fixture, event)).status).toBe(400);
  });
});

describe('Stripe Checkout for a signed-in buyer', () => {
  const keys = {
    ...local,
    STRIPE_SECRET_KEY: 'sk_test_fixture_only',
    STRIPE_WEBHOOK_SECRET: webhookSecret,
  };

  async function signedInStudent(fixture: Fixture) {
    const env = bindings(fixture, keys);
    const config = parseRuntimeConfig(env);
    const auth = createAuth(fixture.database, config);
    const { user } = await auth.api.createUser({
      body: { email: 'learner@example.test', name: 'Fixture Learner', role: 'student' },
    });
    await initializeProvisionedAccount(fixture.database, {
      userId: user.id,
      displayName: 'Fixture Learner',
    });
    const token = await createActivation(fixture.database, config, user);
    const activated = await localRequest(
      fixture,
      '/api/auth/shop/activate',
      {
        method: 'POST',
        headers: { Origin: localOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: 'fixture-password' }),
      },
      keys,
    );
    expect(activated.status).toBe(200);
    return activated.headers
      .getSetCookie()
      .map((part) => part.split(';')[0])
      .join('; ');
  }

  function stripeForms() {
    const forms: URLSearchParams[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        forms.push(new URLSearchParams(String(init?.body ?? '')));
        return Response.json({ url: 'https://checkout.stripe.com/c/pay/fixture' });
      }),
    );
    return forms;
  }

  it('fills in the signed-in account email so the purchase unlocks that account', async () => {
    const fixture = setup();
    const cookie = await signedInStudent(fixture);
    const forms = stripeForms();
    const response = await localRequest(
      fixture,
      '/api/public/courses/sample-course/checkout',
      { method: 'POST', headers: { Origin: localOrigin, Cookie: cookie } },
      keys,
    );
    expect(response.status).toBe(200);
    expect(forms).toHaveLength(1);
    expect(forms[0]!.get('customer_email')).toBe('learner@example.test');
  });

  it('leaves the email to Stripe for visitors and for cookies that are not a session', async () => {
    const fixture = setup();
    const forms = stripeForms();
    for (const headers of [
      { Origin: localOrigin },
      { Origin: localOrigin, Cookie: 'better-auth.session_token=not-a-session' },
    ]) {
      const response = await localRequest(
        fixture,
        '/api/public/courses/sample-course/checkout',
        { method: 'POST', headers },
        keys,
      );
      expect(response.status).toBe(200);
    }
    expect(forms).toHaveLength(2);
    expect(forms.every((form) => !form.has('customer_email'))).toBe(true);
  });
});

import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.sqlite.close()));

function fixture() {
  const f = communicationTestDatabase();
  fixtures.push(f);
  const at = '2026-10-10T00:00:00.000Z';
  f.sqlite
    .prepare(
      `INSERT INTO "user" (id,name,email,createdAt,updatedAt)
     VALUES ('owner','Owner','owner@example.test',?,?)`,
    )
    .run(at, at);
  for (const [id, status, visibility] of [
    ['listed', 'PUBLISHED', 'LISTED'],
    ['hidden', 'PUBLISHED', 'UNLISTED'],
    ['draft', 'DRAFT', 'LISTED'],
  ] as const) {
    f.sqlite
      .prepare(
        `INSERT INTO course
       (id,slug,title,description,status,visibility,thumbnail_media_id,published_publication_id,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        id,
        `Mutable ${id}`,
        'Mutable draft content',
        status,
        visibility,
        'private-media-id',
        `${id}-publication`,
        at,
        at,
      );
    f.sqlite
      .prepare(
        `INSERT INTO course_revision
       (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at)
       VALUES (?,?,1,'[]','Fixture revision','owner',?)`,
      )
      .run(`${id}-revision`, id, at);
    f.sqlite
      .prepare(
        `INSERT INTO course_publication
       (id,course_id,course_revision_id,publication_number,slug,title,subtitle,description,visibility,reason,published_by_user_id,published_at)
       VALUES (?,?,?,1,?,?,?,?,?,'Fixture publish','owner',?)`,
      )
      .run(
        `${id}-publication`,
        id,
        `${id}-revision`,
        id,
        `Published ${id}`,
        null,
        `Published summary for ${id}`,
        visibility,
        at,
      );
  }
  const env: Bindings = {
    APP_ENV: 'staging',
    APP_NAME: 'Next public catalog fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: f.database,
    BETTER_AUTH_SECRET: 'fixture-better-auth-secret-at-least-32-characters',
    PUBLIC_APP_URL: 'https://staging.example.com',
    RESOURCE_NAMESPACE: 'course-shop-staging',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
  };
  return { f, env };
}

describe('isolated public course discovery', () => {
  it('shows only the published LISTED snapshot, without lessons or private media identifiers', async () => {
    const { env } = fixture();
    const response = await app.request(`${env.PUBLIC_APP_URL}/api/public/courses`, {}, env);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { courses: Array<Record<string, unknown>> };
    expect(payload.courses).toEqual([
      {
        slug: 'listed',
        title: 'Published listed',
        subtitle: null,
        description: 'Published summary for listed',
        publishedAt: '2026-10-10T00:00:00.000Z',
        hasCover: false,
        category: null,
        badge: null,
        price: null,
        compareAtPrice: null,
        comingSoon: false,
        checkoutAvailable: false,
      },
    ]);
    expect(JSON.stringify(payload)).not.toContain('private-media-id');
    expect(JSON.stringify(payload)).not.toContain('Mutable draft content');
  });

  it('adds display-only storefront data for listed courses and never for hidden ones', async () => {
    const { f, env } = fixture();
    const at = '2026-10-30T00:00:00.000Z';
    for (const id of ['listed', 'hidden'])
      f.sqlite
        .prepare(
          `INSERT INTO course_storefront
           (course_id,category,badge,price,compare_at_price,coming_soon,updated_at)
           VALUES (?,?,?,?,?,?,?)`,
        )
        .run(id, 'ธุรกิจ', 'ราคาเปิดตัว', 1490, 2980, 0, at);
    const response = await app.request(`${env.PUBLIC_APP_URL}/api/public/courses`, {}, env);
    const payload = (await response.json()) as { courses: Array<Record<string, unknown>> };
    expect(payload.courses).toHaveLength(1);
    expect(payload.courses[0]).toMatchObject({
      slug: 'listed',
      category: 'ธุรกิจ',
      badge: 'ราคาเปิดตัว',
      price: 1490,
      compareAtPrice: 2980,
      comingSoon: false,
    });
    expect(JSON.stringify(payload)).not.toContain('hidden');
  });

  it('serves no cover for unlisted courses or courses without one', async () => {
    const { env } = fixture();
    for (const slug of ['listed', 'hidden', 'draft', 'missing']) {
      const response = await app.request(
        `${env.PUBLIC_APP_URL}/api/public/courses/${slug}/cover`,
        {},
        env,
      );
      expect(response.status).toBe(404);
    }
  });

  it('keeps storefront editing behind admin sign-in', async () => {
    const { env } = fixture();
    const response = await app.request(
      `${env.PUBLIC_APP_URL}/api/admin/next/courses/listed/storefront`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', Origin: env.PUBLIC_APP_URL },
        body: JSON.stringify({ price: 1 }),
      },
      env,
    );
    expect(response.status).toBe(401);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import { openCommunicationPayload } from '../auth/security';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((fixture) => fixture.sqlite.close());
  vi.unstubAllGlobals();
});

const at = '2026-10-30T00:00:00.000Z';
const content = JSON.stringify([{ type: 'paragraph', text: 'Secret lesson body' }]);

function seedCourse(
  f: ReturnType<typeof communicationTestDatabase>,
  id: string,
  visibility: 'LISTED' | 'UNLISTED',
) {
  const run = (sql: string, ...values: Array<string | number | null>) =>
    f.sqlite.prepare(sql).run(...values);
  run(
    `INSERT INTO course (id,slug,title,description,status,visibility,published_publication_id,created_at,updated_at)
     VALUES (?,?,?,?, 'PUBLISHED', ?, ?, ?, ?)`,
    id,
    id,
    `Course ${id}`,
    'd',
    visibility,
    `${id}-pub`,
    at,
    at,
  );
  run(
    `INSERT INTO course_module (id,course_id,title,status,created_at,updated_at)
     VALUES (?,?, 'Module', 'PUBLISHED', ?, ?)`,
    `${id}-m`,
    id,
    at,
    at,
  );
  for (const lesson of ['free', 'paid'])
    run(
      `INSERT INTO lesson (id,course_id,module_id,slug,title,content_json,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?, 'PUBLISHED', ?, ?)`,
      `${id}-${lesson}`,
      id,
      `${id}-m`,
      lesson,
      `Lesson ${lesson}`,
      content,
      at,
      at,
    );
  run(
    `INSERT INTO course_revision (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at)
     VALUES (?,?,1,'[]','fixture','owner',?)`,
    `${id}-rev`,
    id,
    at,
  );
  run(
    `INSERT INTO course_publication
     (id,course_id,course_revision_id,publication_number,slug,title,subtitle,description,visibility,reason,published_by_user_id,published_at)
     VALUES (?,?,?,1,?,?,NULL,'d',?, 'fixture','owner',?)`,
    `${id}-pub`,
    id,
    `${id}-rev`,
    id,
    `Course ${id}`,
    visibility,
    at,
  );
  run(
    `INSERT INTO course_publication_module (id,publication_id,source_module_id,title,description,sort_order)
     VALUES (?,?,?, 'Module', '', 0)`,
    `${id}-pm`,
    `${id}-pub`,
    `${id}-m`,
  );
  ['free', 'paid'].forEach((lesson, index) =>
    run(
      `INSERT INTO course_publication_lesson
       (id,publication_id,publication_module_id,source_lesson_id,slug,title,summary,content_json,content_plain_text,sort_order,required_for_completion,published_at,estimated_minutes)
       VALUES (?,?,?,?,?,?, '', ?, 'Secret lesson body', ?, 1, ?, ?)`,
      `${id}-pl-${lesson}`,
      `${id}-pub`,
      `${id}-pm`,
      `${id}-${lesson}`,
      lesson,
      `Lesson ${lesson}`,
      content,
      index,
      at,
      lesson === 'paid' ? 12 : null,
    ),
  );
  run(
    `INSERT INTO lesson_free_preview (course_id,lesson_id,created_at) VALUES (?,?,?)`,
    id,
    `${id}-free`,
    at,
  );
}

async function fixture() {
  const f = communicationTestDatabase();
  fixtures.push(f);
  f.sqlite
    .prepare(
      `INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES ('owner','O','o@example.test',?,?)`,
    )
    .run(at, at);
  seedCourse(f, 'listed', 'LISTED');
  seedCourse(f, 'hidden', 'UNLISTED');
  const env: Bindings = {
    APP_ENV: 'production',
    APP_NAME: 'Course Shop',
    PUBLIC_APP_URL: 'https://learn.example.com',
    RESOURCE_NAMESPACE: 'course-shop-production',
    DB: f.database,
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'fixture-only-free-preview-not-a-real-secret-value',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-turnstile',
    LOG_LEVEL: 'error',
    FREE_REGISTRATION_ENABLED: 'true',
    MAIL_SEND_ENABLED: 'true',
    MAIL_FROM: 'Course Shop <test@example.com>',
    RESEND_API_KEY: 're_fixture_only',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
        throw Error('Unexpected network request');
      return Response.json({ success: true, hostname: 'learn.example.com' });
    }),
  );
  const post = (path: string, body: unknown) =>
    app.request(
      env.PUBLIC_APP_URL + path,
      {
        method: 'POST',
        headers: { Origin: env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
  const get = (path: string, cookie?: string) =>
    app.request(env.PUBLIC_APP_URL + path, cookie ? { headers: { cookie } } : {}, env);
  return { f, env, post, get };
}

/** A real free member (registered and activated) who has bought nothing. */
async function freeMemberCookie(context: Awaited<ReturnType<typeof fixture>>) {
  const registered = await context.post('/api/auth/shop/free-register', {
    displayName: 'Free learner',
    email: 'free@example.test',
    turnstileToken: 'fixture-pass',
  });
  expect(registered.status).toBe(200);
  const job = context.f.sqlite
    .prepare('SELECT payload_ciphertext FROM communication_job')
    .get() as {
    payload_ciphertext: string;
  };
  const link = new URL(
    await openCommunicationPayload(job.payload_ciphertext, context.env.BETTER_AUTH_SECRET),
  );
  const activated = await context.post('/api/auth/shop/activate', {
    token: link.searchParams.get('token'),
    password: 'fixture-password-123',
  });
  expect(activated.status).toBe(200);
  return activated.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

describe('public course outline', () => {
  it('lists titles and free-preview flags of a listed course without content or media', async () => {
    const { get } = await fixture();
    const response = await get('/api/public/courses/listed/outline');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      outline: {
        lessonCount: number;
        totalDurationSeconds: number;
        modules: Array<{ lessons: Array<Record<string, unknown>> }>;
      };
    };
    expect(body.outline.lessonCount).toBe(2);
    // Text lessons carry the time the classroom shows (the teacher's minutes, else the estimate
    // from the text), and the total adds them up.
    expect(body.outline.modules[0]?.lessons).toEqual([
      expect.objectContaining({
        id: 'listed-free',
        title: 'Lesson free',
        freePreview: true,
        durationSeconds: 180,
      }),
      expect.objectContaining({
        id: 'listed-paid',
        title: 'Lesson paid',
        freePreview: false,
        durationSeconds: 720,
      }),
    ]);
    expect(body.outline.totalDurationSeconds).toBe(900);
    expect(JSON.stringify(body)).not.toContain('Secret lesson body');
  });

  it('does not expose the outline of an unlisted course', async () => {
    const { get } = await fixture();
    expect((await get('/api/public/courses/hidden/outline')).status).toBe(404);
  });
});

describe('free-preview lessons', () => {
  it('requires sign-in', async () => {
    const { get } = await fixture();
    for (const path of [
      '/api/learning/courses/listed/preview/listed-free',
      '/api/learning/courses/listed/preview/listed-free/video-playback',
    ])
      expect((await get(path)).status).toBe(401);
  });

  it('opens only the flagged lesson of a listed course to a free member', async () => {
    const context = await fixture();
    const cookie = await freeMemberCookie(context);
    const free = await context.get('/api/learning/courses/listed/preview/listed-free', cookie);
    expect(free.status).toBe(200);
    await expect(free.json()).resolves.toMatchObject({
      lesson: { id: 'listed-free', hasVideo: false },
    });
    for (const path of [
      '/api/learning/courses/listed/preview/listed-paid',
      '/api/learning/courses/listed/preview/listed-paid/video-playback',
      '/api/learning/courses/hidden/preview/hidden-free',
      '/api/learning/courses/listed/preview/hidden-free',
    ])
      expect((await context.get(path, cookie)).status).toBe(403);
  });

  it('never unlocks the full lesson routes for a member who has not bought the course', async () => {
    const context = await fixture();
    const cookie = await freeMemberCookie(context);
    for (const lesson of ['listed-free', 'listed-paid'])
      expect(
        (await context.get(`/api/learning/courses/listed/lessons/${lesson}/video-playback`, cookie))
          .status,
      ).toBe(403);
  });
});

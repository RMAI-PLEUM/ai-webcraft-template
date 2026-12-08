import { parseRuntimeConfig } from '@lms/config';
import {
  COMMUNITY_POST_MAX_LENGTH,
  COMMUNITY_REPLY_MAX_LENGTH,
  type CommunityFeedResponse,
  type CommunityPost,
  type CommunityReply,
} from '@lms/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../app';
import { createActivation, createAuth, initializeProvisionedAccount } from '../auth/better-auth';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';

const SECRET_TEXT = 'Fixture announcement only entitled members may read';
const DAY = 86_400_000;

const databases: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.sqlite.close()));

type Role = 'student' | 'admin' | 'super_admin';
interface FixtureUser {
  cookie: string;
  id: string;
}

async function fixture() {
  const f = communicationTestDatabase();
  databases.push(f);
  const env: Bindings = {
    APP_ENV: 'local',
    APP_NAME: 'Community Fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: f.database,
    BETTER_AUTH_SECRET: 'local-only-community-fixture-secret-32-chars',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    DEV_PROVISION_KEY: 'local-only-community-fixture-key',
    LOG_LEVEL: 'error',
  };
  const config = parseRuntimeConfig(env);
  const auth = createAuth(f.database, config);
  const origin = config.publicAppUrl.origin;

  async function request(path: string, method = 'GET', payload?: unknown, cookie = '') {
    return app.request(
      `${origin}${path}`,
      {
        method,
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      },
      env,
    );
  }

  async function user(email: string, name: string, role: Role = 'student'): Promise<FixtureUser> {
    const { user } = await auth.api.createUser({ body: { email, name, role } });
    await initializeProvisionedAccount(f.database, { userId: user.id, displayName: name });
    const token = await createActivation(f.database, config, user);
    const activated = await request('/api/auth/shop/activate', 'POST', {
      token,
      password: 'fixture-password',
    });
    expect(activated.status).toBe(200);
    const cookie = activated.headers
      .getSetCookie()
      .map((part) => part.split(';')[0])
      .join('; ');
    return { id: user.id, cookie };
  }

  const now = new Date().toISOString();
  const courseId = crypto.randomUUID();
  f.sqlite
    .prepare(
      `INSERT INTO course (id, slug, title, status, visibility, created_at, updated_at)
       VALUES (?, 'fixture-course', 'Fixture course', 'PUBLISHED', 'LISTED', ?, ?)`,
    )
    .run(courseId, now, now);

  function grant(
    userId: string,
    options: { expiresAt?: string | null; startsAt?: string; status?: string } = {},
  ) {
    const startsAt = options.startsAt ?? new Date(Date.now() - 30 * DAY).toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO entitlement
         (id, user_id, resource_type, resource_id, source_type, source_id, status, starts_at,
          expires_at, granted_at, created_at, updated_at)
         VALUES (?, ?, 'COURSE', ?, 'MANUAL', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        userId,
        courseId,
        crypto.randomUUID(),
        options.status ?? 'ACTIVE',
        startsAt,
        options.expiresAt ?? null,
        startsAt,
        startsAt,
        startsAt,
      );
  }

  function blockUser(userId: string) {
    const startsAt = new Date(Date.now() - DAY).toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO access_block
         (id, user_id, scope_type, status, reason, starts_at, created_at, updated_at)
         VALUES (?, ?, 'USER', 'ACTIVE', 'Fixture block', ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), userId, startsAt, startsAt, startsAt);
  }

  const teacher = await user('teacher@example.test', 'Kru Fixture', 'admin');
  const memberA = await user('member.a@example.test', 'Anong Fixture');
  grant(memberA.id);
  const memberB = await user('member.b@example.test', 'Boon Fixture');
  grant(memberB.id);

  return { ...f, request, user, grant, blockUser, teacher, memberA, memberB };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function post(f: Fixture, author: FixtureUser, body: string): Promise<CommunityPost> {
  const response = await f.request('/api/community/posts', 'POST', { body }, author.cookie);
  expect(response.status).toBe(201);
  return json<CommunityPost>(response);
}

async function reply(
  f: Fixture,
  author: FixtureUser,
  postId: string,
  body: string,
): Promise<CommunityReply> {
  const response = await f.request(
    `/api/community/posts/${postId}/replies`,
    'POST',
    { body },
    author.cookie,
  );
  expect(response.status).toBe(201);
  return json<CommunityReply>(response);
}

async function feed(f: Fixture, viewer: FixtureUser): Promise<CommunityFeedResponse> {
  const response = await f.request('/api/community/posts', 'GET', undefined, viewer.cookie);
  expect(response.status).toBe(200);
  return json<CommunityFeedResponse>(response);
}

const endpoints: Array<{
  name: string;
  method: string;
  path: (ids: { postId: string; replyId: string }) => string;
  payload?: unknown;
}> = [
  { name: 'GET feed', method: 'GET', path: () => '/api/community/posts' },
  {
    name: 'POST post',
    method: 'POST',
    path: () => '/api/community/posts',
    payload: { body: 'Unauthorized attempt' },
  },
  {
    name: 'POST reply',
    method: 'POST',
    path: ({ postId }) => `/api/community/posts/${postId}/replies`,
    payload: { body: 'Unauthorized reply' },
  },
  {
    name: 'DELETE post',
    method: 'DELETE',
    path: ({ postId }) => `/api/community/posts/${postId}`,
  },
  {
    name: 'DELETE reply',
    method: 'DELETE',
    path: ({ postId, replyId }) => `/api/community/posts/${postId}/replies/${replyId}`,
  },
  {
    name: 'POST pin',
    method: 'POST',
    path: ({ postId }) => `/api/community/posts/${postId}/pin`,
    payload: { pinned: true },
  },
];

describe('community authorization boundaries', () => {
  it.each(endpoints)(
    '$name rejects anonymous, unentitled and expired callers without leaking content',
    async (endpoint) => {
      const f = await fixture();
      const seeded = await post(f, f.teacher, SECRET_TEXT);
      const seededReply = await reply(f, f.memberA, seeded.id, `${SECRET_TEXT} (reply)`);
      const ids = { postId: seeded.id, replyId: seededReply.id };
      const noEntitlement = await f.user('no.course@example.test', 'Chai Fixture');
      const expired = await f.user('expired@example.test', 'Dao Fixture');
      f.grant(expired.id, {
        startsAt: new Date(Date.now() - 60 * DAY).toISOString(),
        expiresAt: new Date(Date.now() - DAY).toISOString(),
      });

      const cases: Array<[string, number]> = [
        ['', 401],
        [noEntitlement.cookie, 403],
        [expired.cookie, 403],
      ];
      for (const [cookie, status] of cases) {
        const response = await f.request(
          endpoint.path(ids),
          endpoint.method,
          endpoint.payload,
          cookie,
        );
        expect(response.status).toBe(status);
        const text = await response.text();
        expect(text).not.toContain(SECRET_TEXT);
        expect(text).not.toContain('Kru Fixture');
      }

      // Nothing changed: the seeded post and reply are still live and unpinned.
      const after = await feed(f, f.memberA);
      expect(after.posts).toHaveLength(1);
      expect(after.posts[0]).toMatchObject({ body: SECRET_TEXT, pinned: false });
      expect(after.posts[0]!.replies).toHaveLength(1);
    },
  );

  it('denies not-started, revoked, suspended and blocked entitlements', async () => {
    const f = await fixture();
    const future = await f.user('future@example.test', 'Ekk Fixture');
    f.grant(future.id, { startsAt: new Date(Date.now() + DAY).toISOString() });
    const revoked = await f.user('revoked@example.test', 'Fon Fixture');
    f.grant(revoked.id, { status: 'REVOKED' });
    const suspended = await f.user('suspended@example.test', 'Gun Fixture');
    f.grant(suspended.id, { status: 'SUSPENDED' });
    const blocked = await f.user('blocked@example.test', 'Ham Fixture');
    f.grant(blocked.id);
    f.blockUser(blocked.id);
    for (const caller of [future, revoked, suspended, blocked]) {
      const response = await f.request('/api/community/posts', 'GET', undefined, caller.cookie);
      expect(response.status).toBe(403);
    }
  });

  it('rejects cross-site mutations', async () => {
    const f = await fixture();
    const response = await app.request(
      'http://localhost:5173/api/community/posts',
      {
        method: 'POST',
        headers: {
          Origin: 'https://attacker.example.com',
          'Content-Type': 'application/json',
          Cookie: f.memberA.cookie,
        },
        body: JSON.stringify({ body: 'Cross-site post' }),
      },
      {
        APP_ENV: 'local',
        APP_NAME: 'Community Fixture',
        AUTH_PASSWORD_ONLY_ENABLED: 'true',
        DB: f.database,
        BETTER_AUTH_SECRET: 'local-only-community-fixture-secret-32-chars',
        PUBLIC_APP_URL: 'http://localhost:5173',
        RESOURCE_NAMESPACE: 'course-shop-local',
        TURNSTILE_MODE: 'test',
        TURNSTILE_SECRET_KEY: 'fixture-only-key',
        DEV_PROVISION_KEY: 'local-only-community-fixture-key',
        LOG_LEVEL: 'error',
      } satisfies Bindings,
    );
    expect(response.status).toBe(403);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM community_post').get()).toEqual({ n: 0 });
  });
});

describe('community feed for entitled members', () => {
  it('lets an entitled member list, post, reply and delete their own content', async () => {
    const f = await fixture();
    const created = await post(f, f.memberA, '  Hello <b>class</b>  ');
    expect(created).toMatchObject({
      author: { displayName: 'Anong Fixture', id: f.memberA.id, isTeacher: false },
      body: 'Hello <b>class</b>',
      canDelete: true,
      canPin: false,
      pinned: false,
      replies: [],
    });
    const answer = await reply(f, f.memberA, created.id, '  Thanks  ');
    expect(answer).toMatchObject({ body: 'Thanks', canDelete: true });

    const listed = await feed(f, f.memberA);
    expect(listed.viewer).toEqual({
      displayName: 'Anong Fixture',
      id: f.memberA.id,
      isTeacher: false,
    });
    expect(listed.posts).toHaveLength(1);
    expect(listed.posts[0]!.replies.map((item) => item.body)).toEqual(['Thanks']);

    const deletedReply = await f.request(
      `/api/community/posts/${created.id}/replies/${answer.id}`,
      'DELETE',
      undefined,
      f.memberA.cookie,
    );
    expect(deletedReply.status).toBe(204);
    expect((await feed(f, f.memberA)).posts[0]!.replies).toEqual([]);

    const deletedPost = await f.request(
      `/api/community/posts/${created.id}`,
      'DELETE',
      undefined,
      f.memberA.cookie,
    );
    expect(deletedPost.status).toBe(204);
    expect((await feed(f, f.memberA)).posts).toEqual([]);
    // Soft delete: the row is kept for moderation history.
    expect(
      f.sqlite
        .prepare('SELECT deleted_at IS NOT NULL AS gone FROM community_post WHERE id = ?')
        .get(created.id),
    ).toEqual({ gone: 1 });
  });

  it("forbids members from deleting others' content and from pinning", async () => {
    const f = await fixture();
    const owned = await post(f, f.memberA, 'Post by A');
    const answer = await reply(f, f.memberA, owned.id, 'Reply by A');

    const asSeenByB = await feed(f, f.memberB);
    expect(asSeenByB.posts[0]).toMatchObject({ canDelete: false, canPin: false });
    expect(asSeenByB.posts[0]!.replies[0]).toMatchObject({ canDelete: false });

    expect(
      (await f.request(`/api/community/posts/${owned.id}`, 'DELETE', undefined, f.memberB.cookie))
        .status,
    ).toBe(403);
    expect(
      (
        await f.request(
          `/api/community/posts/${owned.id}/replies/${answer.id}`,
          'DELETE',
          undefined,
          f.memberB.cookie,
        )
      ).status,
    ).toBe(403);
    for (const member of [f.memberA, f.memberB]) {
      expect(
        (
          await f.request(
            `/api/community/posts/${owned.id}/pin`,
            'POST',
            { pinned: true },
            member.cookie,
          )
        ).status,
      ).toBe(403);
    }
    const after = await feed(f, f.memberA);
    expect(after.posts[0]).toMatchObject({ body: 'Post by A', pinned: false });
    expect(after.posts[0]!.replies).toHaveLength(1);
  });

  it('lets the teacher post as teacher, pin to the top and delete any content', async () => {
    const f = await fixture();
    const announcement = await post(f, f.teacher, 'Welcome, class');
    expect(announcement.author).toEqual({
      displayName: 'Kru Fixture',
      id: f.teacher.id,
      isTeacher: true,
    });
    expect(announcement).toMatchObject({ canDelete: true, canPin: true });
    const older = await post(f, f.memberA, 'Member question');
    const newest = await post(f, f.memberB, 'Newest member post');
    const answer = await reply(f, f.memberB, older.id, 'Member reply');
    const teacherReply = await reply(f, f.teacher, older.id, 'Teacher reply');
    expect(teacherReply.author.isTeacher).toBe(true);

    expect((await feed(f, f.memberA)).posts.map((item) => item.id)).toEqual([
      newest.id,
      older.id,
      announcement.id,
    ]);

    const pinned = await f.request(
      `/api/community/posts/${announcement.id}/pin`,
      'POST',
      { pinned: true },
      f.teacher.cookie,
    );
    expect(pinned.status).toBe(200);
    expect(await json<CommunityPost>(pinned)).toMatchObject({ id: announcement.id, pinned: true });

    const memberView = await feed(f, f.memberA);
    expect(memberView.posts.map((item) => item.id)).toEqual([announcement.id, newest.id, older.id]);
    expect(memberView.posts[0]).toMatchObject({
      author: { isTeacher: true },
      canDelete: false,
      canPin: false,
      pinned: true,
    });
    expect(memberView.posts[2]!.replies.map((item) => item.body)).toEqual([
      'Member reply',
      'Teacher reply',
    ]);

    const teacherView = await feed(f, f.teacher);
    expect(teacherView.viewer.isTeacher).toBe(true);
    expect(teacherView.posts.every((item) => item.canDelete && item.canPin)).toBe(true);

    expect(
      (
        await f.request(
          `/api/community/posts/${older.id}/replies/${answer.id}`,
          'DELETE',
          undefined,
          f.teacher.cookie,
        )
      ).status,
    ).toBe(204);
    expect(
      (await f.request(`/api/community/posts/${newest.id}`, 'DELETE', undefined, f.teacher.cookie))
        .status,
    ).toBe(204);
    const after = await feed(f, f.memberA);
    expect(after.posts.map((item) => item.id)).toEqual([announcement.id, older.id]);
    expect(after.posts[1]!.replies.map((item) => item.body)).toEqual(['Teacher reply']);

    const unpinned = await f.request(
      `/api/community/posts/${announcement.id}/pin`,
      'POST',
      { pinned: false },
      f.teacher.cookie,
    );
    expect(unpinned.status).toBe(200);
    expect((await feed(f, f.memberA)).posts.map((item) => item.id)).toEqual([
      older.id,
      announcement.id,
    ]);
  });

  it('lets a teacher with no course entitlement read and write', async () => {
    const f = await fixture();
    const owner = await f.user('owner@example.test', 'Owner Fixture', 'super_admin');
    await post(f, owner, 'Owner note');
    expect((await feed(f, owner)).viewer).toMatchObject({ isTeacher: true });
  });

  it('rejects empty, whitespace-only, over-length and malformed bodies', async () => {
    const f = await fixture();
    const target = await post(f, f.memberA, 'Target');
    const invalid: Array<[string, unknown]> = [
      ['/api/community/posts', { body: '' }],
      ['/api/community/posts', { body: '   \n\t ' }],
      ['/api/community/posts', { body: 'x'.repeat(COMMUNITY_POST_MAX_LENGTH + 1) }],
      ['/api/community/posts', { body: 42 }],
      ['/api/community/posts', { body: 'ok', extra: true }],
      ['/api/community/posts', {}],
      [`/api/community/posts/${target.id}/replies`, { body: '' }],
      [
        `/api/community/posts/${target.id}/replies`,
        { body: 'x'.repeat(COMMUNITY_REPLY_MAX_LENGTH + 1) },
      ],
    ];
    for (const [path, payload] of invalid) {
      expect((await f.request(path, 'POST', payload, f.memberA.cookie)).status).toBe(400);
    }
    expect(
      (
        await f.request(
          `/api/community/posts/${target.id}/pin`,
          'POST',
          { pinned: 'yes' },
          f.teacher.cookie,
        )
      ).status,
    ).toBe(400);
    // Exactly at the limit (after trimming) is accepted.
    await post(f, f.memberA, ` ${'x'.repeat(COMMUNITY_POST_MAX_LENGTH)} `);
    await reply(f, f.memberA, target.id, 'y'.repeat(COMMUNITY_REPLY_MAX_LENGTH));
    expect((await feed(f, f.memberA)).posts).toHaveLength(2);
  });

  it('returns 404 for replies, deletes and pins on missing or deleted posts', async () => {
    const f = await fixture();
    const gone = await post(f, f.memberA, 'Soon deleted');
    const answer = await reply(f, f.memberA, gone.id, 'Attached reply');
    expect(
      (await f.request(`/api/community/posts/${gone.id}`, 'DELETE', undefined, f.memberA.cookie))
        .status,
    ).toBe(204);
    for (const postId of [gone.id, crypto.randomUUID()]) {
      expect(
        (
          await f.request(
            `/api/community/posts/${postId}/replies`,
            'POST',
            { body: 'Late reply' },
            f.memberA.cookie,
          )
        ).status,
      ).toBe(404);
      expect(
        (await f.request(`/api/community/posts/${postId}`, 'DELETE', undefined, f.teacher.cookie))
          .status,
      ).toBe(404);
      expect(
        (
          await f.request(
            `/api/community/posts/${postId}/pin`,
            'POST',
            { pinned: true },
            f.teacher.cookie,
          )
        ).status,
      ).toBe(404);
    }
    expect(
      (
        await f.request(
          `/api/community/posts/${gone.id}/replies/${answer.id}`,
          'DELETE',
          undefined,
          f.teacher.cookie,
        )
      ).status,
    ).toBe(404);
  });
});

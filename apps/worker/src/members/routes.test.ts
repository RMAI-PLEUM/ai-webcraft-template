import { afterEach, describe, expect, it } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';
import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import { createAuth, createActivation, initializeProvisionedAccount } from '../auth/better-auth';
import { openCommunicationPayload, sha256 } from '../auth/security';
import { validAvatar } from './routes';
import type { Bindings } from '../types';

const databases: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.sqlite.close()));
async function fixture() {
  const f = communicationTestDatabase();
  databases.push(f);
  const env: Bindings = {
    APP_ENV: 'local',
    APP_NAME: 'Members Fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: f.database,
    BETTER_AUTH_SECRET: 'local-only-members-fixture-secret-32-characters',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
    DEV_PROVISION_KEY: 'local-only-member-fixture-key',
  };
  const config = parseRuntimeConfig(env);
  const auth = createAuth(f.database, config);
  async function request(
    path: string,
    method = 'GET',
    payload?: unknown,
    cookie = '',
    origin = config.publicAppUrl.origin,
  ) {
    return app.request(
      `${config.publicAppUrl.origin}${path}`,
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
  async function user(email: string, role: 'student' | 'admin' | 'super_admin' = 'student') {
    const { user } = await auth.api.createUser({ body: { email, name: 'Fixture Person', role } });
    await initializeProvisionedAccount(f.database, {
      userId: user.id,
      displayName: 'Fixture Person',
    });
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
    return { id: user.id, email, cookie };
  }
  const admin = await user('admin@example.test', 'admin');
  const student = await user('student@example.test');
  const courseId = crypto.randomUUID();
  f.sqlite
    .prepare(
      `INSERT INTO course (id, slug, title, status, visibility, created_at, updated_at)
    VALUES (?, 'fixture-course', 'Fixture course', 'PUBLISHED', 'LISTED', ?, ?)`,
    )
    .run(courseId, new Date().toISOString(), new Date().toISOString());
  async function share() {
    const result = await request(
      '/api/admin/members/invitations',
      'POST',
      { courseId },
      admin.cookie,
    );
    expect(result.status).toBe(201);
    const invitation = (await result.json()) as { id: string; url: string };
    return {
      ...invitation,
      token: new URLSearchParams(new URL(invitation.url).hash.slice(1)).get('i')!,
    };
  }
  return { ...f, auth, request, user, admin, student, share, courseId, env };
}
describe('real-auth member and invitation boundaries', () => {
  it('changes only the authenticated student password, rotates sessions and audits the subject', async () => {
    const f = await fixture();
    const adminCredential = f.sqlite
      .prepare("SELECT password FROM account WHERE userId=? AND providerId='credential'")
      .get(f.admin.id);
    const profile = f.sqlite.prepare('SELECT * FROM profile WHERE user_id=?').get(f.student.id);
    const second = await f.request('/api/auth/sign-in/email', 'POST', {
      email: f.student.email,
      password: 'fixture-password',
    });
    expect(second.status).toBe(200);
    const secondCookie = second.headers
      .getSetCookie()
      .map((part) => part.split(';')[0])
      .join('; ');
    const changed = await f.request(
      '/api/auth/change-password',
      'POST',
      { currentPassword: 'fixture-password', newPassword: '123456', revokeOtherSessions: true },
      f.student.cookie,
    );
    expect(changed.status).toBe(200);
    const replacementCookie = changed.headers
      .getSetCookie()
      .map((part) => part.split(';')[0])
      .join('; ');
    expect((await f.request('/api/account/me', 'GET', undefined, f.student.cookie)).status).toBe(
      401,
    );
    expect((await f.request('/api/account/me', 'GET', undefined, secondCookie)).status).toBe(401);
    const self = await f.request('/api/account/me', 'GET', undefined, replacementCookie);
    expect(self.status).toBe(200);
    expect(((await self.json()) as { account: { role: string } }).account.role).toBe('student');
    expect(
      (
        await f.request('/api/auth/sign-in/email', 'POST', {
          email: f.student.email,
          password: 'fixture-password',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await f.request('/api/auth/sign-in/email', 'POST', {
          email: f.student.email,
          password: '123456',
        })
      ).status,
    ).toBe(200);
    expect(
      f.sqlite
        .prepare("SELECT password FROM account WHERE userId=? AND providerId='credential'")
        .get(f.admin.id),
    ).toEqual(adminCredential);
    expect(f.sqlite.prepare('SELECT * FROM profile WHERE user_id=?').get(f.student.id)).toEqual(
      profile,
    );
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
    expect(
      f.sqlite
        .prepare(
          "SELECT actor_user_id,subject_user_id,outcome FROM security_audit_event WHERE event_type='PASSWORD_CHANGED'",
        )
        .get(),
    ).toEqual({ actor_user_id: f.student.id, subject_user_id: f.student.id, outcome: 'SUCCESS' });
  });
  it('rejects missing auth, wrong password, short password and cross-origin before any credential change', async () => {
    const f = await fixture();
    const credentials = f.sqlite.prepare('SELECT * FROM account').all();
    const body = {
      currentPassword: 'fixture-password',
      newPassword: 'fixture-new-password',
      revokeOtherSessions: true,
    };
    expect((await f.request('/api/auth/change-password', 'POST', body)).status).toBe(401);
    expect(
      (
        await f.request(
          '/api/auth/change-password',
          'POST',
          { ...body, currentPassword: 'incorrect' },
          f.student.cookie,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await f.request(
          '/api/auth/change-password',
          'POST',
          { ...body, newPassword: '12345' },
          f.student.cookie,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await f.request(
          '/api/auth/change-password',
          'POST',
          body,
          f.student.cookie,
          'https://attacker.test',
        )
      ).status,
    ).toBe(403);
    expect(f.sqlite.prepare('SELECT * FROM account').all()).toEqual(credentials);
  });
  it('blocks inactive accounts before changing the credential', async () => {
    const f = await fixture();
    const credentials = f.sqlite.prepare('SELECT * FROM account').all();
    f.sqlite
      .prepare("UPDATE app_account SET status='SECURITY_BLOCKED' WHERE user_id=?")
      .run(f.student.id);
    expect(
      (
        await f.request(
          '/api/auth/change-password',
          'POST',
          {
            currentPassword: 'fixture-password',
            newPassword: 'fixture-new-password',
            revokeOtherSessions: true,
          },
          f.student.cookie,
        )
      ).status,
    ).toBe(403);
    expect(f.sqlite.prepare('SELECT * FROM account').all()).toEqual(credentials);
  });
  it('limits repeated password guesses per authenticated account', async () => {
    const f = await fixture();
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await f.request(
            '/api/auth/change-password',
            'POST',
            {
              currentPassword: 'incorrect',
              newPassword: 'fixture-new-password',
              revokeOtherSessions: true,
            },
            f.student.cookie,
          )
        ).status,
      ).toBeOneOf([400, 429]);
    }
    expect(
      (
        await f.request(
          '/api/auth/change-password',
          'POST',
          {
            currentPassword: 'fixture-password',
            newPassword: 'fixture-new-password',
            revokeOtherSessions: true,
          },
          f.student.cookie,
        )
      ).status,
    ).toBe(429);
    expect(
      f.sqlite.prepare("SELECT count FROM app_rate_limit WHERE scope='AUTH_CHANGE_PASSWORD'").get()
        ?.count,
    ).toBe(6);
  });
  it('requires a live account for self data and Admin for member directory', async () => {
    const f = await fixture();
    const avatar = `data:image/png;base64,${btoa('\x89PNG\r\n\x1a\nfixture')}`;
    f.sqlite
      .prepare(`UPDATE profile SET username=?, image_ref=?, joined_from=? WHERE user_id=?`)
      .run('student-fixture', avatar, 'email invite', f.student.id);
    expect((await f.request('/api/members/me')).status).toBe(401);
    expect((await f.request('/api/admin/members', 'GET', undefined, f.student.cookie)).status).toBe(
      403,
    );
    const response = await f.request('/api/admin/members', 'GET', undefined, f.admin.cookie);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const data = (await response.json()) as {
      members: Array<{
        email: string;
        username: string | null;
        avatar: string | null;
        joinedFrom: string | null;
      }>;
      total: number;
    };
    expect(data.total).toBe(1);
    expect(data.members.map((m) => m.email)).toEqual([f.student.email]);
    expect(data.members[0]).toMatchObject({
      username: 'student-fixture',
      avatar,
      joinedFrom: 'email invite',
    });
    expect(JSON.stringify(data)).not.toMatch(/password|token|ipAddress|session|twoFactor/i);

    f.sqlite.prepare('UPDATE profile SET joined_from=NULL WHERE user_id=?').run(f.student.id);
    const purchasedAt = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO entitlement
         (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_at,updated_at)
         VALUES (?,?, 'COURSE', ?, 'PURCHASE', ?, 'ACTIVE', ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        f.student.id,
        f.courseId,
        'purchase-source-fixture',
        purchasedAt,
        purchasedAt,
        purchasedAt,
        purchasedAt,
      );
    const inferred = (await (
      await f.request('/api/admin/members', 'GET', undefined, f.admin.cookie)
    ).json()) as { members: Array<{ joinedFrom: string | null }> };
    expect(inferred.members[0]?.joinedFrom).toBe('website');
  });
  it('shares only an active member public profile and activity with signed-in members', async () => {
    const f = await fixture();
    const viewer = await f.user('viewer@example.test');
    const at = new Date().toISOString();
    f.sqlite
      .prepare(
        `UPDATE profile SET display_name='Public Learner', username='public-learner',
         bio='Learning every day', joined_from='website' WHERE user_id=?`,
      )
      .run(f.student.id);
    f.sqlite
      .prepare(
        `INSERT INTO learning_domain_event
         (id, event_type, user_id, course_id, dedupe_key, occurred_at)
         VALUES (?, 'COURSE_STARTED', ?, ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), f.student.id, f.courseId, 'public-profile-event', at);

    expect((await f.request(`/api/members/${f.student.id}/public`)).status).toBe(401);
    const response = await f.request(
      `/api/members/${f.student.id}/public`,
      'GET',
      undefined,
      viewer.cookie,
    );
    expect(response.status).toBe(200);
    const data = (await response.json()) as {
      profile: { displayName: string; username: string | null };
      activity: Array<{ count: number; day: string }>;
    };
    expect(data.profile).toMatchObject({
      displayName: 'Public Learner',
      username: 'public-learner',
    });
    expect(data.activity).toHaveLength(1);
    expect(data.activity[0]?.count).toBe(1);
    expect(JSON.stringify(data)).not.toMatch(/email|joinedFrom|summary|percent/i);
  });
  it('does not expose inactive member profiles', async () => {
    const f = await fixture();
    f.sqlite.prepare("UPDATE app_account SET status='DISABLED' WHERE user_id=?").run(f.student.id);
    expect(
      (await f.request(`/api/members/${f.student.id}/public`, 'GET', undefined, f.admin.cookie))
        .status,
    ).toBe(404);
  });
  it('keeps exact learning percentages owner-only, including direct API access', async () => {
    const f = await fixture();
    const owner = await f.user('owner@example.test', 'super_admin');
    expect((await f.request(`/api/admin/users/${f.student.id}/learning`)).status).toBe(401);
    expect(
      (
        await f.request(
          `/api/admin/users/${f.student.id}/learning`,
          'GET',
          undefined,
          f.admin.cookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(
          `/api/admin/users/${f.student.id}/learning`,
          'GET',
          undefined,
          f.student.cookie,
        )
      ).status,
    ).toBe(403);
    const response = await f.request(
      `/api/admin/users/${f.student.id}/learning`,
      'GET',
      undefined,
      owner.cookie,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ courses: [], userId: f.student.id });
  });
  it('bounds pagination and treats search wildcards literally', async () => {
    const f = await fixture();
    expect(
      (await f.request('/api/admin/members?page=-1', 'GET', undefined, f.admin.cookie)).status,
    ).toBe(400);
    const data = (await (
      await f.request('/api/admin/members?q=%25', 'GET', undefined, f.admin.cookie)
    ).json()) as { total: number };
    expect(data.total).toBe(0);
  });
  it('updates only the session-owned profile and preserves credentials/role/grants', async () => {
    const f = await fixture();
    const credentials = f.sqlite.prepare('SELECT * FROM account').all();
    const adminProfile = f.sqlite.prepare('SELECT * FROM profile WHERE user_id=?').get(f.admin.id);
    const patch = { firstName: 'ชื่อใหม่', lastName: 'นามสกุล', bio: 'ประวัติจริง' };
    expect(
      (
        await f.request(
          '/api/members/me',
          'PATCH',
          patch,
          f.student.cookie,
          'https://attacker.test',
        )
      ).status,
    ).toBe(403);
    expect(
      (await f.request('/api/members/me', 'PATCH', { ...patch, role: 'admin' }, f.student.cookie))
        .status,
    ).toBe(400);
    expect((await f.request('/api/members/me', 'PATCH', patch, f.student.cookie)).status).toBe(200);
    const self = (await (
      await f.request('/api/members/me', 'GET', undefined, f.student.cookie)
    ).json()) as { profile: { displayName: string } };
    expect(self.profile.displayName).toBe('ชื่อใหม่ นามสกุล');
    expect(f.sqlite.prepare('SELECT * FROM account').all()).toEqual(credentials);
    expect(f.sqlite.prepare('SELECT * FROM profile WHERE user_id=?').get(f.admin.id)).toEqual(
      adminProfile,
    );
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
  });
  it('rejects external, SVG, malformed and oversized avatars; accepts/removes bounded raster', async () => {
    const f = await fixture();
    const patch = { firstName: 'Test', lastName: '', bio: '' };
    for (const avatar of [
      'https://example.test/track.png',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:image/jpeg;base64,YmFk',
      `data:image/png;base64,${'A'.repeat(180001)}`,
    ])
      expect(
        (await f.request('/api/members/me', 'PATCH', { ...patch, avatar }, f.student.cookie))
          .status,
      ).toBe(400);
    const avatar = `data:image/png;base64,${btoa('\x89PNG\r\n\x1a\nfixture')}`;
    expect(validAvatar(avatar)).toBe(true);
    expect(
      (await f.request('/api/members/me', 'PATCH', { ...patch, avatar }, f.student.cookie)).status,
    ).toBe(200);
    expect(
      f.sqlite.prepare('SELECT image_ref FROM profile WHERE user_id=?').get(f.student.id)
        ?.image_ref,
    ).toBe(avatar);
    expect(
      (await f.request('/api/members/me', 'PATCH', { ...patch, avatar: null }, f.student.cookie))
        .status,
    ).toBe(200);
    expect(
      f.sqlite.prepare('SELECT image_ref FROM profile WHERE user_id=?').get(f.student.id)
        ?.image_ref,
    ).toBeNull();
  });
  it('activity is self-only meaningful events grouped in Bangkok, with honest empty state', async () => {
    const f = await fixture();
    const at = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO learning_domain_event (id, event_type, user_id, course_id, dedupe_key, occurred_at)
      VALUES (?, 'COURSE_STARTED', ?, ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), f.student.id, f.courseId, 'member-event', at);
    const self = (await (
      await f.request('/api/members/me', 'GET', undefined, f.student.cookie)
    ).json()) as { activity: Array<{ day: string; count: number }> };
    expect(self.activity).toHaveLength(1);
    expect(self.activity[0]?.count).toBe(1);
    const admin = (await (
      await f.request('/api/members/me', 'GET', undefined, f.admin.cookie)
    ).json()) as { activity: unknown[] };
    expect(admin.activity).toEqual([]);
  });
  it('email invite creates a pending student with only the selected course, replay keeps one grant/token/job', async () => {
    const f = await fixture();
    const payload = {
      email: 'new@example.test',
      firstName: 'New',
      lastName: 'Learner',
      courseId: f.courseId,
      requestId: crypto.randomUUID(),
    };
    expect(
      (await f.request('/api/admin/members/invite-email', 'POST', payload, f.student.cookie))
        .status,
    ).toBe(403);
    const result = await f.request(
      '/api/admin/members/invite-email',
      'POST',
      payload,
      f.admin.cookie,
    );
    expect(result.status).toBe(200);
    const data = (await result.json()) as { userId: string; accountState: string };
    expect(data.accountState).toBe('PENDING_ACTIVATION');
    expect(
      (await f.request('/api/admin/members/invite-email', 'POST', payload, f.admin.cookie)).status,
    ).toBe(200);
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement WHERE user_id=?').get(data.userId)?.n,
    ).toBe(1);
    expect(
      f.sqlite.prepare('SELECT joined_from FROM profile WHERE user_id=?').get(data.userId)
        ?.joined_from,
    ).toBe('email invite');
    expect(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM activation_token WHERE user_id=?')
        .get(data.userId)?.n,
    ).toBe(1);
    expect(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM communication_job WHERE recipient_user_id=?')
        .get(data.userId)?.n,
    ).toBe(1);
    const activationJob = f.sqlite
      .prepare('SELECT payload_ciphertext FROM communication_job WHERE recipient_user_id=?')
      .get(data.userId) as { payload_ciphertext: string };
    expect(
      JSON.parse(
        await openCommunicationPayload(activationJob.payload_ciphertext, f.env.BETTER_AUTH_SECRET),
      ),
    ).toMatchObject({
      version: 2,
      courses: [{ id: f.courseId, title: 'Fixture course' }],
    });
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM account WHERE userId=?').get(data.userId)?.n,
    ).toBe(0);
  });
  it('existing email invite preserves credential and sends Course Unlocked, no new Activation', async () => {
    const f = await fixture();
    const tokens = f.sqlite.prepare('SELECT * FROM activation_token').all();
    const accounts = f.sqlite.prepare('SELECT * FROM account').all();
    const payload = {
      email: f.student.email,
      firstName: 'Ignored',
      lastName: 'Rename',
      courseId: f.courseId,
      requestId: crypto.randomUUID(),
    };
    expect(
      (await f.request('/api/admin/members/invite-email', 'POST', payload, f.admin.cookie)).status,
    ).toBe(200);
    expect(f.sqlite.prepare('SELECT * FROM activation_token').all()).toEqual(tokens);
    expect(f.sqlite.prepare('SELECT * FROM account').all()).toEqual(accounts);
    expect(
      f.sqlite
        .prepare("SELECT COUNT(*) AS n FROM communication_job WHERE kind='COURSE_UNLOCKED'")
        .get()?.n,
    ).toBe(1);
    const unlockedJob = f.sqlite
      .prepare("SELECT payload_ciphertext FROM communication_job WHERE kind='COURSE_UNLOCKED'")
      .get() as { payload_ciphertext: string };
    expect(
      JSON.parse(
        await openCommunicationPayload(unlockedJob.payload_ciphertext, f.env.BETTER_AUTH_SECRET),
      ),
    ).toEqual({
      version: 2,
      courseIds: [f.courseId],
      courses: [{ id: f.courseId, title: 'Fixture course' }],
    });
  });
  it('rejects reuse of an email invitation intent with changed recipient before mutation', async () => {
    const f = await fixture();
    const payload = {
      email: 'intent@example.test',
      lastName: '',
      courseId: f.courseId,
      requestId: crypto.randomUUID(),
    };
    expect(
      (await f.request('/api/admin/members/invite-email', 'POST', payload, f.admin.cookie)).status,
    ).toBe(200);
    expect(
      (
        await f.request(
          '/api/admin/members/invite-email',
          'POST',
          { ...payload, email: 'other@example.test' },
          f.admin.cookie,
        )
      ).status,
    ).toBe(409);
    expect(
      f.sqlite.prepare('SELECT id FROM "user" WHERE email=?').get('other@example.test'),
    ).toBeUndefined();
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(1);
  });
  it.each([false, true])(
    'resumes a durable pending claim (missing account state=%s) without duplicating access or mail',
    async (missingAccountState) => {
      const f = await fixture();
      const shared = await f.share();
      const { user } = await f.auth.api.createUser({
        body: { email: 'partial@example.test', name: 'Partial', role: 'student' },
      });
      await initializeProvisionedAccount(f.database, { userId: user.id, displayName: 'Partial' });
      if (missingAccountState) {
        f.sqlite.prepare('DELETE FROM profile WHERE user_id=?').run(user.id);
        f.sqlite.prepare('DELETE FROM app_account WHERE user_id=?').run(user.id);
      }
      f.sqlite
        .prepare(
          'INSERT INTO member_invitation_claim (invitation_id, email, claimed_at, user_id) VALUES (?, ?, ?, ?)',
        )
        .run(shared.id, user.email, new Date().toISOString(), user.id);
      f.sqlite.prepare('UPDATE member_invitation SET uses=1, max_uses=1 WHERE id=?').run(shared.id);
      const payload = {
        token: shared.token,
        email: user.email,
        firstName: 'Partial',
        lastName: '',
        turnstileToken: 'local-turnstile-pass',
      };
      expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
      expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
      expect(
        f.sqlite
          .prepare(
            'SELECT completed_at, lease_until FROM member_invitation_claim WHERE invitation_id=?',
          )
          .get(shared.id)?.completed_at,
      ).toBeTruthy();
      expect(
        f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement WHERE user_id=?').get(user.id)?.n,
      ).toBe(1);
      expect(
        f.sqlite
          .prepare('SELECT COUNT(*) AS n FROM communication_job WHERE recipient_user_id=?')
          .get(user.id)?.n,
      ).toBe(1);
      expect(
        f.sqlite.prepare('SELECT COUNT(*) AS n FROM account WHERE userId=?').get(user.id)?.n,
      ).toBe(0);
    },
  );
  it('bounds capacity atomically, keeps completed claims replayable, and leaves no lease', async () => {
    const f = await fixture();
    const shared = await f.share();
    f.sqlite.prepare('UPDATE member_invitation SET max_uses=1 WHERE id=?').run(shared.id);
    const payload = {
      token: shared.token,
      email: 'capacity@example.test',
      firstName: 'First',
      lastName: '',
      turnstileToken: 'local-turnstile-pass',
    };
    expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
    expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
    expect(
      (await f.request('/api/members/join', 'POST', { ...payload, email: 'overflow@example.test' }))
        .status,
    ).toBe(404);
    expect(
      f.sqlite.prepare('SELECT id FROM "user" WHERE email=?').get('overflow@example.test'),
    ).toBeUndefined();
    expect(
      f.sqlite.prepare('SELECT uses FROM member_invitation WHERE id=?').get(shared.id)?.uses,
    ).toBe(1);
    expect(
      f.sqlite
        .prepare('SELECT lease_until FROM member_invitation_claim WHERE invitation_id=?')
        .get(shared.id)?.lease_until,
    ).toBeNull();
  });
  it('share enrollment requires valid challenge/origin/link, keeps token hash and grants only bound course', async () => {
    const f = await fixture();
    const shared = await f.share();
    expect(shared.url).toContain('/i#i=');
    expect(shared.token).toHaveLength(22);
    expect(f.sqlite.prepare('SELECT token_hash FROM member_invitation').get()?.token_hash).not.toBe(
      shared.token,
    );
    const payload = {
      token: shared.token,
      email: 'shared@example.test',
      firstName: 'Shared',
      lastName: 'Learner',
      turnstileToken: 'local-turnstile-pass',
    };
    expect(
      (await f.request('/api/members/join', 'POST', { ...payload, turnstileToken: 'bad' })).status,
    ).toBe(403);
    expect(
      (await f.request('/api/members/join', 'POST', payload, '', 'https://attacker.test')).status,
    ).toBe(403);
    expect(
      (await f.request('/api/members/join', 'POST', { ...payload, courseId: crypto.randomUUID() }))
        .status,
    ).toBe(400);
    expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
    expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
    const newUser = f.sqlite
      .prepare('SELECT id, role FROM "user" WHERE email=?')
      .get(payload.email)!;
    expect(newUser.role).toBe('student');
    expect(
      f.sqlite.prepare('SELECT status FROM app_account WHERE user_id=?').get(String(newUser.id))
        ?.status,
    ).toBe('PENDING_ACTIVATION');
    expect(
      f.sqlite
        .prepare('SELECT resource_id FROM entitlement WHERE user_id=?')
        .get(String(newUser.id))?.resource_id,
    ).toBe(f.courseId);
    expect(
      f.sqlite.prepare('SELECT joined_from FROM profile WHERE user_id=?').get(String(newUser.id))
        ?.joined_from,
    ).toBe('invite link');
    expect(f.sqlite.prepare('SELECT uses FROM member_invitation').get()?.uses).toBe(1);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(1);
    expect(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM activation_token WHERE user_id=?')
        .get(String(newUser.id))?.n,
    ).toBe(1);
  });
  it('keeps legacy 43-character invitation links usable', async () => {
    const f = await fixture();
    const shared = await f.share();
    const legacyToken = 'L'.repeat(43);
    f.sqlite
      .prepare('UPDATE member_invitation SET token_hash=? WHERE id=?')
      .run(await sha256(legacyToken), shared.id);
    const response = await f.request('/api/members/join', 'POST', {
      token: legacyToken,
      email: 'legacy-link@example.test',
      firstName: '',
      lastName: '',
      turnstileToken: 'local-turnstile-pass',
    });
    expect(response.status).toBe(202);
    expect(
      f.sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM entitlement e JOIN "user" u ON u.id=e.user_id
           WHERE u.email='legacy-link@example.test'
           AND e.resource_type='COURSE' AND e.resource_id=?`,
        )
        .get(f.courseId)?.n,
    ).toBe(1);
  });
  it('email knowledge alone cannot grant an existing account; its own signed-in session can', async () => {
    const f = await fixture();
    const shared = await f.share();
    const payload = {
      token: shared.token,
      email: f.student.email,
      firstName: 'X',
      lastName: '',
      turnstileToken: 'local-turnstile-pass',
    };
    expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
    expect((await f.request('/api/members/join', 'POST', payload, f.admin.cookie)).status).toBe(
      202,
    );
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
    expect((await f.request('/api/members/join', 'POST', payload, f.student.cookie)).status).toBe(
      202,
    );
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(1);
  });
  it('lets an invited pending learner request activation with email only while keeping access unusable', async () => {
    const f = await fixture();
    const shared = await f.share();
    const { user } = await f.auth.api.createUser({
      body: { email: 'imported-pending@example.test', name: 'Imported Profile', role: 'student' },
    });
    await initializeProvisionedAccount(f.database, {
      userId: user.id,
      displayName: 'Imported Profile',
    });
    f.sqlite
      .prepare(`UPDATE profile SET first_name='Imported', last_name='Profile' WHERE user_id=?`)
      .run(user.id);
    const payload = {
      token: shared.token,
      email: user.email,
      firstName: '',
      lastName: '',
      turnstileToken: 'local-turnstile-pass',
    };
    expect((await f.request('/api/members/join', 'POST', payload)).status).toBe(202);
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement WHERE user_id=?').get(user.id)?.n,
    ).toBe(1);
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM activation_token WHERE user_id=?').get(user.id)
        ?.n,
    ).toBe(1);
    expect(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM communication_job WHERE recipient_user_id=?')
        .get(user.id)?.n,
    ).toBe(1);
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM account WHERE userId=?').get(user.id)?.n,
    ).toBe(0);
    expect(
      f.sqlite.prepare('SELECT status FROM app_account WHERE user_id=?').get(user.id)?.status,
    ).toBe('PENDING_ACTIVATION');
    expect(
      f.sqlite.prepare('SELECT first_name,last_name FROM profile WHERE user_id=?').get(user.id),
    ).toEqual({ first_name: 'Imported', last_name: 'Profile' });
  });
  it('expired/revoked/full invites reject enrollment, revocation preserves previous grants', async () => {
    const f = await fixture();
    const shared = await f.share();
    const payload = {
      token: shared.token,
      email: f.student.email,
      firstName: 'X',
      lastName: '',
      turnstileToken: 'local-turnstile-pass',
    };
    expect((await f.request('/api/members/join', 'POST', payload, f.student.cookie)).status).toBe(
      202,
    );
    const before = f.sqlite.prepare('SELECT * FROM entitlement').all();
    expect(
      (
        await f.request(
          `/api/admin/members/invitations/${shared.id}/revoke`,
          'POST',
          {},
          f.admin.cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await f.request('/api/members/join', 'POST', { ...payload, email: 'later@example.test' }))
        .status,
    ).toBe(404);
    expect(f.sqlite.prepare('SELECT * FROM entitlement').all()).toEqual(before);
    const expired = await f.share();
    f.sqlite
      .prepare('UPDATE member_invitation SET expires_at=? WHERE id=?')
      .run('2000-01-01T00:00:00Z', expired.id);
    expect(
      (await f.request('/api/members/join', 'POST', { ...payload, token: expired.token })).status,
    ).toBe(404);
    const full = await f.share();
    f.sqlite.prepare('UPDATE member_invitation SET uses=max_uses WHERE id=?').run(full.id);
    expect(
      (await f.request('/api/members/join', 'POST', { ...payload, token: full.token })).status,
    ).toBe(404);
  });
});

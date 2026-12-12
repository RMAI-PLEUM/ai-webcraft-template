import type { Hono } from 'hono';
import { z } from 'zod';
import {
  createAuth,
  createActivation,
  courseUnlockedCommunicationPayload,
  ensureProvisionedAccount,
  enqueueCommunication,
} from '../auth/better-auth';
import { createManualGrant } from '../access/repository';
import { requirePermission, sessionFor, type AppContext } from '../auth/routes';
import {
  clientIp,
  enforceRateLimit,
  generateInviteToken,
  requireTurnstile,
  sha256,
} from '../auth/security';
import { normalizeEmail } from '../auth/policy';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import { validAvatar } from './avatar';
import { recordIdSchema } from '../ids';

export { validAvatar } from './avatar';

const profileInput = z
  .object({
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().max(60),
    bio: z.string().trim().max(500),
    // A small raster image, not a remote URL, SVG or arbitrary media identifier.
    avatar: z.string().max(180_000).nullable().optional(),
  })
  .strict();
const enrollmentInput = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{22,256}$/),
    email: z.email().max(254),
    firstName: z.string().trim().max(60).default(''),
    lastName: z.string().trim().max(60).default(''),
    turnstileToken: z.string().min(1).max(2048),
  })
  .strict();
const emailInviteInput = z
  .object({
    email: z.email().max(254),
    firstName: z.string().trim().max(60).default(''),
    lastName: z.string().trim().max(60),
    courseId: recordIdSchema,
    requestId: z.uuid(),
  })
  .strict();
function body<T>(result: { data?: T; success: boolean }): T {
  if (!result.success)
    throw new AppError(
      'INVALID_REQUEST',
      'ข้อมูลไม่ถูกต้อง กรุณาตรวจแล้วลองใหม่',
      400,
      'validation',
    );
  return result.data as T;
}
function sameOrigin(context: AppContext) {
  if (context.req.header('Origin') !== context.get('config').publicAppUrl.origin)
    throw new AppError('ORIGIN_DENIED', 'ต้องส่งคำขอจากเว็บไซต์นี้', 403, 'authorization');
}
async function audit(
  context: AppContext,
  actor: string,
  event: string,
  subject: string | null = null,
) {
  await context.env.DB.prepare(
    `INSERT INTO security_audit_event
    (id, actor_user_id, subject_user_id, event_type, outcome, request_id, metadata_json, occurred_at)
    VALUES (?, ?, ?, ?, 'SUCCESS', ?, '{}', ?)`,
  )
    .bind(
      crypto.randomUUID(),
      actor,
      subject,
      event,
      context.get('requestId'),
      new Date().toISOString(),
    )
    .run();
}
async function publishedCourse(context: AppContext, id: string) {
  const course = await context.env.DB.prepare(
    "SELECT id FROM course WHERE id = ? AND status = 'PUBLISHED'",
  )
    .bind(id)
    .first();
  if (!course)
    throw new AppError('COURSE_UNAVAILABLE', 'เลือกคอร์สที่เผยแพร่แล้ว', 400, 'validation');
}
async function grantInvite(
  context: AppContext,
  actorId: string,
  userId: string,
  courseId: string,
  sourceId: string,
) {
  await createManualGrant(
    context.env.DB,
    {
      userId,
      courseId,
      sourceId,
      startsAt: new Date().toISOString(),
      expiresAt: null,
    },
    {
      actorUserId: actorId,
      reason: 'Administrator course invitation accepted by learner.',
      requestId: context.get('requestId'),
    },
  );
}

export function registerMemberRoutes(app: Hono<AppEnvironment>) {
  app.use('/api/members/*', async (context, next) => {
    await next();
    context.header('Cache-Control', 'no-store, private');
    context.header('Referrer-Policy', 'no-referrer');
    context.header('X-Robots-Tag', 'noindex, nofollow');
  });
  app.use('/api/admin/members*', async (context, next) => {
    await next();
    context.header('Cache-Control', 'no-store, private');
  });
  app.get('/api/members/me', async (context) => {
    const session = await sessionFor(context, createAuth(context.env.DB, context.get('config')));
    const profile = await context.env.DB.prepare(
      `SELECT display_name AS displayName, first_name AS firstName,
      last_name AS lastName, username, bio, joined_at AS joinedAt, image_ref AS avatar FROM profile WHERE user_id = ?`,
    )
      .bind(session.user.id)
      .first();
    // Immutable meaningful learning transitions, not inferred browsing history or fabricated streaks.
    const activity = await context.env.DB.prepare(
      `SELECT strftime('%Y-%m-%d', occurred_at, '+7 hours') AS day,
      COUNT(*) AS count FROM learning_domain_event WHERE user_id = ? AND occurred_at >= ?
      GROUP BY day ORDER BY day`,
    )
      .bind(session.user.id, new Date(Date.now() - 190 * 86400_000).toISOString())
      .all();
    const summary = await context.env.DB.prepare(
      `SELECT COUNT(*) AS started,
      COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completed
      FROM lesson_progress WHERE user_id = ?`,
    )
      .bind(session.user.id)
      .first();
    const safeProfile = profile && {
      ...profile,
      avatar:
        typeof profile.avatar === 'string' && validAvatar(profile.avatar) ? profile.avatar : null,
    };
    return context.json({
      profile: safeProfile,
      summary,
      activity: activity.results,
      timeZone: 'Asia/Bangkok',
    });
  });
  app.get('/api/members/:userId/public', async (context) => {
    await sessionFor(context, createAuth(context.env.DB, context.get('config')));
    const userId = body(z.string().trim().min(1).max(200).safeParse(context.req.param('userId')));
    const profile = await context.env.DB.prepare(
      `SELECT p.display_name AS displayName, p.first_name AS firstName,
      p.last_name AS lastName, p.username, p.bio, p.joined_at AS joinedAt,
      p.image_ref AS avatar
      FROM profile p JOIN app_account a ON a.user_id = p.user_id
      WHERE p.user_id = ? AND a.status = 'ACTIVE'`,
    )
      .bind(userId)
      .first<{
        avatar: string | null;
        bio: string | null;
        displayName: string;
        firstName: string | null;
        joinedAt: string;
        lastName: string | null;
        username: string | null;
      }>();
    if (!profile) {
      throw new AppError('PROFILE_NOT_FOUND', 'ไม่พบโปรไฟล์สมาชิก', 404, 'validation');
    }
    const activity = await context.env.DB.prepare(
      `SELECT strftime('%Y-%m-%d', occurred_at, '+7 hours') AS day,
      COUNT(*) AS count FROM learning_domain_event WHERE user_id = ? AND occurred_at >= ?
      GROUP BY day ORDER BY day`,
    )
      .bind(userId, new Date(Date.now() - 190 * 86400_000).toISOString())
      .all<{ count: number; day: string }>();
    return context.json({
      profile: {
        ...profile,
        avatar: profile.avatar && validAvatar(profile.avatar) ? profile.avatar : null,
      },
      activity: activity.results,
      timeZone: 'Asia/Bangkok',
    });
  });
  app.patch('/api/members/me', async (context) => {
    sameOrigin(context);
    const session = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'profile:update-self',
    );
    if (Number(context.req.header('Content-Length') ?? 0) > 190_000)
      throw new AppError('IMAGE_TOO_LARGE', 'รูปภาพใหญ่เกินไป', 400, 'validation');
    const text = await context.req.text();
    if (text.length > 190_000)
      throw new AppError('IMAGE_TOO_LARGE', 'รูปภาพใหญ่เกินไป', 400, 'validation');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text || '{}');
    } catch {
      parsed = null;
    }
    const input = body(profileInput.safeParse(parsed));
    if (input.avatar && !validAvatar(input.avatar))
      throw new AppError(
        'AVATAR_INVALID',
        'รองรับรูป JPEG, PNG หรือ WebP ขนาดเล็กเท่านั้น',
        400,
        'validation',
      );
    await enforceRateLimit(context.env.DB, 'PROFILE_EDIT', session.user.id, {
      limit: 20,
      windowSeconds: 900,
    });
    const result = await context.env.DB.prepare(
      `UPDATE profile SET first_name = ?, last_name = ?, display_name = ?, bio = ?,
      image_ref = CASE WHEN ? = 1 THEN ? ELSE image_ref END, updated_at = ? WHERE user_id = ?`,
    )
      .bind(
        input.firstName,
        input.lastName,
        `${input.firstName} ${input.lastName}`.trim(),
        input.bio,
        input.avatar === undefined ? 0 : 1,
        input.avatar ?? null,
        new Date().toISOString(),
        session.user.id,
      )
      .run();
    if (!result.meta.changes)
      throw new AppError('PROFILE_NOT_FOUND', 'ไม่พบโปรไฟล์', 404, 'validation');
    await audit(context, session.user.id, 'PROFILE_UPDATED', session.user.id);
    return context.json({ updated: true });
  });
  app.get('/api/admin/members', async (context) => {
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    const page = body(
      z.coerce
        .number()
        .int()
        .min(1)
        .max(500)
        .safeParse(context.req.query('page') ?? '1'),
    );
    const q = (context.req.query('q') ?? '')
      .trim()
      .slice(0, 120)
      .replace(/[\\%_]/g, '\\$&');
    const search = `%${q}%`;
    const where = `u.role = 'student' AND (u.email LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')`;
    const total = await context.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM "user" u JOIN app_account a ON a.user_id=u.id
      JOIN profile p ON p.user_id=u.id WHERE ${where}`,
    )
      .bind(search, search)
      .first<{ total: number }>();
    const members = await context.env.DB.prepare(
      `SELECT u.id, u.email, p.display_name AS displayName, p.username,
      CASE WHEN p.image_ref LIKE 'data:image/%' THEN p.image_ref ELSE NULL END AS avatar,
      a.status, p.joined_at AS joinedAt,
      COALESCE(
        p.joined_from,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM entitlement source_entitlement
            WHERE source_entitlement.user_id = u.id
              AND source_entitlement.source_type = 'PURCHASE'
          ) THEN 'website'
          WHEN EXISTS (
            SELECT 1 FROM entitlement source_entitlement
            WHERE source_entitlement.user_id = u.id
              AND source_entitlement.source_type = 'MANUAL'
          ) THEN 'admin invite'
          ELSE NULL
        END
      ) AS joinedFrom
      FROM "user" u JOIN app_account a ON a.user_id=u.id JOIN profile p ON p.user_id=u.id
      WHERE ${where} ORDER BY p.joined_at DESC, u.id LIMIT 20 OFFSET ?`,
    )
      .bind(search, search, (page - 1) * 20)
      .all();
    return context.json({ members: members.results, total: total?.total ?? 0, page, pageSize: 20 });
  });
  app.post('/api/admin/members/invitations', async (context) => {
    sameOrigin(context);
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'access:manage',
    );
    const input = body(
      z
        .object({ courseId: recordIdSchema })
        .strict()
        .safeParse(await context.req.json().catch(() => null)),
    );
    await publishedCourse(context, input.courseId);
    await enforceRateLimit(context.env.DB, 'MEMBER_INVITE_CREATE', actor.user.id, {
      limit: 10,
      windowSeconds: 3600,
    });
    const token = generateInviteToken();
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    await context.env.DB.prepare(
      `INSERT INTO member_invitation (id, token_hash, created_by, course_id, created_at, expires_at, max_uses)
      VALUES (?, ?, ?, ?, ?, ?, 100)`,
    )
      .bind(
        id,
        await sha256(token),
        actor.user.id,
        input.courseId,
        new Date().toISOString(),
        expiresAt,
      )
      .run();
    await audit(context, actor.user.id, 'MEMBER_INVITATION_CREATED');
    const url = new URL('/i', context.get('config').publicAppUrl);
    url.hash = `i=${token}`;
    return context.json({ id, url: url.toString(), expiresAt, maxUses: 100 }, 201);
  });
  app.get('/api/admin/members/invitations', async (context) => {
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    const result = await context.env.DB.prepare(
      `SELECT i.id, i.expires_at AS expiresAt, i.revoked_at AS revokedAt,
      i.uses, i.max_uses AS maxUses, c.title AS courseTitle FROM member_invitation i JOIN course c ON c.id=i.course_id
      ORDER BY i.created_at DESC LIMIT 50`,
    ).all();
    return context.json({ invitations: result.results });
  });
  app.post('/api/admin/members/invite-email', async (context) => {
    sameOrigin(context);
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'access:manage',
    );
    const input = body(emailInviteInput.safeParse(await context.req.json().catch(() => null)));
    await publishedCourse(context, input.courseId);
    await enforceRateLimit(context.env.DB, 'MEMBER_EMAIL_INVITE', actor.user.id, {
      limit: 20,
      windowSeconds: 3600,
    });
    const email = normalizeEmail(input.email);
    const requestHash = await sha256(JSON.stringify({ ...input, email }));
    await context.env.DB.prepare(
      `INSERT OR IGNORE INTO member_email_invitation_intent
      (id, actor_user_id, request_hash, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind(input.requestId, actor.user.id, requestHash, new Date().toISOString())
      .run();
    const intent = await context.env.DB.prepare(
      'SELECT actor_user_id, request_hash FROM member_email_invitation_intent WHERE id = ?',
    )
      .bind(input.requestId)
      .first<{ actor_user_id: string; request_hash: string }>();
    if (intent?.actor_user_id !== actor.user.id || intent?.request_hash !== requestHash)
      throw new AppError(
        'INVITE_INTENT_CONFLICT',
        'คำเชิญเดิมเปลี่ยนข้อมูลไม่ได้ กรุณาเริ่มคำเชิญใหม่',
        409,
        'invariant',
      );
    let user = await context.env.DB.prepare(
      `SELECT u.id, u.role, a.status FROM "user" u
      LEFT JOIN app_account a ON a.user_id=u.id WHERE lower(u.email)=?`,
    )
      .bind(email)
      .first<{ id: string; role: string; status: string | null }>();
    const source = `email-invite:${input.requestId}`;
    if (
      user &&
      (user.role !== 'student' || !['ACTIVE', 'PENDING_ACTIVATION'].includes(user.status ?? ''))
    )
      throw new AppError(
        'MEMBER_UNAVAILABLE',
        'บัญชีนี้ไม่ใช่ผู้เรียนที่พร้อมรับคำเชิญ',
        409,
        'validation',
      );
    if (!user) {
      const name = `${input.firstName} ${input.lastName}`.trim() || email.split('@')[0]!;
      const created = await createAuth(context.env.DB, context.get('config')).api.createUser({
        body: { email, name, role: 'student' },
      });
      await ensureProvisionedAccount(context.env.DB, {
        userId: created.user.id,
        displayName: name,
      });
      await context.env.DB.prepare(
        'UPDATE profile SET first_name = ?, last_name = ? WHERE user_id = ?',
      )
        .bind(input.firstName, input.lastName, created.user.id)
        .run();
      user = { id: created.user.id, role: 'student', status: 'PENDING_ACTIVATION' };
    }
    await context.env.DB.prepare(
      `UPDATE profile SET joined_from = COALESCE(joined_from, 'email invite'), updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(new Date().toISOString(), user.id)
      .run();
    await grantInvite(context, actor.user.id, user.id, input.courseId, source);
    if (user.status === 'PENDING_ACTIVATION')
      await createActivation(
        context.env.DB,
        context.get('config'),
        { id: user.id, email },
        source,
        { courseIds: [input.courseId] },
      );
    else
      await enqueueCommunication(context.env.DB, context.get('config').betterAuthSecret, {
        email,
        kind: 'COURSE_UNLOCKED',
        userId: user.id,
        logicalKey: `${source}:communication`,
        payload: await courseUnlockedCommunicationPayload(context.env.DB, [input.courseId]),
      });
    await audit(context, actor.user.id, 'MEMBER_EMAIL_INVITED', user.id);
    return context.json({ invited: true, userId: user.id, accountState: user.status });
  });
  app.post('/api/admin/members/invitations/:id/revoke', async (context) => {
    sameOrigin(context);
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    const exists = await context.env.DB.prepare('SELECT id FROM member_invitation WHERE id = ?')
      .bind(context.req.param('id'))
      .first();
    if (!exists) throw new AppError('INVITATION_NOT_FOUND', 'ไม่พบลิงก์เชิญ', 404, 'validation');
    const revoked = await context.env.DB.prepare(
      'UPDATE member_invitation SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
    )
      .bind(new Date().toISOString(), context.req.param('id'))
      .run();
    if (revoked.meta.changes) await audit(context, actor.user.id, 'MEMBER_INVITATION_REVOKED');
    return context.json({ revoked: true });
  });
  app.post('/api/members/join', async (context) => {
    sameOrigin(context);
    const input = body(enrollmentInput.safeParse(await context.req.json().catch(() => null)));
    const ip = clientIp(context.req.raw);
    await requireTurnstile(context.get('config'), input.turnstileToken, ip);
    await enforceRateLimit(context.env.DB, 'MEMBER_JOIN_IP', ip, {
      limit: 10,
      windowSeconds: 3600,
    });
    const email = normalizeEmail(input.email);
    await enforceRateLimit(context.env.DB, 'MEMBER_JOIN_EMAIL', email, {
      limit: 4,
      windowSeconds: 15 * 60,
    });
    const invitation = await context.env.DB.prepare(
      `SELECT id, course_id AS courseId, created_by AS createdBy FROM member_invitation WHERE token_hash = ?
      AND revoked_at IS NULL AND expires_at > ?
      AND (uses < max_uses OR EXISTS (SELECT 1 FROM member_invitation_claim WHERE invitation_id = member_invitation.id AND email = ?))`,
    )
      .bind(await sha256(input.token), new Date().toISOString(), email)
      .first<{ id: string; courseId: string; createdBy: string }>();
    if (!invitation)
      throw new AppError(
        'INVITATION_UNAVAILABLE',
        'ลิงก์เชิญหมดอายุหรือใช้ไม่ได้ กรุณาขอลิงก์ใหม่จากผู้ดูแล',
        404,
        'validation',
      );
    await publishedCourse(context, invitation.courseId);
    // Existing learners must prove their own session; a submitted email alone grants nothing.
    const auth = createAuth(context.env.DB, context.get('config'));
    const previousClaim = await context.env.DB.prepare(
      'SELECT user_id, completed_at FROM member_invitation_claim WHERE invitation_id = ? AND email = ?',
    )
      .bind(invitation.id, email)
      .first<{ user_id: string | null; completed_at: string | null }>();
    let existing = await context.env.DB.prepare(
      'SELECT u.id, u.role, a.status FROM "user" u LEFT JOIN app_account a ON a.user_id = u.id WHERE lower(u.email) = ?',
    )
      .bind(email)
      .first<{ id: string; role: string; status: string | null }>();
    // Repair an interrupted provisioning batch only for this claim's durably associated identity.
    if (
      existing?.role === 'student' &&
      existing.status === null &&
      previousClaim?.user_id === existing.id
    ) {
      await ensureProvisionedAccount(context.env.DB, {
        userId: existing.id,
        displayName: `${input.firstName} ${input.lastName}`.trim(),
      });
      existing.status = 'PENDING_ACTIVATION';
    }
    // A pending learner may receive a fresh activation at their own email. The grant remains
    // unusable until that email link is consumed and the account becomes ACTIVE.
    const recoveringPending =
      existing?.status === 'PENDING_ACTIVATION' && previousClaim?.user_id === existing.id;
    const pendingStudent = existing?.role === 'student' && existing.status === 'PENDING_ACTIVATION';
    if (existing && !recoveringPending && !pendingStudent) {
      const authenticated = await auth.api.getSession({ headers: context.req.raw.headers });
      if (!authenticated || authenticated.user.id !== existing.id)
        return context.json({ accepted: true }, 202);
      const active = await sessionFor(context, auth);
      if (active.user.role !== 'student')
        throw new AppError('STUDENT_REQUIRED', 'ลิงก์นี้สำหรับผู้เรียน', 403, 'authorization');
    }
    if (previousClaim?.completed_at) return context.json({ accepted: true }, 202);
    if (
      existing &&
      (existing.role !== 'student' ||
        !['ACTIVE', 'PENDING_ACTIVATION'].includes(existing.status ?? ''))
    )
      throw new AppError('STUDENT_REQUIRED', 'ลิงก์นี้สำหรับผู้เรียน', 403, 'authorization');
    // Reserve capacity and deduplicate email atomically before any identity mutation.
    const now = new Date().toISOString();
    const leaseUntil = new Date(Date.now() + 60_000).toISOString();
    const reserved = await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO member_invitation_claim (invitation_id, email, claimed_at)
        SELECT id, ?, ? FROM member_invitation WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses`,
      ).bind(email, now, invitation.id, now),
      context.env.DB.prepare(
        `UPDATE member_invitation SET uses = (SELECT COUNT(*) FROM member_invitation_claim WHERE invitation_id = ?)
        WHERE id = ?`,
      ).bind(invitation.id, invitation.id),
      context.env.DB.prepare(
        `UPDATE member_invitation_claim SET lease_until = ?
        WHERE invitation_id = ? AND email = ? AND completed_at IS NULL
        AND (lease_until IS NULL OR lease_until < ?)
        AND EXISTS (SELECT 1 FROM member_invitation WHERE id = ? AND revoked_at IS NULL AND expires_at > ?)`,
      ).bind(leaseUntil, invitation.id, email, now, invitation.id, now),
    ]);
    if (!reserved[2]?.meta.changes) {
      const claim = await context.env.DB.prepare(
        'SELECT email FROM member_invitation_claim WHERE invitation_id = ? AND email = ?',
      )
        .bind(invitation.id, email)
        .first();
      if (!claim)
        throw new AppError(
          'INVITATION_UNAVAILABLE',
          'ลิงก์เชิญใช้ไม่ได้ กรุณาขอลิงก์ใหม่จากผู้ดูแล',
          404,
          'validation',
        );
      return context.json({ accepted: true }, 202);
    }
    try {
      if (!existing) {
        const name = `${input.firstName} ${input.lastName}`.trim() || 'นักเรียนใหม่';
        const { user } = await auth.api.createUser({ body: { email, name, role: 'student' } });
        await context.env.DB.prepare(
          'UPDATE member_invitation_claim SET user_id = ? WHERE invitation_id = ? AND email = ? AND lease_until = ?',
        )
          .bind(user.id, invitation.id, email, leaseUntil)
          .run();
        await ensureProvisionedAccount(context.env.DB, { userId: user.id, displayName: name });
        await context.env.DB.prepare(
          'UPDATE profile SET first_name = ?, last_name = ? WHERE user_id = ?',
        )
          .bind(input.firstName, input.lastName, user.id)
          .run();
        existing = { id: user.id, role: 'student', status: 'PENDING_ACTIVATION' };
      }
      await context.env.DB.prepare(
        `UPDATE profile SET joined_from = COALESCE(joined_from, 'invite link'), updated_at = ?
         WHERE user_id = ?`,
      )
        .bind(new Date().toISOString(), existing.id)
        .run();
      await grantInvite(
        context,
        invitation.createdBy,
        existing.id,
        invitation.courseId,
        `member-invite:${invitation.id}`,
      );
      if (existing.status === 'PENDING_ACTIVATION') {
        await createActivation(
          context.env.DB,
          context.get('config'),
          { id: existing.id, email },
          `member-invite:${invitation.id}:${existing.id}`,
          { courseIds: [invitation.courseId] },
        );
      } else
        await enqueueCommunication(context.env.DB, context.get('config').betterAuthSecret, {
          email,
          kind: 'COURSE_UNLOCKED',
          userId: existing.id,
          logicalKey: `member-invite:${invitation.id}:${existing.id}:communication`,
          payload: await courseUnlockedCommunicationPayload(context.env.DB, [invitation.courseId]),
        });
      await audit(context, existing.id, 'MEMBER_INVITATION_ACCEPTED', existing.id);
      await context.env.DB.prepare(
        'UPDATE member_invitation_claim SET completed_at = ?, lease_until = NULL WHERE invitation_id = ? AND email = ? AND lease_until = ?',
      )
        .bind(new Date().toISOString(), invitation.id, email, leaseUntil)
        .run();
    } catch (error) {
      await context.env.DB.prepare(
        'UPDATE member_invitation_claim SET lease_until = NULL WHERE invitation_id = ? AND email = ? AND lease_until = ?',
      )
        .bind(invitation.id, email, leaseUntil)
        .run();
      throw error;
    }
    // Do not expose account existence or change existing credentials/roles/grants.
    return context.json({ accepted: true }, 202);
  });
}

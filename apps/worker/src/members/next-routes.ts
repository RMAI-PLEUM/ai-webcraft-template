import type { Hono } from 'hono';
import { z } from 'zod';
import { createAuth } from '../auth/better-auth';
import { requirePermission, requireRecentAuth, roleFor } from '../auth/routes';
import { enforceRateLimit } from '../auth/security';
import { adminAccessSummary } from '../access/repository';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';

export function registerNextMemberRoutes(app: Hono<AppEnvironment>) {
  // /api/admin/next/* is guarded by registerCourseEditorRoutes before these handlers.
  app.get('/api/admin/next/members', async (context) => {
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    const parsed = z
      .object({
        q: z.string().max(160).default(''),
        page: z.coerce.number().int().min(1).max(100000).default(1),
      })
      .safeParse(context.req.query());
    if (!parsed.success)
      throw new AppError('INVALID_REQUEST', 'คำค้นหรือเลขหน้าไม่ถูกต้อง', 400, 'validation');
    const search = `%${parsed.data.q.trim()}%`,
      where = '(u.email LIKE ? OR p.display_name LIKE ?)';
    const count = await context.env.DB.prepare(
      `SELECT COUNT(*) total FROM "user" u JOIN app_account a ON a.user_id=u.id JOIN profile p ON p.user_id=u.id WHERE ${where}`,
    )
      .bind(search, search)
      .first<{ total: number }>();
    const members = await context.env.DB.prepare(
      `SELECT u.id,u.email,u.role,p.display_name displayName,p.username,a.status,p.joined_at joinedAt,
      CASE WHEN p.image_ref LIKE 'data:image/%' THEN p.image_ref ELSE NULL END avatar,
      COALESCE(p.joined_from,CASE
        WHEN EXISTS(SELECT 1 FROM entitlement e WHERE e.user_id=u.id AND e.source_type='PURCHASE') THEN 'website'
        WHEN EXISTS(SELECT 1 FROM entitlement e WHERE e.user_id=u.id AND e.source_type='MANUAL') THEN 'admin invite' ELSE NULL END) joinedFrom
      FROM "user" u JOIN app_account a ON a.user_id=u.id JOIN profile p ON p.user_id=u.id
      WHERE ${where} ORDER BY p.joined_at DESC,u.id LIMIT 20 OFFSET ?`,
    )
      .bind(search, search, (parsed.data.page - 1) * 20)
      .all();
    return context.json({
      members: members.results,
      total: count?.total ?? 0,
      page: parsed.data.page,
      pageSize: 20,
    });
  });
  app.get('/api/admin/next/overview', async (context) => {
    const row = await context.env.DB.prepare(
      `SELECT
      (SELECT COUNT(*) FROM "user" WHERE role='student') AS members,
      (SELECT COUNT(*) FROM app_account a JOIN "user" u ON u.id=a.user_id WHERE u.role='student' AND a.status='PENDING_ACTIVATION') AS pendingActivation,
      (SELECT COUNT(*) FROM course WHERE status!='ARCHIVED') AS courses`,
    ).first();
    return context.json(row);
  });
  app.get('/api/admin/next/members/:userId', async (context) => {
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    const id = context.req.param('userId');
    const member = await context.env.DB.prepare(
      `SELECT u.id,u.email,u.role,p.display_name AS displayName,p.username,p.bio,p.joined_at AS joinedAt,
      COALESCE(p.joined_from,CASE
        WHEN EXISTS(SELECT 1 FROM entitlement e WHERE e.user_id=u.id AND e.source_type='PURCHASE') THEN 'website'
        WHEN EXISTS(SELECT 1 FROM entitlement e WHERE e.user_id=u.id AND e.source_type='MANUAL') THEN 'admin invite'
        ELSE NULL END) AS joinedFrom,a.status,
      CASE WHEN p.image_ref LIKE 'data:image/%' THEN p.image_ref ELSE NULL END AS avatar,
      COALESCE(s.tier,'Standard') AS tier,
      (SELECT MAX(updatedAt) FROM session WHERE userId=u.id) AS lastActiveAt
      FROM "user" u JOIN app_account a ON a.user_id=u.id JOIN profile p ON p.user_id=u.id LEFT JOIN next_member_settings s ON s.user_id=u.id WHERE u.id=?`,
    )
      .bind(id)
      .first();
    if (!member) throw new AppError('MEMBER_NOT_FOUND', 'ไม่พบสมาชิก', 404, 'validation');
    return context.json({ member, access: await adminAccessSummary(context.env.DB, id) });
  });
  app.patch('/api/admin/next/members/:userId/tier', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    const parsed = z
      .object({ tier: z.string().trim().min(1).max(80) })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) throw new AppError('INVALID_REQUEST', 'กรุณาระบุ Tier', 400, 'validation');
    const id = context.req.param('userId');
    const target = await context.env.DB.prepare('SELECT id FROM "user" WHERE id=?')
      .bind(id)
      .first();
    if (!target) throw new AppError('MEMBER_NOT_FOUND', 'ไม่พบสมาชิก', 404, 'validation');
    await context.env.DB.batch([
      context.env.DB.prepare(
        'INSERT INTO next_member_settings(user_id,tier) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET tier=excluded.tier',
      ).bind(id, parsed.data.tier),
      context.env.DB.prepare(
        "INSERT INTO security_audit_event(id,actor_user_id,subject_user_id,event_type,outcome,request_id,metadata_json,occurred_at) VALUES(?,?,?,'MEMBER_TIER_CHANGED','SUCCESS',?,'{}',?)",
      ).bind(
        crypto.randomUUID(),
        actor.user.id,
        id,
        context.get('requestId'),
        new Date().toISOString(),
      ),
    ]);
    return context.json({ updated: true });
  });
  app.post('/api/admin/next/members/:userId/password-reset', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'security:manage-users');
    await requireRecentAuth(context, actor);
    const member = await context.env.DB.prepare('SELECT email,role FROM "user" WHERE id=?')
      .bind(context.req.param('userId'))
      .first<{ email: string; role: string }>();
    if (!member) throw new AppError('MEMBER_NOT_FOUND', 'ไม่พบสมาชิก', 404, 'validation');
    if (member.role !== 'student' && roleFor(actor) !== 'super_admin')
      throw new AppError('FORBIDDEN', 'ต้องใช้บัญชี Owner', 403, 'authorization');
    if (context.env.MAIL_SEND_ENABLED !== 'true')
      throw new AppError(
        'MAIL_DISABLED',
        'ยังไม่เปิดระบบส่งอีเมลในสภาพแวดล้อมนี้',
        409,
        'invariant',
      );
    await enforceRateLimit(context.env.DB, 'NEXT_PASSWORD_RESET', context.req.param('userId'), {
      limit: 3,
      windowSeconds: 3600,
    });
    await auth.api.requestPasswordReset({
      body: {
        email: member.email,
        redirectTo: new URL('/reset-password', context.get('config').publicAppUrl).toString(),
      },
    });
    await context.env.DB.prepare(
      "INSERT INTO security_audit_event(id,actor_user_id,subject_user_id,event_type,outcome,request_id,metadata_json,occurred_at) VALUES(?,?,?,'ADMIN_PASSWORD_RESET_REQUESTED','SUCCESS',?,'{}',?)",
    )
      .bind(
        crypto.randomUUID(),
        actor.user.id,
        context.req.param('userId'),
        context.get('requestId'),
        new Date().toISOString(),
      )
      .run();
    return context.json({ accepted: true });
  });
  app.post('/api/admin/next/members/:userId/close', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'security:super-admin',
    );
    await requireRecentAuth(context, actor);
    const parsed = z
      .object({
        typedConfirmation: z.literal('CLOSE ACCOUNT'),
        reason: z.string().trim().min(10).max(500),
      })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('INVALID_REQUEST', 'กรุณายืนยันการปิดบัญชี', 400, 'validation');
    const id = context.req.param('userId');
    const target = await context.env.DB.prepare('SELECT role FROM "user" WHERE id=?')
      .bind(id)
      .first<{ role: string }>();
    if (!target) throw new AppError('MEMBER_NOT_FOUND', 'ไม่พบสมาชิก', 404, 'validation');
    if (id === actor.user.id || target.role !== 'student')
      throw new AppError('FORBIDDEN', 'ปิดได้เฉพาะบัญชีนักเรียน', 403, 'authorization');
    const now = new Date().toISOString();
    await context.env.DB.batch([
      context.env.DB.prepare(
        "UPDATE app_account SET status='CLOSED',closed_at=?,updated_at=? WHERE user_id=?",
      ).bind(now, now, id),
      context.env.DB.prepare('DELETE FROM session WHERE userId=?').bind(id),
      context.env.DB.prepare(
        "INSERT INTO security_audit_event(id,actor_user_id,subject_user_id,event_type,outcome,request_id,metadata_json,occurred_at) VALUES(?,?,?,'MEMBER_ACCOUNT_CLOSED','SUCCESS',?,?,?)",
      ).bind(
        crypto.randomUUID(),
        actor.user.id,
        id,
        context.get('requestId'),
        JSON.stringify({ reason: parsed.data.reason }),
        now,
      ),
    ]);
    return context.json({ closed: true });
  });
}

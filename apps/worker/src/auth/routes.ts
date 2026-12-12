import type { Context, Hono } from 'hono';
import { z } from 'zod';

import { AppError } from '../errors';
import { deliverCommunications } from '../communication/delivery';
import type { AppEnvironment } from '../types';
import {
  createActivation,
  createAuth,
  freeRegistrationAllowed,
  initializeProvisionedAccount,
  type ShopAuth,
} from './better-auth';
import {
  can,
  isRecentAuthentication,
  isRole,
  normalizeEmail,
  type Permission,
  type Role,
} from './policy';
import {
  clientIp,
  enforceRateLimit,
  loginChallengeRequired,
  recordLoginOutcome,
  requireTurnstile,
  sha256,
} from './security';

export type AppContext = Context<AppEnvironment>;
export type AuthSession = NonNullable<Awaited<ReturnType<ShopAuth['api']['getSession']>>>;

const resendBody = z.object({ email: z.email(), turnstileToken: z.string().min(1) });
const activationProfileBody = z.object({ token: z.string().min(32).max(256) }).strict();
const recentAuthBody = z.object({
  password: z.string().min(1).max(128),
  totpCode: z
    .string()
    .regex(/^[0-9]{6}$/)
    .optional(),
});
const profileBody = z
  .object({
    bio: z.string().max(500).nullable().optional(),
    displayName: z.string().trim().min(1).max(120).optional(),
    locale: z.string().trim().max(35).nullable().optional(),
    timezone: z.string().trim().max(80).nullable().optional(),
    username: z
      .string()
      .trim()
      .min(3)
      .max(30)
      .regex(/^[a-z0-9_]+$/)
      .nullable()
      .optional(),
  })
  .refine((body) => Object.keys(body).length > 0);
const roleChangeBody = z.object({
  reason: z.string().trim().min(10).max(500),
  role: z.enum(['student', 'admin', 'super_admin']),
  typedConfirmation: z.literal('CHANGE ROLE'),
});
const securityStateBody = z.object({
  reason: z.string().trim().min(10).max(500),
  typedConfirmation: z.literal('CONFIRM SECURITY ACTION'),
});
const provisionBody = z.object({
  displayName: z.string().trim().min(1).max(120),
  email: z.email(),
  role: z.enum(['student', 'admin']).default('student'),
});

function parseBody<T>(result: { data?: T; success: boolean }): T {
  if (!result.success)
    throw new AppError('INVALID_REQUEST', 'The request is invalid', 400, 'validation');
  return result.data as T;
}

export async function sessionFor(context: AppContext, auth: ShopAuth): Promise<AuthSession> {
  const session = await auth.api.getSession({ headers: context.req.raw.headers });
  if (!session)
    throw new AppError('AUTHENTICATION_REQUIRED', 'Sign in is required', 401, 'authorization');
  const account = await context.env.DB.prepare('SELECT status FROM app_account WHERE user_id = ?')
    .bind(session.user.id)
    .first<{ status: string }>();
  if (account?.status !== 'ACTIVE') {
    throw new AppError(
      'ACCOUNT_NOT_ACTIVE',
      'This account cannot access the service',
      403,
      'authorization',
    );
  }
  return session;
}

export function roleFor(session: AuthSession): Role {
  const role = 'role' in session.user ? session.user.role : undefined;
  if (!isRole(role))
    throw new AppError('ROLE_INVALID', 'The account role is invalid', 403, 'authorization');
  return role;
}

export async function requirePermission(
  context: AppContext,
  auth: ShopAuth,
  permission: Permission,
): Promise<AuthSession> {
  const session = await sessionFor(context, auth);
  if (!can(roleFor(session), permission)) {
    throw new AppError(
      'FORBIDDEN',
      'You do not have permission for this action',
      403,
      'authorization',
    );
  }
  return session;
}

export async function requireRecentAuth(context: AppContext, session: AuthSession) {
  const role = roleFor(session);
  // ADR-0016: normal administrator actions use the authenticated session and RBAC.
  // Student-sensitive identity changes retain their existing password verification.
  if (context.get('config').passwordOnlyAuthentication && role !== 'student') return;
  const recent = await context.env.DB.prepare(
    'SELECT password_verified_at, mfa_verified_at FROM recent_auth WHERE session_id = ?',
  )
    .bind(session.session.id)
    .first<{ mfa_verified_at: string | null; password_verified_at: string }>();
  if (!isRecentAuthentication(recent?.password_verified_at ?? null, role)) {
    throw new AppError('RECENT_AUTH_REQUIRED', 'Please authenticate again', 403, 'authorization');
  }
  if (role === 'super_admin' && !isRecentAuthentication(recent?.mfa_verified_at ?? null, role)) {
    throw new AppError(
      'RECENT_MFA_REQUIRED',
      'A fresh authenticator code is required',
      403,
      'authorization',
    );
  }
}

async function audit(
  context: AppContext,
  eventType: string,
  outcome: 'DENIED' | 'FAILED' | 'SUCCESS',
  subjectUserId?: string,
  actorUserId?: string,
) {
  await context.env.DB.prepare(
    `INSERT INTO security_audit_event
     (id, actor_user_id, subject_user_id, event_type, outcome, request_id, ip_hash, metadata_json, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
  )
    .bind(
      crypto.randomUUID(),
      actorUserId ?? null,
      subjectUserId ?? null,
      eventType,
      outcome,
      context.get('requestId'),
      await sha256(clientIp(context.req.raw)),
      new Date().toISOString(),
    )
    .run();
}

export function registerAuthRoutes(app: Hono<AppEnvironment>) {
  app.post('/api/account/activation/profile', async (context) => {
    if (context.req.header('Origin') !== context.get('config').publicAppUrl.origin)
      throw new AppError(
        'ORIGIN_DENIED',
        'A same-origin request is required',
        403,
        'authorization',
      );
    const body = parseBody(
      activationProfileBody.safeParse(await context.req.json().catch(() => null)),
    );
    const tokenHash = await sha256(body.token);
    await enforceRateLimit(context.env.DB, 'ACTIVATION_PROFILE', clientIp(context.req.raw), {
      limit: 20,
      windowSeconds: 15 * 60,
    });
    const profile = await context.env.DB.prepare(
      `SELECT p.display_name AS displayName, p.first_name AS firstName,
       p.last_name AS lastName, p.bio,
       CASE WHEN at.source_key LIKE 'free-registration:%' THEN 1 ELSE 0 END AS freeRegistration,
       CASE WHEN p.image_ref LIKE 'data:image/%' THEN p.image_ref ELSE NULL END AS avatar,
       CASE WHEN length(trim(COALESCE(p.first_name,''))) > 0
         THEN 1 ELSE 0 END AS recovered
       FROM activation_token at
       JOIN app_account aa ON aa.user_id=at.user_id
       JOIN "user" u ON u.id=at.user_id
       JOIN profile p ON p.user_id=at.user_id
       WHERE at.token_hash=? AND at.purpose='ACCOUNT_ACTIVATION'
       AND at.used_at IS NULL AND at.invalidated_at IS NULL AND at.expires_at>?
       AND aa.status='PENDING_ACTIVATION' AND u.role='student'`,
    )
      .bind(tokenHash, new Date().toISOString())
      .first<{
        avatar: string | null;
        bio: string | null;
        displayName: string;
        firstName: string | null;
        lastName: string | null;
        recovered: number;
        freeRegistration: number;
      }>();
    if (!profile)
      throw new AppError(
        'ACTIVATION_INVALID',
        'The activation link is invalid or expired',
        400,
        'validation',
      );
    context.header('Cache-Control', 'no-store, private');
    context.header('Referrer-Policy', 'no-referrer');
    return context.json({
      profile: {
        avatar: profile.avatar,
        bio: profile.bio ?? '',
        displayName: profile.recovered ? profile.displayName : '',
        firstName: profile.firstName ?? '',
        lastName: profile.lastName ?? '',
      },
      recovered: profile.recovered === 1,
      freeRegistration: profile.freeRegistration === 1,
    });
  });

  app.post('/api/account/activation/resend', async (context) => {
    const body = parseBody(resendBody.safeParse(await context.req.json().catch(() => null)));
    const email = normalizeEmail(body.email);
    const ip = clientIp(context.req.raw);
    await requireTurnstile(context.get('config'), body.turnstileToken, ip);
    await enforceRateLimit(context.env.DB, 'ACTIVATION_RESEND', `${email}|${ip}`, {
      limit: 3,
      windowSeconds: 15 * 60,
    });
    const user = await context.env.DB.prepare(
      `SELECT u.id, u.email,
       EXISTS(SELECT 1 FROM activation_token at
         WHERE at.user_id=u.id AND at.source_key LIKE 'free-registration:%') AS free_registration
       FROM "user" u JOIN app_account aa ON aa.user_id = u.id
       WHERE lower(u.email) = ? AND aa.status = 'PENDING_ACTIVATION'`,
    )
      .bind(email)
      .first<{ email: string; id: string; free_registration: number }>();
    if (user) {
      if (user.free_registration === 1 && freeRegistrationAllowed(context.get('config'))) {
        const sourceKey = `free-registration:${user.id}:resend:${crypto.randomUUID()}`;
        await createActivation(context.env.DB, context.get('config'), user, sourceKey);
        await context.env.DB.prepare(
          `UPDATE communication_job
           SET status='FAILED', last_error_code='ACTIVATION_SUPERSEDED', delivery_review_required=1
           WHERE recipient_user_id=? AND kind='ACCOUNT_ACTIVATION'
             AND logical_key LIKE 'free-registration:%:communication'
             AND logical_key<>? AND status IN ('PENDING','FAILED','BLOCKED_PROVIDER_CONFIG')
             AND provider_accepted_at IS NULL
             AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
        )
          .bind(user.id, `${sourceKey}:communication`, new Date().toISOString())
          .run();
      } else {
        await createActivation(context.env.DB, context.get('config'), user);
      }
      await audit(context, 'ACTIVATION_RESENT', 'SUCCESS', user.id);
    }
    return context.json({
      message: "If this email has an account eligible for activation, we'll send new instructions.",
    });
  });

  app.post('/api/account/recent-auth', async (context) => {
    if (context.get('config').passwordOnlyAuthentication) {
      const auth = createAuth(context.env.DB, context.get('config'));
      const session = await sessionFor(context, auth);
      if (roleFor(session) !== 'student') {
        throw new AppError(
          'NOT_FOUND',
          'Administrator reauthentication is not used',
          404,
          'validation',
        );
      }
    }
    // Server API calls below do not execute Better Auth's HTTP-origin middleware.
    if (context.req.header('Origin') !== context.get('config').publicAppUrl.origin)
      throw new AppError(
        'ORIGIN_DENIED',
        'A same-origin request is required',
        403,
        'authorization',
      );
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await sessionFor(context, auth);
    const body = parseBody(recentAuthBody.safeParse(await context.req.json().catch(() => null)));
    // Match the existing sign-in attempt budget; scope to the genuine user, not a new session.
    await enforceRateLimit(context.env.DB, 'RECENT_AUTH', session.user.id, {
      limit: 10,
      windowSeconds: 15 * 60,
    });
    const role = roleFor(session);
    let mfaVerifiedAt: string | null = null;
    if (
      role === 'super_admin' &&
      (!('twoFactorEnabled' in session.user) ||
        session.user.twoFactorEnabled !== true ||
        !body.totpCode)
    ) {
      await audit(context, 'RECENT_AUTH_VERIFIED', 'FAILED', session.user.id, session.user.id);
      throw new AppError('MFA_REQUIRED', 'An authenticator code is required', 403, 'authorization');
    }
    try {
      const password = await auth.api.verifyPassword({
        body: { password: body.password },
        headers: context.req.raw.headers,
      });
      if (password.status !== true) throw new Error('PASSWORD_NOT_VERIFIED');
      if (role === 'super_admin') {
        await auth.api.verifyTOTP({
          body: { code: body.totpCode!, trustDevice: false },
          headers: context.req.raw.headers,
        });
        mfaVerifiedAt = new Date().toISOString();
      }
    } catch {
      await audit(context, 'RECENT_AUTH_VERIFIED', 'FAILED', session.user.id, session.user.id);
      throw new AppError(
        'RECENT_AUTH_REJECTED',
        'Fresh authentication could not be verified',
        403,
        'authorization',
      );
    }
    const now = new Date().toISOString();
    await context.env.DB.prepare(
      `INSERT INTO recent_auth (session_id, user_id, password_verified_at, mfa_verified_at, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         password_verified_at = excluded.password_verified_at,
         mfa_verified_at = excluded.mfa_verified_at`,
    )
      .bind(session.session.id, session.user.id, now, mfaVerifiedAt, now)
      .run();
    await audit(context, 'RECENT_AUTH_VERIFIED', 'SUCCESS', session.user.id, session.user.id);
    return context.json({ authenticatedAt: now });
  });

  app.get('/api/account/me', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await sessionFor(context, auth);
    const profile = await context.env.DB.prepare(
      `SELECT display_name, username, image_ref, bio, joined_at, locale, timezone
       FROM profile WHERE user_id = ?`,
    )
      .bind(session.user.id)
      .first();
    return context.json({
      account: {
        email: session.user.email,
        id: session.user.id,
        role: roleFor(session),
        passwordOnlyAuthentication: context.get('config').passwordOnlyAuthentication === true,
        twoFactorEnabled:
          'twoFactorEnabled' in session.user && session.user.twoFactorEnabled === true,
      },
      profile,
    });
  });

  app.patch('/api/profile', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'profile:update-self');
    const body = parseBody(profileBody.safeParse(await context.req.json().catch(() => null)));
    const current = await context.env.DB.prepare('SELECT * FROM profile WHERE user_id = ?')
      .bind(session.user.id)
      .first<Record<string, unknown>>();
    if (!current) throw new AppError('PROFILE_NOT_FOUND', 'Profile not found', 404, 'validation');
    await context.env.DB.prepare(
      `UPDATE profile SET display_name = ?, username = ?, bio = ?, locale = ?, timezone = ?, updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(
        body.displayName ?? current.display_name,
        body.username === undefined ? current.username : body.username,
        body.bio === undefined ? current.bio : body.bio,
        body.locale === undefined ? current.locale : body.locale,
        body.timezone === undefined ? current.timezone : body.timezone,
        new Date().toISOString(),
        session.user.id,
      )
      .run();
    return context.json({ updated: true });
  });

  app.get('/api/account/sessions', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const current = await sessionFor(context, auth);
    const sessions = await context.env.DB.prepare(
      `SELECT id, createdAt AS created_at, updatedAt AS updated_at, expiresAt AS expires_at,
              ipAddress AS ip_address, userAgent AS user_agent
       FROM session WHERE userId = ? ORDER BY updatedAt DESC`,
    )
      .bind(current.user.id)
      .all<{
        created_at: string;
        expires_at: string;
        id: string;
        ip_address: string | null;
        updated_at: string;
        user_agent: string | null;
      }>();
    return context.json({
      sessions: sessions.results.map((session) => ({
        ...session,
        current: session.id === current.session.id,
      })),
    });
  });

  app.delete('/api/account/sessions/:sessionId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const current = await sessionFor(context, auth);
    const result = await context.env.DB.prepare('DELETE FROM session WHERE id = ? AND userId = ?')
      .bind(context.req.param('sessionId'), current.user.id)
      .run();
    if (!result.meta.changes) {
      throw new AppError('SESSION_NOT_FOUND', 'Session not found', 404, 'validation');
    }
    await audit(context, 'SESSION_REVOKED', 'SUCCESS', current.user.id);
    return context.json({ revoked: true });
  });

  app.post('/api/account/sessions/revoke-others', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const current = await sessionFor(context, auth);
    await context.env.DB.prepare('DELETE FROM session WHERE userId = ? AND id != ?')
      .bind(current.user.id, current.session.id)
      .run();
    await audit(context, 'OTHER_SESSIONS_REVOKED', 'SUCCESS', current.user.id);
    return context.json({ revoked: true });
  });

  app.get('/api/admin/probe', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'security:manage-users');
    return context.json({ authorized: true, role: roleFor(session) });
  });

  app.post('/api/admin/accounts/provision', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'account:provision');
    const body = parseBody(provisionBody.safeParse(await context.req.json().catch(() => null)));
    const actorRole = roleFor(actor);
    if (body.role === 'admin' && actorRole !== 'super_admin') {
      throw new AppError(
        'SUPER_ADMIN_REQUIRED',
        'Only a super administrator may provision an administrator',
        403,
        'authorization',
      );
    }
    if (body.role === 'admin') await requireRecentAuth(context, actor);
    const created = await auth.api.createUser({
      body: {
        email: normalizeEmail(body.email),
        name: body.displayName,
        role: body.role,
      },
      headers: context.req.raw.headers,
    });
    await initializeProvisionedAccount(context.env.DB, {
      displayName: body.displayName,
      userId: created.user.id,
    });
    const activationToken = await createActivation(
      context.env.DB,
      context.get('config'),
      created.user,
    );
    await audit(context, 'ACCOUNT_PROVISIONED', 'SUCCESS', created.user.id);
    return context.json({
      accountState: 'PENDING_ACTIVATION',
      ...(context.get('config').environment === 'local' ? { activationToken } : {}),
      userId: created.user.id,
    });
  });

  app.get('/api/super-admin/probe', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'security:super-admin');
    if (
      !context.get('config').passwordOnlyAuthentication &&
      (!('twoFactorEnabled' in session.user) || session.user.twoFactorEnabled !== true)
    ) {
      throw new AppError(
        'MFA_ENROLLMENT_REQUIRED',
        'Super administrators must enable TOTP',
        403,
        'authorization',
      );
    }
    await requireRecentAuth(context, session);
    return context.json({ authorized: true, role: roleFor(session) });
  });

  app.post('/api/super-admin/accounts/:userId/role', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'security:super-admin');
    await requireRecentAuth(context, actor);
    const body = parseBody(roleChangeBody.safeParse(await context.req.json().catch(() => null)));
    const targetUserId = context.req.param('userId');
    if (body.role === 'super_admin' && !context.get('config').passwordOnlyAuthentication) {
      const target = await context.env.DB.prepare(
        'SELECT twoFactorEnabled FROM "user" WHERE id = ?',
      )
        .bind(targetUserId)
        .first<{ twoFactorEnabled: number }>();
      if (target?.twoFactorEnabled !== 1) {
        throw new AppError(
          'TARGET_MFA_REQUIRED',
          'TOTP must be enabled before granting super-admin access',
          409,
          'invariant',
        );
      }
    }
    await auth.api.setRole({
      body: { role: body.role, userId: targetUserId },
      headers: context.req.raw.headers,
    });
    await audit(context, 'ROLE_CHANGED', 'SUCCESS', targetUserId);
    return context.json({ updated: true });
  });

  app.post('/api/super-admin/accounts/:userId/security-block', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'security:super-admin');
    await requireRecentAuth(context, actor);
    parseBody(securityStateBody.safeParse(await context.req.json().catch(() => null)));
    const targetUserId = context.req.param('userId');
    const now = new Date().toISOString();
    await context.env.DB.batch([
      context.env.DB.prepare(
        `UPDATE app_account SET status = 'SECURITY_BLOCKED', security_blocked_at = ?, updated_at = ?
           WHERE user_id = ? AND status != 'CLOSED'`,
      ).bind(now, now, targetUserId),
      context.env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(targetUserId),
    ]);
    await audit(context, 'ACCOUNT_SECURITY_BLOCKED', 'SUCCESS', targetUserId);
    return context.json({ blocked: true });
  });

  app.post('/api/super-admin/accounts/:userId/restore-access', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'security:super-admin');
    await requireRecentAuth(context, actor);
    parseBody(securityStateBody.safeParse(await context.req.json().catch(() => null)));
    const targetUserId = context.req.param('userId');
    const now = new Date().toISOString();
    await context.env.DB.batch([
      context.env.DB.prepare(
        `UPDATE app_account SET status = 'ACTIVE', security_blocked_at = NULL, updated_at = ?
           WHERE user_id = ? AND status = 'SECURITY_BLOCKED'`,
      ).bind(now, targetUserId),
      context.env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(targetUserId),
    ]);
    await audit(context, 'ACCOUNT_ACCESS_RESTORED', 'SUCCESS', targetUserId);
    return context.json({ restored: true });
  });

  app.all('/api/auth/*', async (context) => {
    const recoveryJobs: string[] = [];
    const freeRegistrationKeys: string[] = [];
    const auth = createAuth(context.env.DB, context.get('config'), {
      onFreeRegistrationQueued: (logicalKey) => {
        freeRegistrationKeys.push(logicalKey);
      },
      onPasswordResetQueued: (jobId) => {
        recoveryJobs.push(jobId);
      },
    });
    const path = new URL(context.req.url).pathname.slice('/api/auth'.length);
    const ip = clientIp(context.req.raw);
    let auditSubject: string | undefined;
    if (path.startsWith('/two-factor/')) {
      if (context.get('config').passwordOnlyAuthentication) {
        throw new AppError('NOT_FOUND', 'Two-factor authentication is not used', 404, 'validation');
      }
      // Enrollment has an authenticated subject. Sign-in challenges intentionally do not.
      const session = await auth.api.getSession({ headers: context.req.raw.headers });
      auditSubject = session?.user.id;
      if (path === '/two-factor/enable') await sessionFor(context, auth);
    }

    if (path.startsWith('/admin/')) {
      throw new AppError(
        'ADMIN_AUTH_ROUTE_BLOCKED',
        'Use the application authorization boundary for administrative actions',
        403,
        'authorization',
      );
    }

    if (path === '/change-email') {
      const session = await sessionFor(context, auth);
      await requireRecentAuth(context, session);
    }

    if (path === '/change-password') {
      // The credential verifier below is Better Auth's own current-password check.
      // Check application status before it can mutate a disabled account's password.
      const session = await sessionFor(context, auth);
      auditSubject = session.user.id;
      await enforceRateLimit(context.env.DB, 'AUTH_CHANGE_PASSWORD', session.user.id, {
        limit: 5,
        windowSeconds: 15 * 60,
      });
    }

    if (path === '/two-factor/disable') {
      const session = await sessionFor(context, auth);
      if (roleFor(session) === 'super_admin') {
        throw new AppError(
          'SUPER_ADMIN_MFA_REQUIRED',
          'Super-admin TOTP cannot be disabled while the role is assigned',
          409,
          'invariant',
        );
      }
    }

    if (path === '/request-password-reset' || path === '/reset-password') {
      await requireTurnstile(context.get('config'), context.req.header('x-turnstile-token'), ip);
      await enforceRateLimit(context.env.DB, `AUTH_${path}`, ip, {
        limit: 5,
        windowSeconds: 15 * 60,
      });
      if (path === '/reset-password' && context.req.method === 'POST') {
        const body = (await context.req.raw
          .clone()
          .json()
          .catch(() => null)) as { token?: unknown } | null;
        const token = body?.token;
        const eligible =
          typeof token === 'string' && /^[a-zA-Z0-9]{24}$/.test(token)
            ? await context.env.DB.prepare(
                `SELECT v.id FROM verification v
              JOIN app_account aa ON aa.user_id=v.value
              JOIN account a ON a.userId=aa.user_id AND a.providerId='credential'
              WHERE v.identifier=? AND aa.status='ACTIVE' LIMIT 1`,
              )
                .bind(`reset-password:${token}`)
                .first()
            : null;
        if (!eligible)
          throw new AppError(
            'INVALID_TOKEN',
            'The recovery link is invalid or expired',
            400,
            'validation',
          );
      }
    }

    let loginSubject: string | undefined;
    if (path === '/sign-in/email' && context.req.method === 'POST') {
      const input = (await context.req.raw
        .clone()
        .json()
        .catch(() => ({}))) as { email?: unknown };
      if (typeof input.email === 'string') {
        loginSubject = `${normalizeEmail(input.email)}|${ip}`;
        if (await loginChallengeRequired(context.env.DB, loginSubject)) {
          await requireTurnstile(
            context.get('config'),
            context.req.header('x-turnstile-token'),
            ip,
          );
        }
      }
    }

    const response = await auth.handler(context.req.raw);
    if (response.ok && path === '/request-password-reset') {
      // Keep the public response independent of provider latency/account existence.
      // The durable job and scheduled processor remain the retry fallback.
      for (const jobId of recoveryJobs) {
        try {
          const execution = context.executionCtx;
          execution.waitUntil(
            deliverCommunications(context.env, { passwordResetJobId: jobId })
              .then((counts) => {
                context.get('logger').info('auth.recovery_mail.immediate_completed', counts);
              })
              .catch(() => {
                context.get('logger').error('auth.recovery_mail.immediate_failed', {
                  code: 'COMMUNICATION_REQUIRES_RETRY',
                });
              }),
          );
        } catch {
          // No execution context in non-Worker callers: leave the durable job queued.
        }
      }
    }
    if (response.ok) {
      // Same fallback as recovery: the scheduled processor retries a failed wake-up.
      for (const freeRegistrationKey of freeRegistrationKeys) {
        try {
          context.executionCtx.waitUntil(
            deliverCommunications(context.env, { activationKey: freeRegistrationKey })
              .then((counts) => {
                context.get('logger').info('auth.registration_mail.immediate_completed', counts);
              })
              .catch(() => {
                context.get('logger').error('auth.registration_mail.immediate_failed', {
                  code: 'COMMUNICATION_REQUIRES_RETRY',
                });
              }),
          );
        } catch {
          // No execution context in non-Worker callers: leave the durable job queued.
        }
      }
    }
    if (loginSubject) await recordLoginOutcome(context.env.DB, loginSubject, response.ok);

    const eventByPath: Record<string, string> = {
      '/change-email': 'EMAIL_CHANGE_REQUESTED',
      '/change-password': 'PASSWORD_CHANGED',
      '/revoke-other-sessions': 'OTHER_SESSIONS_REVOKED',
      '/revoke-session': 'SESSION_REVOKED',
      '/revoke-sessions': 'ALL_SESSIONS_REVOKED',
      '/two-factor/disable': 'MFA_DISABLED',
      '/two-factor/enable': 'MFA_ENROLLMENT_STARTED',
      '/two-factor/generate-backup-codes': 'RECOVERY_CODES_REGENERATED',
      '/two-factor/verify-totp': 'MFA_VERIFIED',
      '/two-factor/verify-backup-code': 'MFA_RECOVERY_CODE_VERIFIED',
    };
    const event = eventByPath[path];
    if (event)
      await audit(
        context,
        event,
        response.ok ? 'SUCCESS' : 'FAILED',
        auditSubject,
        path === '/change-password' ? auditSubject : undefined,
      );
    return response;
  });
}

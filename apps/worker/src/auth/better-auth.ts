import type { RuntimeConfig } from '@lms/config';
import { shop } from '@lms/shop';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@lms/contracts';
import { betterAuth } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { admin, twoFactor } from 'better-auth/plugins';
import { adminAc, userAc } from 'better-auth/plugins/admin/access';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth/types';
import { z } from 'zod';

import {
  createTurnstileVerifier,
  enforceRateLimit,
  generateOpaqueToken,
  sealCommunicationPayload,
  sha256,
} from './security';
import { normalizeEmail } from './policy';
import { protectOAuthWrite } from './oauth-storage';
import { validAvatar } from '../members/avatar';
import { AppError } from '../errors';
import { recordIdSchema } from '../ids';

export const activationBody = z.object({
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  token: z.string().min(32).max(256),
  profile: z
    .object({
      bio: z.string().trim().max(500),
      displayName: z.string().trim().min(1).max(120),
      firstName: z.string().trim().min(1).max(60),
      lastName: z.string().trim().min(1).max(60),
      avatar: z.string().max(180_000).nullable().optional(),
    })
    .strict()
    .refine((profile) => !profile.avatar || validAvatar(profile.avatar), {
      message: 'The profile image is invalid',
      path: ['avatar'],
    })
    .optional(),
});

/**
 * The sample learner that `pnpm seed:sample` creates. Local template previews and the public
 * demo sign in as this account without a password (see `/shop/demo-session`); no other account
 * can be used.
 */
export const DEMO_STUDENT_EMAIL = 'student@example.com';

const developmentProvisionBody = z.object({
  displayName: z.string().trim().min(1).max(120),
  email: z.email(),
  role: z.enum(['student', 'admin', 'super_admin']).default('student'),
});

const freeRegistrationBody = z
  .object({
    displayName: z.string().trim().min(1).max(120),
    email: z.email(),
    turnstileToken: z.string().min(1),
  })
  .strict();

export function freeRegistrationAllowed(config: RuntimeConfig): boolean {
  return config.freeRegistrationEnabled === true && config.mailSendEnabled === true;
}

export async function enqueueCommunication(
  database: D1Database,
  secret: string,
  input: {
    email: string;
    kind: string;
    logicalKey?: string;
    payload: string;
    userId?: string;
  },
) {
  const now = new Date().toISOString();
  const jobId = crypto.randomUUID();
  const inserted = await database
    .prepare(
      `INSERT OR IGNORE INTO communication_job
       (id, kind, logical_key, recipient_user_id, recipient_email, payload_ciphertext,
        status, available_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
    )
    .bind(
      jobId,
      input.kind,
      input.logicalKey ?? null,
      input.userId ?? null,
      normalizeEmail(input.email),
      await sealCommunicationPayload(input.payload, secret),
      now,
      now,
    )
    .run();
  return inserted.meta.changes === 1 ? jobId : null;
}

type CommunicationCourse = { id: string; title: string };

async function communicationCourses(
  database: D1Database,
  courseIds: string[],
): Promise<CommunicationCourse[]> {
  const uniqueIds = [...new Set(courseIds)];
  if (
    uniqueIds.length < 1 ||
    uniqueIds.length > 20 ||
    uniqueIds.some((id) => !recordIdSchema.safeParse(id).success)
  )
    throw new Error('COURSE_COMMUNICATION_CONTEXT_MISSING');
  const courses: CommunicationCourse[] = [];
  for (const id of uniqueIds) {
    const course = await database
      .prepare('SELECT id, title FROM course WHERE id = ? LIMIT 1')
      .bind(id)
      .first<CommunicationCourse>();
    const title = course?.title.replace(/\s+/g, ' ').trim() ?? '';
    if (!course || !title || title.length > 200)
      throw new Error('COURSE_COMMUNICATION_CONTEXT_MISSING');
    courses.push({ id: course.id, title });
  }
  return courses;
}

export async function courseUnlockedCommunicationPayload(
  database: D1Database,
  courseIds: string[],
): Promise<string> {
  return JSON.stringify({
    version: 2,
    courseIds: [...new Set(courseIds)],
    courses: await communicationCourses(database, courseIds),
  });
}

export function createActivation(
  database: D1Database,
  config: RuntimeConfig,
  user: { email: string; id: string },
): Promise<string>;
export function createActivation(
  database: D1Database,
  config: RuntimeConfig,
  user: { email: string; id: string },
  sourceKey: string,
  options?: { courseIds?: string[] },
): Promise<string | null>;
export async function createActivation(
  database: D1Database,
  config: RuntimeConfig,
  user: { email: string; id: string },
  sourceKey?: string,
  options: { courseIds?: string[] } = {},
): Promise<string | null> {
  if (sourceKey) {
    const existing = await database
      .prepare('SELECT id FROM activation_token WHERE source_key = ? LIMIT 1')
      .bind(sourceKey)
      .first();
    if (existing) return null;
  }
  const token = generateOpaqueToken();
  const tokenHash = await sha256(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1_000);
  const url = new URL('/activate', config.publicAppUrl);
  url.searchParams.set('token', token);
  const courses = options.courseIds?.length
    ? await communicationCourses(database, options.courseIds)
    : [];
  const communicationPayload = await sealCommunicationPayload(
    courses.length ? JSON.stringify({ version: 2, url: url.toString(), courses }) : url.toString(),
    config.betterAuthSecret,
  );
  await database.batch([
    database
      .prepare(
        `UPDATE activation_token SET invalidated_at = ?
         WHERE user_id = ? AND purpose = 'ACCOUNT_ACTIVATION'
           AND used_at IS NULL AND invalidated_at IS NULL`,
      )
      .bind(now.toISOString(), user.id),
    database
      .prepare(
        `INSERT INTO activation_token
         (id, user_id, purpose, token_hash, expires_at, created_at, source_key)
         VALUES (?, ?, 'ACCOUNT_ACTIVATION', ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        tokenHash,
        expiresAt.toISOString(),
        now.toISOString(),
        sourceKey ?? null,
      ),
    database
      .prepare(
        `INSERT INTO communication_job
         (id, kind, logical_key, recipient_user_id, recipient_email, payload_ciphertext,
          status, available_at, created_at)
         VALUES (?, 'ACCOUNT_ACTIVATION', ?, ?, ?, ?, 'PENDING', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        sourceKey ? `${sourceKey}:communication` : null,
        user.id,
        normalizeEmail(user.email),
        communicationPayload,
        now.toISOString(),
        now.toISOString(),
      ),
  ]);
  return token;
}

async function initializeProvisionedAccount(
  database: D1Database,
  input: { displayName: string; userId: string },
) {
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `INSERT INTO app_account (user_id, status, created_at, updated_at)
         VALUES (?, 'PENDING_ACTIVATION', ?, ?)`,
      )
      .bind(input.userId, now, now),
    database
      .prepare(
        `INSERT INTO profile (user_id, display_name, joined_at, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(input.userId, input.displayName, now, now),
  ]);
}

export async function ensureProvisionedAccount(
  database: D1Database,
  input: { displayName: string; userId: string },
) {
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `INSERT OR IGNORE INTO app_account (user_id, status, created_at, updated_at)
         VALUES (?, 'PENDING_ACTIVATION', ?, ?)`,
      )
      .bind(input.userId, now, now),
    database
      .prepare(
        `INSERT OR IGNORE INTO profile (user_id, display_name, joined_at, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(input.userId, input.displayName, now, now),
  ]);
}

export async function activateVerifiedGoogleLearner(
  database: D1Database,
  userId: string,
): Promise<void> {
  const identity = await database
    .prepare(
      `SELECT u.name, u.emailVerified, u.role
       FROM user u JOIN account a ON a.userId = u.id
       WHERE u.id = ? AND a.providerId = 'google' LIMIT 1`,
    )
    .bind(userId)
    .first<{ name: string; emailVerified: number; role: string | null }>();
  if (!identity || identity.emailVerified !== 1 || identity.role !== 'student') {
    throw APIError.from('FORBIDDEN', {
      code: 'GOOGLE_IDENTITY_NOT_VERIFIED',
      message: 'Google identity could not be verified',
    });
  }
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `INSERT OR IGNORE INTO app_account (user_id, status, activated_at, created_at, updated_at)
         VALUES (?, 'ACTIVE', ?, ?, ?)`,
      )
      .bind(userId, now, now, now),
    database
      .prepare(
        `INSERT OR IGNORE INTO profile (user_id, display_name, joined_at, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(userId, identity.name.trim().slice(0, 120) || 'Learner', now, now),
  ]);
}

function shopAccountPlugin(
  database: D1Database,
  config: RuntimeConfig,
  mailHooks: AuthMailHooks,
): BetterAuthPlugin {
  return {
    endpoints: {
      freeRegister: createAuthEndpoint(
        '/shop/free-register',
        { body: freeRegistrationBody, method: 'POST' },
        async (context) => {
          if (!freeRegistrationAllowed(config)) {
            throw APIError.from('NOT_FOUND', { code: 'NOT_FOUND', message: 'Not found' });
          }
          const headers = context.headers;
          if (headers?.get('origin') !== config.publicAppUrl.origin) {
            throw APIError.from('FORBIDDEN', {
              code: 'ORIGIN_DENIED',
              message: 'A same-origin request is required',
            });
          }
          const ip = headers?.get('cf-connecting-ip') ?? 'unavailable';
          const verified = await createTurnstileVerifier(config).verify(
            context.body.turnstileToken,
            ip,
          );
          if (!verified) {
            throw APIError.from('FORBIDDEN', {
              code: 'TURNSTILE_FAILED',
              message: 'The security challenge could not be verified',
            });
          }
          const email = normalizeEmail(context.body.email);
          try {
            await enforceRateLimit(database, 'FREE_REGISTRATION', `${email}|${ip}`, {
              limit: 3,
              windowSeconds: 15 * 60,
            });
          } catch (cause) {
            if (cause instanceof AppError && cause.code === 'RATE_LIMITED') {
              throw APIError.from('TOO_MANY_REQUESTS', {
                code: 'RATE_LIMITED',
                message: 'Please wait before trying again',
              });
            }
            throw cause;
          }
          const message = 'Check your inbox for the next step.';
          // Owner decision: tell visitors an address is taken so they can sign in instead.
          // Turnstile and the rate limit above keep this from being cheap to enumerate.
          const rejectExistingAccount = async () => {
            const existing = await database
              .prepare(
                `SELECT aa.status FROM "user" u LEFT JOIN app_account aa ON aa.user_id = u.id
                 WHERE lower(u.email) = ? LIMIT 1`,
              )
              .bind(email)
              .first<{ status: string | null }>();
            if (!existing) return;
            throw APIError.from('CONFLICT', {
              // Password recovery skips accounts that were never activated.
              code:
                existing.status === 'PENDING_ACTIVATION'
                  ? 'EMAIL_PENDING_ACTIVATION'
                  : 'EMAIL_ALREADY_REGISTERED',
              message: 'This email is already registered',
            });
          };
          await rejectExistingAccount();
          let user;
          try {
            user = await context.context.internalAdapter.createUser(
              {
                email,
                emailVerified: false,
                name: context.body.displayName,
                role: 'student',
              },
              { method: 'admin' },
            );
          } catch (cause) {
            await rejectExistingAccount();
            throw cause;
          }
          await initializeProvisionedAccount(database, {
            displayName: context.body.displayName,
            userId: user.id,
          });
          const sourceKey = `free-registration:${user.id}`;
          await createActivation(database, config, user, sourceKey);
          mailHooks.onFreeRegistrationQueued?.(`${sourceKey}:communication`);
          return context.json({ message });
        },
      ),
      activateAccount: createAuthEndpoint(
        '/shop/activate',
        { body: activationBody, method: 'POST' },
        async (context) => {
          const tokenHash = await sha256(context.body.token);
          const activation = await database
            .prepare(
              `SELECT at.id, at.user_id, at.expires_at, aa.status
               FROM activation_token at
               JOIN app_account aa ON aa.user_id = at.user_id
               WHERE at.token_hash = ? AND at.purpose = 'ACCOUNT_ACTIVATION'
                 AND at.used_at IS NULL AND at.invalidated_at IS NULL`,
            )
            .bind(tokenHash)
            .first<{ expires_at: string; id: string; status: string; user_id: string }>();
          if (
            !activation ||
            activation.status !== 'PENDING_ACTIVATION' ||
            Date.parse(activation.expires_at) <= Date.now()
          ) {
            throw APIError.from('BAD_REQUEST', {
              code: 'ACTIVATION_INVALID',
              message: 'The activation link is invalid or expired',
            });
          }

          const user = await context.context.internalAdapter.findUserById(activation.user_id);
          if (!user) {
            throw APIError.from('BAD_REQUEST', {
              code: 'ACTIVATION_INVALID',
              message: 'The activation link is invalid or expired',
            });
          }
          if (!(await context.context.internalAdapter.findCredentialAccount(user.id))) {
            const password = await context.context.password.hash(context.body.password);
            await context.context.internalAdapter.createAccount({
              accountId: user.id,
              password,
              providerId: 'credential',
              userId: user.id,
            });
          }
          const verifiedUser = await context.context.internalAdapter.updateUser(user.id, {
            emailVerified: true,
            ...(context.body.profile ? { name: context.body.profile.displayName } : {}),
          });
          const now = new Date().toISOString();
          const statements = [
            database
              .prepare(
                `UPDATE activation_token SET used_at = ?
                 WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL`,
              )
              .bind(now, activation.id),
            database
              .prepare(
                `UPDATE app_account SET status = 'ACTIVE', activated_at = ?, updated_at = ?
                 WHERE user_id = ? AND status = 'PENDING_ACTIVATION'`,
              )
              .bind(now, now, user.id),
            database
              .prepare(
                `INSERT INTO security_audit_event
                 (id, subject_user_id, event_type, outcome, metadata_json, occurred_at)
                 VALUES (?, ?, 'ACCOUNT_ACTIVATED', 'SUCCESS', '{}', ?)`,
              )
              .bind(crypto.randomUUID(), user.id, now),
          ];
          if (context.body.profile)
            statements.push(
              database
                .prepare(
                  `UPDATE profile SET display_name=?, first_name=?, last_name=?, bio=?,
                   image_ref=CASE WHEN ?=1 THEN ? ELSE image_ref END, updated_at=?
                   WHERE user_id=?`,
                )
                .bind(
                  context.body.profile.displayName,
                  context.body.profile.firstName,
                  context.body.profile.lastName,
                  context.body.profile.bio,
                  context.body.profile.avatar === undefined ? 0 : 1,
                  context.body.profile.avatar ?? null,
                  now,
                  user.id,
                ),
            );
          const results = await database.batch(statements);
          if (results.some((result) => !result.success)) {
            throw APIError.from('INTERNAL_SERVER_ERROR', {
              code: 'ACTIVATION_COMMIT_FAILED',
              message: 'Account activation could not be completed',
            });
          }
          const session = await context.context.internalAdapter.createSession(user.id, false);
          if (!session) {
            throw APIError.from('INTERNAL_SERVER_ERROR', {
              code: 'SESSION_CREATE_FAILED',
              message: 'Account activation completed but sign-in failed',
            });
          }
          await setSessionCookie(context, { session, user: verifiedUser });
          return context.json({ status: 'ACTIVE' });
        },
      ),
      demoSession: createAuthEndpoint('/shop/demo-session', { method: 'POST' }, async (context) => {
        // Local template previews and the public read-only demo only: staging and production
        // answer 404, as if the route did not exist. Only the seeded sample student, never an
        // admin or owner.
        const notFound = () =>
          APIError.from('NOT_FOUND', { code: 'NOT_FOUND', message: 'Not found' });
        if (config.environment !== 'local' && config.environment !== 'demo') throw notFound();
        // Better Auth checks origins only for cookie-carrying requests: a cookie-less page on
        // another site must not be able to sign this browser in, so require our own Origin.
        if (context.headers?.get('origin') !== config.publicAppUrl.origin) {
          throw APIError.from('FORBIDDEN', { code: 'ORIGIN_DENIED', message: 'Forbidden' });
        }
        const found = await context.context.internalAdapter.findUserByEmail(DEMO_STUDENT_EMAIL);
        const user = found?.user;
        if (!user || (user as { role?: unknown }).role !== 'student') throw notFound();
        // The session hook still refuses an account that is not ACTIVE.
        const session = await context.context.internalAdapter.createSession(user.id, false);
        if (!session) throw notFound();
        await setSessionCookie(context, { session, user });
        return context.json({ status: 'SIGNED_IN' });
      }),
      developmentProvision: createAuthEndpoint(
        '/shop/dev-provision',
        { body: developmentProvisionBody, method: 'POST' },
        async (context) => {
          if (
            config.environment !== 'local' ||
            !config.developmentProvisionKey ||
            context.headers?.get('x-dev-provision-key') !== config.developmentProvisionKey
          ) {
            throw APIError.from('NOT_FOUND', { code: 'NOT_FOUND', message: 'Not found' });
          }
          const email = normalizeEmail(context.body.email);
          const existing = await context.context.internalAdapter.findUserByEmail(email);
          if (existing) {
            throw APIError.from('CONFLICT', {
              code: 'ACCOUNT_ALREADY_EXISTS',
              message: 'Account already exists',
            });
          }
          const user = await context.context.internalAdapter.createUser(
            {
              email,
              emailVerified: false,
              name: context.body.displayName,
              role: context.body.role,
            },
            { method: 'admin' },
          );
          await initializeProvisionedAccount(database, {
            displayName: context.body.displayName,
            userId: user.id,
          });
          const token = await createActivation(database, config, user);
          return context.json({
            accountState: 'PENDING_ACTIVATION',
            activationToken: token,
            userId: user.id,
          });
        },
      ),
    },
    id: 'shop-account',
  };
}

type AuthMailHooks = {
  onFreeRegistrationQueued?: (logicalKey: string) => void;
  onPasswordResetQueued?: (jobId: string) => void;
};

export function createAuthOptions(
  database: D1Database,
  config: RuntimeConfig,
  mailHooks: AuthMailHooks = {},
) {
  return {
    ...(config.googleOAuth
      ? {
          account: {
            accountLinking: { enabled: config.environment === 'production' },
            encryptOAuthTokens: true,
          },
        }
      : {}),
    advanced: {
      disableCSRFCheck: false,
      disableOriginCheck: false,
      cookiePrefix: 'shop',
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      useSecureCookies: config.environment !== 'local',
    },
    appName: config.appName,
    basePath: '/api/auth',
    baseURL: config.publicAppUrl.origin,
    database,
    databaseHooks: {
      ...(config.googleOAuth
        ? {
            account: {
              create: {
                before: async (account) => ({
                  data: await protectOAuthWrite(account, config.betterAuthSecret),
                }),
              },
              update: {
                before: async (account) => ({
                  data: await protectOAuthWrite(account, config.betterAuthSecret),
                }),
              },
            },
          }
        : {}),
      session: {
        create: {
          before: async (session) => {
            const account = await database
              .prepare('SELECT status FROM app_account WHERE user_id = ?')
              .bind(session.userId)
              .first<{ status: string }>();
            if (!account && config.googleOAuth) {
              await activateVerifiedGoogleLearner(database, session.userId);
            }
            const activeAccount =
              account ??
              (await database
                .prepare('SELECT status FROM app_account WHERE user_id = ?')
                .bind(session.userId)
                .first<{ status: string }>());
            if (activeAccount?.status !== 'ACTIVE') {
              throw APIError.from('FORBIDDEN', {
                code: 'ACCOUNT_NOT_ACTIVE',
                message: 'This account cannot sign in',
              });
            }
            return { data: session };
          },
        },
      },
    },
    emailAndPassword: {
      disableSignUp: true,
      enabled: true,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        const now = new Date().toISOString();
        await database
          .prepare(
            `INSERT INTO security_audit_event
             (id, subject_user_id, event_type, outcome, metadata_json, occurred_at)
             VALUES (?, ?, 'PASSWORD_RESET', 'SUCCESS', '{}', ?)`,
          )
          .bind(crypto.randomUUID(), user.id, now)
          .run();
      },
      sendResetPassword: async ({ token, url, user }) => {
        const eligible = await database
          .prepare(
            `SELECT aa.user_id FROM app_account aa JOIN account a ON a.userId=aa.user_id
            WHERE aa.user_id=? AND aa.status='ACTIVE' AND a.providerId='credential' LIMIT 1`,
          )
          .bind(user.id)
          .first();
        // Pending activation and blocked identities cannot use recovery to bypass their state.
        if (!eligible) return;
        const jobId = await enqueueCommunication(database, config.betterAuthSecret, {
          email: user.email,
          kind: 'PASSWORD_RESET',
          payload: JSON.stringify({ token, url }),
          userId: user.id,
        });
        if (jobId) mailHooks.onPasswordResetQueued?.(jobId);
      },
    },
    ...(config.googleOAuth
      ? {
          socialProviders: {
            google: {
              clientId: config.googleOAuth.clientId,
              clientSecret: config.googleOAuth.clientSecret,
              requireEmailVerification: true,
            },
          },
        }
      : {}),
    plugins: [
      admin({
        adminRoles: ['admin', 'super_admin'],
        defaultRole: 'student',
        roles: { admin: adminAc, student: userAc, super_admin: adminAc },
      }),
      ...(config.passwordOnlyAuthentication
        ? []
        : [
            twoFactor({
              backupCodeOptions: { storeBackupCodes: 'encrypted' },
              issuer: config.appName,
              trustDeviceMaxAge: 0,
            }),
          ]),
      shopAccountPlugin(database, config, mailHooks),
    ],
    rateLimit: {
      customRules: {
        '/request-password-reset': { max: 3, window: 15 * 60 },
        '/reset-password': { max: 5, window: 15 * 60 },
        '/sign-in/email': { max: 10, window: 15 * 60 },
        '/sign-in/social': { max: 10, window: 15 * 60 },
        '/shop/free-register': { max: 5, window: 15 * 60 },
        '/shop/demo-session': { max: 30, window: 15 * 60 },
      },
      enabled: true,
      storage: 'database',
    },
    secret: config.betterAuthSecret,
    session: {
      cookieCache: { enabled: false },
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
    },
    trustedOrigins: [config.publicAppUrl.origin],
    emailVerification: {
      afterEmailVerification: async (user) => {
        const request = await database
          .prepare(
            `SELECT id, old_email FROM email_change_request
             WHERE user_id = ? AND new_email = ? AND verified_at IS NULL AND invalidated_at IS NULL
             ORDER BY created_at DESC LIMIT 1`,
          )
          .bind(user.id, user.email)
          .first<{ id: string; old_email: string }>();
        if (!request) return;
        const now = new Date().toISOString();
        await database.batch([
          database
            .prepare('UPDATE email_change_request SET verified_at = ? WHERE id = ?')
            .bind(now, request.id),
          database.prepare('DELETE FROM session WHERE userId = ?').bind(user.id),
          database
            .prepare(
              `INSERT INTO security_audit_event
               (id, subject_user_id, event_type, outcome, metadata_json, occurred_at)
               VALUES (?, ?, 'EMAIL_CHANGED', 'SUCCESS', '{}', ?)`,
            )
            .bind(crypto.randomUUID(), user.id, now),
        ]);
        await enqueueCommunication(database, config.betterAuthSecret, {
          email: request.old_email,
          kind: 'OLD_EMAIL_SECURITY_NOTICE',
          payload: `Your ${shop.shopName} account email address was changed.`,
          userId: user.id,
        });
      },
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ token, url, user }) => {
        await enqueueCommunication(database, config.betterAuthSecret, {
          email: user.email,
          kind: 'EMAIL_CHANGE_VERIFY',
          payload: JSON.stringify({ token, url }),
          userId: user.id,
        });
      },
    },
    user: {
      validateUserInfo: async ({ user, source }) => {
        if (source.oauth?.providerId === 'google' && (!user.email || user.emailVerified !== true)) {
          return { error: 'GOOGLE_EMAIL_NOT_VERIFIED' };
        }
        if (
          config.environment === 'production' &&
          source.oauth?.providerId === 'google' &&
          source.action === 'link-account'
        ) {
          if (!user.email) return { error: 'GOOGLE_EMAIL_NOT_VERIFIED' };
          const matched = await database
            .prepare(
              `SELECT u.id, u.role, u.emailVerified, u.banned, aa.status
               FROM "user" u LEFT JOIN app_account aa ON aa.user_id = u.id
               WHERE lower(u.email) = ? LIMIT 1`,
            )
            .bind(normalizeEmail(user.email))
            .first<{
              id: string;
              role: string;
              emailVerified: number;
              banned: number | null;
              status: string | null;
            }>();
          if (matched?.role === 'super_admin') {
            // Add Google to the same verified, active Owner, never provision or promote one.
            // Google is authoritative for Gmail and verified Workspace identities only.
            // A third-party email's email_verified alone is not current ownership proof.
            const profile = source.oauth.profile;
            const email = normalizeEmail(user.email);
            const authoritative =
              email.endsWith('@gmail.com') ||
              (typeof profile?.hd === 'string' && profile.hd.trim().length > 0);
            if (
              user.id !== matched.id ||
              matched.emailVerified !== 1 ||
              matched.status !== 'ACTIVE' ||
              matched.banned === 1 ||
              !authoritative ||
              profile?.email_verified !== true ||
              typeof profile.email !== 'string' ||
              normalizeEmail(profile.email) !== email ||
              typeof profile.sub !== 'string' ||
              !profile.sub.trim()
            ) {
              return { error: 'GOOGLE_ACCOUNT_LINK_NOT_ALLOWED' };
            }
            const otherGoogle = await database
              .prepare(
                `SELECT id FROM account WHERE userId = ? AND providerId = 'google'
                 AND accountId <> ? LIMIT 1`,
              )
              .bind(matched.id, profile.sub)
              .first();
            if (otherGoogle) return { error: 'GOOGLE_ACCOUNT_LINK_NOT_ALLOWED' };
          } else if (!matched || matched.role !== 'student') {
            return { error: 'GOOGLE_ACCOUNT_LINK_NOT_ALLOWED' };
          }
        }
        return undefined;
      },
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: async ({ newEmail, token, url, user }) => {
          const now = new Date();
          await database.batch([
            database
              .prepare(
                `UPDATE email_change_request SET invalidated_at = ?
                 WHERE user_id = ? AND verified_at IS NULL AND invalidated_at IS NULL`,
              )
              .bind(now.toISOString(), user.id),
            database
              .prepare(
                `INSERT INTO email_change_request
                 (id, user_id, old_email, new_email, token_hash, expires_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
              )
              .bind(
                crypto.randomUUID(),
                user.id,
                user.email,
                normalizeEmail(newEmail),
                await sha256(token),
                new Date(now.getTime() + 60 * 60 * 1_000).toISOString(),
                now.toISOString(),
              ),
          ]);
          await enqueueCommunication(database, config.betterAuthSecret, {
            email: user.email,
            kind: 'EMAIL_CHANGE_VERIFY',
            payload: url,
            userId: user.id,
          });
        },
        updateEmailWithoutVerification: false,
      },
    },
  } satisfies BetterAuthOptions;
}

export function createAuth(
  database: D1Database,
  config: RuntimeConfig,
  mailHooks: AuthMailHooks = {},
) {
  return betterAuth(createAuthOptions(database, config, mailHooks));
}

export type ShopAuth = ReturnType<typeof createAuth>;
export { initializeProvisionedAccount };

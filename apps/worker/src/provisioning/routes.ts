import type { Hono } from 'hono';
import { z } from 'zod';
import type { RuntimeConfig } from '@lms/config';

import {
  createActivation,
  createAuth,
  courseUnlockedCommunicationPayload,
  enqueueCommunication,
  ensureProvisionedAccount,
} from '../auth/better-auth';
import { normalizeEmail } from '../auth/policy';
import { requirePermission } from '../auth/routes';
import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';
import {
  listProvisioning,
  listOpenProvisioningCases,
  provisioningDetail,
  type RecipientAccountGateway,
} from './repository';

const statusSchema = z.enum([
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED_RETRYABLE',
  'REVIEW_REQUIRED',
]);

export function accountGateway(env: Bindings, config: RuntimeConfig): RecipientAccountGateway {
  const auth = createAuth(env.DB, config);
  return {
    async resolveOrCreate(input) {
      const email = normalizeEmail(input.email);
      let existing = await env.DB.prepare(
        `SELECT u.id, a.status FROM "user" u
         LEFT JOIN app_account a ON a.user_id = u.id WHERE u.email = ? LIMIT 1`,
      )
        .bind(email)
        .first<{ id: string; status: string | null }>();
      let created = false;
      if (!existing) {
        try {
          const result = await auth.api.createUser({
            body: { email, name: input.displayName, role: 'student' },
          });
          existing = { id: result.user.id, status: null };
          created = true;
        } catch {
          existing = await env.DB.prepare(
            `SELECT u.id, a.status FROM "user" u
             LEFT JOIN app_account a ON a.user_id = u.id WHERE u.email = ? LIMIT 1`,
          )
            .bind(email)
            .first<{ id: string; status: string | null }>();
          if (!existing) throw new Error('RECIPIENT_ACCOUNT_CREATE_FAILED');
        }
      }
      await ensureProvisionedAccount(env.DB, {
        displayName: input.displayName,
        userId: existing.id,
      });
      await env.DB.prepare(
        `UPDATE profile SET joined_from = COALESCE(joined_from, 'website'), updated_at = ?
         WHERE user_id = ?`,
      )
        .bind(new Date().toISOString(), existing.id)
        .run();
      const account = await env.DB.prepare('SELECT status FROM app_account WHERE user_id = ?')
        .bind(existing.id)
        .first<{
          status: 'ACTIVE' | 'CLOSED' | 'DISABLED' | 'PENDING_ACTIVATION' | 'SECURITY_BLOCKED';
        }>();
      if (!account) throw new Error('RECIPIENT_ACCOUNT_STATE_MISSING');
      return { accountState: account.status, created, userId: existing.id };
    },
    async requestActivation(input) {
      return (
        (await createActivation(
          env.DB,
          config,
          { email: input.email, id: input.userId },
          input.sourceKey,
          { courseIds: input.courseIds },
        )) !== null
      );
    },
    async requestCourseUnlocked(input) {
      await enqueueCommunication(env.DB, config.betterAuthSecret, {
        email: input.email,
        kind: 'COURSE_UNLOCKED',
        logicalKey: input.logicalKey,
        payload: await courseUnlockedCommunicationPayload(env.DB, input.courseIds),
        userId: input.userId,
      });
    },
  };
}

export function registerProvisioningRoutes(app: Hono<AppEnvironment>): void {
  app.get('/api/admin/provisioning', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'provisioning:read-admin');
    const parsedStatus = context.req.query('status');
    const status = parsedStatus ? statusSchema.safeParse(parsedStatus) : null;
    if (status && !status.success) {
      throw new AppError('INVALID_STATUS', 'Provisioning status is invalid', 400, 'validation');
    }
    const limit = Number(context.req.query('limit') ?? '50');
    return context.json({
      items: await listProvisioning(context.env.DB, {
        limit: Number.isInteger(limit) ? limit : 50,
        ...(status?.success ? { status: status.data } : {}),
      }),
    });
  });

  app.get('/api/admin/provisioning/cases', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'provisioning:read-admin');
    return context.json({
      cases: await listOpenProvisioningCases(
        context.env.DB,
        context.get('config').environment === 'staging',
      ),
    });
  });

  app.get('/api/admin/provisioning/:provisioningId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'provisioning:read-admin');
    return context.json(
      await provisioningDetail(context.env.DB, context.req.param('provisioningId')),
    );
  });
}

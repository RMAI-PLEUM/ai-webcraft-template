import type { Hono } from 'hono';
import { z } from 'zod';
import { createAuth } from '../auth/better-auth';
import { requirePermission } from '../auth/routes';
import { enforceRateLimit } from '../auth/security';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import { listCommunications, queueCommunicationRetry } from './operations';

export function registerCommunicationRoutes(app: Hono<AppEnvironment>) {
  app.get('/api/admin/users/:userId/communications', async (context) => {
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'provisioning:read-admin',
    );
    context.header('Cache-Control', 'no-store, private');
    return context.json({
      items: await listCommunications(
        context.env.DB,
        context.req.param('userId'),
        Date.now(),
        context.get('config').environment === 'staging',
      ),
    });
  });
  app.post('/api/admin/users/:userId/communications/:jobId/retry', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'account:provision',
    );
    if (context.req.header('Origin') !== context.get('config').publicAppUrl.origin)
      throw new AppError('ORIGIN_DENIED', 'Same-origin request required', 403, 'authorization');
    const parsed = z
      .object({
        reason: z.string().trim().min(10).max(500),
        typedConfirmation: z.literal('RETRY MAIL'),
      })
      .strict()
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      throw new AppError(
        'INVALID_REQUEST',
        'Retry reason and confirmation required',
        400,
        'validation',
      );
    await enforceRateLimit(context.env.DB, 'COMMUNICATION_RETRY', actor.user.id, {
      limit: 10,
      windowSeconds: 900,
    });
    context.header('Cache-Control', 'no-store, private');
    return context.json(
      await queueCommunicationRetry(
        context.env.DB,
        {
          actorUserId: actor.user.id,
          userId: context.req.param('userId'),
          jobId: context.req.param('jobId'),
          requestId: context.get('requestId'),
          reason: parsed.data.reason,
        },
        Date.now(),
        context.get('config').environment === 'staging',
      ),
    );
  });
}

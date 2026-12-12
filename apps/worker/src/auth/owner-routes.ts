import type { Hono } from 'hono';

import { deliverCommunications } from '../communication/delivery';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import { bootstrapOwner, ownerBootstrapScope } from './owner-bootstrap';
import { sha256 } from './security';

/**
 * Creates the shop owner and sends the password email right away instead of at the next cron tick.
 * It exists only while the one-time OWNER_BOOTSTRAP_* settings are on the site, needs their random
 * approval id, and can do nothing the cron would not do a few minutes later.
 */
export function registerOwnerSetupRoute(app: Hono<AppEnvironment>) {
  app.post('/api/setup/owner', async (context) => {
    const scope = ownerBootstrapScope(context.env);
    const input = scope
      ? await context.req.json<{ approvalId?: unknown }>().catch(() => null)
      : null;
    const given = typeof input?.approvalId === 'string' ? input.approvalId : '';
    // Digests of equal length, so the comparison says nothing about the id.
    if (!scope || (await sha256(given)) !== (await sha256(scope.approvalId)))
      throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    context.header('Cache-Control', 'no-store');
    try {
      await bootstrapOwner(context.env);
      const counts = await deliverCommunications(context.env, {
        activationKey: `first-owner:${scope.approvalId}:communication`,
      });
      return context.json({ sent: counts.accepted === 1 });
    } catch {
      // The cron tick may be doing the same work at this moment; it stays the fallback.
      context.get('logger').error('owner_bootstrap.immediate_failed', {
        code: 'BOOTSTRAP_REQUIRES_REVIEW',
      });
      return context.json({ sent: false });
    }
  });
}

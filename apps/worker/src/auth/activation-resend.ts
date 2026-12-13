import type { Context } from 'hono';

import { deliverCommunications } from '../communication/delivery';
import type { AppEnvironment } from '../types';
import { createActivation, freeRegistrationAllowed } from './better-auth';
import { normalizeEmail } from './policy';

/**
 * Replaces the activation link of an account that has no password yet, and sends the email right
 * away instead of at the next cron tick. Returns the account's id, or null when the email has no
 * account waiting for activation; callers must answer both cases the same way.
 */
export async function resendActivation(
  context: Context<AppEnvironment>,
  email: string,
): Promise<string | null> {
  const database = context.env.DB;
  const config = context.get('config');
  const user = await database
    .prepare(
      `SELECT u.id, u.email,
       EXISTS(SELECT 1 FROM activation_token at
         WHERE at.user_id=u.id AND at.source_key LIKE 'free-registration:%') AS free_registration
       FROM "user" u JOIN app_account aa ON aa.user_id = u.id
       WHERE lower(u.email) = ? AND aa.status = 'PENDING_ACTIVATION'`,
    )
    .bind(normalizeEmail(email))
    .first<{ email: string; id: string; free_registration: number }>();
  if (!user) return null;

  const free = user.free_registration === 1 && freeRegistrationAllowed(config);
  const sourceKey = `${free ? 'free-registration' : 'activation'}:${user.id}:resend:${crypto.randomUUID()}`;
  const activationKey = `${sourceKey}:communication`;
  await createActivation(database, config, user, sourceKey);
  if (free)
    await database
      .prepare(
        `UPDATE communication_job
         SET status='FAILED', last_error_code='ACTIVATION_SUPERSEDED', delivery_review_required=1
         WHERE recipient_user_id=? AND kind='ACCOUNT_ACTIVATION'
           AND logical_key LIKE 'free-registration:%:communication'
           AND logical_key<>? AND status IN ('PENDING','FAILED','BLOCKED_PROVIDER_CONFIG')
           AND provider_accepted_at IS NULL
           AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
      )
      .bind(user.id, activationKey, new Date().toISOString())
      .run();

  try {
    // The answer does not wait for the email provider. The cron tick retries a failed send.
    context.executionCtx.waitUntil(
      deliverCommunications(context.env, { activationKey })
        .then((counts) => {
          context.get('logger').info('auth.activation_mail.immediate_completed', counts);
        })
        .catch(() => {
          context.get('logger').error('auth.activation_mail.immediate_failed', {
            code: 'COMMUNICATION_REQUIRES_RETRY',
          });
        }),
    );
  } catch {
    // No execution context in non-Worker callers: leave the durable job queued.
  }
  return user.id;
}

import { parseRuntimeConfig } from '@lms/config';

import type { Bindings } from '../types';
import { createActivation, createAuth, ensureProvisionedAccount } from './better-auth';
import { normalizeEmail } from './policy';

// One-time creation of the shop owner (super_admin) in a fresh staging or production database.
// Set OWNER_BOOTSTRAP_EMAIL, OWNER_BOOTSTRAP_APPROVAL_ID (any 16+ char id) and
// OWNER_BOOTSTRAP_EXPIRES_AT (an ISO time less than one hour ahead) and deploy. The setup command
// then asks /api/setup/owner to do it at once (owner-routes.ts); without that, the next cron tick
// does. The owner gets an activation email and sets their own password.
// It never promotes an existing account and refuses to run once another user exists.
export function ownerBootstrapScope(env: Partial<Bindings>, now = Date.now()) {
  const email = normalizeEmail(env.OWNER_BOOTSTRAP_EMAIL ?? '');
  const expiry = Date.parse(env.OWNER_BOOTSTRAP_EXPIRES_AT ?? '');
  const approvalId = env.OWNER_BOOTSTRAP_APPROVAL_ID ?? '';
  if (
    (env.APP_ENV !== 'production' && env.APP_ENV !== 'staging') ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    !Number.isFinite(expiry) ||
    expiry <= now ||
    expiry > now + 3_600_000 ||
    !/^[a-zA-Z0-9_-]{16,100}$/.test(approvalId)
  )
    return null;
  return { email, approvalId };
}

export async function bootstrapOwner(env: Bindings): Promise<void> {
  const scope = ownerBootstrapScope(env);
  if (!scope) return;
  const auditId = `first-owner:${scope.approvalId}`;
  if (await env.DB.prepare('SELECT id FROM security_audit_event WHERE id=?').bind(auditId).first())
    return;
  const config = parseRuntimeConfig(env);
  const users = await env.DB.prepare('SELECT id,email,role FROM "user" LIMIT 2').all<{
    id: string;
    email: string;
    role: string;
  }>();
  const existingUser = users.results[0];
  if (
    users.results.length > 1 ||
    (existingUser && (existingUser.email !== scope.email || existingUser.role !== 'super_admin'))
  )
    throw new Error('OWNER_BOOTSTRAP_NONEMPTY_IDENTITY_REQUIRES_REVIEW');
  let user = existingUser;
  if (!user) {
    const auth = createAuth(env.DB, config);
    const result = await auth.api.createUser({
      body: { email: scope.email, name: 'Shop Owner', role: 'super_admin' },
    });
    user = { id: result.user.id, email: scope.email, role: 'super_admin' };
  }
  await ensureProvisionedAccount(env.DB, { displayName: 'Shop Owner', userId: user.id });
  const account = await env.DB.prepare('SELECT status FROM app_account WHERE user_id=?')
    .bind(user.id)
    .first<{ status: string }>();
  if (account?.status === 'PENDING_ACTIVATION') {
    await createActivation(env.DB, config, { email: scope.email, id: user.id }, auditId);
  } else if (account?.status !== 'ACTIVE') {
    throw new Error('OWNER_BOOTSTRAP_ACCOUNT_REQUIRES_REVIEW');
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO security_audit_event
    (id,subject_user_id,event_type,outcome,metadata_json,occurred_at)
    VALUES (?,?,'FIRST_OWNER_BOOTSTRAPPED','SUCCESS',?,?)`,
  )
    .bind(
      auditId,
      user.id,
      JSON.stringify({
        approvalId: scope.approvalId,
        role: 'super_admin',
        reason: 'First shop owner created by OWNER_BOOTSTRAP_* settings',
      }),
      new Date().toISOString(),
    )
    .run();
}

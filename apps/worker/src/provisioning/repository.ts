import { AppError } from '../errors';
import {
  communicationDiagnostic,
  diagnosticProjection,
  type DiagnosticRow,
} from '../communication/diagnostics';
import type { PaymentConfirmedEvent, PaymentLmsEvent } from './model';

export const INTEGRATION_CONSUMER = 'lms-provisioning-v1';

export async function recordIntegrationBoundaryFailure(
  database: D1Database,
  kind: 'AUTHENTICATION_FAILURE' | 'CONTRACT_FAILURE',
): Promise<void> {
  const window = Math.floor(Date.now() / (15 * 60_000));
  const scope = `PAYMENT_INTEGRATION_${kind}`;
  const windowKey = `integration-window-${window}`;
  const now = nowIso();
  await database.batch([
    database
      .prepare(
        `INSERT INTO app_rate_limit (scope, subject_hash, window_started_at, count, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(scope, subject_hash) DO UPDATE SET count=app_rate_limit.count+1, updated_at=excluded.updated_at`,
      )
      .bind(scope, windowKey, window * 900, now),
    database
      .prepare(
        `INSERT OR IGNORE INTO provisioning_reconciliation_case
       (id, purchase_id, event_id, case_type, status, details_json, opened_at)
       SELECT ?, NULL, ?, ?, 'OPEN', '{}', ? FROM app_rate_limit
       WHERE scope=? AND subject_hash=? AND count>=?`,
      )
      .bind(
        crypto.randomUUID(),
        windowKey,
        kind,
        now,
        scope,
        windowKey,
        kind === 'AUTHENTICATION_FAILURE' ? 3 : 1,
      ),
  ]);
}

export interface RecipientAccount {
  accountState: 'ACTIVE' | 'CLOSED' | 'DISABLED' | 'PENDING_ACTIVATION' | 'SECURITY_BLOCKED';
  created: boolean;
  userId: string;
}

export interface RecipientAccountGateway {
  requestActivation(input: {
    courseIds: string[];
    email: string;
    sourceKey: string;
    userId: string;
  }): Promise<boolean>;
  requestCourseUnlocked(input: {
    courseIds: string[];
    email: string;
    logicalKey: string;
    userId: string;
  }): Promise<void>;
  resolveOrCreate(input: { displayName: string; email: string }): Promise<RecipientAccount>;
}

export type IntegrationOutcome =
  | { eventId: string; replay: boolean; status: 'COMPLETED'; provisioningId?: string }
  | { eventId: string; replay: boolean; status: 'IGNORED_STALE' }
  | { eventId: string; replay: boolean; status: 'REVIEW_REQUIRED'; reason: string };

type ReceiptRow = {
  payload_hash: string;
  status: string;
};

type FinancialRow = {
  aggregate_version: number;
  state: string;
};

function nowIso(now?: Date): string {
  return (now ?? new Date()).toISOString();
}

function sourceId(event: PaymentLmsEvent, fulfillmentId: string): string {
  return `${event.purchase_id}:${fulfillmentId}`;
}

async function audit(
  database: D1Database,
  event: PaymentLmsEvent,
  outcome: 'FAILED' | 'NO_OP' | 'REVIEW_REQUIRED' | 'SUCCESS',
  eventType: string,
  provisioningId?: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await database
    .prepare(
      `INSERT INTO provisioning_audit_event
       (id, provisioning_id, purchase_id, event_id, event_type, outcome,
        correlation_id, metadata_json, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      provisioningId ?? null,
      event.purchase_id,
      event.event_id,
      eventType,
      outcome,
      event.correlation_id,
      JSON.stringify(metadata),
      nowIso(),
    )
    .run();
}

async function openReconciliationCase(
  database: D1Database,
  event: PaymentLmsEvent,
  caseType: string,
  details: Record<string, unknown>,
): Promise<void> {
  await database
    .prepare(
      `INSERT OR IGNORE INTO provisioning_reconciliation_case
       (id, purchase_id, event_id, case_type, status, details_json, opened_at)
       VALUES (?, ?, ?, ?, 'OPEN', ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      event.purchase_id,
      event.event_id,
      caseType,
      JSON.stringify(details),
      nowIso(),
    )
    .run();
}

export async function claimIntegrationEvent(
  database: D1Database,
  event: PaymentLmsEvent,
  payloadHash: string,
  rawBody: string,
): Promise<{ replay: boolean; terminalStatus?: IntegrationOutcome['status'] }> {
  const existing = await database
    .prepare(
      `SELECT payload_hash, status FROM integration_event_receipt
       WHERE consumer_name = ? AND event_id = ?`,
    )
    .bind(INTEGRATION_CONSUMER, event.event_id)
    .first<ReceiptRow>();
  if (existing) {
    if (existing.payload_hash !== payloadHash) {
      throw new AppError(
        'INTEGRATION_EVENT_ID_CONFLICT',
        'The integration event identity was reused with different content',
        409,
        'invariant',
      );
    }
    if (
      existing.status === 'COMPLETED' ||
      existing.status === 'IGNORED_STALE' ||
      existing.status === 'REVIEW_REQUIRED'
    ) {
      return { replay: true, terminalStatus: existing.status } as {
        replay: true;
        terminalStatus: IntegrationOutcome['status'];
      };
    }
    await database
      .prepare(
        `UPDATE integration_event_receipt
         SET status = 'PROCESSING', attempt_count = attempt_count + 1,
             last_error_code = NULL, updated_at = ?
         WHERE consumer_name = ? AND event_id = ?`,
      )
      .bind(nowIso(), INTEGRATION_CONSUMER, event.event_id)
      .run();
    return { replay: true };
  }
  const now = nowIso();
  const inserted = await database
    .prepare(
      `INSERT OR IGNORE INTO integration_event_receipt
       (consumer_name, event_id, event_type, schema_version, source_environment,
        purchase_id, order_id, correlation_id, payload_hash, payload_json, status,
        attempt_count, received_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PROCESSING', 1, ?, ?)`,
    )
    .bind(
      INTEGRATION_CONSUMER,
      event.event_id,
      event.event_type,
      event.schema_version,
      event.source.environment,
      event.purchase_id,
      event.order_id,
      event.correlation_id,
      payloadHash,
      rawBody,
      now,
      now,
    )
    .run();
  if ((inserted.meta.changes ?? 0) === 0) {
    const raced = await database
      .prepare(
        `SELECT payload_hash, status FROM integration_event_receipt
         WHERE consumer_name = ? AND event_id = ?`,
      )
      .bind(INTEGRATION_CONSUMER, event.event_id)
      .first<ReceiptRow>();
    if (!raced || raced.payload_hash !== payloadHash) {
      throw new AppError(
        'INTEGRATION_EVENT_ID_CONFLICT',
        'The integration event identity was reused with different content',
        409,
        'invariant',
      );
    }
    return {
      replay: true,
      ...(raced.status === 'COMPLETED' ||
      raced.status === 'IGNORED_STALE' ||
      raced.status === 'REVIEW_REQUIRED'
        ? { terminalStatus: raced.status as IntegrationOutcome['status'] }
        : {}),
    };
  }
  return { replay: false };
}

async function finishReceipt(
  database: D1Database,
  eventId: string,
  status: 'COMPLETED' | 'FAILED_RETRYABLE' | 'IGNORED_STALE' | 'REVIEW_REQUIRED',
  errorCode: string | null = null,
): Promise<void> {
  const now = nowIso();
  await database
    .prepare(
      `UPDATE integration_event_receipt
       SET status = ?, last_error_code = ?, processed_at = ?, updated_at = ?
       WHERE consumer_name = ? AND event_id = ?`,
    )
    .bind(status, errorCode, now, now, INTEGRATION_CONSUMER, eventId)
    .run();
}

async function acceptFinancialState(
  database: D1Database,
  event: PaymentLmsEvent,
): Promise<'ACCEPTED' | 'CONFLICT' | 'STALE'> {
  const current = await database
    .prepare('SELECT state, aggregate_version FROM purchase_financial_state WHERE purchase_id = ?')
    .bind(event.purchase_id)
    .first<FinancialRow>();
  if (current && event.source.aggregate_version < current.aggregate_version) return 'STALE';
  if (
    current &&
    ['REFUNDED', 'REVERSED'].includes(current.state) &&
    ['PAID', 'DISPUTED'].includes(event.financial.state)
  )
    return 'CONFLICT';
  if (
    current &&
    event.source.aggregate_version === current.aggregate_version &&
    event.financial.state !== current.state
  ) {
    return 'CONFLICT';
  }
  const now = nowIso();
  await database
    .prepare(
      `INSERT INTO purchase_financial_state
       (purchase_id, order_id, state, aggregate_version, last_event_id,
        provider_reference, occurred_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(purchase_id) DO UPDATE SET
         state = excluded.state,
         aggregate_version = excluded.aggregate_version,
         last_event_id = excluded.last_event_id,
         provider_reference = excluded.provider_reference,
         occurred_at = excluded.occurred_at,
         updated_at = excluded.updated_at
       WHERE excluded.aggregate_version > purchase_financial_state.aggregate_version`,
    )
    .bind(
      event.purchase_id,
      event.order_id,
      event.financial.state,
      event.source.aggregate_version,
      event.event_id,
      event.financial.provider_reference,
      event.occurred_at,
      now,
    )
    .run();
  return 'ACCEPTED';
}

async function existingProvisioning(database: D1Database, purchaseId: string) {
  return database
    .prepare(
      `SELECT id, order_id, purchaser_email, recipient_email, recipient_user_id, status,
              expected_resource_count, account_created, activation_requested
       FROM purchase_provisioning WHERE purchase_id = ?`,
    )
    .bind(purchaseId)
    .first<{
      account_created: number;
      activation_requested: number;
      expected_resource_count: number;
      id: string;
      order_id: string;
      purchaser_email: string;
      recipient_email: string;
      recipient_user_id: string | null;
      status: string;
    }>();
}

async function ensureProvisioning(
  database: D1Database,
  event: PaymentConfirmedEvent,
): Promise<string> {
  let provisioning = await existingProvisioning(database, event.purchase_id);
  if (provisioning) {
    const conflict =
      provisioning.order_id !== event.order_id ||
      provisioning.purchaser_email !== event.purchaser.email ||
      provisioning.recipient_email !== event.recipient.email ||
      provisioning.expected_resource_count !== event.resources.length;
    if (conflict) {
      throw new AppError(
        'PROVISIONING_SNAPSHOT_CONFLICT',
        'The purchase provisioning snapshot conflicts with an earlier event',
        409,
        'invariant',
      );
    }
  } else {
    const id = crypto.randomUUID();
    const now = nowIso();
    await database
      .prepare(
        `INSERT OR IGNORE INTO purchase_provisioning
         (id, purchase_id, order_id, order_reference, correlation_id, purchaser_email,
          recipient_email, offer_code, status, expected_resource_count,
          granted_resource_count, attempt_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, 0, 0, ?, ?)`,
      )
      .bind(
        id,
        event.purchase_id,
        event.order_id,
        event.order_reference,
        event.correlation_id,
        event.purchaser.email,
        event.recipient.email,
        event.offer.offer_code,
        event.resources.length,
        now,
        now,
      )
      .run();
    provisioning = await existingProvisioning(database, event.purchase_id);
  }
  if (!provisioning) throw new Error('PROVISIONING_CREATE_FAILED');
  const now = nowIso();
  await database
    .prepare(
      `UPDATE purchase_provisioning
       SET status = 'IN_PROGRESS', attempt_count = attempt_count + 1,
           started_at = COALESCE(started_at, ?), last_error_code = NULL, updated_at = ?
       WHERE id = ? AND status <> 'COMPLETED'`,
    )
    .bind(now, now, provisioning.id)
    .run();
  for (const resource of event.resources) {
    await database
      .prepare(
        `INSERT OR IGNORE INTO purchase_resource_intent
         (id, provisioning_id, resource_type, resource_id, resource_code, source_id,
          status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        provisioning.id,
        resource.resource_type,
        resource.resource_id,
        resource.resource_code,
        sourceId(event, resource.fulfillment_id),
        now,
        now,
      )
      .run();
  }
  const intents = await database
    .prepare(
      'SELECT resource_type, resource_id, source_id FROM purchase_resource_intent WHERE provisioning_id = ?',
    )
    .bind(provisioning.id)
    .all<{ resource_type: string; resource_id: string; source_id: string }>();
  if (
    intents.results.length !== event.resources.length ||
    event.resources.some(
      (resource) =>
        !intents.results.some(
          (intent) =>
            intent.resource_type === resource.resource_type &&
            intent.resource_id === resource.resource_id &&
            intent.source_id === sourceId(event, resource.fulfillment_id),
        ),
    )
  ) {
    throw new AppError(
      'PROVISIONING_RESOURCE_CONFLICT',
      'The purchase resource snapshot conflicts with an earlier event',
      409,
      'invariant',
    );
  }
  return provisioning.id;
}

async function grantResource(
  database: D1Database,
  event: PaymentConfirmedEvent,
  provisioningId: string,
  userId: string,
  resource: PaymentConfirmedEvent['resources'][number],
): Promise<void> {
  const purchaseSourceId = sourceId(event, resource.fulfillment_id);
  const course = await database
    .prepare('SELECT id FROM course WHERE id = ?')
    .bind(resource.resource_id)
    .first<{ id: string }>();
  if (!course) throw new Error(`RESOURCE_NOT_FOUND:${resource.resource_id}`);
  const existing = await database
    .prepare(
      `SELECT id, status FROM entitlement
       WHERE user_id = ? AND resource_type = ? AND resource_id = ?
         AND source_type = 'PURCHASE' AND source_id = ?`,
    )
    .bind(userId, resource.resource_type, resource.resource_id, purchaseSourceId)
    .first<{ id: string; status: string }>();
  const now = nowIso();
  let entitlementId = existing?.id;
  if (!existing) {
    entitlementId = crypto.randomUUID();
    const inserted = await database
      .prepare(
        `INSERT OR IGNORE INTO entitlement
         (id, user_id, resource_type, resource_id, source_type, source_id, status,
          starts_at, expires_at, granted_at, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'PURCHASE', ?, 'ACTIVE', ?, NULL, ?, ?, ?, ?)`,
      )
      .bind(
        entitlementId,
        userId,
        resource.resource_type,
        resource.resource_id,
        purchaseSourceId,
        event.occurred_at,
        now,
        `Purchase ${event.order_reference}`,
        now,
        now,
      )
      .run();
    if ((inserted.meta.changes ?? 0) > 0) {
      await database
        .prepare(
          `INSERT INTO access_audit_event
           (id, subject_user_id, resource_type, resource_id, entitlement_id, event_type,
            reason, after_json, request_id, occurred_at)
           VALUES (?, ?, ?, ?, ?, 'ENTITLEMENT_GRANTED', ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          userId,
          resource.resource_type,
          resource.resource_id,
          entitlementId,
          `Purchase ${event.order_reference}`,
          JSON.stringify({ sourceId: purchaseSourceId, sourceType: 'PURCHASE', status: 'ACTIVE' }),
          event.correlation_id,
          now,
        )
        .run();
    }
    const raced = await database
      .prepare(
        `SELECT id, status FROM entitlement
         WHERE user_id = ? AND resource_type = ? AND resource_id = ?
           AND source_type = 'PURCHASE' AND source_id = ?`,
      )
      .bind(userId, resource.resource_type, resource.resource_id, purchaseSourceId)
      .first<{ id: string; status: string }>();
    entitlementId = raced?.id;
    if (!raced) throw new Error('ENTITLEMENT_GRANT_FAILED');
  }
  await database
    .prepare(
      `UPDATE purchase_resource_intent
       SET status = ?, entitlement_id = ?, last_error_code = NULL, updated_at = ?
       WHERE provisioning_id = ? AND source_id = ?`,
    )
    .bind(
      existing?.status === 'SUSPENDED'
        ? 'SUSPENDED'
        : existing?.status === 'REVOKED'
          ? 'REVOKED'
          : 'GRANTED',
      entitlementId,
      now,
      provisioningId,
      purchaseSourceId,
    )
    .run();
}

async function provisionPayment(
  database: D1Database,
  event: PaymentConfirmedEvent,
  accounts: RecipientAccountGateway,
): Promise<string> {
  const provisioningId = await ensureProvisioning(database, event);
  const current = await existingProvisioning(database, event.purchase_id);
  if (current?.status === 'COMPLETED') return provisioningId;
  const account = await accounts.resolveOrCreate({
    displayName: event.recipient.display_name,
    email: event.recipient.email,
  });
  const now = nowIso();
  await database
    .prepare(
      `UPDATE purchase_provisioning SET recipient_user_id = ?, account_created = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      account.userId,
      account.created ? 1 : (current?.account_created ?? 0),
      now,
      provisioningId,
    )
    .run();
  for (const resource of event.resources) {
    try {
      await grantResource(database, event, provisioningId, account.userId, resource);
      await database
        .prepare(
          `UPDATE purchase_provisioning SET granted_resource_count=(SELECT count(*) FROM purchase_resource_intent WHERE provisioning_id=? AND entitlement_id IS NOT NULL), updated_at=? WHERE id=?`,
        )
        .bind(provisioningId, nowIso(), provisioningId)
        .run();
    } catch (error) {
      await database
        .prepare(
          `UPDATE purchase_resource_intent SET status='FAILED_RETRYABLE', last_error_code=?, updated_at=? WHERE provisioning_id=? AND source_id=? AND entitlement_id IS NULL`,
        )
        .bind(
          error instanceof Error ? error.message.slice(0, 200) : 'RESOURCE_GRANT_FAILED',
          nowIso(),
          provisioningId,
          sourceId(event, resource.fulfillment_id),
        )
        .run();
      throw error;
    }
  }
  const granted = await database
    .prepare(
      `SELECT count(*) AS count FROM purchase_resource_intent
       WHERE provisioning_id = ? AND status IN ('GRANTED', 'SUSPENDED', 'REVOKED')`,
    )
    .bind(provisioningId)
    .first<{ count: number }>();
  if (granted?.count !== event.resources.length) throw new Error('RESOURCE_GRANT_INCOMPLETE');

  let activationRequested = current?.activation_requested ?? 0;
  if (account.accountState === 'PENDING_ACTIVATION') {
    const requested = await accounts.requestActivation({
      courseIds: event.resources.map((resource) => resource.resource_id),
      email: event.recipient.email,
      sourceKey: `purchase:${event.purchase_id}:activation`,
      userId: account.userId,
    });
    activationRequested = requested || activationRequested === 1 ? 1 : 0;
  } else if (account.accountState === 'ACTIVE') {
    await accounts.requestCourseUnlocked({
      courseIds: event.resources.map((resource) => resource.resource_id),
      email: event.recipient.email,
      logicalKey: `purchase:${event.purchase_id}:course-unlocked`,
      userId: account.userId,
    });
  } else {
    await openReconciliationCase(database, event, 'RECIPIENT_ACCOUNT_RESTRICTED', {
      accountState: account.accountState,
      userId: account.userId,
    });
    throw new AppError(
      'RECIPIENT_ACCOUNT_RESTRICTED',
      'The recipient account requires review',
      409,
      'invariant',
    );
  }
  await database
    .prepare(
      `UPDATE purchase_provisioning
       SET status = 'COMPLETED', granted_resource_count = ?, activation_requested = ?,
           completed_at = ?, last_error_code = NULL, updated_at = ? WHERE id = ?`,
    )
    .bind(event.resources.length, activationRequested, now, now, provisioningId)
    .run();
  await audit(database, event, 'SUCCESS', 'PROVISIONING_COMPLETED', provisioningId, {
    accountCreated: account.created,
    accountState: account.accountState,
    resourceCount: event.resources.length,
    userId: account.userId,
  });
  return provisioningId;
}

async function applyAccessState(
  database: D1Database,
  event: Exclude<PaymentLmsEvent, { event_type: 'PAYMENT_CONFIRMED' }>,
): Promise<'COMPLETED' | 'REVIEW_REQUIRED'> {
  const provisioning = await existingProvisioning(database, event.purchase_id);
  if (!provisioning) {
    await openReconciliationCase(database, event, 'PURCHASE_NOT_PROVISIONED', {
      financialState: event.financial.state,
    });
    await audit(database, event, 'REVIEW_REQUIRED', 'PURCHASE_NOT_PROVISIONED');
    return 'REVIEW_REQUIRED';
  }
  const intents = await database
    .prepare(
      `SELECT i.id, i.entitlement_id, i.status, e.status AS entitlement_status,
              e.user_id, e.resource_type, e.resource_id, e.source_type, e.source_id,
              i.source_id AS expected_source_id, i.resource_id AS expected_resource_id
       FROM purchase_resource_intent i
       LEFT JOIN entitlement e ON e.id = i.entitlement_id
       WHERE i.provisioning_id = ?`,
    )
    .bind(provisioning.id)
    .all<{
      entitlement_id: string | null;
      entitlement_status: string | null;
      id: string;
      resource_id: string | null;
      resource_type: string | null;
      status: string;
      user_id: string | null;
      source_type: string | null;
      source_id: string | null;
      expected_source_id: string;
      expected_resource_id: string;
    }>();
  const validSource = (intent: (typeof intents.results)[number]) =>
    Boolean(
      intent.entitlement_id &&
      intent.entitlement_status &&
      intent.source_type === 'PURCHASE' &&
      intent.resource_type === 'COURSE' &&
      intent.source_id === intent.expected_source_id &&
      intent.resource_id === intent.expected_resource_id &&
      intent.user_id === provisioning.recipient_user_id,
    );
  const inconsistent =
    intents.results.length === 0 || intents.results.some((intent) => !validSource(intent));
  if (inconsistent) {
    await openReconciliationCase(database, event, 'ENTITLEMENT_SOURCE_INCONSISTENT', {
      provisioningId: provisioning.id,
    });
  }
  const target =
    event.event_type === 'DISPUTE_OPENED'
      ? 'SUSPENDED'
      : event.event_type === 'DISPUTE_RESOLVED' && event.resolution === 'WON'
        ? 'ACTIVE'
        : 'REVOKED';
  const now = nowIso();
  for (const intent of intents.results) {
    if (!validSource(intent) || !intent.entitlement_status) continue;
    const shouldUpdate =
      (target === 'SUSPENDED' && intent.entitlement_status === 'ACTIVE') ||
      (target === 'ACTIVE' && intent.entitlement_status === 'SUSPENDED') ||
      (target === 'REVOKED' && ['ACTIVE', 'SUSPENDED'].includes(intent.entitlement_status));
    if (!shouldUpdate) continue;
    await database.batch([
      database
        .prepare(
          `UPDATE entitlement SET status = ?, suspended_at = ?, revoked_at = ?, updated_at = ?
           WHERE id = ? AND source_type = 'PURCHASE' AND source_id = ?`,
        )
        .bind(
          target,
          target === 'SUSPENDED' ? now : null,
          target === 'REVOKED' ? now : null,
          now,
          intent.entitlement_id,
          intent.expected_source_id,
        ),
      database
        .prepare(`UPDATE purchase_resource_intent SET status = ?, updated_at = ? WHERE id = ?`)
        .bind(target === 'ACTIVE' ? 'GRANTED' : target, now, intent.id),
      database
        .prepare(
          `INSERT INTO access_audit_event
           (id, subject_user_id, resource_type, resource_id, entitlement_id, event_type,
            reason, before_json, after_json, request_id, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          intent.user_id,
          intent.resource_type,
          intent.resource_id,
          intent.entitlement_id,
          target === 'ACTIVE'
            ? 'ENTITLEMENT_RESTORED'
            : target === 'SUSPENDED'
              ? 'ENTITLEMENT_SUSPENDED'
              : 'ENTITLEMENT_REVOKED',
          `${event.event_type} for purchase ${event.order_reference}`,
          JSON.stringify({ status: intent.entitlement_status }),
          JSON.stringify({ status: target }),
          event.correlation_id,
          now,
        ),
    ]);
  }
  await audit(database, event, 'SUCCESS', `PURCHASE_ACCESS_${target}`, provisioning.id, {
    resourceCount: intents.results.length,
  });
  return inconsistent ? 'REVIEW_REQUIRED' : 'COMPLETED';
}

async function processClaimedIntegrationEvent(input: {
  accounts: RecipientAccountGateway;
  database: D1Database;
  event: PaymentLmsEvent;
  payloadHash: string;
  rawBody: string;
}): Promise<IntegrationOutcome> {
  const claim = await claimIntegrationEvent(
    input.database,
    input.event,
    input.payloadHash,
    input.rawBody,
  );
  if (claim.terminalStatus) {
    if (claim.terminalStatus === 'REVIEW_REQUIRED') {
      return {
        eventId: input.event.event_id,
        reason: 'PREVIOUSLY_REVIEW_REQUIRED',
        replay: true,
        status: 'REVIEW_REQUIRED',
      };
    }
    return {
      eventId: input.event.event_id,
      replay: true,
      status: claim.terminalStatus,
    } as IntegrationOutcome;
  }
  try {
    const financial = await acceptFinancialState(input.database, input.event);
    if (financial === 'STALE') {
      await finishReceipt(input.database, input.event.event_id, 'IGNORED_STALE');
      await audit(input.database, input.event, 'NO_OP', 'STALE_FINANCIAL_EVENT');
      return { eventId: input.event.event_id, replay: claim.replay, status: 'IGNORED_STALE' };
    }
    if (financial === 'CONFLICT') {
      await openReconciliationCase(input.database, input.event, 'FINANCIAL_VERSION_CONFLICT', {
        aggregateVersion: input.event.source.aggregate_version,
        incomingState: input.event.financial.state,
      });
      await finishReceipt(
        input.database,
        input.event.event_id,
        'REVIEW_REQUIRED',
        'FINANCIAL_VERSION_CONFLICT',
      );
      return {
        eventId: input.event.event_id,
        reason: 'FINANCIAL_VERSION_CONFLICT',
        replay: claim.replay,
        status: 'REVIEW_REQUIRED',
      };
    }
    if (input.event.event_type === 'PAYMENT_CONFIRMED') {
      const provisioningId = await provisionPayment(input.database, input.event, input.accounts);
      await finishReceipt(input.database, input.event.event_id, 'COMPLETED');
      return {
        eventId: input.event.event_id,
        provisioningId,
        replay: claim.replay,
        status: 'COMPLETED',
      };
    }
    const result = await applyAccessState(input.database, input.event);
    if (result === 'REVIEW_REQUIRED') {
      await finishReceipt(
        input.database,
        input.event.event_id,
        'REVIEW_REQUIRED',
        'PURCHASE_NOT_PROVISIONED',
      );
      return {
        eventId: input.event.event_id,
        reason: 'PURCHASE_NOT_PROVISIONED',
        replay: claim.replay,
        status: 'REVIEW_REQUIRED',
      };
    }
    await finishReceipt(input.database, input.event.event_id, 'COMPLETED');
    return { eventId: input.event.event_id, replay: claim.replay, status: 'COMPLETED' };
  } catch (error) {
    const code =
      error instanceof AppError ? error.code : error instanceof Error ? error.message : 'UNKNOWN';
    const reviewRequired = error instanceof AppError && error.status === 409;
    await finishReceipt(
      input.database,
      input.event.event_id,
      reviewRequired ? 'REVIEW_REQUIRED' : 'FAILED_RETRYABLE',
      code.slice(0, 200),
    );
    const provisioning = await existingProvisioning(input.database, input.event.purchase_id);
    if (provisioning) {
      await input.database
        .prepare(
          `UPDATE purchase_provisioning SET status = ?, last_error_code = ?, updated_at = ?
           WHERE id = ? AND status <> 'COMPLETED'`,
        )
        .bind(
          reviewRequired ? 'REVIEW_REQUIRED' : 'FAILED_RETRYABLE',
          code.slice(0, 200),
          nowIso(),
          provisioning.id,
        )
        .run();
    }
    await audit(
      input.database,
      input.event,
      reviewRequired ? 'REVIEW_REQUIRED' : 'FAILED',
      'PROVISIONING_FAILED',
      provisioning?.id,
      { errorCode: code.slice(0, 200) },
    );
    throw error;
  }
}

export async function processIntegrationEvent(
  input: Parameters<typeof processClaimedIntegrationEvent>[0],
): Promise<IntegrationOutcome> {
  const owner = crypto.randomUUID();
  const now = new Date();
  const claim = await input.database
    .prepare(
      `INSERT INTO purchase_processing_lease (purchase_id, owner_id, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(purchase_id) DO UPDATE SET owner_id = excluded.owner_id,
         expires_at = excluded.expires_at
       WHERE purchase_processing_lease.expires_at <= ?`,
    )
    .bind(
      input.event.purchase_id,
      owner,
      new Date(now.getTime() + 5 * 60_000).toISOString(),
      now.toISOString(),
    )
    .run();
  if (claim.meta.changes !== 1) {
    throw new AppError(
      'PURCHASE_PROCESSING_BUSY',
      'Purchase processing is in progress',
      503,
      'dependency',
    );
  }
  try {
    return await processClaimedIntegrationEvent(input);
  } finally {
    await input.database
      .prepare('DELETE FROM purchase_processing_lease WHERE purchase_id = ? AND owner_id = ?')
      .bind(input.event.purchase_id, owner)
      .run();
  }
}

export async function listProvisioning(
  database: D1Database,
  input: { limit?: number; status?: string },
) {
  const limit = Math.min(100, Math.max(1, input.limit ?? 50));
  const query = input.status
    ? database
        .prepare(
          `SELECT p.*, u.name AS recipient_name, a.status AS account_status
           FROM purchase_provisioning p
           LEFT JOIN "user" u ON u.id = p.recipient_user_id
           LEFT JOIN app_account a ON a.user_id = p.recipient_user_id
           WHERE p.status = ? ORDER BY p.updated_at DESC LIMIT ?`,
        )
        .bind(input.status, limit)
    : database
        .prepare(
          `SELECT p.*, u.name AS recipient_name, a.status AS account_status
           FROM purchase_provisioning p
           LEFT JOIN "user" u ON u.id = p.recipient_user_id
           LEFT JOIN app_account a ON a.user_id = p.recipient_user_id
           ORDER BY p.updated_at DESC LIMIT ?`,
        )
        .bind(limit);
  return (await query.all<ProvisioningReadRow>()).results.map(provisioningView);
}

type ProvisioningReadRow = {
  account_created: number;
  account_status: string | null;
  activation_requested: number;
  completed_at: string | null;
  correlation_id: string;
  expected_resource_count: number;
  granted_resource_count: number;
  id: string;
  last_error_code: string | null;
  offer_code: string;
  order_id: string;
  order_reference: string;
  purchase_id: string;
  purchaser_email: string;
  recipient_email: string;
  recipient_name: string | null;
  recipient_user_id: string | null;
  status: 'COMPLETED' | 'FAILED_RETRYABLE' | 'IN_PROGRESS' | 'PENDING' | 'REVIEW_REQUIRED';
  updated_at: string;
};

function provisioningView(row: ProvisioningReadRow) {
  return {
    accountState: row.account_status,
    completedAt: row.completed_at,
    correlationId: row.correlation_id,
    expectedResourceCount: row.expected_resource_count,
    grantedResourceCount: row.granted_resource_count,
    id: row.id,
    lastErrorCode: row.last_error_code,
    offerCode: row.offer_code,
    orderReference: row.order_reference,
    purchaseId: row.purchase_id,
    recipientEmail: row.recipient_email,
    recipientName: row.recipient_name,
    status: row.status,
    updatedAt: row.updated_at,
  };
}

export async function provisioningDetail(database: D1Database, provisioningId: string) {
  const provisioning = await database
    .prepare(
      `SELECT p.*, u.name AS recipient_name, a.status AS account_status
       FROM purchase_provisioning p
       LEFT JOIN "user" u ON u.id = p.recipient_user_id
       LEFT JOIN app_account a ON a.user_id = p.recipient_user_id
       WHERE p.id = ?`,
    )
    .bind(provisioningId)
    .first<ProvisioningReadRow>();
  if (!provisioning)
    throw new AppError('PROVISIONING_NOT_FOUND', 'Provisioning not found', 404, 'validation');
  const [resources, events, cases] = await Promise.all([
    database
      .prepare(
        'SELECT * FROM purchase_resource_intent WHERE provisioning_id = ? ORDER BY created_at',
      )
      .bind(provisioningId)
      .all<{
        entitlement_id: string | null;
        id: string;
        resource_code: string | null;
        resource_id: string;
        resource_type: 'COURSE';
        source_id: string;
        status: string;
      }>(),
    database
      .prepare(
        `SELECT event_id, event_type, status, attempt_count, last_error_code, received_at,
                processed_at, correlation_id
         FROM integration_event_receipt WHERE purchase_id = ? ORDER BY received_at`,
      )
      .bind(provisioning.purchase_id)
      .all<{
        attempt_count: number;
        event_id: string;
        event_type: string;
        last_error_code: string | null;
        processed_at: string | null;
        received_at: string;
        status: string;
      }>(),
    database
      .prepare(
        `SELECT id, case_type, status, details_json, opened_at, resolved_at
         FROM provisioning_reconciliation_case WHERE purchase_id = ? ORDER BY opened_at`,
      )
      .bind(provisioning.purchase_id)
      .all<{
        case_type: string;
        id: string;
        opened_at: string;
        resolved_at: string | null;
        status: 'OPEN' | 'RESOLVED';
      }>(),
  ]);
  return {
    cases: cases.results.map((item) => ({
      caseType: item.case_type,
      id: item.id,
      openedAt: item.opened_at,
      resolvedAt: item.resolved_at,
      status: item.status,
    })),
    events: events.results.map((item) => ({
      attemptCount: item.attempt_count,
      eventId: item.event_id,
      eventType: item.event_type,
      lastErrorCode: item.last_error_code,
      processedAt: item.processed_at,
      receivedAt: item.received_at,
      status: item.status,
    })),
    provisioning: {
      ...provisioningView(provisioning),
      accountCreated: provisioning.account_created === 1,
      activationRequested: provisioning.activation_requested === 1,
      orderId: provisioning.order_id,
      purchaserEmail: provisioning.purchaser_email,
      recipientUserId: provisioning.recipient_user_id,
    },
    resources: resources.results.map((item) => ({
      entitlementId: item.entitlement_id,
      id: item.id,
      resourceCode: item.resource_code,
      resourceId: item.resource_id,
      resourceType: item.resource_type,
      sourceId: item.source_id,
      status: item.status,
    })),
  };
}

export async function listOpenProvisioningCases(
  database: D1Database,
  staging = false,
  now = Date.now(),
) {
  const rows = await database
    .prepare(
      `SELECT c.id,c.purchase_id,c.event_id,c.case_type,c.opened_at,
        j.id AS mail_id,j.kind,j.status,j.last_error_code,${diagnosticProjection('j')}
       FROM provisioning_reconciliation_case c
       LEFT JOIN communication_job j ON c.case_type='COMMUNICATION_PROVIDER_ATTENTION' AND c.event_id='communication:'||j.id
       WHERE c.status='OPEN' ORDER BY c.opened_at DESC LIMIT 100`,
    )
    .all<
      {
        id: string;
        purchase_id: string | null;
        event_id: string | null;
        case_type: string;
        opened_at: string;
        mail_id: string | null;
      } & DiagnosticRow
    >();
  return rows.results.map((row) => ({
    id: row.id,
    purchaseId: row.purchase_id,
    eventId: row.event_id,
    caseType: row.case_type,
    openedAt: row.opened_at,
    ...(row.mail_id
      ? { communication: communicationDiagnostic({ ...row, id: row.mail_id }, staging, now) }
      : {}),
  }));
}

export async function detectProvisioningIssues(database: D1Database, now = new Date()) {
  const threshold = new Date(now.getTime() - 10 * 60 * 1_000).toISOString();
  const stuck = await database
    .prepare(
      `SELECT id, purchase_id, status, last_error_code FROM purchase_provisioning
       WHERE status <> 'COMPLETED' AND created_at <= ?`,
    )
    .bind(threshold)
    .all<{ id: string; last_error_code: string | null; purchase_id: string; status: string }>();
  let opened = 0;
  for (const item of stuck.results) {
    const result = await database
      .prepare(
        `INSERT OR IGNORE INTO provisioning_reconciliation_case
         (id, purchase_id, event_id, case_type, status, details_json, opened_at)
         VALUES (?, ?, NULL, 'PROVISIONING_STUCK_OVER_10_MIN', 'OPEN', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        item.purchase_id,
        JSON.stringify({
          errorCode: item.last_error_code,
          provisioningId: item.id,
          status: item.status,
        }),
        now.toISOString(),
      )
      .run();
    opened += result.meta.changes ?? 0;
  }
  const inconsistent = await database
    .prepare(
      `SELECT i.provisioning_id, p.purchase_id FROM purchase_resource_intent i
       JOIN purchase_provisioning p ON p.id = i.provisioning_id
       LEFT JOIN entitlement e ON e.id = i.entitlement_id
       WHERE i.status IN ('GRANTED', 'SUSPENDED', 'REVOKED') AND
        (e.id IS NULL OR e.source_type<>'PURCHASE' OR e.source_id<>i.source_id
         OR e.resource_type<>i.resource_type OR e.resource_id<>i.resource_id
         OR e.user_id<>p.recipient_user_id)`,
    )
    .all<{ provisioning_id: string; purchase_id: string }>();
  for (const item of inconsistent.results) {
    const result = await database
      .prepare(
        `INSERT OR IGNORE INTO provisioning_reconciliation_case
       (id, purchase_id, event_id, case_type, status, details_json, opened_at)
       VALUES (?, ?, NULL, 'ENTITLEMENT_SOURCE_INCONSISTENT', 'OPEN', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        item.purchase_id,
        JSON.stringify({ provisioningId: item.provisioning_id }),
        now.toISOString(),
      )
      .run();
    opened += result.meta.changes ?? 0;
  }
  const receipts = await database
    .prepare(
      `SELECT event_id, purchase_id, status, last_error_code FROM integration_event_receipt
     WHERE status NOT IN ('COMPLETED', 'IGNORED_STALE') AND received_at <= ?`,
    )
    .bind(threshold)
    .all<{
      event_id: string;
      purchase_id: string;
      status: string;
      last_error_code: string | null;
    }>();
  for (const item of receipts.results) {
    const result = await database
      .prepare(
        `INSERT OR IGNORE INTO provisioning_reconciliation_case
       (id, purchase_id, event_id, case_type, status, details_json, opened_at)
       VALUES (?, ?, ?, 'EVENT_PROCESSING_INCOMPLETE', 'OPEN', ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        item.purchase_id,
        item.event_id,
        JSON.stringify({ status: item.status, errorCode: item.last_error_code }),
        now.toISOString(),
      )
      .run();
    opened += result.meta.changes ?? 0;
  }
  return {
    inconsistentEntitlements: inconsistent.results.length,
    openedCases: opened,
    stuck: stuck.results.length,
  };
}

import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { paymentLmsEventSchema, payloadSha256, type PaymentLmsEvent } from './model';
import {
  detectProvisioningIssues,
  processIntegrationEvent,
  type RecipientAccountGateway,
} from './repository';

const at = '2026-09-27T00:00:00.000Z';
const course1 = '11111111-1111-4111-8111-111111111111';
const course2 = '22222222-2222-4222-8222-222222222222';
const migrations = ['packages/db/migrations/0001_baseline.sql'];

class TestStatement {
  private values: SQLInputValue[] = [];
  constructor(private readonly statement: StatementSync) {}
  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values as SQLInputValue[];
    return this as unknown as D1PreparedStatement;
  }
  async first<T>(): Promise<T | null> {
    return (this.statement.get(...this.values) as T | undefined) ?? null;
  }
  async all<T>(): Promise<D1Result<T>> {
    return { results: this.statement.all(...this.values) as T[] } as D1Result<T>;
  }
  async run<T>(): Promise<D1Result<T>> {
    const result = this.statement.run(...this.values);
    return {
      meta: { changes: Number(result.changes) },
      results: [],
      success: true,
    } as unknown as D1Result<T>;
  }
}

class TestDatabase {
  constructor(readonly sqlite: DatabaseSync) {}
  prepare(sql: string): D1PreparedStatement {
    return new TestStatement(this.sqlite.prepare(sql)) as unknown as D1PreparedStatement;
  }
  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.sqlite.exec('BEGIN');
    try {
      const results: D1Result<T>[] = [];
      for (const statement of statements) {
        results.push(await (statement as unknown as TestStatement).run<T>());
      }
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

function seed(database: DatabaseSync): void {
  for (const migration of migrations) database.exec(readFileSync(migration, 'utf8'));
  database.exec(`
    INSERT INTO course
      (id, slug, title, description, status, visibility, created_at, updated_at)
    VALUES ('${course1}', 'sample-course', 'SAMPLE', '', 'PUBLISHED', 'LISTED', '${at}', '${at}');
    INSERT INTO course_module
      (id, course_id, title, description, sort_order, status, created_at, updated_at)
    VALUES ('module-1', '${course1}', 'Module', '', 0, 'PUBLISHED', '${at}', '${at}');
    INSERT INTO lesson
      (id, course_id, module_id, slug, title, content_json, content_plain_text,
       sort_order, required_for_completion, status, published_at, created_at, updated_at)
    VALUES ('lesson-1', '${course1}', 'module-1', 'lesson', 'Lesson', '[]', '', 0, 1,
      'PUBLISHED', '${at}', '${at}', '${at}');
  `);
}

function event(
  eventType: PaymentLmsEvent['event_type'] = 'PAYMENT_CONFIRMED',
  input: {
    eventId?: string;
    purchaseId?: string;
    resources?: Array<{ fulfillmentId: string; resourceId: string }>;
    state?: 'DISPUTED' | 'PAID' | 'REFUNDED' | 'REVERSED';
    version?: number;
    resolution?: 'LOST' | 'WON';
  } = {},
): PaymentLmsEvent {
  const state =
    input.state ??
    (eventType === 'PAYMENT_CONFIRMED'
      ? 'PAID'
      : eventType === 'REFUND_COMPLETED'
        ? 'REFUNDED'
        : eventType === 'DISPUTE_OPENED'
          ? 'DISPUTED'
          : 'REVERSED');
  const value = {
    correlation_id: `correlation-${input.eventId ?? eventType}`,
    event_id: input.eventId ?? `event-${eventType.toLowerCase()}-${input.version ?? 1}`,
    event_type: eventType,
    financial: {
      accepted_amount: 149_000,
      currency: 'THB',
      provider_reference: 'payment-intent-123',
      state,
    },
    occurred_at: at,
    offer: { offer_code: 'course:sample-course', offer_id: 'offer-sample-123' },
    order_id: `order-${input.purchaseId ?? '123'}`,
    order_reference: 'PP-123',
    purchaser: { display_name: 'Payer', email: 'payer@example.com' },
    purchase_id: input.purchaseId ?? 'purchase-123',
    recipient: { display_name: 'Student', email: 'student@example.com' },
    resources: (
      input.resources ?? [{ fulfillmentId: 'fulfillment-sample', resourceId: course1 }]
    ).map((resource, index) => ({
      fulfillment_id: resource.fulfillmentId,
      resource_code: index === 0 ? 'SAMPLE' : 'SECOND',
      resource_id: resource.resourceId,
      resource_type: 'COURSE',
    })),
    ...(eventType === 'DISPUTE_RESOLVED' ? { resolution: input.resolution ?? 'LOST' } : {}),
    schema_version: 1,
    source: {
      aggregate_version: input.version ?? 1,
      environment: 'local',
      system: 'stripe-checkout',
    },
  };
  return paymentLmsEventSchema.parse(value);
}

function gateway(sqlite: DatabaseSync) {
  const activations: string[] = [];
  const unlocks: string[] = [];
  const implementation: RecipientAccountGateway = {
    async resolveOrCreate(input) {
      let row = sqlite
        .prepare(
          `SELECT u.id, a.status FROM "user" u
           LEFT JOIN app_account a ON a.user_id = u.id WHERE u.email = ?`,
        )
        .get(input.email) as { id: string; status: string | null } | undefined;
      let created = false;
      if (!row) {
        const id = crypto.randomUUID();
        sqlite
          .prepare(
            `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
             VALUES (?, ?, ?, 0, ?, ?)`,
          )
          .run(id, input.displayName, input.email, at, at);
        sqlite
          .prepare(
            `INSERT INTO app_account (user_id, status, created_at, updated_at)
             VALUES (?, 'PENDING_ACTIVATION', ?, ?)`,
          )
          .run(id, at, at);
        sqlite
          .prepare(
            `INSERT INTO profile (user_id, display_name, joined_at, updated_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(id, input.displayName, at, at);
        row = { id, status: 'PENDING_ACTIVATION' };
        created = true;
      }
      return {
        accountState: row.status as 'ACTIVE' | 'PENDING_ACTIVATION',
        created,
        userId: row.id,
      };
    },
    async requestActivation(input) {
      if (activations.includes(input.sourceKey)) return false;
      activations.push(input.sourceKey);
      return true;
    },
    async requestCourseUnlocked(input) {
      if (!unlocks.includes(input.logicalKey)) unlocks.push(input.logicalKey);
    },
  };
  return { activations, implementation, unlocks };
}

async function process(
  database: D1Database,
  accounts: RecipientAccountGateway,
  value: PaymentLmsEvent,
) {
  const rawBody = JSON.stringify(value);
  return processIntegrationEvent({
    accounts,
    database,
    event: value,
    payloadHash: await payloadSha256(rawBody),
    rawBody,
  });
}

describe('purchase provisioning repository', () => {
  let sqlite: DatabaseSync;
  let database: D1Database;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    seed(sqlite);
    database = new TestDatabase(sqlite) as unknown as D1Database;
  });
  afterEach(() => sqlite.close());

  it('creates one pending recipient and all bundle entitlements, then replays as a no-op', async () => {
    sqlite
      .prepare(
        `INSERT INTO course
         (id, slug, title, description, status, visibility, created_at, updated_at)
         VALUES (?, 'second-course', 'SECOND', '', 'PUBLISHED', 'LISTED', ?, ?)`,
      )
      .run(course2, at, at);
    const accounts = gateway(sqlite);
    const confirmed = event('PAYMENT_CONFIRMED', {
      resources: [
        { fulfillmentId: 'fulfillment-sample', resourceId: course1 },
        { fulfillmentId: 'fulfillment-second', resourceId: course2 },
      ],
    });
    const first = await process(database, accounts.implementation, confirmed);
    const replay = await process(database, accounts.implementation, confirmed);
    expect(first).toMatchObject({ replay: false, status: 'COMPLETED' });
    expect(replay).toMatchObject({ replay: true, status: 'COMPLETED' });
    expect(sqlite.prepare('SELECT count(*) AS count FROM "user"').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 2 });
    expect(accounts.activations).toEqual(['purchase:purchase-123:activation']);
  });

  it('reuses active and pending recipients without duplicate accounts', async () => {
    sqlite.exec(`
      INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES ('active-user', 'Student', 'student@example.com', 1, '${at}', '${at}');
      INSERT INTO app_account (user_id, status, activated_at, created_at, updated_at)
      VALUES ('active-user', 'ACTIVE', '${at}', '${at}', '${at}');
      INSERT INTO profile (user_id, display_name, joined_at, updated_at)
      VALUES ('active-user', 'Student', '${at}', '${at}');
    `);
    const accounts = gateway(sqlite);
    await process(database, accounts.implementation, event());
    expect(sqlite.prepare('SELECT count(*) AS count FROM "user"').get()).toEqual({ count: 1 });
    expect(accounts.unlocks).toEqual(['purchase:purchase-123:course-unlocked']);
    expect(accounts.activations).toEqual([]);
  });

  it('rejects changed fulfillment linkage even when the resource count is unchanged', async () => {
    const accounts = gateway(sqlite);
    await process(database, accounts.implementation, event());
    await expect(
      process(
        database,
        accounts.implementation,
        event('PAYMENT_CONFIRMED', {
          eventId: 'changed-fulfillment-snapshot',
          version: 2,
          resources: [{ fulfillmentId: 'changed-fulfillment', resourceId: course1 }],
        }),
      ),
    ).rejects.toThrow('resource snapshot conflicts');
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 1 });
  });

  it('retries only the missing resource after partial provisioning', async () => {
    const accounts = gateway(sqlite);
    const confirmed = event('PAYMENT_CONFIRMED', {
      resources: [
        { fulfillmentId: 'fulfillment-sample', resourceId: course1 },
        { fulfillmentId: 'fulfillment-second', resourceId: course2 },
      ],
    });
    await expect(process(database, accounts.implementation, confirmed)).rejects.toThrow(
      `RESOURCE_NOT_FOUND:${course2}`,
    );
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 1 });
    sqlite
      .prepare(
        `INSERT INTO course
         (id, slug, title, description, status, visibility, created_at, updated_at)
         VALUES (?, 'second-course', 'SECOND', '', 'PUBLISHED', 'LISTED', ?, ?)`,
      )
      .run(course2, at, at);
    await expect(process(database, accounts.implementation, confirmed)).resolves.toMatchObject({
      status: 'COMPLETED',
    });
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 2 });
  });

  it('reuses a pending recipient across independent purchases', async () => {
    const accounts = gateway(sqlite);
    await process(
      database,
      accounts.implementation,
      event('PAYMENT_CONFIRMED', {
        eventId: 'pending-purchase-one',
        purchaseId: 'pending-purchase-one',
      }),
    );
    await process(
      database,
      accounts.implementation,
      event('PAYMENT_CONFIRMED', {
        eventId: 'pending-purchase-two',
        purchaseId: 'pending-purchase-two',
      }),
    );
    expect(sqlite.prepare('SELECT count(*) AS count FROM "user"').get()).toEqual({ count: 1 });
    expect(
      sqlite.prepare('SELECT sum(account_created) AS created FROM purchase_provisioning').get(),
    ).toEqual({ created: 1 });
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 2 });
    expect(accounts.activations).toHaveLength(2);
  });

  it('refunds safely during partial provisioning and never grants the missing resource on late retry', async () => {
    const accounts = gateway(sqlite);
    const confirmed = event('PAYMENT_CONFIRMED', {
      resources: [
        { fulfillmentId: 'fulfillment-sample', resourceId: course1 },
        { fulfillmentId: 'fulfillment-second', resourceId: course2 },
      ],
    });
    await expect(process(database, accounts.implementation, confirmed)).rejects.toThrow(
      'RESOURCE_NOT_FOUND',
    );
    expect(
      sqlite.prepare('SELECT granted_resource_count FROM purchase_provisioning').get(),
    ).toEqual({ granted_resource_count: 1 });
    await expect(
      process(
        database,
        accounts.implementation,
        event('REFUND_COMPLETED', { eventId: 'refund-partial-purchase', version: 2 }),
      ),
    ).resolves.toMatchObject({ status: 'REVIEW_REQUIRED' });
    expect(sqlite.prepare('SELECT status FROM entitlement').get()).toEqual({ status: 'REVOKED' });
    await expect(process(database, accounts.implementation, confirmed)).resolves.toMatchObject({
      status: 'IGNORED_STALE',
    });
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 1 });
  });

  it('revokes only purchase grants on refund and preserves progress and a manual grant', async () => {
    const accounts = gateway(sqlite);
    await process(database, accounts.implementation, event());
    const user = sqlite.prepare('SELECT id FROM "user"').get() as { id: string };
    sqlite
      .prepare(
        `INSERT INTO entitlement
         (id, user_id, resource_type, resource_id, source_type, source_id, status, starts_at,
          granted_at, reason, created_at, updated_at)
         VALUES ('manual-grant', ?, 'COURSE', ?, 'MANUAL', 'manual-source', 'ACTIVE', ?, ?, 'Support grant', ?, ?)`,
      )
      .run(user.id, course1, at, at, at, at);
    sqlite
      .prepare(
        `INSERT INTO lesson_progress
         (id, user_id, course_id, lesson_id, status, started_at, last_viewed_at, created_at, updated_at)
         VALUES ('progress-1', ?, ?, 'lesson-1', 'IN_PROGRESS', ?, ?, ?, ?)`,
      )
      .run(user.id, course1, at, at, at, at);
    await process(
      database,
      accounts.implementation,
      event('REFUND_COMPLETED', { eventId: 'refund-event-123', version: 2 }),
    );
    expect(
      sqlite.prepare("SELECT status FROM entitlement WHERE source_type = 'PURCHASE'").get(),
    ).toEqual({
      status: 'REVOKED',
    });
    expect(
      sqlite.prepare("SELECT status FROM entitlement WHERE source_type = 'MANUAL'").get(),
    ).toEqual({
      status: 'ACTIVE',
    });
    expect(sqlite.prepare('SELECT count(*) AS count FROM lesson_progress').get()).toEqual({
      count: 1,
    });
  });

  it('suspends, restores, and finally revokes only the affected purchase on dispute outcomes', async () => {
    const accounts = gateway(sqlite);
    await process(database, accounts.implementation, event());
    await process(
      database,
      accounts.implementation,
      event('DISPUTE_OPENED', { eventId: 'dispute-open-123', version: 2 }),
    );
    expect(
      sqlite.prepare("SELECT status FROM entitlement WHERE source_type = 'PURCHASE'").get(),
    ).toEqual({
      status: 'SUSPENDED',
    });
    await process(
      database,
      accounts.implementation,
      event('DISPUTE_RESOLVED', {
        eventId: 'dispute-won-123',
        resolution: 'WON',
        state: 'PAID',
        version: 3,
      }),
    );
    expect(
      sqlite.prepare("SELECT status FROM entitlement WHERE source_type = 'PURCHASE'").get(),
    ).toEqual({
      status: 'ACTIVE',
    });
    await process(
      database,
      accounts.implementation,
      event('DISPUTE_OPENED', { eventId: 'dispute-open-456', version: 4 }),
    );
    await process(
      database,
      accounts.implementation,
      event('DISPUTE_RESOLVED', {
        eventId: 'dispute-lost-456',
        resolution: 'LOST',
        version: 5,
      }),
    );
    expect(
      sqlite.prepare("SELECT status FROM entitlement WHERE source_type = 'PURCHASE'").get(),
    ).toEqual({
      status: 'REVOKED',
    });
  });

  it('ignores late lower-version events and opens review for unseen refunded purchases', async () => {
    const accounts = gateway(sqlite);
    const review = await process(
      database,
      accounts.implementation,
      event('REFUND_COMPLETED', {
        eventId: 'refund-before-payment',
        purchaseId: 'purchase-unseen',
        version: 2,
      }),
    );
    expect(review.status).toBe('REVIEW_REQUIRED');
    const stale = await process(
      database,
      accounts.implementation,
      event('PAYMENT_CONFIRMED', {
        eventId: 'late-payment-event',
        purchaseId: 'purchase-unseen',
        version: 1,
      }),
    );
    expect(stale.status).toBe('IGNORED_STALE');
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 0 });
  });

  it('keeps an unprovisioned disputed purchase in review when payment arrives late and the dispute is lost', async () => {
    const accounts = gateway(sqlite);
    const purchaseId = 'unprovisioned-dispute-purchase';
    const opened = event('DISPUTE_OPENED', {
      eventId: 'unprovisioned-dispute-opened',
      purchaseId,
      version: 2,
    });
    const confirmed = event('PAYMENT_CONFIRMED', {
      eventId: 'unprovisioned-late-payment',
      purchaseId,
      version: 1,
    });
    const lost = event('DISPUTE_RESOLVED', {
      eventId: 'unprovisioned-dispute-lost',
      purchaseId,
      resolution: 'LOST',
      version: 3,
    });

    await expect(process(database, accounts.implementation, opened)).resolves.toMatchObject({
      reason: 'PURCHASE_NOT_PROVISIONED',
      status: 'REVIEW_REQUIRED',
    });
    await expect(process(database, accounts.implementation, confirmed)).resolves.toMatchObject({
      status: 'IGNORED_STALE',
    });
    await expect(process(database, accounts.implementation, lost)).resolves.toMatchObject({
      reason: 'PURCHASE_NOT_PROVISIONED',
      status: 'REVIEW_REQUIRED',
    });
    await expect(process(database, accounts.implementation, confirmed)).resolves.toMatchObject({
      replay: true,
      status: 'IGNORED_STALE',
    });
    expect(
      sqlite
        .prepare(
          'SELECT state, aggregate_version FROM purchase_financial_state WHERE purchase_id = ?',
        )
        .get(purchaseId),
    ).toEqual({ aggregate_version: 3, state: 'REVERSED' });
    expect(
      sqlite
        .prepare(
          `SELECT count(*) AS count FROM provisioning_reconciliation_case
           WHERE purchase_id = ? AND case_type = 'PURCHASE_NOT_PROVISIONED' AND status = 'OPEN'`,
        )
        .get(purchaseId),
    ).toEqual({ count: 2 });
    expect(sqlite.prepare('SELECT count(*) AS count FROM purchase_provisioning').get()).toEqual({
      count: 0,
    });
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 0 });
    expect(sqlite.prepare('SELECT count(*) AS count FROM "user"').get()).toEqual({ count: 0 });
    expect(accounts.activations).toEqual([]);
    expect(accounts.unlocks).toEqual([]);
  });

  it('serializes same-purchase effects while another event is creating the recipient', async () => {
    const accounts = gateway(sqlite);
    let release: (() => void) | undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = accounts.implementation.resolveOrCreate;
    accounts.implementation.resolveOrCreate = async (input) => {
      entered?.();
      await paused;
      return original(input);
    };
    const confirmed = process(database, accounts.implementation, event());
    await ready;
    await expect(
      process(
        database,
        accounts.implementation,
        event('REFUND_COMPLETED', { eventId: 'refund-racing-payment', version: 2 }),
      ),
    ).rejects.toThrow('Purchase processing is in progress');
    release?.();
    await confirmed;
    await process(
      database,
      accounts.implementation,
      event('REFUND_COMPLETED', { eventId: 'refund-racing-payment', version: 2 }),
    );
    expect(
      sqlite.prepare("SELECT status FROM entitlement WHERE source_type='PURCHASE'").get(),
    ).toEqual({ status: 'REVOKED' });
  });

  it('requires reconciliation for a higher-version restoration after a refund', async () => {
    const accounts = gateway(sqlite);
    await process(database, accounts.implementation, event());
    await process(
      database,
      accounts.implementation,
      event('REFUND_COMPLETED', { eventId: 'terminal-refund', version: 2 }),
    );
    await expect(
      process(
        database,
        accounts.implementation,
        event('DISPUTE_RESOLVED', {
          eventId: 'won-after-refund',
          version: 3,
          resolution: 'WON',
          state: 'PAID',
        }),
      ),
    ).resolves.toMatchObject({ status: 'REVIEW_REQUIRED', reason: 'FINANCIAL_VERSION_CONFLICT' });
    expect(sqlite.prepare('SELECT status FROM entitlement').get()).toEqual({ status: 'REVOKED' });
    expect(sqlite.prepare('SELECT state FROM purchase_financial_state').get()).toEqual({
      state: 'REFUNDED',
    });
  });

  it('same-email purchases converge to one user and independent grants', async () => {
    const accounts = gateway(sqlite);
    await Promise.all([
      process(
        database,
        accounts.implementation,
        event('PAYMENT_CONFIRMED', {
          eventId: 'email-race-purchase-one',
          purchaseId: 'purchase-one',
        }),
      ),
      process(
        database,
        accounts.implementation,
        event('PAYMENT_CONFIRMED', {
          eventId: 'email-race-purchase-two',
          purchaseId: 'purchase-two',
        }),
      ),
    ]);
    expect(sqlite.prepare('SELECT count(*) AS count FROM "user"').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({ count: 2 });
  });

  it('deduplicates nullable stuck cases and detects age despite frequent retries', async () => {
    const accounts = gateway(sqlite);
    const confirmed = event('PAYMENT_CONFIRMED', {
      resources: [{ fulfillmentId: 'fulfillment-missing', resourceId: course2 }],
    });
    await expect(process(database, accounts.implementation, confirmed)).rejects.toThrow(
      'RESOURCE_NOT_FOUND',
    );
    sqlite.prepare("UPDATE purchase_provisioning SET created_at='2026-09-26T00:00:00.000Z'").run();
    await detectProvisioningIssues(database);
    await detectProvisioningIssues(database);
    expect(
      sqlite
        .prepare(
          "SELECT count(*) AS count FROM provisioning_reconciliation_case WHERE case_type='PROVISIONING_STUCK_OVER_10_MIN'",
        )
        .get(),
    ).toEqual({ count: 1 });
  });
});

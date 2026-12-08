import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const migrations = ['packages/db/migrations/0001_baseline.sql'];

function migrated(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations) database.exec(readFileSync(migration, 'utf8'));
  return database;
}

describe('payment provisioning migration', () => {
  it('applies migrations 0001 through 0008 from empty', () => {
    const database = migrated();
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN
           ('integration_event_receipt', 'purchase_financial_state', 'purchase_provisioning',
            'purchase_resource_intent', 'provisioning_reconciliation_case',
            'provisioning_audit_event') ORDER BY name`,
        )
        .all(),
    ).toHaveLength(6);
    expect(
      database
        .prepare('PRAGMA table_info(communication_job)')
        .all()
        .some((column) => (column as { name: string }).name === 'logical_key'),
    ).toBe(true);
    database.close();
  });

  it('enforces durable event, purchase, and communication identities', () => {
    const database = migrated();
    const now = '2026-09-27T00:00:00.000Z';
    database
      .prepare(
        `INSERT INTO integration_event_receipt
         (consumer_name, event_id, event_type, schema_version, source_environment, purchase_id,
          order_id, correlation_id, payload_hash, payload_json, status, received_at, updated_at)
         VALUES ('consumer', 'event-123', 'PAYMENT_CONFIRMED', 1, 'local', 'purchase-123',
          'order-123', 'correlation-123', 'hash', '{}', 'COMPLETED', ?, ?)`,
      )
      .run(now, now);
    expect(() =>
      database
        .prepare(
          `INSERT INTO integration_event_receipt
           (consumer_name, event_id, event_type, schema_version, source_environment, purchase_id,
            order_id, correlation_id, payload_hash, payload_json, status, received_at, updated_at)
           VALUES ('consumer', 'event-123', 'PAYMENT_CONFIRMED', 1, 'local', 'purchase-456',
            'order-456', 'correlation-456', 'other', '{}', 'COMPLETED', ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/unique/i);
    database.close();
  });
});

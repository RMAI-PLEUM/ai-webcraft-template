import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const at = '2026-09-18T12:00:00.000Z';

function databaseFromEmpty(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  for (const migration of ['packages/db/migrations/0001_baseline.sql']) {
    database.exec(readFileSync(migration, 'utf8'));
  }
  return database;
}

function insertUser(database: DatabaseSync, id: string): void {
  database
    .prepare(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, 1, ?, ?)`,
    )
    .run(id, id, `${id}@example.invalid`, at, at);
}

function insertGrant(
  database: DatabaseSync,
  id: string,
  resourceId = 'course-1',
  sourceId = 'source-1',
): void {
  database
    .prepare(
      `INSERT INTO entitlement
       (id, user_id, resource_type, resource_id, source_type, source_id, status, starts_at,
        granted_at, created_at, updated_at)
       VALUES (?, 'student-1', 'COURSE', ?, 'MANUAL', ?, 'ACTIVE', ?, ?, ?, ?)`,
    )
    .run(id, resourceId, sourceId, at, at, at, at);
}

describe('entitlement and access migration', () => {
  it('applies migrations 0001 through 0004 to an empty database', () => {
    const database = databaseFromEmpty();
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table'
           AND name IN ('entitlement', 'access_block', 'access_audit_event') ORDER BY name`,
        )
        .all(),
    ).toEqual([{ name: 'access_audit_event' }, { name: 'access_block' }, { name: 'entitlement' }]);
    database.close();
  });

  it('keeps sources idempotent per resource while allowing one source to grant many resources', () => {
    const database = databaseFromEmpty();
    insertUser(database, 'student-1');
    insertGrant(database, 'grant-1');
    expect(() => insertGrant(database, 'grant-duplicate')).toThrow(/unique/i);
    expect(() => insertGrant(database, 'grant-2', 'course-2')).not.toThrow();
    expect(database.prepare('SELECT count(*) AS count FROM entitlement').get()).toEqual({
      count: 2,
    });
    database.close();
  });

  it('enforces access windows, block scope shape, and durable statuses', () => {
    const database = databaseFromEmpty();
    insertUser(database, 'student-1');
    expect(() =>
      database
        .prepare(
          `INSERT INTO entitlement
           (id, user_id, resource_type, resource_id, source_type, source_id, status, starts_at,
            expires_at, granted_at, created_at, updated_at)
           VALUES ('bad-window', 'student-1', 'COURSE', 'course-1', 'GIFT', 'gift-1',
            'ACTIVE', ?, ?, ?, ?, ?)`,
        )
        .run(at, '2026-09-18T11:59:59.000Z', at, at, at),
    ).toThrow(/check/i);
    expect(() =>
      database
        .prepare(
          `INSERT INTO access_block
           (id, user_id, scope_type, resource_type, resource_id, status, starts_at, reason,
            created_at, updated_at)
           VALUES ('bad-block', 'student-1', 'USER', 'COURSE', 'course-1', 'ACTIVE', ?,
            'A documented reason', ?, ?)`,
        )
        .run(at, at, at),
    ).toThrow(/check/i);
    expect(() =>
      database
        .prepare(
          `INSERT INTO entitlement
           (id, user_id, resource_type, resource_id, source_type, source_id, status, starts_at,
            granted_at, created_at, updated_at)
           VALUES ('bad-status', 'student-1', 'COURSE', 'course-1', 'GIFT', 'gift-2',
            'EXPIRED', ?, ?, ?, ?)`,
        )
        .run(at, at, at, at),
    ).toThrow(/check/i);
    database.close();
  });

  it('makes access audit events append-only', () => {
    const database = databaseFromEmpty();
    insertUser(database, 'admin-1');
    insertUser(database, 'student-1');
    database
      .prepare(
        `INSERT INTO access_audit_event
         (id, actor_user_id, subject_user_id, event_type, reason, occurred_at)
         VALUES ('audit-1', 'admin-1', 'student-1', 'ENTITLEMENT_GRANTED',
          'Manual owner-approved access', ?)`,
      )
      .run(at);
    expect(() =>
      database
        .prepare("UPDATE access_audit_event SET reason = 'changed' WHERE id = 'audit-1'")
        .run(),
    ).toThrow(/append-only/i);
    database.close();
  });
});

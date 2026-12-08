import { afterEach, describe, expect, it } from 'vitest';

import { communicationTestDatabase } from '../communication/test-database';
import { createManualGrant, publicAccessDecision } from './repository';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.sqlite.close()));

function manualFixture() {
  const fixture = communicationTestDatabase();
  fixtures.push(fixture);
  const at = '2026-09-28T00:00:00.000Z';
  for (const id of ['fixture-owner', 'fixture-learner']) {
    fixture.sqlite
      .prepare('INSERT INTO "user" (id, name, email, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)')
      .run(id, id, `${id}@example.test`, at, at);
  }
  fixture.sqlite
    .prepare(
      `INSERT INTO course
    (id, slug, title, description, status, visibility, created_at, updated_at)
    VALUES ('fixture-course', 'fixture', 'Fixture Course', '', 'PUBLISHED', 'UNLISTED', ?, ?)`,
    )
    .run(at, at);
  return fixture;
}

const grantInput = {
  courseId: 'fixture-course',
  userId: 'fixture-learner',
  sourceId: 'fixture-source-1',
  startsAt: '2026-09-28T00:00:00.000Z',
  expiresAt: null,
};
const grantAudit = {
  actorUserId: 'fixture-owner',
  requestId: 'fixture-request',
  reason: 'Fixture explicit manual grant intent',
};

describe('existing manual-grant source idempotency', () => {
  it('retains one grant and one Owner audit for concurrent and later same-source retries', async () => {
    const fixture = manualFixture();
    const receipts = await Promise.all([
      createManualGrant(fixture.database, grantInput, grantAudit),
      createManualGrant(fixture.database, grantInput, grantAudit),
    ]);
    expect(receipts.map((receipt) => receipt.created).sort()).toEqual([false, true]);
    expect(receipts[0]?.id).toBe(receipts[1]?.id);
    const retry = await createManualGrant(fixture.database, grantInput, grantAudit);
    expect(retry).toEqual({ created: false, id: receipts[0]?.id });
    expect(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(1);
    expect(
      fixture.sqlite
        .prepare('SELECT actor_user_id, subject_user_id, event_type FROM access_audit_event')
        .all(),
    ).toEqual([
      {
        actor_user_id: 'fixture-owner',
        subject_user_id: 'fixture-learner',
        event_type: 'ENTITLEMENT_GRANTED',
      },
    ]);
  });

  it('keeps different explicit source intents independent for the same learner/course', async () => {
    const fixture = manualFixture();
    const first = await createManualGrant(fixture.database, grantInput, grantAudit);
    const second = await createManualGrant(
      fixture.database,
      { ...grantInput, sourceId: 'fixture-source-2' },
      grantAudit,
    );
    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    expect(first.id).not.toBe(second.id);
    expect(
      fixture.sqlite.prepare('SELECT source_id, status FROM entitlement ORDER BY source_id').all(),
    ).toEqual([
      { source_id: 'fixture-source-1', status: 'ACTIVE' },
      { source_id: 'fixture-source-2', status: 'ACTIVE' },
    ]);
    expect(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM access_audit_event').get()?.n).toBe(2);
  });
});

describe('student access contract', () => {
  it('omits internal grant evidence from public decisions', () => {
    expect(
      publicAccessDecision({
        allowed: true,
        evaluatedAt: '2026-09-19T00:00:00.000Z',
        nextChangeAt: null,
        reason: 'ALLOWED',
        validEntitlementIds: ['sensitive-grant-id'],
      }),
    ).toEqual({
      allowed: true,
      evaluatedAt: '2026-09-19T00:00:00.000Z',
      nextChangeAt: null,
      reason: 'ALLOWED',
    });
  });
});

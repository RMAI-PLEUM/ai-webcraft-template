import { afterEach, describe, expect, it } from 'vitest';
import { activationFailure, reservedRecipientSql } from './diagnostics';
import { communicationTestDatabase } from './test-database';
import {
  detectCommunicationIssues,
  listCommunications,
  queueCommunicationRetry,
} from './operations';
import { listOpenProvisioningCases } from '../provisioning/repository';

const now = Date.parse('2026-10-13T00:00:00Z');
const databases: ReturnType<typeof communicationTestDatabase>[] = [];
function database() {
  const f = communicationTestDatabase();
  databases.push(f);
  return f;
}
afterEach(() => databases.splice(0).forEach((f) => f.sqlite.close()));

describe('safe communication diagnostics', () => {
  it.each([
    'x@example.com',
    'X@EXAMPLE.TEST ',
    'x@sub.example.net',
    'x@sub.example.org',
    'x@localhost',
    'x@any.invalid',
    'x@sub.test',
    'x@any.example',
  ])('recognizes reserved recipient %s', (email) => {
    const f = database();
    expect(
      f.sqlite
        .prepare(
          `SELECT ${reservedRecipientSql('j')} AS blocked FROM (SELECT ? AS recipient_email) j`,
        )
        .get(email)?.blocked,
    ).toBe(1);
  });
  it.each(['delivered@resend.dev', 'x@example.com.safe.net', 'x@myexample.org'])(
    'does not block non-reserved recipient %s',
    (email) => {
      const f = database();
      expect(
        f.sqlite
          .prepare(
            `SELECT ${reservedRecipientSql('j')} AS blocked FROM (SELECT ? AS recipient_email) j`,
          )
          .get(email)?.blocked,
      ).toBe(0);
    },
  );
  it('rejects invalid expiry and prioritizes used/replaced tokens over expiry', () => {
    expect(
      activationFailure({ expires_at: 'invalid', used_at: null, invalidated_at: null }, now),
    ).toBe('MAIL_ACTIVATION_EXPIRED');
    expect(
      activationFailure(
        { expires_at: '2026-01-01', used_at: null, invalidated_at: '2026-01-01' },
        now,
      ),
    ).toBe('MAIL_ACTIVATION_SUPERSEDED');
    expect(
      activationFailure(
        { expires_at: '2026-01-01', used_at: '2026-01-01', invalidated_at: null },
        now,
      ),
    ).toBe('MAIL_ACTIVATION_USED');
  });
  it('classifies all 20 historical failures read-only, retaining alerts and private data', async () => {
    const f = database();
    f.sqlite
      .prepare('INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)')
      .run('u', 'Fixture', 'fixture@example.test', '2026-09-27', '2026-09-27');
    for (let i = 0; i < 20; i++) {
      f.sqlite
        .prepare(
          `INSERT INTO communication_job (id,kind,logical_key,recipient_user_id,recipient_email,payload_ciphertext,status,attempt_count,available_at,created_at,last_error_code,delivery_review_required)
        VALUES (?,?,?,'u','fixture@example.test','private-payload','FAILED',?,'2026-10-01','2026-09-27',?,1)`,
        )
        .run(
          `m${i}`,
          i < 6 ? 'ACCOUNT_ACTIVATION' : 'COURSE_UNLOCKED',
          `source-${i}:communication`,
          i < 6 ? 0 : 1,
          i < 6 ? 'MAIL_ACTIVATION_STALE' : 'MAIL_PROVIDER_422_REQUIRES_REVIEW',
        );
      if (i < 6)
        f.sqlite
          .prepare(
            `INSERT INTO activation_token (id,user_id,purpose,token_hash,expires_at,invalidated_at,created_at,source_key)
        VALUES (?,'u','ACCOUNT_ACTIVATION',?,'2026-09-28',?,'2026-09-27',?)`,
          )
          .run(`t${i}`, `private-hash-${i}`, i < 2 ? '2026-09-27' : null, `source-${i}`);
    }
    await detectCommunicationIssues(f.database, new Date(now));
    const before = f.sqlite.prepare('SELECT * FROM communication_job').all();
    const alerts = f.sqlite.prepare('SELECT * FROM provisioning_reconciliation_case').all();
    const items = await listCommunications(f.database, 'u', now, true);
    const cases = await listOpenProvisioningCases(f.database, true, now);
    expect(items).toHaveLength(20);
    expect(cases).toHaveLength(20);
    expect(cases.every((c) => c.communication?.category === 'STAGING_TEST_DATA')).toBe(true);
    expect(items.filter((c) => c.diagnostic.reasonCode === 'MAIL_ACTIVATION_EXPIRED')).toHaveLength(
      4,
    );
    expect(
      items.filter((c) => c.diagnostic.reasonCode === 'MAIL_ACTIVATION_SUPERSEDED'),
    ).toHaveLength(2);
    expect(items.every((c) => !c.canRetry && c.reviewRequired)).toBe(true);
    expect(JSON.stringify({ items, cases })).not.toMatch(
      /fixture@example|private-payload|private-hash|ciphertext/,
    );
    expect(f.sqlite.prepare('SELECT * FROM communication_job').all()).toEqual(before);
    expect(f.sqlite.prepare('SELECT * FROM provisioning_reconciliation_case').all()).toEqual(
      alerts,
    );
    // This classification does not claim Production failures are synthetic.
    expect(
      (await listOpenProvisioningCases(f.database, false, now)).some(
        (c) => c.communication?.category === 'STAGING_TEST_DATA',
      ),
    ).toBe(false);
  });
  it('prevents manual staging retry of reserved data even for transient errors', async () => {
    const f = database();
    f.sqlite
      .prepare('INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)')
      .run('u', 'Fixture', 'fixture@example.test', '2026-09-27', '2026-09-27');
    f.sqlite
      .prepare(
        `INSERT INTO communication_job (id,kind,recipient_user_id,recipient_email,status,available_at,created_at,last_error_code)
      VALUES ('mail','COURSE_UNLOCKED','u','fixture@example.test','FAILED',?,?,'MAIL_PROVIDER_RETRYABLE')`,
      )
      .run(new Date(now).toISOString(), new Date(now).toISOString());
    expect((await listCommunications(f.database, 'u', now, true))[0]?.canRetry).toBe(false);
    await expect(
      queueCommunicationRetry(
        f.database,
        {
          userId: 'u',
          jobId: 'mail',
          actorUserId: 'u',
          reason: 'Reviewed test fixture',
          requestId: 'qa',
        },
        now,
        true,
      ),
    ).rejects.toMatchObject({ code: 'MAIL_RETRY_NOT_SAFE' });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM security_audit_event').get()?.n).toBe(0);
  });
});

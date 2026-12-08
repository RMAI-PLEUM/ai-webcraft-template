import { AppError } from '../errors';
import { communicationDiagnostic, diagnosticProjection, type DiagnosticRow } from './diagnostics';

export const MAX_MAIL_ATTEMPTS = 12;
export const MAIL_RETRY_WINDOW_MS = 23 * 60 * 60 * 1_000;

export async function detectCommunicationIssues(database: D1Database, now = new Date()) {
  const rows = await database
    .prepare(
      `SELECT j.id,j.kind,j.status,j.attempt_count,j.last_error_code
    FROM communication_job j WHERE (
      (j.status='FAILED' AND (j.delivery_review_required=1 OR j.attempt_count>=3))
      OR (j.status='BLOCKED_PROVIDER_CONFIG' AND j.created_at<=?))
    AND NOT EXISTS (SELECT 1 FROM provisioning_reconciliation_case c
      WHERE c.case_type='COMMUNICATION_PROVIDER_ATTENTION'
      AND c.event_id='communication:' || j.id AND c.status='OPEN')
    ORDER BY j.created_at LIMIT 100`,
    )
    .bind(new Date(now.getTime() - 600_000).toISOString())
    .all<{
      id: string;
      kind: string;
      status: string;
      attempt_count: number;
      last_error_code: string | null;
    }>();
  let openedCases = 0;
  for (const row of rows.results) {
    const result = await database
      .prepare(
        `INSERT OR IGNORE INTO provisioning_reconciliation_case
      (id,purchase_id,event_id,case_type,status,details_json,opened_at)
      VALUES (?,NULL,?,'COMMUNICATION_PROVIDER_ATTENTION','OPEN',?,?)`,
      )
      .bind(
        crypto.randomUUID(),
        `communication:${row.id}`,
        JSON.stringify({
          jobId: row.id,
          kind: row.kind,
          status: row.status,
          attemptCount: row.attempt_count,
          errorCode: row.last_error_code,
        }),
        now.toISOString(),
      )
      .run();
    openedCases += result.meta.changes ?? 0;
  }
  // Migration 0008 deduplicates OPEN cases with nullable purchase ids.
  // No provider rejection body, payload, bearer token or recipient address enters the case.
  return { newAttentionJobs: rows.results.length, openedCases };
}

type Row = {
  id: string;
  kind: string;
  status: string;
  attempt_count: number;
  created_at: string;
  available_at: string;
  last_error_code: string | null;
  provider_accepted_at: string | null;
  first_provider_attempt_at: string | null;
  delivery_review_required: number;
  lease_expires_at: string | null;
};

function canRetry(row: Row, now: number) {
  const firstAttempt = row.first_provider_attempt_at
    ? Date.parse(row.first_provider_attempt_at)
    : now;
  return (
    ['ACCOUNT_ACTIVATION', 'COURSE_UNLOCKED', 'PASSWORD_RESET'].includes(row.kind) &&
    row.status === 'FAILED' &&
    row.last_error_code === 'MAIL_PROVIDER_RETRYABLE' &&
    row.delivery_review_required === 0 &&
    row.attempt_count < MAX_MAIL_ATTEMPTS &&
    Number.isFinite(firstAttempt) &&
    firstAttempt <= now &&
    now - firstAttempt < MAIL_RETRY_WINDOW_MS &&
    (!row.lease_expires_at || Date.parse(row.lease_expires_at) <= now)
  );
}

export async function listCommunications(
  database: D1Database,
  userId: string,
  now = Date.now(),
  staging = false,
) {
  // Explicit projection: encrypted payloads, tokens, hashes and provider credentials are never returned.
  const rows = await database
    .prepare(
      `SELECT j.id,j.kind,j.status,j.attempt_count,j.created_at,j.available_at,j.last_error_code,
      j.provider_accepted_at,j.first_provider_attempt_at,j.delivery_review_required,j.lease_expires_at,
      ${diagnosticProjection('j')}
      FROM communication_job j WHERE j.recipient_user_id=? ORDER BY j.created_at DESC,j.id DESC LIMIT 20`,
    )
    .bind(userId)
    .all<Row & DiagnosticRow>();
  return rows.results.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    attemptCount: row.attempt_count,
    createdAt: row.created_at,
    availableAt: row.available_at,
    lastErrorCode: row.last_error_code,
    providerAcceptedAt: row.provider_accepted_at,
    reviewRequired: row.delivery_review_required === 1,
    diagnostic: communicationDiagnostic(row, staging, now),
    canRetry:
      canRetry(row, now) &&
      !(staging && (row.reserved_recipient === 1 || row.fixture_purchase === 1)),
  }));
}

export async function queueCommunicationRetry(
  database: D1Database,
  input: {
    userId: string;
    jobId: string;
    actorUserId: string;
    reason: string;
    requestId: string;
  },
  now = Date.now(),
  staging = false,
) {
  const row = await database
    .prepare(
      `SELECT j.*,${diagnosticProjection('j')} FROM communication_job j WHERE j.id=? AND j.recipient_user_id=?`,
    )
    .bind(input.jobId, input.userId)
    .first<Row & DiagnosticRow>();
  if (!row)
    throw new AppError('MAIL_JOB_NOT_FOUND', 'Communication was not found', 404, 'validation');
  if (
    !canRetry(row, now) ||
    (staging && (row.reserved_recipient === 1 || row.fixture_purchase === 1))
  )
    throw new AppError(
      'MAIL_RETRY_NOT_SAFE',
      'This communication requires review or is already queued/accepted',
      409,
      'invariant',
    );
  const iso = new Date(now).toISOString();
  const lease = `operator-retry:${crypto.randomUUID()}`;
  // Atomic claim/audit/release. A concurrent operator/cron cannot reset an accepted or leased job.
  // Keep provider request hash, job id, first attempt and count: this is NOT a fresh send.
  const result = await database.batch([
    database
      .prepare(
        `UPDATE communication_job SET status='PENDING',available_at=?,last_error_code=NULL,
      lease_owner=?,lease_expires_at=? WHERE id=? AND recipient_user_id=?
      AND status='FAILED' AND last_error_code='MAIL_PROVIDER_RETRYABLE'
      AND delivery_review_required=0 AND attempt_count=? AND available_at=?
      AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
      )
      .bind(iso, lease, iso, input.jobId, input.userId, row.attempt_count, row.available_at, iso),
    database
      .prepare(
        `INSERT INTO security_audit_event
      (id,actor_user_id,subject_user_id,event_type,outcome,request_id,metadata_json,occurred_at)
      SELECT ?,?,?, 'COMMUNICATION_RETRY_QUEUED','SUCCESS',?,?,? FROM communication_job
      WHERE id=? AND lease_owner=?`,
      )
      .bind(
        crypto.randomUUID(),
        input.actorUserId,
        input.userId,
        input.requestId,
        JSON.stringify({ jobId: input.jobId, reason: input.reason }),
        iso,
        input.jobId,
        lease,
      ),
    database
      .prepare(
        'UPDATE communication_job SET lease_owner=NULL,lease_expires_at=NULL WHERE id=? AND lease_owner=?',
      )
      .bind(input.jobId, lease),
  ]);
  if (result[0]?.meta.changes !== 1)
    throw new AppError(
      'MAIL_RETRY_CONFLICT',
      'Communication changed; refresh before retrying',
      409,
      'invariant',
    );
  return { queued: true, id: input.jobId };
}

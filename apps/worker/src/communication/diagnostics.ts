// These expressions are used only with internal SQL aliases, never request input.
export function reservedRecipientSql(alias: string) {
  const domain = `lower(trim(substr(${alias}.recipient_email,instr(${alias}.recipient_email,'@')+1)))`;
  return `(${domain} IN ('example.com','example.net','example.org','example.test','localhost','test','invalid','example')
    OR ${domain} GLOB '*.example.com' OR ${domain} GLOB '*.example.net'
    OR ${domain} GLOB '*.example.org' OR ${domain} GLOB '*.test'
    OR ${domain} GLOB '*.invalid' OR ${domain} GLOB '*.example' OR ${domain} GLOB '*.localhost')`;
}

export function fixturePurchaseSql(alias: string) {
  return `EXISTS (SELECT 1 FROM purchase_provisioning fp
    JOIN purchase_financial_state fs ON fs.purchase_id=fp.purchase_id
    WHERE (${alias}.logical_key='purchase:'||fp.purchase_id||':activation:communication'
      OR ${alias}.logical_key='purchase:'||fp.purchase_id||':course-unlocked')
    AND lower(COALESCE(fs.provider_reference,'')) LIKE 'fixture-%')`;
}

export function diagnosticProjection(alias: string) {
  const activation = `FROM activation_token t WHERE substr(${alias}.logical_key,-14)=':communication'
    AND t.source_key=substr(${alias}.logical_key,1,length(${alias}.logical_key)-14)
    AND t.user_id=${alias}.recipient_user_id`;
  return `${reservedRecipientSql(alias)} AS reserved_recipient,
    ${fixturePurchaseSql(alias)} AS fixture_purchase,
    (SELECT t.expires_at ${activation}) AS activation_expires_at,
    (SELECT t.invalidated_at ${activation}) AS activation_invalidated_at,
    (SELECT t.used_at ${activation}) AS activation_used_at`;
}

export type DiagnosticRow = {
  id: string;
  kind: string;
  status: string;
  last_error_code: string | null;
  reserved_recipient?: number;
  fixture_purchase?: number;
  activation_expires_at?: string | null;
  activation_invalidated_at?: string | null;
  activation_used_at?: string | null;
};

export function communicationDiagnostic(row: DiagnosticRow, staging: boolean, now: number) {
  let reasonCode = row.last_error_code;
  if (reasonCode === 'ACTIVATION_SUPERSEDED') reasonCode = 'MAIL_ACTIVATION_SUPERSEDED';
  // Classify old stale jobs without decrypting payloads or rewriting historical errors.
  if (reasonCode === 'MAIL_ACTIVATION_STALE') {
    if (row.activation_used_at) reasonCode = 'MAIL_ACTIVATION_USED';
    else if (row.activation_invalidated_at) reasonCode = 'MAIL_ACTIVATION_SUPERSEDED';
    else if (row.activation_expires_at && Date.parse(row.activation_expires_at) <= now)
      reasonCode = 'MAIL_ACTIVATION_EXPIRED';
  }
  const testData = staging && (row.reserved_recipient === 1 || row.fixture_purchase === 1);
  const category = testData
    ? 'STAGING_TEST_DATA'
    : reasonCode?.startsWith('MAIL_ACTIVATION_') || reasonCode === 'MAIL_RECOVERY_STALE'
      ? 'STALE_LINK'
      : reasonCode
        ? 'DELIVERY_ATTENTION'
        : 'DELIVERY_STATUS';
  return { jobId: row.id, category, reasonCode };
}

export function activationFailure(
  row: { expires_at: string; used_at: string | null; invalidated_at: string | null } | null,
  now: number,
) {
  if (!row) return 'MAIL_ACTIVATION_STALE';
  if (row.used_at) return 'MAIL_ACTIVATION_USED';
  if (row.invalidated_at) return 'MAIL_ACTIVATION_SUPERSEDED';
  if (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= now)
    return 'MAIL_ACTIVATION_EXPIRED';
  return null;
}

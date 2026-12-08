import { useEffect, useRef, useState } from 'react';

import { RecentAuthPanel } from './RecentAuthPanel';
import { LearnerInvitation } from './LearnerInvitation';
import { LearnerCommunications } from './LearnerCommunications';
import {
  ManualGrantAttempt,
  manualGrantErrorMessage,
  type ManualGrantPhase,
  type ManualGrantReceipt,
} from './manual-grant';

type Entitlement = {
  expiresAt: string | null;
  id: string;
  resourceId: string;
  sourceId: string;
  sourceType: string;
  startsAt: string;
  status: 'ACTIVE' | 'REVOKED' | 'SUSPENDED';
};
type Block = {
  id: string;
  reason: string;
  resourceId: string | null;
  scopeType: 'RESOURCE' | 'USER';
  status: 'ACTIVE' | 'LIFTED';
};
type Summary = {
  blocks: Block[];
  entitlements: Entitlement[];
  resources: Array<{
    access: { allowed: boolean; reason: string };
    id: string;
    status: string;
    title: string;
  }>;
  userId: string;
};

interface AccessStudioProps {
  defaultCourseId: string;
  defaultUserId?: string;
  onBack: () => void;
}

async function apiRequest(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!response.ok)
    throw new Error(body?.error?.message ?? `Request failed with ${response.status}`);
  return body;
}

export function ManualGrantControls({
  phase,
  receipt,
  onGrant,
  onNewIntent,
}: {
  phase: ManualGrantPhase;
  receipt: ManualGrantReceipt | null;
  onGrant: () => void;
  onNewIntent: () => void;
}) {
  return (
    <div aria-busy={phase === 'pending'}>
      <button
        className="primary-button"
        type="button"
        onClick={onGrant}
        disabled={phase === 'pending' || phase === 'succeeded'}
      >
        {phase === 'pending'
          ? 'กำลังเพิ่มสิทธิ์…'
          : phase === 'succeeded'
            ? 'เพิ่มสิทธิ์แล้ว'
            : phase === 'failed'
              ? 'ลองคำขอเดิมอีกครั้ง'
              : 'Grant manual access'}
      </button>
      {receipt && (
        <p role="status">
          {receipt.created ? 'เพิ่ม Manual Grant สำเร็จ' : 'ยืนยันรายการเดิมแล้ว ไม่เพิ่มสิทธิ์ซ้ำ'}
          {' · '}
          {receipt.id}
        </p>
      )}
      {phase === 'failed' && (
        <p>คำขอเดิมจะใช้ source เดิม หากยังไม่ทราบผล ให้โหลด access summary ก่อนเริ่มรายการใหม่</p>
      )}
      {(phase === 'succeeded' || phase === 'failed') && (
        <button className="secondary-button" type="button" onClick={onNewIntent}>
          เริ่มรายการใหม่
        </button>
      )}
    </div>
  );
}

export function AccessStudio({ defaultCourseId, defaultUserId = '', onBack }: AccessStudioProps) {
  const [userId, setUserId] = useState(defaultUserId);
  const [courseId, setCourseId] = useState(defaultCourseId);
  const [reason, setReason] = useState('Owner-approved manual access for this learner.');
  const [expiresAt, setExpiresAt] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [revokePreview, setRevokePreview] = useState<{
    entitlement: Entitlement;
    removesEffectiveAccess: boolean;
  } | null>(null);
  const [typedConfirmation, setTypedConfirmation] = useState('');
  const [pendingBlock, setPendingBlock] = useState<'RESOURCE' | 'USER' | null>(null);
  const [typedBlockConfirmation, setTypedBlockConfirmation] = useState('');
  const grantAttempt = useRef(new ManualGrantAttempt());
  const [grantPhase, setGrantPhase] = useState<ManualGrantPhase>('idle');
  const [grantReceipt, setGrantReceipt] = useState<ManualGrantReceipt | null>(null);
  const grantFieldsLocked = grantPhase !== 'idle';

  useEffect(() => {
    if (!revokePreview && !pendingBlock) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setRevokePreview(null);
      setPendingBlock(null);
      setTypedConfirmation('');
      setTypedBlockConfirmation('');
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [pendingBlock, revokePreview]);

  async function loadSummary(clearNotice = true) {
    if (clearNotice) setNotice(null);
    try {
      setSummary(
        (await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/access`)) as Summary,
      );
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Access summary could not be loaded.',
      });
    }
  }

  async function grant() {
    if (['pending', 'succeeded'].includes(grantAttempt.current.getPhase())) return;
    setGrantPhase('pending');
    setNotice(null);
    try {
      const receipt = await grantAttempt.current.submit({
        courseId,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        reason,
        ...(startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}),
        userId,
      });
      if (!receipt) return;
      setGrantReceipt(receipt);
      setGrantPhase('succeeded');
      setNotice({ kind: 'success', text: 'Independent manual entitlement granted.' });
      await loadSummary(false);
    } catch (error) {
      setGrantPhase('failed');
      setNotice({ kind: 'error', text: manualGrantErrorMessage(error) });
    }
  }

  function startNewGrant() {
    if (!grantAttempt.current.startNewIntent()) return;
    setGrantPhase('idle');
    setGrantReceipt(null);
    setNotice(null);
  }

  async function changeStatus(id: string, action: 'restore' | 'suspend') {
    try {
      await apiRequest(`/api/admin/entitlements/${id}/${action}`, {
        body: JSON.stringify({ reason }),
        method: 'POST',
      });
      setNotice({ kind: 'success', text: `Entitlement ${action}d.` });
      await loadSummary();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Action failed.' });
    }
  }

  async function previewRevoke(entitlement: Entitlement) {
    try {
      const preview = (await apiRequest(
        `/api/admin/entitlements/${entitlement.id}/revoke-preview`,
      )) as { removesEffectiveAccess: boolean };
      setRevokePreview({ entitlement, removesEffectiveAccess: preview.removesEffectiveAccess });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Preview failed.',
      });
    }
  }

  async function revoke() {
    if (!revokePreview || typedConfirmation !== 'REVOKE ENTITLEMENT') return;
    try {
      await apiRequest(`/api/admin/entitlements/${revokePreview.entitlement.id}/revoke`, {
        body: JSON.stringify({
          previewAcknowledged: true,
          reason,
          typedConfirmation,
        }),
        method: 'POST',
      });
      setRevokePreview(null);
      setTypedConfirmation('');
      setNotice({ kind: 'success', text: 'Only the selected entitlement was revoked.' });
      await loadSummary();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Revoke failed.' });
    }
  }

  async function createBlock(scopeType: 'RESOURCE' | 'USER') {
    try {
      await apiRequest('/api/admin/access-blocks', {
        body: JSON.stringify({
          ...(scopeType === 'RESOURCE' ? { courseId } : {}),
          expiresAt: null,
          reason,
          scopeType,
          typedConfirmation: 'CREATE ACCESS BLOCK',
          userId,
        }),
        method: 'POST',
      });
      setNotice({
        kind: 'success',
        text: `${scopeType === 'USER' ? 'User' : 'Course'} block created.`,
      });
      setPendingBlock(null);
      setTypedBlockConfirmation('');
      await loadSummary();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Block failed.' });
    }
  }

  async function liftBlock(id: string) {
    try {
      await apiRequest(`/api/admin/access-blocks/${id}/lift`, {
        body: JSON.stringify({ reason, typedConfirmation: 'LIFT ACCESS BLOCK' }),
        method: 'POST',
      });
      setNotice({ kind: 'success', text: 'Access block lifted.' });
      await loadSummary();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Lift failed.' });
    }
  }

  return (
    <main className="access-studio">
      <header className="studio-topbar">
        <div className="course-brand">
          <span className="brand-mark">PP</span>
          <span>Access Studio</span>
        </div>
        <button className="secondary-button" onClick={onBack}>
          Back to courses
        </button>
      </header>
      <div className="access-layout">
        <section className="access-control-panel">
          <p className="eyebrow">Learner lookup</p>
          <h1>Entitlements & access</h1>
          <p className="panel-intro">
            Grants remain independent. Effective access is calculated from account, resource,
            blocks, time windows, and every valid grant.
          </p>
          {notice && (
            <div className={`notice ${notice.kind}`} role="status">
              {notice.text}
            </div>
          )}
          <RecentAuthPanel
            onVerified={() =>
              setNotice({
                kind: 'success',
                text: 'ยืนยันตัวตนแล้ว กรุณากดรายการที่ต้องการอีกครั้ง',
              })
            }
          />
          {!grantFieldsLocked && (
            <LearnerInvitation
              onCreated={(id) => {
                setUserId(id);
                setSummary(null);
              }}
            />
          )}
          <div className="stack-form">
            <label htmlFor="access-user-id">
              <span className="field-label">User ID</span>
              <input
                id="access-user-id"
                value={userId}
                onChange={(event) => setUserId(event.target.value)}
                disabled={grantFieldsLocked}
              />
            </label>
            <button className="primary-button" onClick={() => void loadSummary()}>
              Load access summary
            </button>
          </div>
          <hr />
          <div className="stack-form">
            <label htmlFor="access-course-id">
              <span className="field-label">Course ID</span>
              <input
                id="access-course-id"
                value={courseId}
                onChange={(event) => setCourseId(event.target.value)}
                disabled={grantFieldsLocked}
              />
            </label>
            <label htmlFor="access-starts-at">
              <span className="field-label">Starts at (optional)</span>
              <input
                id="access-starts-at"
                type="datetime-local"
                value={startsAt}
                onChange={(event) => setStartsAt(event.target.value)}
                disabled={grantFieldsLocked}
              />
            </label>
            <label htmlFor="access-expires-at">
              <span className="field-label">Expires at (optional)</span>
              <input
                id="access-expires-at"
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                disabled={grantFieldsLocked}
              />
            </label>
            <label htmlFor="access-reason">
              <span className="field-label">Reason</span>
              <textarea
                id="access-reason"
                rows={4}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={grantFieldsLocked}
              />
            </label>
            <ManualGrantControls
              phase={grantPhase}
              receipt={grantReceipt}
              onGrant={() => void grant()}
              onNewIntent={startNewGrant}
            />
            <div className="split-actions">
              <button className="danger-link" onClick={() => setPendingBlock('RESOURCE')}>
                Block this course
              </button>
              <button className="danger-link" onClick={() => setPendingBlock('USER')}>
                Block entire user
              </button>
            </div>
          </div>
        </section>

        <section className="access-summary" aria-live="polite">
          {summary && <LearnerCommunications key={summary.userId} userId={summary.userId} />}
          <div className="section-heading">
            <div>
              <p className="eyebrow">Point-in-time result</p>
              <h2>{summary ? `Access for ${summary.userId}` : 'Load a learner to begin'}</h2>
            </div>
          </div>
          {summary && (
            <>
              <div className="decision-grid">
                {summary.resources.map((resource) => (
                  <article className="decision-card" key={resource.id}>
                    <span
                      className={`access-chip ${resource.access.allowed ? 'active' : 'locked'}`}
                    >
                      {resource.access.allowed ? 'Allowed' : 'Denied'}
                    </span>
                    <h3>{resource.title}</h3>
                    <p>{resource.access.reason.replaceAll('_', ' ')}</p>
                    <small>{resource.status}</small>
                  </article>
                ))}
              </div>
              <h2>Independent grants</h2>
              <div className="record-list">
                {summary.entitlements.map((entitlement) => (
                  <article key={entitlement.id}>
                    <div>
                      <strong>{entitlement.sourceType}</strong>
                      <span>{entitlement.status}</span>
                      <small>{entitlement.id}</small>
                    </div>
                    <div className="compact-actions">
                      {entitlement.status === 'ACTIVE' && (
                        <button onClick={() => void changeStatus(entitlement.id, 'suspend')}>
                          Suspend
                        </button>
                      )}
                      {entitlement.status === 'SUSPENDED' && (
                        <button onClick={() => void changeStatus(entitlement.id, 'restore')}>
                          Restore
                        </button>
                      )}
                      {entitlement.status !== 'REVOKED' && (
                        <button onClick={() => void previewRevoke(entitlement)}>
                          Preview revoke
                        </button>
                      )}
                    </div>
                  </article>
                ))}
                {!summary.entitlements.length && <p className="muted-panel">No grants recorded.</p>}
              </div>
              <h2>Access blocks</h2>
              <div className="record-list">
                {summary.blocks.map((block) => (
                  <article key={block.id}>
                    <div>
                      <strong>{block.scopeType} block</strong>
                      <span>{block.status}</span>
                      <small>{block.reason}</small>
                    </div>
                    {block.status === 'ACTIVE' && (
                      <button className="secondary-button" onClick={() => void liftBlock(block.id)}>
                        Lift block
                      </button>
                    )}
                  </article>
                ))}
                {!summary.blocks.length && <p className="muted-panel">No blocks recorded.</p>}
              </div>
            </>
          )}
        </section>
      </div>

      {(revokePreview || pendingBlock) && (
        <button
          aria-label="Cancel high-impact action"
          className="modal-scrim"
          onClick={() => {
            setRevokePreview(null);
            setPendingBlock(null);
          }}
        />
      )}
      {revokePreview && (
        <>
          <section
            aria-labelledby="revoke-title"
            aria-modal="true"
            autoFocus
            className="confirm-dialog"
            role="dialog"
            tabIndex={-1}
          >
            <p className="eyebrow">Effective access preview</p>
            <h2 id="revoke-title">Revoke this grant?</h2>
            <p>
              {revokePreview.removesEffectiveAccess
                ? 'This removes the learner’s effective course access because no other valid grant remains.'
                : 'The learner keeps access through another valid grant. Only this grant will be revoked.'}
            </p>
            <label>
              <span className="field-label">Type REVOKE ENTITLEMENT</span>
              <input
                value={typedConfirmation}
                onChange={(event) => setTypedConfirmation(event.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button className="secondary-button" onClick={() => setRevokePreview(null)}>
                Cancel
              </button>
              <button
                className="danger-button"
                disabled={typedConfirmation !== 'REVOKE ENTITLEMENT'}
                onClick={() => void revoke()}
              >
                Revoke selected grant
              </button>
            </div>
          </section>
        </>
      )}
      {pendingBlock && (
        <section
          aria-labelledby="block-title"
          aria-modal="true"
          autoFocus
          className="confirm-dialog"
          role="dialog"
          tabIndex={-1}
        >
          <p className="eyebrow">Explicit deny</p>
          <h2 id="block-title">
            {pendingBlock === 'USER' ? 'Block this entire user?' : 'Block this course?'}
          </h2>
          <p>
            This deny overrides every otherwise-valid grant in scope without changing those grants.
            The action is audited and can be lifted later.
          </p>
          <label>
            <span className="field-label">Type CREATE ACCESS BLOCK</span>
            <input
              value={typedBlockConfirmation}
              onChange={(event) => setTypedBlockConfirmation(event.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <button className="secondary-button" onClick={() => setPendingBlock(null)}>
              Cancel
            </button>
            <button
              className="danger-button"
              disabled={typedBlockConfirmation !== 'CREATE ACCESS BLOCK'}
              onClick={() => void createBlock(pendingBlock)}
            >
              Create access block
            </button>
          </div>
        </section>
      )}
    </main>
  );
}

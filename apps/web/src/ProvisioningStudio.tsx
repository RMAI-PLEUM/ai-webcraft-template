import type {
  AdminProvisioningDetailResponse,
  AdminProvisioningListResponse,
  AdminProvisioningCasesResponse,
  ProvisioningListItem,
  ProvisioningStatus,
} from '@lms/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ShopBrand } from './ShopBrand';
import { ThemeToggle } from './Theme';
import './provisioning-presentation.css';
import { CommunicationDiagnostic } from './CommunicationDiagnostic';

interface ProvisioningStudioProps {
  onBack: () => void;
  embedded?: boolean;
}

const statuses: Array<{ label: string; value: '' | ProvisioningStatus }> = [
  { label: 'ทุกสถานะ', value: '' },
  { label: 'เสร็จสมบูรณ์', value: 'COMPLETED' },
  { label: 'กำลังดำเนินการ', value: 'IN_PROGRESS' },
  { label: 'กำลังลองใหม่', value: 'FAILED_RETRYABLE' },
  { label: 'ต้องตรวจสอบ', value: 'REVIEW_REQUIRED' },
];

async function apiJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  const body = (await response.json().catch(() => null)) as
    { error?: { message?: string } } | T | null;
  if (!response.ok) {
    const error = body as { error?: { message?: string } } | null;
    throw new Error(error?.error?.message ?? `Request failed with ${response.status}`);
  }
  return body as T;
}

function Status({ value }: { value: string }) {
  const label = value.replaceAll('_', ' ').toLowerCase();
  return <span className={`provisioning-status is-${value.toLowerCase()}`}>{label}</span>;
}

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : '—';
}

export function ProvisioningStudio({ onBack, embedded = false }: ProvisioningStudioProps) {
  const [status, setStatus] = useState<'' | ProvisioningStatus>('');
  const [items, setItems] = useState<ProvisioningListItem[]>([]);
  const [cases, setCases] = useState<AdminProvisioningCasesResponse['cases']>([]);
  const [selected, setSelected] = useState<AdminProvisioningDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('Loading purchase provisioning…');

  const load = useCallback(async () => {
    setLoading(true);
    setMessage('Refreshing purchase provisioning…');
    try {
      const query = status ? `?status=${encodeURIComponent(status)}` : '';
      const [response, attention] = await Promise.all([
        apiJson<AdminProvisioningListResponse>(`/api/admin/provisioning${query}`),
        apiJson<AdminProvisioningCasesResponse>('/api/admin/provisioning/cases'),
      ]);
      setItems(response.items);
      setCases(attention.cases);
      setMessage(
        `${response.items.length} provisioning record${response.items.length === 1 ? '' : 's'} loaded.`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Provisioning records could not be loaded.',
      );
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  async function open(item: ProvisioningListItem) {
    setMessage(`Loading ${item.orderReference}…`);
    try {
      setSelected(
        await apiJson<AdminProvisioningDetailResponse>(
          `/api/admin/provisioning/${encodeURIComponent(item.id)}`,
        ),
      );
      setMessage(`${item.orderReference} details loaded.`);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Provisioning details could not be loaded.',
      );
    }
  }

  return (
    <main className="provisioning-shell" id="main-content">
      <a className="skip-link" href="#provisioning-list">
        ข้ามไปยังรายการรับสิทธิ์เรียน
      </a>
      <header className={embedded ? 'provisioning-embedded-toolbar' : 'studio-topbar'}>
        {!embedded && <ShopBrand />}
        <button className="secondary-button" onClick={onBack}>
          กลับหน้าจัดการ
        </button>
        {!embedded && <ThemeToggle />}
      </header>

      <div className="provisioning-layout">
        <section className="provisioning-list-panel" id="provisioning-list">
          <div className="provisioning-heading">
            <div>
              <p className="eyebrow">Payment → LMS</p>
              <h1>สถานะรับสิทธิ์เรียน</h1>
              <p>ตรวจสอบการเชื่อมคำสั่งซื้อ บัญชี และสิทธิ์เข้าเรียน</p>
            </div>
            <button className="secondary-button" disabled={loading} onClick={() => void load()}>
              {loading ? 'กำลังโหลด…' : 'โหลดใหม่'}
            </button>
          </div>
          <label className="provisioning-filter">
            <span className="field-label">กรองตามสถานะ</span>
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value as typeof status)}
            >
              {statuses.map((item) => (
                <option key={item.value || 'all'} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <p className="sr-status" role="status" aria-atomic="true">
            {message}
          </p>
          <section aria-label="Open reconciliation cases">
            <h2>รายการที่ต้องตรวจสอบ ({cases.length})</h2>
            {cases.some((item) => item.communication?.category === 'STAGING_TEST_DATA') && (
              <p>
                ในรายการนี้มีประวัติอีเมลทดสอบ Staging{' '}
                {
                  cases.filter((item) => item.communication?.category === 'STAGING_TEST_DATA')
                    .length
                }{' '}
                รายการ แยกจากเหตุขัดข้องอื่น โดยยังเก็บแจ้งเตือนทั้งหมดไว้
              </p>
            )}
            {cases.map((item) => (
              <p className="muted-panel" key={item.id}>
                <strong>{item.caseType.replaceAll('_', ' ')}</strong>
                <br />
                {item.purchaseId ?? 'Integration boundary'} · {formatTime(item.openedAt)}
                {item.communication && (
                  <>
                    <br />
                    <CommunicationDiagnostic diagnostic={item.communication} />
                  </>
                )}
              </p>
            ))}
          </section>
          {!loading && items.length === 0 ? (
            <p className="muted-panel">ไม่พบรายการรับสิทธิ์เรียนตามตัวกรองนี้</p>
          ) : (
            <div className="provisioning-records" aria-busy={loading}>
              {items.map((item) => (
                <button
                  className={
                    selected?.provisioning.id === item.id
                      ? 'provisioning-card is-selected'
                      : 'provisioning-card'
                  }
                  key={item.id}
                  onClick={() => void open(item)}
                >
                  <span>
                    <strong>{item.orderReference}</strong>
                    <small>{item.recipientEmail}</small>
                  </span>
                  <span>
                    <Status value={item.status} />
                    <small>
                      {item.grantedResourceCount}/{item.expectedResourceCount} resources
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="provisioning-detail" aria-live="polite">
          {!selected ? (
            <div className="provisioning-empty">
              <p className="eyebrow">รายละเอียดการรับสิทธิ์</p>
              <h2>เลือกคำสั่งซื้อ</h2>
              <p>
                เลือกรายการเพื่อดูการส่งข้อมูล บัญชีผู้รับ สิทธิ์เข้าเรียน และรายการที่ต้องตรวจสอบ
              </p>
            </div>
          ) : (
            <>
              <div className="provisioning-detail-heading">
                <div>
                  <p className="eyebrow">{selected.provisioning.offerCode}</p>
                  <h2>{selected.provisioning.orderReference}</h2>
                </div>
                <Status value={selected.provisioning.status} />
              </div>
              <dl className="provisioning-facts">
                <div>
                  <dt>Recipient</dt>
                  <dd>{selected.provisioning.recipientEmail}</dd>
                </div>
                <div>
                  <dt>Account</dt>
                  <dd>{selected.provisioning.accountState ?? 'Not resolved'}</dd>
                </div>
                <div>
                  <dt>Purchase ID</dt>
                  <dd>{selected.provisioning.purchaseId}</dd>
                </div>
                <div>
                  <dt>Correlation ID</dt>
                  <dd>{selected.provisioning.correlationId}</dd>
                </div>
                <div>
                  <dt>Activation requested</dt>
                  <dd>{selected.provisioning.activationRequested ? 'Yes' : 'No'}</dd>
                </div>
                <div>
                  <dt>Completed</dt>
                  <dd>{formatTime(selected.provisioning.completedAt)}</dd>
                </div>
              </dl>

              <section className="provisioning-section">
                <h3>Resource entitlements</h3>
                {selected.resources.map((resource) => (
                  <article key={resource.id}>
                    <div>
                      <strong>{resource.resourceCode ?? resource.resourceType}</strong>
                      <Status value={resource.status} />
                    </div>
                    <p>{resource.resourceId}</p>
                    <small>Source: {resource.sourceId}</small>
                  </article>
                ))}
              </section>

              <section className="provisioning-section">
                <h3>Integration events</h3>
                {selected.events.map((event) => (
                  <article key={event.eventId}>
                    <div>
                      <strong>{event.eventType.replaceAll('_', ' ')}</strong>
                      <Status value={event.status} />
                    </div>
                    <p>{event.eventId}</p>
                    <small>
                      {event.attemptCount} attempt(s) · {formatTime(event.receivedAt)}
                    </small>
                  </article>
                ))}
              </section>

              {selected.cases.length > 0 && (
                <section className="provisioning-section is-attention">
                  <h3>Reconciliation cases</h3>
                  {selected.cases.map((item) => (
                    <article key={item.id}>
                      <div>
                        <strong>{item.caseType.replaceAll('_', ' ')}</strong>
                        <Status value={item.status} />
                      </div>
                      <small>Opened {formatTime(item.openedAt)}</small>
                    </article>
                  ))}
                </section>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}

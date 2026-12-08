import { useEffect, useRef, useState } from 'react';
import { CommunicationDiagnostic, type MailDiagnostic } from './CommunicationDiagnostic';

type Item = {
  id: string;
  kind: string;
  status: string;
  attemptCount: number;
  providerAcceptedAt: string | null;
  lastErrorCode: string | null;
  reviewRequired: boolean;
  canRetry: boolean;
  diagnostic?: MailDiagnostic;
};
const kinds: Record<string, string> = {
  ACCOUNT_ACTIVATION: 'เปิดใช้งานบัญชี',
  COURSE_UNLOCKED: 'คอร์สพร้อมเรียน',
  PASSWORD_RESET: 'ตั้งรหัสผ่านใหม่',
};
const statuses: Record<string, string> = {
  SENT: 'ผู้ให้บริการรับคำขอแล้ว',
  PENDING: 'รอส่งตามรอบเวลา',
  FAILED: 'ส่งไม่สำเร็จ',
  BLOCKED_PROVIDER_CONFIG: 'รอตรวจการตั้งค่าผู้ให้บริการ',
};

export function LearnerCommunications({ userId }: { userId: string }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const request = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      request.current?.abort();
    };
  }, []);
  const base = `/api/admin/users/${encodeURIComponent(userId)}/communications`;
  async function refresh() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    try {
      const response = await fetch(base, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) throw new Error('READ_FAILED');
      const body = (await response.json()) as { items: Item[] };
      if (!Array.isArray(body.items)) throw new Error('READ_FAILED');
      if (alive.current) {
        setItems(body.items);
        setUncertain(false);
        setSelected(null);
        setConfirmation('');
        setNotice('โหลดสถานะล่าสุดแล้ว');
      }
    } catch {
      if (alive.current)
        setError('โหลดสถานะไม่ได้ กรุณาลองโหลดอีกครั้ง ไม่ต้องสร้างบัญชีหรือส่งเมลใหม่');
    } finally {
      request.current = null;
      if (alive.current) setPending(false);
    }
  }
  async function retry() {
    if (
      request.current ||
      !selected ||
      uncertain ||
      confirmation !== 'RETRY MAIL' ||
      reason.trim().length < 10
    )
      return;
    const id = selected;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`${base}/${encodeURIComponent(id)}/retry`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim(), typedConfirmation: confirmation }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) throw new Error('RETRY_UNCONFIRMED');
      const receipt = (await response.json()) as { queued?: boolean; id?: string };
      if (receipt.queued !== true || receipt.id !== id) throw new Error('RETRY_UNCONFIRMED');
      if (alive.current) {
        setItems(
          (current) =>
            current?.map((item) =>
              item.id === id
                ? {
                    ...item,
                    status: 'PENDING',
                    canRetry: false,
                    lastErrorCode: null,
                    ...(item.diagnostic
                      ? {
                          diagnostic: {
                            ...item.diagnostic,
                            category: 'DELIVERY_STATUS',
                            reasonCode: null,
                          },
                        }
                      : {}),
                  }
                : item,
            ) ?? null,
        );
        setNotice('นำคำขอเดิมเข้าคิวแล้ว รอรอบส่งตามเวลา ไม่ใช่การยืนยันว่าเข้า Inbox');
        setSelected(null);
        setConfirmation('');
      }
    } catch {
      if (alive.current) {
        setUncertain(true);
        setError('ยังยืนยันผล retry ไม่ได้ กรุณาโหลดสถานะล่าสุดก่อน ไม่กดส่งซ้ำ');
      }
    } finally {
      request.current = null;
      if (alive.current) setPending(false);
    }
  }
  return (
    <section className="learner-communications" aria-labelledby="mail-status-title">
      <h2 id="mail-status-title">สถานะอีเมลผู้เรียน</h2>
      <p>การส่งเมลล้มเหลวไม่ถอนสิทธิ์เรียน ผู้ให้บริการรับคำขอไม่ได้แปลว่าเข้า Inbox แล้ว</p>
      <button
        type="button"
        className="secondary-button"
        disabled={pending}
        onClick={() => void refresh()}
      >
        {pending ? 'กำลังตรวจสอบ…' : 'โหลดสถานะอีเมล'}
      </button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {items?.length === 0 && <p>ยังไม่มีคำขออีเมลสำหรับบัญชีนี้</p>}
      {items?.map((item) => (
        <article className="muted-panel" key={item.id}>
          <h3>{kinds[item.kind] ?? 'อีเมลระบบ'}</h3>
          <p>
            {statuses[item.status] ?? 'รอตรวจสอบ'} · ทดลองส่ง {item.attemptCount} ครั้ง
          </p>
          {item.providerAcceptedAt && (
            <p>รับคำขอเมื่อ {new Date(item.providerAcceptedAt).toLocaleString()}</p>
          )}
          {item.reviewRequired && <p>ต้องให้ผู้ดูแลตรวจสอบ ไม่ส่งซ้ำอัตโนมัติ</p>}
          {item.diagnostic ? (
            <p>
              <CommunicationDiagnostic diagnostic={item.diagnostic} />
            </p>
          ) : (
            item.lastErrorCode && <p className="mail-error-code">{item.lastErrorCode}</p>
          )}
          {item.canRetry && (
            <button
              type="button"
              className="secondary-button"
              disabled={pending || uncertain}
              onClick={() => {
                setSelected(item.id);
                setConfirmation('');
              }}
            >
              เตรียม retry คำขอเดิม
            </button>
          )}
        </article>
      ))}
      {selected && (
        <form
          className="stack-form"
          onSubmit={(event) => {
            event.preventDefault();
            void retry();
          }}
        >
          <p>
            Retry เฉพาะคำขอเดิม ไม่ออกลิงก์ใหม่ ไม่เปลี่ยนบัญชี/สิทธิ์เรียน เมลที่รับแล้ว ลิงก์เก่า
            หรือเกินงบ retry ต้องตรวจสอบแยก
          </p>
          <label htmlFor="mail-retry-reason">
            เหตุผล (อย่างน้อย 10 ตัวอักษร)
            <textarea
              id="mail-retry-reason"
              minLength={10}
              maxLength={500}
              required
              disabled={pending || uncertain}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <label htmlFor="mail-retry-confirm">
            พิมพ์ RETRY MAIL เพื่อยืนยัน
            <input
              id="mail-retry-confirm"
              required
              autoComplete="off"
              disabled={pending || uncertain}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </label>
          <button
            className="primary-button"
            type="submit"
            disabled={
              pending || uncertain || confirmation !== 'RETRY MAIL' || reason.trim().length < 10
            }
          >
            นำคำขอเดิมเข้าคิว
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={pending}
            onClick={() => setSelected(null)}
          >
            ยกเลิก
          </button>
        </form>
      )}
    </section>
  );
}

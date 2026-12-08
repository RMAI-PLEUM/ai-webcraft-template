import { useRef, useState, type FormEvent } from 'react';

// Uses the existing authenticated account provisioning boundary. Never chooses an admin role.
export function LearnerInvitation({ onCreated }: { onCreated: (userId: string) => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [locked, setLocked] = useState(false);
  const inFlight = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || locked) return;
    inFlight.current = true;
    setPending(true);
    setNotice('');
    try {
      const response = await fetch('/api/admin/accounts/provision', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), displayName: name.trim(), role: 'student' }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        // A failed response can occur after durable account creation. Do not auto-replay.
        setLocked(true);
        setNotice(
          'ยังยืนยันการสร้างบัญชีไม่ได้ อีเมลอาจมีบัญชีอยู่แล้ว ให้ตรวจรายการบัญชีก่อน ไม่ต้องกดสร้างซ้ำ',
        );
        return;
      }
      const result = (await response.json()) as { accountState?: string; userId?: unknown };
      if (
        result.accountState !== 'PENDING_ACTIVATION' ||
        typeof result.userId !== 'string' ||
        !result.userId
      )
        throw new Error('INVITATION_NOT_CONFIRMED');
      setLocked(true);
      setNotice(
        'สร้างบัญชีผู้เรียนและเตรียมอีเมลเปิดใช้งานแล้ว ยังไม่ให้สิทธิ์คอร์สจนกว่าคุณเพิ่ม Manual Grant ด้านล่าง',
      );
      onCreated(result.userId);
    } catch {
      setLocked(true);
      setNotice('ยังยืนยันผลไม่ได้ ให้ตรวจบัญชีและอีเมลก่อนสร้างรายการใหม่ เพื่อไม่สร้างซ้ำ');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <details className="learner-invitation">
      <summary>สร้างบัญชีผู้เรียนและส่งลิงก์เปิดใช้งาน</summary>
      <form className="stack-form" onSubmit={(event) => void submit(event)} aria-busy={pending}>
        <p>
          สร้างเฉพาะผู้เรียน ไม่ให้สิทธิ์ Admin ไม่สร้าง Payment และไม่เพิ่มสิทธิ์คอร์สอัตโนมัติ
        </p>
        <label htmlFor="invite-email">
          อีเมลผู้เรียน
          <input
            id="invite-email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={pending || locked}
            maxLength={254}
            required
          />
        </label>
        <label htmlFor="invite-name">
          ชื่อผู้เรียน
          <input
            id="invite-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={pending || locked}
            maxLength={120}
            required
          />
        </label>
        <button className="primary-button" type="submit" disabled={pending || locked}>
          {pending ? 'กำลังสร้างบัญชี…' : 'สร้างบัญชีผู้เรียน'}
        </button>
        {notice && <p role="status">{notice}</p>}
      </form>
    </details>
  );
}

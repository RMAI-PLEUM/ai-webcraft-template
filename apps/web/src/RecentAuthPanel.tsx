import { PASSWORD_MAX_LENGTH } from '@lms/contracts';
import { useEffect, useState, type FormEvent } from 'react';

import { loadSelfAccount, type SelfAccount } from './account-security';
import { verifyRecentAuthentication } from './recent-auth';

export function RecentAuthForm({
  role,
  onVerified,
}: {
  role: 'admin' | 'super_admin';
  onVerified: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [verified, setVerified] = useState(false);
  const needsTotp = role === 'super_admin';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    setVerified(false);
    try {
      await verifyRecentAuthentication(password, needsTotp ? code : undefined);
      setPassword('');
      setCode('');
      setVerified(true);
      onVerified();
    } catch {
      setError('ยืนยันไม่ได้ โปรดตรวจรหัสผ่านและรหัสล่าสุด หาก session หมดอายุให้เข้าสู่ระบบใหม่');
    } finally {
      setPassword('');
      setCode('');
      setPending(false);
    }
  }

  return (
    <form className="stack-form" onSubmit={(event) => void submit(event)}>
      <p>
        ยืนยันตัวตนสำหรับงานผู้ดูแลภายในช่วงเวลาที่ระบบกำหนด ขั้นตอนนี้ไม่เปลี่ยนสิทธิ์เรียน
        เมื่อสำเร็จต้องกดรายการที่ต้องการอีกครั้งด้วยตัวเอง
      </p>
      <label htmlFor="recent-auth-password">
        รหัสผ่านปัจจุบัน
        <input
          id="recent-auth-password"
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={PASSWORD_MAX_LENGTH}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-describedby={error ? 'recent-auth-error' : undefined}
          disabled={pending}
          required
        />
      </label>
      {needsTotp && (
        <label htmlFor="recent-auth-code">
          รหัส 6 หลักจากแอป Authenticator
          <input
            id="recent-auth-code"
            name="totpCode"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-describedby={error ? 'recent-auth-error' : undefined}
            disabled={pending}
            required
          />
        </label>
      )}
      {error && (
        <p id="recent-auth-error" role="alert">
          {error}
        </p>
      )}
      {verified && <p role="status">ยืนยันตัวตนแล้ว กรุณากดรายการที่ต้องการอีกครั้ง</p>}
      <button className="secondary-button" type="submit" disabled={pending}>
        {pending ? 'กำลังยืนยัน…' : 'ยืนยันตัวตนล่าสุด'}
      </button>
    </form>
  );
}

export function RecentAuthPanel({
  onVerified,
  summaryLabel = 'ยืนยันตัวตนก่อนเปลี่ยนสิทธิ์เรียน',
}: {
  onVerified: () => void;
  summaryLabel?: string;
}) {
  const [account, setAccount] = useState<SelfAccount | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then((self) => {
        if (!controller.signal.aborted) setAccount(self);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  if (failed) return <p role="alert">ตรวจสอบบัญชีไม่ได้ กรุณาเข้าสู่ระบบใหม่</p>;
  if (!account) return <p role="status">กำลังตรวจสอบการยืนยันตัวตนสำหรับผู้ดูแล…</p>;
  if (account.role === 'student' || account.passwordOnlyAuthentication === true) return null;
  return (
    <details className="muted-panel">
      <summary>{summaryLabel}</summary>
      <RecentAuthForm role={account.role} onVerified={onVerified} />
    </details>
  );
}

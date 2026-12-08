import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@lms/contracts';
import { useRef, useState, type FormEvent } from 'react';
import { changeAccountPassword } from './account-security';

export function PasswordChangeForm({
  disabled = false,
  onPending,
}: {
  disabled?: boolean;
  onPending?: (pending: boolean) => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const busy = useRef(false);
  const summary = useRef<HTMLParagraphElement>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || disabled) return;
    setError('');
    setMessage('');
    if (next !== confirmation) {
      setError('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
      summary.current?.focus();
      return;
    }
    busy.current = true;
    setPending(true);
    onPending?.(true);
    try {
      await changeAccountPassword(current, next);
      setMessage('เปลี่ยนรหัสผ่านแล้ว อุปกรณ์อื่นต้องเข้าสู่ระบบใหม่');
    } catch {
      setError(
        'ยังยืนยันการเปลี่ยนไม่ได้ ตรวจรหัสเดิม หรือเข้าสู่ระบบใหม่ก่อนลองอีกครั้ง หากการเชื่อมต่อขัดข้อง ให้ลองเข้าสู่ระบบด้วยรหัสใหม่ก่อน',
      );
      summary.current?.focus();
    } finally {
      setCurrent('');
      setNext('');
      setConfirmation('');
      busy.current = false;
      setPending(false);
      onPending?.(false);
    }
  }
  return (
    <section className="member-password-settings" aria-labelledby="password-settings-title">
      <h2 id="password-settings-title">เปลี่ยนรหัสผ่าน</h2>
      <form className="stack-form" onSubmit={(event) => void submit(event)} aria-busy={pending}>
        <label>
          รหัสผ่านปัจจุบัน
          <input
            type="password"
            autoComplete="current-password"
            aria-describedby={error ? 'password-settings-error' : undefined}
            required
            maxLength={PASSWORD_MAX_LENGTH}
            value={current}
            disabled={pending || disabled}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </label>
        <label>
          รหัสผ่านใหม่ (อย่างน้อย {PASSWORD_MIN_LENGTH} ตัว)
          <input
            type="password"
            autoComplete="new-password"
            aria-describedby={error ? 'password-settings-error' : undefined}
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            value={next}
            disabled={pending || disabled}
            onChange={(event) => setNext(event.target.value)}
          />
        </label>
        <label>
          ยืนยันรหัสผ่านใหม่
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            value={confirmation}
            disabled={pending || disabled}
            aria-describedby={error ? 'password-settings-error' : undefined}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </label>
        <p
          id="password-settings-error"
          role={error ? 'alert' : undefined}
          ref={summary}
          tabIndex={-1}
        >
          {error}
        </p>
        {message && <p role="status">{message}</p>}
        <button className="secondary-button" disabled={pending || disabled}>
          {pending ? 'กำลังเปลี่ยนรหัสผ่าน…' : 'เปลี่ยนรหัสผ่าน'}
        </button>
      </form>
    </section>
  );
}

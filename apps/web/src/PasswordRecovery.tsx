import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from '@lms/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { RecoveryChallenge } from './RecoveryChallenge';
import { AccountPageBrand } from './AccountPageBrand';
import {
  readRecoveryToken,
  submitRecovery,
  recoveryErrorMessage,
  requestActivationLink,
  activationErrorMessage,
} from './password-recovery';

export function PasswordRecovery({ mode }: { mode: 'request' | 'reset' | 'activation' }) {
  const reset = mode === 'reset';
  const activation = mode === 'activation';
  const [token] = useState(() => (reset ? readRecoveryToken(new URL(window.location.href)) : ''));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLParagraphElement>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    if (reset) window.history.replaceState(null, '', '/reset-password');
  }, [reset]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !challenge) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      if (activation) await requestActivationLink(email, challenge);
      else await submitRecovery(reset ? { token, newPassword: password } : { email }, challenge);
      setPassword('');
      setDone(true);
    } catch (cause) {
      setError(activation ? activationErrorMessage(cause) : recoveryErrorMessage(cause, reset));
    } finally {
      inFlight.current = false;
      setPending(false);
      setChallenge('');
      setAttempt((value) => value + 1);
    }
  }
  return (
    <main className="account-entry account-secondary-page">
      <section className="account-card" aria-labelledby="recovery-title">
        <AccountPageBrand />
        <h1 id="recovery-title">
          {activation ? 'ขอลิงก์เปิดใช้งานใหม่' : reset ? 'ตั้งรหัสผ่านใหม่' : 'ลืมรหัสผ่าน'}
        </h1>
        {done ? (
          <>
            <p role="status">
              {activation
                ? 'ถ้าอีเมลนี้มีบัญชีที่รอเปิดใช้งาน ลิงก์ใหม่กำลังไปถึงใน 1–2 นาที กรุณาตรวจ Inbox และ Spam แล้วใช้ลิงก์จากอีเมลล่าสุด บัญชีและสิทธิ์คอร์สเดิมไม่เปลี่ยน'
                : reset
                  ? 'ตั้งรหัสผ่านใหม่แล้ว กรุณาเข้าสู่ระบบอีกครั้ง สิทธิ์เรียนและความคืบหน้าไม่เปลี่ยน'
                  : 'ถ้าอีเมลนี้มีบัญชี ลิงก์ตั้งรหัสผ่านกำลังไปถึงใน 1–2 นาที กรุณาตรวจ Inbox และ Spam แล้วใช้ลิงก์จากอีเมลล่าสุด'}
            </p>
            <a className="primary-button" href="/login">
              กลับเข้าสู่ระบบ
            </a>
          </>
        ) : reset && !token ? (
          <>
            <p role="alert">ลิงก์ไม่ครบ หมดอายุ หรือถูกใช้แล้ว กรุณาขอลิงก์ใหม่จากอีเมลล่าสุด</p>
            <a className="primary-button" href="/forgot-password">
              ขอลิงก์ใหม่
            </a>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)} aria-busy={pending}>
            {reset ? (
              <label htmlFor="recovery-password">
                ตั้งรหัสผ่าน (อย่างน้อย {PASSWORD_MIN_LENGTH} ตัวอักษร)
                <input
                  id="recovery-password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={PASSWORD_MIN_LENGTH}
                  maxLength={PASSWORD_MAX_LENGTH}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={pending}
                  required
                  aria-describedby={error ? 'recovery-error' : undefined}
                />
              </label>
            ) : (
              <label htmlFor="recovery-email">
                อีเมล
                <input
                  id="recovery-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  maxLength={254}
                  disabled={pending}
                  required
                  aria-describedby={error ? 'recovery-error' : undefined}
                />
              </label>
            )}
            <RecoveryChallenge
              key={`${mode}:${attempt}`}
              onToken={setChallenge}
              attempt={attempt}
            />
            {error && (
              <p id="recovery-error" role="alert" tabIndex={-1} ref={errorRef}>
                {error}
              </p>
            )}
            <button className="primary-button" type="submit" disabled={pending || !challenge}>
              {pending
                ? 'กำลังดำเนินการ…'
                : activation
                  ? 'ส่งลิงก์เปิดใช้งานใหม่'
                  : reset
                    ? 'บันทึกรหัสผ่านใหม่'
                    : 'ส่งลิงก์ตั้งรหัสผ่านใหม่'}
            </button>
            {reset && (
              <a className="security-back" href="/forgot-password">
                ขอลิงก์ใหม่
              </a>
            )}
          </form>
        )}
        {!done && (
          <a className="security-back" href="/login">
            กลับเข้าสู่ระบบ
          </a>
        )}
      </section>
    </main>
  );
}

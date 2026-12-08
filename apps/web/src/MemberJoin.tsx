import { useEffect, useRef, useState, type FormEvent } from 'react';
import { shop } from '@lms/shop';

import { EnrollmentSteps } from './EnrollmentSteps';
import { ShopBrand } from './ShopBrand';
import { RecoveryChallenge } from './RecoveryChallenge';
import { memberRequest, readInvitation, MemberApiError } from './member-api';

function MailIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 6.5h16v11H4z" />
      <path d="m5 8 7 5 7-5" />
    </svg>
  );
}

export function MemberJoin() {
  const [token] = useState(() => readInvitation(new URL(window.location.href)));
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  useEffect(() => {
    window.history.replaceState(null, '', window.location.pathname === '/i' ? '/i' : '/join');
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || !challenge || !token) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await memberRequest('/api/members/join', {
        token,
        email,
        firstName: '',
        lastName: '',
        turnstileToken: challenge,
      });
      setDone(true);
    } catch (cause) {
      setError(
        cause instanceof MemberApiError && cause.status === 404
          ? cause.message
          : 'ยังส่งขั้นตอนยืนยันไม่ได้ กรุณาตรวจอีเมลแล้วลองใหม่ หรือติดต่อผู้ดูแล',
      );
    } finally {
      busy.current = false;
      setPending(false);
      setChallenge('');
      setAttempt((number) => number + 1);
    }
  }
  return (
    <main className="account-entry enrollment-page">
      <section className="account-card enrollment-card" aria-labelledby="enrollment-title">
        <ShopBrand
          className="enrollment-brand"
          href="/login"
          label={`${shop.shopName} เข้าสู่ระบบ`}
        />
        <EnrollmentSteps current={done ? 2 : 1} />
        {done ? (
          <div className="enrollment-result" role="status" aria-live="polite">
            <span className="enrollment-result-icon">
              <MailIcon />
            </span>
            <p className="eyebrow">ดำเนินการต่ออย่างปลอดภัย</p>
            <h1 id="enrollment-title">ตรวจอีเมล หรือเข้าสู่ระบบ</h1>
            <p>
              หากบัญชียังไม่เคยเปิดใช้งาน เราจะส่งขั้นตอนถัดไปทางอีเมล
              หากเคยตั้งรหัสแล้วให้เข้าสู่ระบบเพื่อรับคอร์สนี้
            </p>
            <div className="enrollment-email" title={email}>
              {email}
            </div>
            <p className="enrollment-help">
              ไม่พบอีเมล? ตรวจโฟลเดอร์ Spam หรือรอสักครู่ก่อนลองใหม่
            </p>
            <a className="secondary-button enrollment-wide-action" href={`/login#i=${token}`}>
              เข้าสู่ระบบแล้วรับคอร์สนี้
            </a>
          </div>
        ) : !token ? (
          <div className="enrollment-result" role="alert">
            <h1 id="enrollment-title">ลิงก์สมัครเรียนไม่ครบ</h1>
            <p>กรุณาเปิดลิงก์เฉพาะคอร์สที่ผู้ดูแลส่งให้ใหม่อีกครั้ง</p>
            <a className="primary-button enrollment-wide-action" href="/login">
              ไปหน้าเข้าสู่ระบบ
            </a>
          </div>
        ) : (
          <>
            <p className="eyebrow">{shop.shopName}</p>
            <h1 id="enrollment-title">เริ่มต้นบัญชีเรียนของคุณ</h1>
            <p className="enrollment-intro">
              ใส่อีเมลที่ต้องการใช้เข้าเรียน ลิงก์นี้เปิดสิทธิ์เฉพาะคอร์สที่ได้รับเชิญ
            </p>
            <form
              className="stack-form"
              aria-busy={pending}
              onSubmit={(event) => void submit(event)}
            >
              <label htmlFor="enrollment-email">
                อีเมลสำหรับเข้าเรียน
                <input
                  id="enrollment-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  disabled={pending}
                  aria-describedby={error ? 'enrollment-error' : 'enrollment-email-help'}
                  onChange={(event) => setEmail(event.target.value)}
                />
                <span id="enrollment-email-help" className="field-help">
                  หากเคยมีบัญชี ระบบจะใช้ข้อมูลเดิมหลังคุณยืนยันอีเมล
                </span>
              </label>
              <RecoveryChallenge key={attempt} attempt={attempt} onToken={setChallenge} />
              {error && (
                <p id="enrollment-error" className="form-error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="primary-button enrollment-wide-action"
                disabled={pending || !challenge}
              >
                {pending ? 'กำลังตรวจสอบ…' : 'ดำเนินการต่อ'}
              </button>
              <p className="enrollment-privacy">
                เราจะไม่แสดงว่ามีบัญชีนี้อยู่หรือไม่ จนกว่าคุณจะยืนยันผ่านอีเมลสำเร็จ
              </p>
            </form>
          </>
        )}
      </section>
    </main>
  );
}

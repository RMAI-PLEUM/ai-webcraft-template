import { useEffect, useState } from 'react';

import { loadSelfAccount } from './account-security';
import { createCheckout, type CheckoutStatus } from './public-catalog';
import { useModalFocus } from './use-modal-focus';

function EnrollDialog({
  slug,
  signedIn,
  onClose,
}: {
  slug: string;
  signedIn: boolean;
  onClose: () => void;
}) {
  const ref = useModalFocus(true, onClose);
  const [email, setEmail] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');

  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then((account) => {
        if (!controller.signal.aborted) setEmail(account.email);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [signedIn]);

  async function continueToPayment() {
    setState('busy');
    try {
      window.location.assign(await createCheckout(slug));
    } catch {
      setState('error');
    }
  }

  return (
    <div className="next-outline-backdrop" onClick={onClose}>
      <section
        ref={ref}
        className="next-outline-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="next-enroll-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="next-enroll-title">ลงทะเบียนคลาส</h2>
          <button type="button" aria-label="ปิด" onClick={onClose}>
            ×
          </button>
        </header>
        {signedIn ? (
          <p>
            สิทธิ์เรียนจะเข้าบัญชีของอีเมลที่กรอกในหน้าชำระเงิน
            {email ? (
              <>
                {' '}
                กรอก <strong>{email}</strong> เพื่อเรียนด้วยบัญชีนี้
              </>
            ) : (
              ' กรอกอีเมลของบัญชีนี้เพื่อเรียนด้วยบัญชีเดิม'
            )}{' '}
            หรือใช้อีเมลอื่นก็ได้ แต่ต้องเข้าเรียนด้วยอีเมลที่ใช้ชำระเงิน
          </p>
        ) : (
          <p>กรอกอีเมลในหน้าชำระเงิน หลังชำระสำเร็จ เราจะส่งลิงก์เปิดบัญชีเรียนไปที่อีเมลนั้น</p>
        )}
        {state === 'error' && <p role="alert">เปิดหน้าชำระเงินไม่ได้ กรุณาลองใหม่อีกครั้ง</p>}
        <button
          className="next-store-buy"
          type="button"
          disabled={state === 'busy'}
          onClick={() => void continueToPayment()}
        >
          {state === 'busy' ? 'กำลังเปิดหน้าชำระเงิน…' : 'ไปหน้าชำระเงิน'}
        </button>
      </section>
    </div>
  );
}

/** Opens Stripe Checkout for the course, after explaining which email receives access. */
export function CourseEnroll({
  slug,
  signedIn,
  prominent = false,
}: {
  slug: string;
  signedIn: boolean;
  prominent?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className={prominent ? 'next-primary-action' : 'next-store-buy'}
        type="button"
        onClick={() => setOpen(true)}
      >
        ลงทะเบียนคลาส {prominent && <span aria-hidden="true">→</span>}
      </button>
      {open && <EnrollDialog slug={slug} signedIn={signedIn} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Short message after Stripe Checkout returns with ?checkout=success or ?checkout=cancel. */
export function CheckoutNotice({ status }: { status: CheckoutStatus | null }) {
  if (status === 'success')
    return (
      <div className="next-checkout-notice is-success" role="status">
        <strong>ได้รับการชำระเงินแล้ว ขอบคุณที่สมัครเรียน</strong>
        <p>
          ตรวจอีเมลที่ใช้ชำระเงินเพื่อเปิดใช้งานบัญชี หากมีบัญชีอยู่แล้ว
          คอร์สจะปรากฏในบัญชีของคุณในอีกสักครู่
        </p>
      </div>
    );
  if (status === 'cancel')
    return (
      <div className="next-checkout-notice is-cancel" role="status">
        <strong>ยกเลิกการชำระเงินแล้ว</strong>
        <p>ยังไม่มีการเรียกเก็บเงิน กลับมาลงทะเบียนได้ทุกเมื่อ</p>
      </div>
    );
  return null;
}

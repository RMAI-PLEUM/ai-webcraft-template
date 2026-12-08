import { useEffect, useId, useRef, useState } from 'react';
import { signOutAccount } from './account-security';

export function AccountMenu() {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLAnchorElement>(null);
  const busy = useRef(false);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    function dismiss(event: PointerEvent) {
      if (!busy.current && !root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy.current) {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  async function signOut() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await signOutAccount();
      window.location.assign('/login');
    } catch {
      setError('ยังยืนยันการออกจากระบบไม่ได้ กรุณาลองใหม่');
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <div
      className="account-menu"
      ref={root}
      onBlur={(event) => {
        if (!busy.current && !event.currentTarget.contains(event.relatedTarget as Node))
          setOpen(false);
      }}
    >
      <button
        className="account-link next-account-menu-trigger"
        aria-label="บัญชีของฉัน"
        aria-expanded={open}
        aria-controls={id}
        ref={trigger}
        disabled={pending}
        onClick={() => setOpen((value) => !value)}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="8" r="3.25" />
          <path d="M5.25 19.25c.55-3.2 3.1-5.25 6.75-5.25s6.2 2.05 6.75 5.25" />
        </svg>
        บัญชีของฉัน
        <svg
          className="next-account-menu-chevron"
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <nav id={id} className="account-menu-panel" aria-label="เมนูบัญชี">
          <p>บัญชีของฉัน</p>
          <a
            ref={first}
            href="/account/profile"
            aria-disabled={pending}
            onClick={(event) => {
              if (busy.current) event.preventDefault();
            }}
          >
            โปรไฟล์ของฉัน
          </a>
          <a href="/my-courses">คอร์สของฉัน</a>
          <a href="/certificates">ใบประกาศนียบัตร</a>
          <a href="/saved">รายการที่บันทึกไว้</a>
          <a href="/account/settings">ตั้งค่าบัญชี</a>
          <a href="/account">ภาพรวมบัญชี</a>
          <a href="/help">ช่วยเหลือ</a>
          <button disabled={pending} onClick={() => void signOut()}>
            {pending ? 'กำลังออกจากระบบ…' : 'ออกจากระบบ'}
          </button>
          {error && <p role="alert">{error}</p>}
        </nav>
      )}
    </div>
  );
}

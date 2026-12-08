import { useState, type FormEvent } from 'react';

import { verifySecondFactor } from './account-security';

export function SecondFactorForm({
  enrollment = false,
  onVerified,
}: {
  enrollment?: boolean;
  onVerified: () => void | Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'totp' | 'backup'>('totp');
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enrollment && !saved) return;
    setPending(true);
    setError('');
    try {
      await verifySecondFactor(code, kind);
      setCode('');
      await onVerified();
    } catch {
      setCode('');
      setError('ยืนยันไม่ได้ โปรดตรวจรหัสล่าสุด หากขั้นตอนหมดอายุให้เข้าสู่ระบบใหม่');
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      {enrollment && (
        <label className="security-checkbox" htmlFor="recovery-saved">
          <input
            id="recovery-saved"
            type="checkbox"
            checked={saved}
            onChange={(event) => setSaved(event.target.checked)}
            required
            disabled={pending}
          />
          ฉันเก็บรหัสกู้คืนในที่ปลอดภัยแล้ว
        </label>
      )}
      <label htmlFor="second-factor-code">
        {kind === 'totp' ? 'รหัส 6 หลักจากแอป Authenticator' : 'รหัสกู้คืนหนึ่งรายการ'}
        <input
          id="second-factor-code"
          name="code"
          type="text"
          inputMode={kind === 'totp' ? 'numeric' : 'text'}
          autoComplete={kind === 'totp' ? 'one-time-code' : 'off'}
          pattern={kind === 'totp' ? '[0-9]{6}' : undefined}
          maxLength={kind === 'totp' ? 6 : 128}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          aria-describedby={error ? 'second-factor-error' : undefined}
          required
          disabled={pending}
        />
      </label>
      {error && (
        <p id="second-factor-error" role="alert">
          {error}
        </p>
      )}
      <button className="primary-button" type="submit" disabled={pending || (enrollment && !saved)}>
        {pending
          ? 'กำลังยืนยัน...'
          : enrollment
            ? 'ยืนยันและเปิดใช้งาน MFA'
            : 'ยืนยันและเข้าสู่ระบบ'}
      </button>
      {!enrollment && (
        <button
          className="secondary-button"
          type="button"
          disabled={pending}
          onClick={() => {
            setKind(kind === 'totp' ? 'backup' : 'totp');
            setCode('');
            setError('');
          }}
        >
          {kind === 'totp' ? 'ใช้รหัสกู้คืนแทน' : 'ใช้แอป Authenticator'}
        </button>
      )}
    </form>
  );
}

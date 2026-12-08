import { PASSWORD_MAX_LENGTH } from '@lms/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'react-qr-code';

import {
  loadSelfAccount,
  signOutAccount,
  startTotpEnrollment,
  type SelfAccount,
  type TotpEnrollment,
} from './account-security';
import { SecondFactorForm } from './SecondFactorForm';
import { AccountPageBrand } from './AccountPageBrand';

export function AccountSecurity() {
  const [account, setAccount] = useState<SelfAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [signInRequired, setSignInRequired] = useState(false);
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [complete, setComplete] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then(setAccount)
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setSignInRequired(cause instanceof Error && cause.message === 'SIGN_IN_REQUIRED');
        setError('โหลดข้อมูลบัญชีไม่ได้ โปรดเข้าสู่ระบบหรือลองใหม่');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  async function begin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      setEnrollment(await startTotpEnrollment(password));
    } catch {
      setError(
        'เริ่มตั้งค่าไม่ได้ โปรดตรวจรหัสผ่านและลองใหม่ หาก session หมดอายุให้เข้าสู่ระบบใหม่',
      );
    } finally {
      setPassword('');
      setPending(false);
    }
  }

  async function verified() {
    // A 200 response alone is not proof of enabled MFA. Reload the authenticated server state.
    const fresh = await loadSelfAccount();
    if (!fresh.twoFactorEnabled) throw new Error('MFA_NOT_ENABLED');
    setAccount(fresh);
    setEnrollment(null);
    setComplete(true);
  }

  async function signOut() {
    setSigningOut(true);
    setSignOutError('');
    try {
      await signOutAccount();
      window.location.assign('/login');
    } catch {
      setSigningOut(false);
      setSignOutError('ยังยืนยันการออกจากระบบไม่ได้ กรุณาลองใหม่ หรือเปิดหน้าเข้าสู่ระบบ');
    }
  }

  return (
    <main className="account-entry account-secondary-page">
      <section className="account-card security-card" aria-labelledby="security-title">
        <AccountPageBrand />
        <h1 id="security-title">ความปลอดภัยบัญชี</h1>
        {loading ? (
          <p role="status">กำลังตรวจสอบบัญชี...</p>
        ) : account ? (
          <>
            <p className="security-identity">
              {account.email}
              <br />
              สิทธิ์ปัจจุบัน: {account.role}
            </p>
            {account.passwordOnlyAuthentication ? (
              <div className="security-success" role="status">
                <h2>บัญชีพร้อมใช้งาน</h2>
                <p>เข้าสู่ระบบด้วยอีเมลและรหัสผ่าน สิทธิ์การใช้งานตามบทบาทบัญชี</p>
              </div>
            ) : account.twoFactorEnabled ? (
              <>
                <div className="security-success" role="status">
                  <h2>
                    {account.role === 'super_admin'
                      ? 'Superadmin พร้อมใช้งาน'
                      : complete
                        ? 'ยืนยัน MFA สำเร็จ'
                        : 'MFA เปิดใช้งานแล้ว'}
                  </h2>
                  <p>ครั้งถัดไปที่เข้าสู่ระบบ ต้องใช้รหัสจากแอป Authenticator เพิ่มจากรหัสผ่าน</p>
                </div>
              </>
            ) : enrollment ? (
              <>
                <h2>เชื่อมต่อแอป Authenticator</h2>
                <p>
                  ใช้แอป Authenticator สแกน QR หรือเพิ่มบัญชีด้วยคีย์ด้านล่าง แล้วเก็บรหัสกู้คืน
                  อย่าส่ง QR คีย์ หรือรหัสกู้คืนให้ผู้อื่น
                </p>
                <div
                  className="security-qr"
                  role="img"
                  aria-label="QR สำหรับเชื่อมต่อ Authenticator"
                >
                  <QRCode value={enrollment.totpURI} size={224} />
                </div>
                <details className="security-manual-key">
                  <summary>เพิ่มด้วยคีย์แทนการสแกน (TOTP)</summary>
                  <code>{enrollment.manualKey}</code>
                </details>
                <h2>รหัสกู้คืน</h2>
                <p>แต่ละรหัสใช้ได้ครั้งเดียว เก็บแยกจากอุปกรณ์ Authenticator ในที่ปลอดภัย</p>
                <ul className="security-recovery-codes" aria-label="รหัสกู้คืน MFA">
                  {enrollment.backupCodes.map((code) => (
                    <li key={code}>
                      <code>{code}</code>
                    </li>
                  ))}
                </ul>
                <SecondFactorForm enrollment onVerified={verified} />
                <p className="security-note">
                  MFA ยังไม่เปิดจนกว่าจะยืนยันรหัสสำเร็จ หากปิดหรือรีเฟรชหน้านี้ก่อนยืนยัน
                  ต้องเริ่มตั้งค่าใหม่และใช้ QR กับรหัสกู้คืนชุดใหม่
                </p>
              </>
            ) : (
              <>
                <h2>เปิดใช้การยืนยันสองขั้นตอน (MFA)</h2>
                <p>
                  ยืนยันรหัสผ่านเพื่อเริ่มตั้งค่า Authenticator และรหัสกู้คืน
                  ขั้นตอนนี้ไม่เปลี่ยนสิทธิ์บัญชีหรือสิทธิ์เรียน
                </p>
                <form onSubmit={(event) => void begin(event)}>
                  <label htmlFor="security-password">
                    รหัสผ่านปัจจุบัน
                    <input
                      id="security-password"
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      maxLength={PASSWORD_MAX_LENGTH}
                      aria-describedby={error ? 'security-error' : undefined}
                      required
                      disabled={pending}
                    />
                  </label>
                  <button className="primary-button" type="submit" disabled={pending}>
                    {pending ? 'กำลังเตรียม...' : 'เริ่มตั้งค่า MFA'}
                  </button>
                </form>
              </>
            )}
          </>
        ) : null}
        {error && (
          <p id="security-error" role="alert">
            {error}
          </p>
        )}
        {signInRequired ? (
          <a className="secondary-button" href="/login">
            เข้าสู่ระบบ
          </a>
        ) : !loading && !account ? (
          <button className="secondary-button" onClick={() => window.location.reload()}>
            ลองใหม่
          </button>
        ) : null}
        <nav className="security-session-actions" aria-label="การใช้งานบัญชี">
          <a className="security-back" href="/">
            กลับหน้าคอร์ส
          </a>
          {account && !enrollment && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void signOut()}
              disabled={signingOut || pending}
              aria-describedby={signOutError ? 'sign-out-error' : undefined}
            >
              {signingOut ? 'กำลังออกจากระบบ...' : 'ออกจากระบบ'}
            </button>
          )}
        </nav>
        {signOutError && (
          <p id="sign-out-error" role="alert">
            {signOutError} <a href="/login">เข้าสู่ระบบ</a>
          </p>
        )}
      </section>
    </main>
  );
}

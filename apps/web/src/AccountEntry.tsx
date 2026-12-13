import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@lms/contracts';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';

import { loadActivationProfile } from './account-activation';
import { EnrollmentSteps } from './EnrollmentSteps';
import { loadSelfAccount } from './account-security';
import { prepareAvatar, readInvitation } from './member-api';
import { SecondFactorForm } from './SecondFactorForm';
import { RecoveryChallenge } from './RecoveryChallenge';
import { ShopBrand } from './ShopBrand';
import { AccountPageBrand } from './AccountPageBrand';
import { shop } from '@lms/shop';
import { ThemeToggle } from './Theme';
import { safeLearnerDestination, type LearnerReturnDestination } from './learner-navigation';

function EyeIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
      <circle cx="12" cy="12" r="2.7" />
      {hidden && <path d="m4 4 16 16" />}
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="#4285F4"
        d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.87h5.38a4.6 4.6 0 0 1-2 3.02v2.51h3.24c1.9-1.74 2.98-4.31 2.98-7.35Z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.7 0 4.97-.9 6.62-2.42l-3.24-2.51c-.9.6-2.05.97-3.38.97-2.6 0-4.81-1.76-5.6-4.12H3.05v2.59A10 10 0 0 0 12 22Z"
      />
      <path
        fill="#FBBC05"
        d="M6.4 13.92a6 6 0 0 1 0-3.84V7.49H3.05a10 10 0 0 0 0 9.02l3.35-2.59Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.96c1.47 0 2.79.5 3.83 1.52l2.87-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.95 5.49l3.35 2.59c.79-2.36 3-4.12 5.6-4.12Z"
      />
    </svg>
  );
}

export function AccountEntry({
  mode,
  returnTo,
}: {
  mode: 'activate' | 'login';
  returnTo?: LearnerReturnDestination;
}) {
  const activation = mode === 'activate';
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const [nextPath] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('next');
    if (activation) return '/classroom';
    if (returnTo) return safeLearnerDestination(returnTo) ?? '/';
    return safeLearnerDestination(requested) ?? '/';
  });
  const [invitation] = useState(() =>
    activation ? '' : readInvitation(new URL(window.location.href)),
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [bio, setBio] = useState('');
  const [avatar, setAvatar] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false);
  const [freeRegistration, setFreeRegistration] = useState(false);
  const [registerMode, setRegisterMode] = useState(false);
  const [registrationDone, setRegistrationDone] = useState(false);
  const [existingRegistration, setExistingRegistration] = useState<'none' | 'active' | 'pending'>(
    'none',
  );
  const cardRef = useRef<HTMLElement>(null);
  const heightBeforeSwitch = useRef<number | null>(null);
  const [registrationAvailable, setRegistrationAvailable] = useState(false);
  const [googleSignInAvailable, setGoogleSignInAvailable] = useState(false);
  const [registrationChallenge, setRegistrationChallenge] = useState('');
  const [registrationAttempt, setRegistrationAttempt] = useState(0);
  const [profileLoading, setProfileLoading] = useState(activation && Boolean(token));
  const [imagePending, setImagePending] = useState(false);
  const [profileUnavailable, setProfileUnavailable] = useState(false);
  const [activationStarted, setActivationStarted] = useState(false);
  const [error, setError] = useState(() => {
    if (activation) return '';
    const oauthError = new URLSearchParams(window.location.search).get('error');
    if (!oauthError) return '';
    return oauthError === 'account_not_linked'
      ? 'อีเมลนี้มีบัญชีอยู่แล้ว กรุณาเข้าสู่ระบบด้วยวิธีเดิมก่อน ไม่ได้เชื่อมสิทธิ์คอร์สผ่าน Google อัตโนมัติ'
      : 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ กรุณาลองอีกครั้งหรือใช้อีเมลและรหัสผ่าน';
  });
  const [pending, setPending] = useState(false);
  const [secondFactor, setSecondFactor] = useState(false);
  const avatarInputId = 'activation-avatar-input';

  // A link to /login, such as the course email, goes straight in when this browser is signed in.
  useEffect(() => {
    if (activation || invitation) return;
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then(() => {
        if (!controller.signal.aborted) window.location.replace(nextPath);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activation, invitation, nextPath]);

  useEffect(() => {
    if (!activation || !token) return;
    const controller = new AbortController();
    void loadActivationProfile(token)
      .then((result) => {
        if (controller.signal.aborted) return;
        setDisplayName(result.profile.displayName);
        setFirstName(result.profile.firstName);
        setLastName(result.profile.lastName);
        setBio(result.profile.bio);
        setAvatar(result.profile.avatar);
        setRecovered(result.recovered);
        setFreeRegistration(result.freeRegistration);
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfileUnavailable(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setProfileLoading(false);
      });
    return () => controller.abort();
  }, [activation, token]);

  useEffect(() => {
    if (!activation && invitation) window.history.replaceState(null, '', '/login');
  }, [activation, invitation]);

  useEffect(() => {
    if (activation) return;
    const controller = new AbortController();
    void fetch('/api/account/recovery-config', { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then(
        (result: { freeRegistrationEnabled?: boolean; googleSignInEnabled?: boolean } | null) => {
          if (!controller.signal.aborted) {
            const available = result?.freeRegistrationEnabled === true;
            setRegistrationAvailable(available);
            setGoogleSignInAvailable(result?.googleSignInEnabled === true);
            setRegisterMode(
              available &&
                (window.location.pathname === '/register' ||
                  new URLSearchParams(window.location.search).get('mode') === 'register'),
            );
          }
        },
      )
      .catch(() => {
        setRegistrationAvailable(false);
        setGoogleSignInAvailable(false);
      });
    return () => controller.abort();
  }, [activation]);

  function switchMode(register: boolean) {
    if (register !== registerMode)
      heightBeforeSwitch.current = cardRef.current?.offsetHeight ?? null;
    setRegisterMode(register);
    setExistingRegistration('none');
    setError('');
  }

  // Grow or shrink the card between the two forms instead of letting the page jump.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const before = heightBeforeSwitch.current;
    heightBeforeSwitch.current = null;
    if (!card || before === null) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    card.animate(
      [
        { height: `${before}px`, overflow: 'hidden' },
        { height: `${card.offsetHeight}px`, overflow: 'hidden' },
      ],
      { duration: 280, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    );
  }, [registerMode]);

  async function signInWithGoogle() {
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          provider: 'google',
          disableRedirect: true,
          callbackURL: `${window.location.origin}${nextPath}`,
        }),
      });
      const result = (await response.json().catch(() => null)) as { url?: string } | null;
      const destination = result?.url ? new URL(result.url) : null;
      if (!response.ok || destination?.origin !== 'https://accounts.google.com') {
        throw new Error('ไม่สามารถเปิด Google Login ได้ในขณะนี้ กรุณาใช้อีเมลและรหัสผ่าน');
      }
      window.location.assign(destination.href);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'ไม่สามารถเข้าสู่ระบบด้วย Google ได้');
      setPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      activation &&
      (!displayName.trim() || !firstName.trim() || !lastName.trim() || profileUnavailable)
    ) {
      setError('กรุณากรอกชื่อโปรไฟล์ ชื่อ และนามสกุลให้ครบก่อนเริ่มเรียน');
      return;
    }
    setPending(true);
    setError('');
    try {
      const response = await fetch(
        activation ? '/api/auth/shop/activate' : '/api/auth/sign-in/email',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(
            activation
              ? {
                  token,
                  password,
                  profile: {
                    displayName: displayName.trim(),
                    firstName: firstName.trim(),
                    lastName: lastName.trim(),
                    bio: bio.trim(),
                    avatar,
                  },
                }
              : { email, password },
          ),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        twoFactorRedirect?: boolean;
      } | null;
      if (!response.ok) {
        setError(
          activation
            ? 'เปิดใช้งานไม่ได้ ลิงก์อาจหมดอายุหรือถูกใช้แล้ว กด “ลิงก์นี้ใช้ไม่ได้? ขอทางเข้าใหม่” ด้านบน'
            : 'เข้าสู่ระบบไม่ได้ โปรดตรวจอีเมลและรหัสผ่าน หากต้องยืนยันความปลอดภัยเพิ่มเติมให้ติดต่อผู้ดูแล',
        );
        return;
      }
      if (body?.twoFactorRedirect) {
        setPassword('');
        setSecondFactor(true);
        return;
      }
      setPassword('');
      window.location.replace(invitation ? `/i#i=${invitation}` : nextPath);
    } catch {
      setError('เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่ ไม่มีการเปลี่ยนสิทธิ์เรียนจากหน้านี้');
    } finally {
      setPending(false);
    }
  }

  async function submitFreeRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!registrationChallenge || pending) return;
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/shop/free-register', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: displayName.trim(),
          email: email.trim(),
          turnstileToken: registrationChallenge,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 409) {
        const conflict = (await response.json().catch(() => null)) as { code?: unknown } | null;
        setExistingRegistration(
          conflict?.code === 'EMAIL_PENDING_ACTIVATION' ? 'pending' : 'active',
        );
        return;
      }
      if (!response.ok) throw new Error(`REGISTRATION_${response.status}`);
      setRegistrationDone(true);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message === 'REGISTRATION_429'
          ? 'ส่งคำขอมากเกินไป กรุณารอสักครู่แล้วลองใหม่'
          : 'ยังส่งคำขอสมัครไม่ได้ กรุณาลองใหม่อีกครั้ง',
      );
    } finally {
      setPending(false);
      setRegistrationChallenge('');
      setRegistrationAttempt((value) => value + 1);
    }
  }

  if (activation && token && !activationStarted) {
    return (
      <main className="account-entry enrollment-page account-secondary-page">
        <section
          className="account-card enrollment-card activation-card activation-welcome"
          aria-labelledby="activation-welcome-title"
          aria-busy={profileLoading}
        >
          <AccountPageBrand />
          {profileLoading ? (
            <h1 id="activation-welcome-title" role="status">
              กำลังเตรียมบัญชีของคุณ…
            </h1>
          ) : (
            <>
              <h1 id="activation-welcome-title">
                {freeRegistration ? `ยินดีต้อนรับสู่ ${shop.shopName}` : 'ยินดีต้อนรับสู่คลาสเรียน'}
              </h1>
              <p className="enrollment-intro">
                {freeRegistration
                  ? 'ยืนยันบัญชีเพื่อสำรวจคอร์สและเนื้อหา คอร์สที่ต้องชำระเงินจะยังล็อกอยู่'
                  : shop.tagline}
              </p>
              <button
                className="primary-button enrollment-wide-action"
                type="button"
                onClick={() => setActivationStarted(true)}
              >
                {freeRegistration ? 'ตั้งค่าโปรไฟล์' : 'เข้าสู่คลาสเรียน'}
              </button>
            </>
          )}
        </section>
      </main>
    );
  }

  const googleButton = (
    <button
      type="button"
      className="next-google-button"
      onClick={() => void signInWithGoogle()}
      disabled={pending}
      aria-busy={pending}
    >
      <GoogleIcon />
      <span>{registerMode ? 'สมัครด้วย Google' : 'ดำเนินการต่อด้วย Google'}</span>
    </button>
  );

  return (
    <main
      className={`account-entry ${activation ? 'enrollment-page account-secondary-page' : 'login-page'}${!activation ? ' next-auth-page' : ''}`}
    >
      <section
        ref={cardRef}
        className={`account-card${activation ? ' enrollment-card activation-card' : ' login-card'}${!activation ? ' next-auth-card' : ''}`}
        aria-labelledby="account-title"
      >
        {activation && <AccountPageBrand />}
        {!activation && <ThemeToggle />}
        {activation && <EnrollmentSteps current={2} />}
        {!activation && <ShopBrand className="login-brand-lockup" />}
        <p className="eyebrow">{shop.shopName}</p>
        <h1 id="account-title">
          {activation
            ? 'ตั้งค่าโปรไฟล์และรหัสผ่าน'
            : registerMode
              ? 'สมัครสมาชิกฟรี'
              : 'เข้าสู่ระบบเรียน'}
        </h1>
        {!activation && registrationAvailable && (
          <div className="next-auth-switch" role="group" aria-label="เลือกวิธีเข้าใช้งาน">
            <button type="button" aria-pressed={!registerMode} onClick={() => switchMode(false)}>
              เข้าสู่ระบบ
            </button>
            <button type="button" aria-pressed={registerMode} onClick={() => switchMode(true)}>
              สมัครฟรี
            </button>
          </div>
        )}
        {!activation && invitation && (
          <p className="account-continuation-note">
            เข้าสู่ระบบแล้ว เราจะพาคุณกลับไปรับคอร์สนี้ต่อโดยอัตโนมัติ
          </p>
        )}
        {activation && (
          <a className="security-back" href="/activation/request">
            ลิงก์นี้ใช้ไม่ได้? ขอทางเข้าใหม่
          </a>
        )}
        {!activation && registerMode ? (
          registrationDone ? (
            <div className="next-auth-confirmation" role="status">
              <strong>สมัครบัญชีแล้ว กดยืนยันและตั้งรหัสผ่าน</strong>
              <p>
                ลิงก์ยืนยันตัวตนได้ส่งไปที่อีเมลแล้ว กดที่ลิงก์ยืนยันในอีเมลได้เลยครับ
                (หากอีเมลไม่ขึ้น ตรวจที่ Inbox และ Spam ด้วยนะครับ)
              </p>
              <button type="button" className="secondary-button" onClick={() => switchMode(false)}>
                มีบัญชีแล้ว? เข้าสู่ระบบ
              </button>
            </div>
          ) : existingRegistration !== 'none' ? (
            <div className="next-auth-confirmation" role="alert">
              <strong>อีเมลนี้เคยถูกใช้ในระบบแล้ว</strong>
              {existingRegistration === 'pending' ? (
                <>
                  <p>บัญชีนี้ยังไม่ได้ยืนยัน ขอลิงก์ยืนยันใหม่เพื่อตั้งรหัสผ่านได้เลยครับ</p>
                  <a className="primary-button" href="/activation/request">
                    ขอลิงก์ยืนยันใหม่
                  </a>
                </>
              ) : (
                <>
                  <p>
                    เข้าสู่ระบบด้วยอีเมลนี้ได้เลยครับ หากจำรหัสผ่านไม่ได้
                    กดลืมรหัสผ่านเพื่อรีเซ็ตทางอีเมล
                  </p>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => switchMode(false)}
                  >
                    เข้าสู่ระบบ
                  </button>
                  <a className="secondary-button" href="/forgot-password">
                    ลืมรหัสผ่าน
                  </a>
                </>
              )}
            </div>
          ) : (
            <div className="next-auth-mode" key="register">
              {googleSignInAvailable && (
                <div className="next-google-sign-in is-first">
                  {googleButton}
                  <span className="next-auth-divider">หรือสมัครด้วยอีเมล</span>
                </div>
              )}
              <form onSubmit={(event) => void submitFreeRegistration(event)} aria-busy={pending}>
                <label htmlFor="free-display-name">
                  ชื่อที่แสดง
                  <input
                    id="free-display-name"
                    autoComplete="nickname"
                    maxLength={120}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    disabled={pending}
                    required
                  />
                </label>
                <label htmlFor="free-email">
                  อีเมล
                  <input
                    id="free-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={pending}
                    required
                  />
                </label>
                <RecoveryChallenge
                  onToken={setRegistrationChallenge}
                  attempt={registrationAttempt}
                />
                {error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
                <button
                  className="primary-button enrollment-wide-action"
                  type="submit"
                  disabled={pending || !registrationChallenge}
                >
                  {pending ? 'กำลังส่งคำขอ…' : 'สมัครสมาชิกฟรี'}
                </button>
                <p className="next-auth-terms">การสมัครฟรีไม่ได้เปิดสิทธิ์คอร์สที่มีค่าใช้จ่าย</p>
              </form>
            </div>
          )
        ) : activation && !token ? (
          <>
            <p>ทางเข้านี้ไม่สมบูรณ์ กรุณาขอทางเข้าใหม่หรือติดต่อผู้ดูแล</p>
            <a className="primary-button" href="/login">
              มีบัญชีอยู่แล้ว? เข้าสู่ระบบ
            </a>
          </>
        ) : secondFactor ? (
          <>
            <p>ยืนยันด้วยรหัสจากแอป Authenticator เพื่อเข้าสู่ระบบให้ครบขั้นตอน</p>
            <SecondFactorForm
              onVerified={async () => {
                await loadSelfAccount();
                window.location.replace(nextPath);
              }}
            />
            <a className="security-back" href="/login">
              เริ่มเข้าสู่ระบบใหม่
            </a>
          </>
        ) : (
          <form
            className={activation ? undefined : 'next-auth-mode'}
            key="login"
            onSubmit={(event) => void submit(event)}
            aria-busy={pending || profileLoading}
          >
            {!activation && (
              <label htmlFor="account-email">
                อีเมล
                <input
                  id="account-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  disabled={pending}
                />
              </label>
            )}
            {activation && (
              <>
                <div className="activation-profile-editor">
                  <div className="activation-profile-photo">
                    <span className="activation-avatar" aria-hidden="true">
                      {avatar ? (
                        <img src={avatar} alt="" />
                      ) : (
                        (displayName || firstName || 'PP').slice(0, 2).toUpperCase()
                      )}
                    </span>
                    <div>
                      {profileUnavailable ? (
                        <a className="activation-photo-action" href="/activation/request">
                          ขอลิงก์ใหม่เพื่อเพิ่มรูป
                        </a>
                      ) : (
                        <label
                          className={`activation-photo-action${profileLoading || imagePending ? ' is-disabled' : ''}`}
                          htmlFor={avatarInputId}
                          aria-busy={imagePending}
                        >
                          <span>
                            {imagePending
                              ? 'กำลังเตรียมรูป…'
                              : avatar
                                ? 'Change profile photo'
                                : 'Add your profile picture'}
                          </span>
                          <input
                            id={avatarInputId}
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            disabled={pending || imagePending || profileLoading}
                            onChange={(event) => {
                              const input = event.currentTarget;
                              const file = input.files?.[0];
                              if (!file) return;
                              setImagePending(true);
                              setError('');
                              void prepareAvatar(file)
                                .then(setAvatar)
                                .catch((cause: unknown) =>
                                  setError(
                                    cause instanceof Error ? cause.message : 'เตรียมรูปไม่ได้',
                                  ),
                                )
                                .finally(() => {
                                  input.value = '';
                                  setImagePending(false);
                                });
                            }}
                          />
                        </label>
                      )}
                      <p>รูปจะถูกครอปเป็นวงกลม · JPEG, PNG หรือ WebP ไม่เกิน 4 MB</p>
                    </div>
                  </div>
                  <div className="activation-profile-copy">
                    <strong>
                      {profileLoading ? 'กำลังโหลดข้อมูลเดิม…' : 'ข้อมูลโปรไฟล์ของคุณ'}
                    </strong>
                    <p>
                      {recovered
                        ? 'เราเติมข้อมูลเดิมให้แล้ว คุณแก้ไขได้ก่อนเริ่มเรียน'
                        : 'กรอกข้อมูลที่ต้องการใช้ภายใน Classroom'}
                    </p>
                  </div>
                </div>
                {profileUnavailable && (
                  <>
                    <p className="form-error" role="alert">
                      ลิงก์นี้หมดอายุหรือใช้แล้ว ขอลิงก์ใหม่ได้เลย อีเมลจะไปถึงใน 1–2 นาที
                    </p>
                    <a className="primary-button" href="/activation/request">
                      ขอลิงก์ใหม่
                    </a>
                  </>
                )}
                <label htmlFor="profile-display-name">
                  ชื่อที่แสดงในคลาส
                  <input
                    id="profile-display-name"
                    autoComplete="nickname"
                    maxLength={120}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    required
                    disabled={pending || profileLoading || profileUnavailable}
                  />
                </label>
                <div className="activation-name-grid">
                  <label htmlFor="profile-first-name">
                    ชื่อ
                    <input
                      id="profile-first-name"
                      autoComplete="given-name"
                      maxLength={60}
                      value={firstName}
                      onChange={(event) => setFirstName(event.target.value)}
                      required
                      disabled={pending || profileLoading || profileUnavailable}
                    />
                  </label>
                  <label htmlFor="profile-last-name">
                    นามสกุล
                    <input
                      id="profile-last-name"
                      autoComplete="family-name"
                      maxLength={60}
                      value={lastName}
                      onChange={(event) => setLastName(event.target.value)}
                      required
                      disabled={pending || profileLoading || profileUnavailable}
                    />
                  </label>
                </div>
                <label htmlFor="profile-bio">
                  แนะนำตัวสั้น ๆ <span className="optional-label">ไม่บังคับ</span>
                  <textarea
                    id="profile-bio"
                    maxLength={500}
                    rows={3}
                    value={bio}
                    onChange={(event) => setBio(event.target.value)}
                    disabled={pending || profileLoading || profileUnavailable}
                  />
                </label>
              </>
            )}
            <label htmlFor="account-password">
              {activation ? `ตั้งรหัสผ่าน (อย่างน้อย ${PASSWORD_MIN_LENGTH} ตัวอักษร)` : 'รหัสผ่าน'}
              <span className="password-field">
                <input
                  id="account-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={activation ? 'new-password' : 'current-password'}
                  minLength={activation ? PASSWORD_MIN_LENGTH : 1}
                  maxLength={PASSWORD_MAX_LENGTH}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-describedby={error ? 'account-error' : undefined}
                  required
                  disabled={pending || (activation && (profileLoading || profileUnavailable))}
                />
                <button
                  type="button"
                  className="password-visibility"
                  aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((value) => !value)}
                  disabled={pending}
                >
                  <EyeIcon hidden={showPassword} />
                </button>
              </span>
            </label>
            {error && (
              <p id="account-error" className="form-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="primary-button enrollment-wide-action"
              type="submit"
              disabled={
                pending || (activation && (profileLoading || profileUnavailable || imagePending))
              }
            >
              {pending
                ? 'กำลังตรวจสอบ…'
                : imagePending
                  ? 'กำลังเตรียมรูป…'
                  : activation
                    ? 'ตั้งรหัสผ่านและเริ่มเรียน'
                    : 'เข้าสู่ระบบ'}
            </button>
          </form>
        )}
        {!activation && googleSignInAvailable && !registerMode && (
          <div className="next-google-sign-in">
            <span className="next-auth-divider">หรือ</span>
            {googleButton}
          </div>
        )}
        {!activation && !registerMode && (
          <div className="login-support">
            <a className="security-back" href="/forgot-password">
              ลืมรหัสผ่าน?
            </a>
            <p>
              <strong>เข้าเรียนครั้งแรก?</strong>
              <span>เปิดใช้งานบัญชีผ่านลิงก์ที่ส่งไปทางอีเมลก่อนเข้าสู่ระบบ</span>
            </p>
          </div>
        )}
        {!activation && (
          <nav className="next-auth-legal" aria-label="ข้อมูลบริการ">
            <a href="/privacy">นโยบายความเป็นส่วนตัว</a>
            <a href="/terms">ข้อกำหนดการใช้บริการ</a>
          </nav>
        )}
      </section>
    </main>
  );
}

import { shop } from '@lms/shop';
import { ShopBrand } from './ShopBrand';
import { PrimaryNavigation } from './PrimaryNavigation';
import { ThemeToggle } from './Theme';

/**
 * Signed-out header with the same look as the learner header (Design.md icons and tabs).
 * Only the account corner differs: sign-in instead of notifications and the account menu.
 */
export function PublicSiteHeader({
  active,
  loginHref,
  canRegister = false,
}: {
  active: 'courses' | null;
  loginHref: string;
  canRegister?: boolean;
}) {
  const tab = active === 'courses' ? 'classroom' : active;
  return (
    <>
      <header className="learner-header">
        <div className="learner-header-inner">
          <ShopBrand className="course-brand" href="/courses" label={`${shop.shopName} หน้าแรก`} />
          <PrimaryNavigation active={tab} nativeLinks />
          <nav aria-label="บัญชีและการจัดการ">
            {canRegister && (
              <a className="account-link" href={`${loginHref}&mode=register`}>
                สมัครสมาชิกฟรี
              </a>
            )}
            <a className="account-link next-sign-in-link" href={loginHref}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="8" r="3.25" />
                <path d="M5.25 19.25c.55-3.2 3.1-5.25 6.75-5.25s6.2 2.05 6.75 5.25" />
              </svg>
              เข้าสู่ระบบ
            </a>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <PrimaryNavigation active={tab} nativeLinks />
    </>
  );
}

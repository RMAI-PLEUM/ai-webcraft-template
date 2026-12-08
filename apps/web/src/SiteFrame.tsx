import { shop, type ThemeStructure } from '@lms/shop';
import { useEffect, useId, useState, type ReactNode } from 'react';

import { AccountMenu } from './AccountMenu';
import { communityEnabled, themeStructure } from './shop-layout';
import { ShopBrand } from './ShopBrand';
import { ThemeToggle } from './Theme';
import { useWorkspaceAccess } from './workspace-access';

export type SiteIconName =
  | 'home'
  | 'grid'
  | 'book'
  | 'chat'
  | 'bookmark'
  | 'search'
  | 'bell'
  | 'menu'
  | 'close'
  | 'back'
  | 'studio';

const ICONS: Record<SiteIconName, string> = {
  home: 'M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1v-8.5Z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  book: 'M12 6c-2.1-1.1-4.3-1.5-7.3-1.5a1 1 0 0 0-1 1v11.8a1 1 0 0 0 1 1c3 0 5.2.4 7.3 1.5 2.1-1.1 4.3-1.5 7.3-1.5a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1c-3 0-5.2.4-7.3 1.5Zm0 0v13.8',
  chat: 'M4 5.5h16v10H9l-5 4v-14Z',
  bookmark: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1Z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 4 4',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Zm4 4a2 2 0 0 0 4 0',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'm6 6 12 12M18 6 6 18',
  back: 'm12 5-7 7 7 7M5 12h14',
  studio: 'M3.5 3.5h7v7h-7zM13.5 3.5h7v7h-7zM3.5 13.5h7v7h-7zM13.5 13.5h7v7h-7z',
};

export function SiteIcon({ name, size = 20 }: { name: SiteIconName; size?: number }) {
  return (
    <svg
      className="site-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

export interface SiteLink {
  href: string;
  label: string;
  icon: SiteIconName;
}

/** Main destinations shown in every template's navigation. */
export function siteLinks(community = communityEnabled()): SiteLink[] {
  return [
    { href: '/', label: 'หน้าแรก', icon: 'home' },
    { href: '/courses', label: 'คอร์สทั้งหมด', icon: 'grid' },
    { href: '/my-courses', label: 'คอร์สของฉัน', icon: 'book' },
    ...(community ? [{ href: '/community', label: 'ชุมชน', icon: 'chat' } as SiteLink] : []),
    { href: '/saved', label: 'บันทึกไว้', icon: 'bookmark' },
  ];
}

/** Secondary pages every template links to from the footer and mobile menu. */
export const FOOTER_LINKS: Array<{ href: string; label: string }> = [
  { href: '/courses', label: 'คอร์สทั้งหมด' },
  { href: '/help', label: 'ช่วยเหลือ / คำถามที่พบบ่อย' },
  { href: '/contact', label: 'ติดต่อเรา' },
  { href: '/terms', label: 'ข้อกำหนดการใช้บริการ' },
  { href: '/privacy', label: 'นโยบายความเป็นส่วนตัว' },
];

/** Sample notification count shown on the bell (the list itself is sample data). */
export const SAMPLE_UNREAD_NOTIFICATIONS = 2;

export function currentPath(): string {
  return typeof window === 'undefined' ? '/' : (window.location?.pathname ?? '/');
}

export function isActiveLink(href: string, path: string): boolean {
  if (href === '/') return path === '/';
  return path === href || path.startsWith(`${href}/`);
}

function useRevealOnScroll(enabled: boolean) {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setRevealed(window.scrollY > 120);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, [enabled]);
  return revealed;
}

export interface SiteHeaderProps {
  onBack?: (() => void) | undefined;
  backLabel?: string;
  inert?: boolean;
  /** Teachers' studio shortcut; hidden in previews. */
  suppressDashboard?: boolean;
  onOpenDashboard?: (() => void) | undefined;
  dashboardActive?: boolean;
  /** Overrides the variant's navigation form (tests). */
  nav?: ThemeStructure['nav'];
}

export function SiteHeader({
  onBack,
  backLabel = 'ย้อนกลับ',
  inert = false,
  suppressDashboard = false,
  onOpenDashboard,
  dashboardActive = false,
  nav = themeStructure().nav,
}: SiteHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const path = currentPath();
  const links = siteLinks();
  const revealed = useRevealOnScroll(nav === 'hidden');
  const workspaceAllowed = useWorkspaceAccess();
  const openDashboard =
    onOpenDashboard ??
    (workspaceAllowed && !suppressDashboard
      ? () => window.location.assign('/admin/next?view=dashboard')
      : undefined);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [menuOpen]);

  const mainLinks = (
    <nav className="site-links" aria-label="เมนูหลัก">
      {links.map((link) => (
        <a
          key={link.href}
          href={link.href}
          aria-current={isActiveLink(link.href, path) ? 'page' : undefined}
        >
          <SiteIcon name={link.icon} />
          <span>{link.label}</span>
        </a>
      ))}
    </nav>
  );

  const tools = (
    <div className="site-tools">
      {openDashboard && (
        <button
          className="site-tool"
          type="button"
          aria-label="จัดการร้าน"
          aria-current={dashboardActive ? 'page' : undefined}
          onClick={openDashboard}
        >
          <SiteIcon name="studio" />
        </button>
      )}
      <a
        className="site-tool"
        href="/search"
        aria-label="ค้นหา"
        aria-current={path === '/search' ? 'page' : undefined}
      >
        <SiteIcon name="search" />
      </a>
      <a
        className="site-tool"
        href="/notifications"
        aria-label={`การแจ้งเตือน ${SAMPLE_UNREAD_NOTIFICATIONS} รายการใหม่`}
        aria-current={path === '/notifications' ? 'page' : undefined}
      >
        <SiteIcon name="bell" />
        <span className="site-badge" aria-hidden="true">
          {SAMPLE_UNREAD_NOTIFICATIONS}
        </span>
      </a>
      <AccountMenu />
      <ThemeToggle />
      <button
        className="site-tool site-menu-button"
        type="button"
        aria-label="เปิดเมนู"
        aria-expanded={menuOpen}
        aria-controls={menuId}
        onClick={() => setMenuOpen(true)}
      >
        <SiteIcon name="menu" />
      </button>
    </div>
  );

  return (
    <>
      <header
        className={`site-header learner-header site-nav-${nav}${revealed ? ' is-revealed' : ''}`}
        data-nav={nav}
        inert={inert}
      >
        <div className="site-header-inner">
          {onBack && (
            <button
              className="site-tool site-back learner-back-button"
              type="button"
              aria-label={backLabel}
              onClick={onBack}
            >
              <SiteIcon name="back" />
            </button>
          )}
          <ShopBrand
            className="site-brand course-brand"
            href="/"
            label={`${shop.shopName} หน้าแรก`}
          />
          {mainLinks}
          {tools}
        </div>
      </header>
      {nav === 'rail' && (
        <nav className="site-tabbar" aria-label="เมนูด่วน" inert={inert}>
          {links.slice(0, 4).map((link) => (
            <a
              key={link.href}
              href={link.href}
              aria-current={isActiveLink(link.href, path) ? 'page' : undefined}
            >
              <SiteIcon name={link.icon} />
              <span>{link.label}</span>
            </a>
          ))}
        </nav>
      )}
      {menuOpen && (
        <div
          className="site-drawer-backdrop"
          role="presentation"
          onClick={() => setMenuOpen(false)}
        >
          <nav
            id={menuId}
            className="site-drawer"
            aria-label="เมนูทั้งหมด"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="site-drawer-head">
              <strong>{shop.shopName}</strong>
              <button
                className="site-tool"
                type="button"
                aria-label="ปิดเมนู"
                onClick={() => setMenuOpen(false)}
              >
                <SiteIcon name="close" />
              </button>
            </div>
            {[
              ...links,
              { href: '/search', label: 'ค้นหา', icon: 'search' as const },
              { href: '/notifications', label: 'การแจ้งเตือน', icon: 'bell' as const },
            ].map((link) => (
              <a
                key={link.href}
                href={link.href}
                aria-current={isActiveLink(link.href, path) ? 'page' : undefined}
              >
                <SiteIcon name={link.icon} />
                {link.label}
              </a>
            ))}
            <hr />
            {[
              { href: '/account/profile', label: 'โปรไฟล์ของฉัน' },
              { href: '/account/settings', label: 'ตั้งค่าบัญชี' },
              { href: '/certificates', label: 'ใบประกาศนียบัตร' },
              ...FOOTER_LINKS.slice(1, 3),
            ].map((link) => (
              <a key={link.href} href={link.href}>
                {link.label}
              </a>
            ))}
          </nav>
        </div>
      )}
    </>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div>
          <strong>{shop.shopName}</strong>
          <p>{shop.tagline}</p>
        </div>
        <nav aria-label="ลิงก์ท้ายหน้า">
          {FOOTER_LINKS.map((link) => (
            <a key={link.href} href={link.href}>
              {link.label}
            </a>
          ))}
        </nav>
        <small>
          © {new Date().getFullYear()} {shop.legal.businessName}
        </small>
      </div>
    </footer>
  );
}

/** Header, page body and footer for every learner page in every template. */
export function SiteFrame({
  children,
  className = '',
  footer = true,
  header,
}: {
  children: ReactNode;
  className?: string;
  footer?: boolean;
  header?: SiteHeaderProps;
}) {
  return (
    <div className={`site-frame ${className}`.trim()}>
      <a className="skip-link" href="#main-content">
        ข้ามไปที่เนื้อหา
      </a>
      <SiteHeader {...header} />
      <main className="site-main dashboard-shell" id="main-content">
        {children}
      </main>
      {footer && <SiteFooter />}
    </div>
  );
}

/** Small tag on pages whose content is simulated sample data. */
export function SampleLabel({ children = 'ข้อมูลตัวอย่าง' }: { children?: ReactNode }) {
  return <span className="sample-label">{children}</span>;
}

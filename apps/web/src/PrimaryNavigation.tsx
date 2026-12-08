import { nextCatalogLocation } from './lms-next';
import { followTabLink } from './client-navigation';

export function PrimaryNavigation({
  active,
  inert = false,
  nativeLinks = false,
}: {
  active: 'classroom' | null;
  inert?: boolean;
  /** Signed-out pages are not inside the learner app router, so links load normally. */
  nativeLinks?: boolean;
}) {
  const follow = nativeLinks ? undefined : followTabLink;
  return (
    <nav className="classroom-tabs" aria-label="เมนูหลัก" inert={inert}>
      <a
        href={nextCatalogLocation}
        onClick={follow}
        aria-current={active === 'classroom' ? 'page' : undefined}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
          <path d="M12 6c-2.1-1.1-4.3-1.5-7.3-1.5a1 1 0 0 0-1 1v11.8a1 1 0 0 0 1 1c3 0 5.2.4 7.3 1.5 2.1-1.1 4.3-1.5 7.3-1.5a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1c-3 0-5.2.4-7.3 1.5Zm0 0v13.8" />
        </svg>
        คอร์สเรียน
      </a>
    </nav>
  );
}

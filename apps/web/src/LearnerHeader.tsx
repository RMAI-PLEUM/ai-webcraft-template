import { SiteHeader } from './SiteFrame';

/**
 * Header for learner pages that build their own page body (profile, settings, account).
 * It is the template's site header, so every page shares the same navigation.
 */
export function LearnerHeader({
  onBack,
  onOpenDashboard,
  dashboardActive = false,
  suppressDashboard = false,
  inert = false,
  backLabel = 'ย้อนกลับ',
}: {
  onBack?: () => void;
  onOpenDashboard?: () => void;
  dashboardActive?: boolean;
  suppressDashboard?: boolean;
  /** Kept for older callers; the site navigation is always shown now. */
  showClassroomTabs?: boolean;
  inert?: boolean;
  backLabel?: string;
  activeTab?: 'classroom';
}) {
  return (
    <SiteHeader
      onBack={onBack}
      onOpenDashboard={onOpenDashboard}
      dashboardActive={dashboardActive}
      suppressDashboard={suppressDashboard}
      inert={inert}
      backLabel={backLabel}
    />
  );
}

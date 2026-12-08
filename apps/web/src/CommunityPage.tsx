import { CommunityHome, communityTabOf } from './CommunityHome';
import { SiteFrame } from './SiteFrame';

/**
 * `/community`, `/community/members` and `/community/calendar`. The feed API decides who may
 * read and post (students with an active course, and teachers); others see a gate message.
 */
export function CommunityPage({ pathname = window.location.pathname }: { pathname?: string }) {
  return (
    <SiteFrame className="kit-site-page">
      <CommunityHome tab={communityTabOf(pathname)} />
    </SiteFrame>
  );
}

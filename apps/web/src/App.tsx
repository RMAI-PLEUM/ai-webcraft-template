import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { CourseProgressSummary, CourseTree } from '@lms/contracts';
import { useClientNavigation } from './client-navigation';
import { MediaProtection } from './MediaProtection';

import { StudentDashboard } from './StudentDashboard';
import { AccountEntry } from './AccountEntry';
import { AccountSecurity } from './AccountSecurity';
import { PasswordRecovery } from './PasswordRecovery';
import { CourseOpeningError, loadLearningCourse, type CourseOpeningState } from './course-opening';
import { createCourseNavigationRequest } from './course-navigation-request';
import { useWorkspaceAccess } from './workspace-access';
import { learningLocation, readLearningLocation } from './learning-location';
import { MemberProfile, PublicMemberProfilePage } from './MemberProfile';
import { MembersStudio } from './MembersStudio';
import { MemberJoin } from './MemberJoin';
import { LearnerEntryGate } from './LearnerEntryGate';
import { CommunityPage } from './CommunityPage';
import { shop } from '@lms/shop';
import { communityEnabled, currentTheme, familyOf, themePreviewActive } from './shop-layout';
import { familyKit } from './families';
import {
  AllCoursesPage,
  CertificatesPage,
  ContactPage,
  HelpPage,
  MyCoursesPage,
  SavedPage,
  SearchPage,
} from './site-pages';
import { LmsNextAdmin } from './LmsNextAdmin';
import { AccountOverview } from './AccountOverview';
import { PublicCourseDetail } from './PublicCourseDetail';
import { LegalPage } from './LegalPage';
import { legalPublicKind } from './legal';
import { nextCatalogLocation, nextOverviewLocation, readNextOverviewLocation } from './lms-next';

/** A signed-in learner without access to a course sees its public sales page instead. */
export function lockedPublicCourseFallback(cause: unknown, slug: string): string | null {
  return cause instanceof CourseOpeningError && cause.status === 403 ? slug : null;
}

// Local template previews and the public demo build only. Production builds replace
// import.meta.env.DEV and __LMS_DEMO__ with false, so these branches and their modules are
// dropped from the bundle (checked after every build).
const DemoSessionGate =
  import.meta.env.DEV || __LMS_DEMO__
    ? lazy(() => import('./demo-preview').then((module) => ({ default: module.DemoSessionGate })))
    : null;
const DemoCheckoutPage =
  import.meta.env.DEV || __LMS_DEMO__
    ? lazy(() =>
        import('./DemoCheckout').then((module) => ({
          default: ({ pathname }: { pathname: string }) => {
            const slug = module.demoCheckoutSlug(pathname);
            return slug ? <module.DemoCheckout slug={slug} /> : null;
          },
        })),
      )
    : null;

export function App() {
  const { route, epoch } = useClientNavigation();
  const page = (
    <MediaProtection key={`${route.split('?')[0]}:${epoch}`}>
      <AppRoute />
    </MediaProtection>
  );
  // The demo signs every visitor in as the sample student; locally only a `?theme=` preview.
  if (DemoSessionGate && (__LMS_DEMO__ || themePreviewActive()))
    return (
      <Suspense fallback={null}>
        <DemoSessionGate>{page}</DemoSessionGate>
      </Suspense>
    );
  return page;
}

function AppRoute() {
  const pathname = window.location.pathname;
  if (DemoCheckoutPage && pathname.startsWith('/demo-checkout/'))
    return (
      <Suspense fallback={null}>
        <DemoCheckoutPage pathname={pathname} />
      </Suspense>
    );
  const legalKind = legalPublicKind(pathname);
  if (legalKind) return <LegalPage kind={legalKind} />;
  if (pathname === '/admin/next') return <LmsNextAdmin />;
  if (pathname === '/account') return <AccountOverview />;
  if (pathname === '/activate') return <AccountEntry mode="activate" />;
  if (pathname === '/login') return <AccountEntry mode="login" />;
  if (pathname === '/forgot-password') return <PasswordRecovery mode="request" />;
  if (pathname === '/reset-password') return <PasswordRecovery mode="reset" />;
  if (pathname === '/activation/request') return <PasswordRecovery mode="activation" />;
  if (pathname === '/account/security') return <AccountSecurity />;
  if (pathname === '/account/profile') return <MemberProfile />;
  if (pathname === '/account/settings') return <MemberProfile settings />;
  if (pathname.startsWith('/members/')) {
    const userId = pathname.slice('/members/'.length).trim();
    if (userId && !userId.includes('/')) return <PublicMemberProfilePage userId={userId} />;
  }
  if (pathname === '/admin/members') return <MembersStudio />;
  if (['/i', '/join'].includes(pathname)) return <MemberJoin />;
  // The community module; its API decides who may read and post (teachers included).
  if (communityEnabled() && (pathname === '/community' || pathname.startsWith('/community/')))
    return <CommunityPage pathname={pathname} />;
  if (pathname === '/help') return <HelpPage />;
  if (pathname === '/contact') return <ContactPage />;
  const learnerPage = learnerSitePage(pathname);
  return (
    <LearnerEntryGate pathname={pathname}>
      {learnerPage ?? <LearningApplication />}
    </LearnerEntryGate>
  );
}

/** Signed-in learner pages that are not part of the course/classroom flow. */
export function learnerSitePage(pathname: string, config: Pick<typeof shop, 'features'> = shop) {
  if (pathname === '/my-courses') return <MyCoursesPage />;
  if (pathname === '/search') return <SearchPage />;
  if (pathname === '/saved') return <SavedPage />;
  // Certificates carry no learner name yet: the page exists only when the shop turns it on.
  if (config.features.certificates !== true) return null;
  if (pathname === '/certificates') return <CertificatesPage />;
  const certificate = /^\/certificates\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/?$/.exec(pathname);
  if (certificate) return <CertificatesPage slug={certificate[1]!} />;
  return null;
}

export function LearningApplication() {
  const [view, setView] = useState<'dashboard' | 'learn' | 'overview' | 'public-detail'>(
    'dashboard',
  );
  const [course, setCourse] = useState<CourseTree | null>(null);
  const [initialLessonId, setInitialLessonId] = useState<string | null>(null);
  const [overviewProgress, setOverviewProgress] = useState<CourseProgressSummary | null>(null);
  const [publicDetailSlug, setPublicDetailSlug] = useState<string | null>(null);
  const [courseOpening, setCourseOpening] = useState<CourseOpeningState | null>(null);
  const openingRequest = useRef(createCourseNavigationRequest());
  const workspaceAllowed = useWorkspaceAccess();
  const openStudio = useCallback(() => window.location.assign('/admin/next'), []);

  const openCourse = useCallback(
    async (slug: string, lessonId?: string | null, pushLocation = true) => {
      const request = openingRequest.current.begin();
      if (!request) return;
      setCourseOpening({ slug, loading: true });
      try {
        const nextCourse = (await loadLearningCourse(slug)).course;
        if (!request.isCurrent()) return;
        setCourse(nextCourse);
        setInitialLessonId(lessonId ?? null);
        setCourseOpening(null);
        setView('learn');
        if (pushLocation) window.history.pushState(null, '', learningLocation(slug, lessonId));
      } catch (cause) {
        if (!request.isCurrent()) return;
        setCourseOpening({
          slug,
          loading: false,
          error: cause instanceof CourseOpeningError ? cause : new CourseOpeningError('response'),
        });
      } finally {
        request.finish();
      }
    },
    [],
  );
  const openOverview = useCallback(async (slug: string, pushLocation = true) => {
    const request = openingRequest.current.begin();
    if (!request) return;
    setCourseOpening({ slug, loading: true });
    try {
      const result = await loadLearningCourse(slug);
      if (!request.isCurrent()) return;
      setCourse(result.course);
      setOverviewProgress(result.progress);
      setCourseOpening(null);
      setView('overview');
      if (pushLocation) window.history.pushState(null, '', nextOverviewLocation(slug));
    } catch (cause) {
      if (!request.isCurrent()) return;
      const lockedSlug = lockedPublicCourseFallback(cause, slug);
      if (lockedSlug) {
        setPublicDetailSlug(lockedSlug);
        setCourseOpening(null);
        setView('public-detail');
        if (pushLocation) window.history.pushState(null, '', nextOverviewLocation(slug));
        return;
      }
      setCourseOpening({
        slug,
        loading: false,
        error: cause instanceof CourseOpeningError ? cause : new CourseOpeningError('response'),
      });
      setView('dashboard');
    } finally {
      request.finish();
    }
  }, []);
  useEffect(() => {
    const restore = () => {
      openingRequest.current.invalidate();
      setCourseOpening(null);
      const location = readLearningLocation(new URL(window.location.href));
      if (location) void openCourse(location.slug, location.lessonId, false);
      else {
        const overviewSlug = readNextOverviewLocation(new URL(window.location.href));
        if (overviewSlug) void openOverview(overviewSlug, false);
        else setView('dashboard');
      }
    };
    restore();
    window.addEventListener('popstate', restore);
    const requests = openingRequest.current;
    return () => {
      requests.invalidate();
      window.removeEventListener('popstate', restore);
    };
  }, [openCourse, openOverview]);

  const theme = currentTheme();
  const kit = familyKit(familyOf(theme));
  const backToHome = () => {
    openingRequest.current.invalidate();
    setCourseOpening(null);
    window.history.pushState(null, '', '/');
    setView('dashboard');
  };
  if (view === 'overview' && course) {
    return (
      <kit.CoursePage
        key={course.id}
        course={course}
        progress={overviewProgress}
        structure={theme.structure}
        onBack={backToHome}
        onStart={(lessonId) => void openCourse(course.slug, lessonId)}
      />
    );
  }
  if (view === 'public-detail' && publicDetailSlug) {
    return <PublicCourseDetail slug={publicDetailSlug} signedIn shopOwner={workspaceAllowed} />;
  }
  if (view === 'learn' && course) {
    return (
      <kit.Classroom
        key={course.id}
        course={course}
        initialLessonId={initialLessonId}
        structure={theme.structure}
        onBack={() => void openOverview(course.slug)}
        onLessonChange={(lessonId) => {
          window.history.replaceState(null, '', learningLocation(course.slug, lessonId));
        }}
        onOpenStudio={workspaceAllowed ? openStudio : null}
      />
    );
  }
  if (window.location.pathname === nextCatalogLocation) return <AllCoursesPage />;
  return (
    <StudentDashboard
      courseOpening={courseOpening}
      onOpenCourse={(slug, lessonId) => void openCourse(slug, lessonId)}
      onOpenOverview={(slug) => void openOverview(slug)}
      onOpenStudio={workspaceAllowed ? openStudio : null}
    />
  );
}

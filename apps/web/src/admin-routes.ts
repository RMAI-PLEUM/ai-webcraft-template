import type { CourseTree } from '@lms/contracts';

export type AdminView = 'dashboard' | 'catalog' | 'course' | 'lesson';
export type DashboardSection = 'overview' | 'members' | 'invitations';
export type MemberTab = 'membership' | 'courses';

export type AdminLocation = {
  view: AdminView;
  courseId: string;
  moduleId: string;
  lessonId: string;
  section: DashboardSection;
  memberId: string | null;
  memberTab: MemberTab;
};

const sections: DashboardSection[] = ['overview', 'members', 'invitations'];

export function readAdminLocation(url: URL, courses: CourseTree[]): AdminLocation {
  const requestedView = url.searchParams.get('view');
  const requestedSection = url.searchParams.get('section');
  const section = sections.includes(requestedSection as DashboardSection)
    ? (requestedSection as DashboardSection)
    : 'overview';
  const memberId = section === 'members' ? url.searchParams.get('member') : null;
  const memberTab = url.searchParams.get('tab') === 'courses' ? 'courses' : 'membership';
  const fallbackCourse = courses[0];
  const selectedCourse =
    courses.find((course) => course.id === url.searchParams.get('course')) ?? fallbackCourse;
  const fallbackLessonCourse = courses.find((course) =>
    course.modules.some((module) => module.lessons.length > 0),
  );
  const lessonCourse = selectedCourse?.modules.some((module) => module.lessons.length > 0)
    ? selectedCourse
    : fallbackLessonCourse;
  const requestedModule = lessonCourse?.modules.find(
    (module) => module.id === url.searchParams.get('module') && module.lessons.length > 0,
  );
  const module = requestedModule ?? lessonCourse?.modules.find((entry) => entry.lessons.length > 0);
  const lesson =
    module?.lessons.find((entry) => entry.id === url.searchParams.get('lesson')) ??
    module?.lessons[0];

  return {
    view:
      requestedView === 'dashboard'
        ? 'dashboard'
        : requestedView === 'course' && selectedCourse
          ? 'course'
          : requestedView === 'lesson' && lessonCourse && module && lesson
            ? 'lesson'
            : 'catalog',
    courseId:
      requestedView === 'lesson' && lessonCourse ? lessonCourse.id : (selectedCourse?.id ?? ''),
    moduleId: requestedView === 'lesson' ? (module?.id ?? '') : '',
    lessonId: requestedView === 'lesson' ? (lesson?.id ?? '') : '',
    section,
    memberId,
    memberTab,
  };
}

export function adminHref(
  view: AdminView,
  options: {
    courseId?: string;
    moduleId?: string;
    lessonId?: string;
    section?: DashboardSection;
    memberId?: string;
    memberTab?: MemberTab;
  } = {},
): string {
  const params = new URLSearchParams({ view });
  if (view === 'dashboard') {
    params.set('section', options.section ?? 'overview');
    if (options.section === 'members' && options.memberId) {
      params.set('member', options.memberId);
      params.set('tab', options.memberTab ?? 'membership');
    }
  }
  if ((view === 'course' || view === 'lesson') && options.courseId) {
    params.set('course', options.courseId);
  }
  if (view === 'lesson') {
    if (options.moduleId) params.set('module', options.moduleId);
    if (options.lessonId) params.set('lesson', options.lessonId);
  }
  return `/admin/next?${params.toString()}`;
}

import {
  lessonDurationSeconds,
  type CommunityPost,
  type LearningCourseResponse,
} from '@lms/contracts';
import { THEME_CODES, themes } from '@lms/shop';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type * as JsxRuntimeModule from 'react/jsx-runtime';
import type * as JsxDevRuntimeModule from 'react/jsx-dev-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type JsxRuntime = typeof JsxRuntimeModule;
type JsxDevRuntime = typeof JsxDevRuntimeModule;

// Every host element React renders is recorded with its real props, so the audit can see
// click handlers (static HTML drops them).
const rendered: Array<{ type: string; props: Record<string, unknown> }> = [];
vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const real = await importOriginal<JsxDevRuntime>();
  const jsxDEV = real.jsxDEV as (...args: unknown[]) => unknown;
  return {
    ...real,
    jsxDEV: (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      if (typeof type === 'string') rendered.push({ type, props });
      return jsxDEV(type, props, ...rest);
    },
  };
});
vi.mock('react/jsx-runtime', async (importOriginal) => {
  const real = await importOriginal<JsxRuntime>();
  const wrap =
    (fn: (...args: unknown[]) => unknown) =>
    (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      if (typeof type === 'string') rendered.push({ type, props });
      return fn(type, props, ...rest);
    };
  return {
    ...real,
    jsx: wrap(real.jsx as (...args: unknown[]) => unknown),
    jsxs: wrap(real.jsxs as (...args: unknown[]) => unknown),
  };
});
vi.mock('./LmsNextAdmin', () => ({ LmsNextAdmin: () => null }));

import {
  CommunityCalendar,
  CommunityFeedView,
  CommunityHome,
  CommunityMembers,
  communityTabOf,
  eventCalendarFile,
  sampleCommunityEvents,
} from './CommunityHome';
import { communityParticipants, sortCommunityPosts } from './community-api';
import { courseArtSource, formatMinutes, lessonMinutes } from './course-art';
import { demoCatalog, demoContinueLessonId, demoCourse } from './demo-course';
import { familyKit } from './families';
import { DeadControlsFixture } from './link-audit.fixture';
import { communityEnabled, familyOf, previewThemeCode } from './shop-layout';
import { siteLinks } from './SiteFrame';
import {
  AllCoursesPage,
  CertificatesPage,
  ContactPage,
  HelpPage,
  MyCoursesPage,
  NotificationsPage,
  sampleNotifications,
  SavedPage,
  searchCatalog,
  SearchPage,
} from './site-pages';
import { toggleSavedItem } from './saved-items';
import { StudentDashboard } from './StudentDashboard';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

function stubBrowser(pathname = '/') {
  vi.stubGlobal('window', {
    location: { pathname, search: '', href: `https://shop.example.test${pathname}` },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    addEventListener() {},
    removeEventListener() {},
  });
}

beforeEach(() => stubBrowser());
afterEach(() => vi.unstubAllGlobals());

const noop = () => undefined;
const previewTrees: Record<string, LearningCourseResponse> = {
  [demoCourse.slug]: {
    access: demoCatalog.active[0]!.access,
    course: demoCourse,
    progress: demoCatalog.active[0]!.progress!,
  },
};

/** Renders and returns the host elements a user could click that lead nowhere. */
function deadControls(element: ReactElement): string[] {
  rendered.length = 0;
  renderToStaticMarkup(element);
  const problems: string[] = [];
  for (const { type, props } of rendered) {
    if (type === 'a' && !(typeof props.href === 'string' && props.href.length > 0))
      problems.push(`<a> without href: ${JSON.stringify(props['aria-label'] ?? '')}`);
    if (
      type === 'button' &&
      typeof props.onClick !== 'function' &&
      props.type !== 'submit' &&
      !props.disabled &&
      !props.hidden
    )
      problems.push(`<button> without a handler: ${JSON.stringify(props['aria-label'] ?? '')}`);
  }
  return problems;
}

describe('template selection', () => {
  it('takes the family from the theme letter for all 21 templates', () => {
    expect(THEME_CODES).toHaveLength(21);
    for (const code of THEME_CODES) expect(familyOf(themes[code])).toBe(code[0]);
  });

  it('allows a ?theme= preview only in development builds', () => {
    const storage = memoryStorage();
    expect(previewThemeCode('?theme=B4', storage, false)).toBeNull();
    expect(previewThemeCode('?theme=b4', storage, true)).toBe('B4');
    expect(previewThemeCode('', storage, true)).toBe('B4');
    expect(previewThemeCode('?theme=Z9', storage, true)).toBe('B4');
    expect(previewThemeCode('?theme=config', storage, true)).toBeNull();
    expect(previewThemeCode('', storage, true)).toBeNull();
  });

  it('shows the community entry in the nav only when the feature is on', () => {
    expect(communityEnabled({ features: { community: true } })).toBe(true);
    expect(communityEnabled({ features: { community: false } })).toBe(false);
    expect(siteLinks(true).map((link) => link.href)).toContain('/community');
    expect(siteLinks(false).map((link) => link.href)).not.toContain('/community');
  });
});

describe('course art', () => {
  const course = {
    slug: 'phone-photo',
    thumbnailMediaId: 'media-1',
    access: demoCatalog.active[0]!.access,
  };
  it('uses designed posters and covers when configured, never overlaying a second title', () => {
    const config = { courses: { 'phone-photo': { poster: '/art/p.webp', cover: '/art/c.webp' } } };
    expect(courseArtSource(course, 'poster', config)).toEqual({
      url: '/art/p.webp',
      titled: true,
      cropped: false,
    });
    expect(courseArtSource(course, 'landscape', config)?.url).toBe('/art/c.webp');
  });
  it('falls back to the uploaded cover, cropped for portrait frames', () => {
    expect(courseArtSource(course, 'poster', { courses: {} })).toEqual({
      url: '/api/learning/courses/phone-photo/thumbnail',
      titled: false,
      cropped: true,
    });
  });
  it('estimates lesson minutes until the real video length is known', () => {
    const lesson = demoCourse.modules[0]!.lessons[0]!;
    expect(lessonMinutes(lesson)).toBeGreaterThanOrEqual(3);
    // The classroom shows the same estimate as the public outline.
    expect(lessonMinutes(lesson) * 60).toBe(
      lessonDurationSeconds({ content: lesson.content, summary: lesson.summary }),
    );
    expect(formatMinutes(lessonMinutes(lesson, { durationSeconds: 754 }))).toBe('13 นาที');
    const clip = { ...lesson, videoDurationSeconds: 24 };
    expect(lessonMinutes(clip)).toBeCloseTo(0.4);
    expect(formatMinutes(lessonMinutes(clip))).toBe('24 วินาที');
    expect(formatMinutes(lessonMinutes(clip, { durationSeconds: 30 }))).toBe('30 วินาที');
    expect(formatMinutes(75)).toBe('1 ชม. 15 นาที');
  });
});

describe('shared pages', () => {
  it('searches course text and the lessons of owned courses', () => {
    const courses = [...demoCatalog.active, ...demoCatalog.locked];
    const lesson = demoCourse.modules[1]!.lessons[0]!;
    const results = searchCatalog(courses, previewTrees, lesson.title.slice(0, 8));
    expect(
      results.some((result) => result.kind === 'lesson' && result.title === lesson.title),
    ).toBe(true);
    expect(searchCatalog(courses, previewTrees, '   ')).toEqual([]);
  });

  it('saves and unsaves a bookmark by course and lesson', () => {
    const item = { kind: 'lesson' as const, courseSlug: 'a', lessonId: 'l1', title: 'บทที่ 1' };
    const saved = toggleSavedItem([], item, new Date('2026-12-01T00:00:00Z'));
    expect(saved).toHaveLength(1);
    expect(toggleSavedItem(saved, item)).toHaveLength(0);
  });

  it('builds sample notifications that each link to a real page', () => {
    const items = sampleNotifications([...demoCatalog.active, ...demoCatalog.locked]);
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const item of items) expect(item.href).toMatch(/^\//);
  });

  it('labels simulated pages with ข้อมูลตัวอย่าง', () => {
    const preview = { catalog: demoCatalog, trees: previewTrees };
    for (const page of [
      createElement(NotificationsPage, { preview }),
      createElement(HelpPage),
      createElement(ContactPage),
      createElement(CertificatesPage, { preview }),
    ])
      expect(renderToStaticMarkup(page)).toContain('ข้อมูลตัวอย่าง');
  });
});

const teacherPost: CommunityPost = {
  author: { id: 'teacher', displayName: 'ต้น ทำเป็น', isTeacher: true },
  body: 'ยินดีต้อนรับทุกคน',
  canDelete: false,
  canPin: false,
  createdAt: '2026-12-01T09:00:00.000Z',
  id: 'post-teacher',
  pinned: true,
  replies: [],
};
const memberPost: CommunityPost = {
  author: { id: 'member', displayName: 'นักเรียนตัวอย่าง', isTeacher: false },
  body: '<script>alert(1)</script>\nบรรทัดสอง',
  canDelete: true,
  canPin: false,
  createdAt: '2026-12-02T09:00:00.000Z',
  id: 'post-member',
  pinned: false,
  replies: [
    {
      author: { id: 'teacher', displayName: 'ต้น ทำเป็น', isTeacher: true },
      body: 'ตอบ <b>ตัวหนา</b>',
      canDelete: false,
      createdAt: '2026-12-02T10:00:00.000Z',
      id: 'reply-1',
    },
  ],
};

describe('community module', () => {
  const feed = {
    posts: [memberPost, teacherPost],
    viewer: { id: 'member', displayName: 'นักเรียนตัวอย่าง', isTeacher: false },
  };

  it('pins teacher announcements on top and labels them with the shop name', () => {
    expect(sortCommunityPosts(feed.posts).map((post) => post.id)).toEqual([
      'post-teacher',
      'post-member',
    ]);
    const html = renderToStaticMarkup(
      createElement(CommunityFeedView, {
        state: { status: 'ready', feed },
        onChanged: async () => undefined,
      }),
    );
    expect(html.indexOf('ประกาศจากทำเป็น')).toBeLessThan(html.indexOf('นักเรียนตัวอย่าง</strong>'));
    expect(html.toLowerCase()).toContain(`maxlength="2000"`);
  });

  it('escapes post and reply text instead of rendering HTML', () => {
    const html = renderToStaticMarkup(
      createElement(CommunityFeedView, {
        state: { status: 'ready', feed },
        onChanged: async () => undefined,
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>ตัวหนา</b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('shows only a gate message, never posts, when the API refuses', () => {
    for (const code of [401, 403]) {
      const html = renderToStaticMarkup(
        createElement(CommunityFeedView, {
          state: { status: 'error', code, message: 'blocked' },
          onChanged: async () => undefined,
        }),
      );
      expect(html).toContain('community-gate');
      expect(html).not.toContain('community-post');
      expect(html.includes('href="/login"')).toBe(code === 401);
    }
  });

  it('lists each participant once, teachers first', () => {
    expect(communityParticipants(feed.posts).map((person) => person.id)).toEqual([
      'teacher',
      'member',
    ]);
    const html = renderToStaticMarkup(createElement(CommunityMembers, { posts: feed.posts }));
    expect(html.match(/<li>/g)?.length).toBe(2);
  });

  it('has working tabs for ชุมชน, สมาชิก and ปฏิทิน', () => {
    expect(communityTabOf('/community')).toBe('community');
    expect(communityTabOf('/community/members')).toBe('members');
    expect(communityTabOf('/community/calendar')).toBe('calendar');
    const html = renderToStaticMarkup(createElement(CommunityHome, { tab: 'calendar' }));
    for (const href of ['/community', '/community/members', '/community/calendar'])
      expect(html).toContain(`href="${href}"`);
    expect(html).toContain('href="/community/calendar" aria-current="page"');
  });

  it('offers each sample event as a calendar file', () => {
    const events = sampleCommunityEvents(new Date('2026-12-07T08:00:00Z'));
    expect(events.every((event) => event.start > new Date('2026-12-07T08:00:00Z'))).toBe(true);
    expect(decodeURIComponent(eventCalendarFile(events[0]!))).toContain('BEGIN:VEVENT');
    const html = renderToStaticMarkup(createElement(CommunityCalendar, { events }));
    expect(html.match(/download=/g)?.length).toBe(events.length);
  });
});

describe('every clickable control leads somewhere', () => {
  const preview = { catalog: demoCatalog, trees: previewTrees };

  it.each(THEME_CODES)('%s home, course page and classroom', (code) => {
    const theme = themes[code];
    const kit = familyKit(familyOf(theme));
    expect(
      deadControls(
        createElement(StudentDashboard, {
          theme,
          previewCatalog: demoCatalog,
          previewTrees,
          onOpenCourse: noop,
          onOpenOverview: noop,
          onOpenStudio: null,
        }),
      ),
    ).toEqual([]);
    expect(
      deadControls(
        createElement(kit.CoursePage, {
          course: demoCourse,
          progress: demoCatalog.active[0]!.progress!,
          structure: theme.structure,
          onBack: noop,
          onStart: noop,
        }),
      ),
    ).toEqual([]);
    expect(
      deadControls(
        createElement(kit.Classroom, {
          course: demoCourse,
          initialLessonId: demoContinueLessonId,
          structure: theme.structure,
          onBack: noop,
          onOpenStudio: null,
        }),
      ),
    ).toEqual([]);
  });

  it('on the shared pages', () => {
    for (const page of [
      createElement(AllCoursesPage, { preview }),
      createElement(MyCoursesPage, { preview }),
      createElement(SearchPage, { preview }),
      createElement(NotificationsPage, { preview }),
      createElement(SavedPage),
      createElement(HelpPage),
      createElement(ContactPage),
      createElement(CertificatesPage, { preview }),
      createElement(CommunityHome, { tab: 'community' }),
      createElement(CommunityHome, { tab: 'calendar' }),
    ])
      expect(deadControls(page)).toEqual([]);
  });

  it('notices a button without a handler and a link without href (the audit itself works)', () => {
    expect(deadControls(createElement(DeadControlsFixture))).toHaveLength(2);
    rendered.length = 0;
    renderToStaticMarkup(createElement(HelpPage));
    expect(rendered.filter((element) => element.type === 'a').length).toBeGreaterThan(5);
  });
});

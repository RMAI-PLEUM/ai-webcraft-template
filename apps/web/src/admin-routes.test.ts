import { describe, expect, it } from 'vitest';

import { demoCourse } from './demo-course';
import { adminHref, readAdminLocation } from './admin-routes';

const origin = 'http://127.0.0.1:5173';
const courses = [demoCourse];
const firstLessonModule = demoCourse.modules.find((module) => module.lessons.length > 0)!;
const firstLesson = firstLessonModule.lessons[0]!;

describe('LMS Next Admin review links', () => {
  it('opens the course catalog when no view is requested', () => {
    expect(readAdminLocation(new URL('/admin/next', origin), courses).view).toBe('catalog');
  });

  it('opens Dashboard sections and a sample member tab directly', () => {
    const href = adminHref('dashboard', {
      section: 'members',
      memberId: 'MM-001',
      memberTab: 'courses',
    });
    const route = readAdminLocation(new URL(href, origin), courses);
    expect(route).toMatchObject({
      view: 'dashboard',
      section: 'members',
      memberId: 'MM-001',
      memberTab: 'courses',
    });
  });

  it('opens course and lesson editors with existing stable IDs', () => {
    const courseHref = adminHref('course', { courseId: demoCourse.id });
    expect(readAdminLocation(new URL(courseHref, origin), courses)).toMatchObject({
      view: 'course',
      courseId: demoCourse.id,
    });

    const lessonHref = adminHref('lesson', {
      courseId: demoCourse.id,
      moduleId: firstLessonModule.id,
      lessonId: firstLesson.id,
    });
    expect(readAdminLocation(new URL(lessonHref, origin), courses)).toMatchObject({
      view: 'lesson',
      courseId: demoCourse.id,
      moduleId: firstLessonModule.id,
      lessonId: firstLesson.id,
    });
  });

  it('falls back safely when a requested item no longer exists', () => {
    const route = readAdminLocation(
      new URL('/admin/next?view=lesson&course=missing&module=missing&lesson=missing', origin),
      courses,
    );
    expect(route).toMatchObject({
      view: 'lesson',
      courseId: demoCourse.id,
      moduleId: firstLessonModule.id,
      lessonId: firstLesson.id,
    });
    expect(readAdminLocation(new URL('/admin/next?view=unknown', origin), courses).view).toBe(
      'catalog',
    );
  });
});

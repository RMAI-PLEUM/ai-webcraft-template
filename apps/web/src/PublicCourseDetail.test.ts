import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatPrice } from '@lms/shop';

import { emptyCoursePageContent } from './course-page-content';
import {
  findPublicCourse,
  overviewCourse,
  PublicCourseDetail,
  PublicCourseView,
} from './PublicCourseDetail';
import type { PublicOutline } from './PublicCourseOutline';

const course = {
  slug: 'sample-course',
  title: 'คอร์สตัวอย่าง',
  subtitle: null,
  description: 'Published public summary',
  hasCover: true,
  category: 'พื้นฐาน',
  price: 1490,
  checkoutAvailable: true,
};

const outline: PublicOutline = {
  moduleCount: 1,
  lessonCount: 2,
  totalDurationSeconds: 1800,
  modules: [
    {
      id: 'm1',
      title: 'บทนำ',
      lessons: [
        { id: 'l1', title: 'บทดูฟรี', durationSeconds: 125, hasVideo: true, freePreview: true },
        { id: 'l2', title: 'บทล็อก', durationSeconds: 540, hasVideo: false, freePreview: false },
      ],
    },
  ],
};

describe('signed-out course page', () => {
  it('matches only the exact course returned by the public catalog', () => {
    const courses = [course];
    expect(findPublicCourse(courses, 'sample-course')).toEqual(courses[0]);
    expect(findPublicCourse(courses, 'unlisted-course')).toBeNull();
  });

  it('loads through public endpoints only and keeps a local sign-in return path', () => {
    const html = renderToStaticMarkup(createElement(PublicCourseDetail, { slug: 'sample-course' }));
    expect(html).toContain('/login?next=%2Fcourses%2Fsample-course');
    expect(html).toContain('กำลังโหลดรายละเอียดคอร์ส');
    expect(html).not.toContain('/api/learning/courses');
  });

  it('maps the outline to titles only for the shared class page', () => {
    expect(overviewCourse(course, outline).modules).toEqual([
      {
        id: 'm1',
        title: 'บทนำ',
        lessons: [
          { id: 'l1', title: 'บทดูฟรี' },
          { id: 'l2', title: 'บทล็อก' },
        ],
      },
    ]);
  });

  it('renders the designed class page with price, buy, sign-in, free and locked lessons', () => {
    const html = renderToStaticMarkup(
      createElement(PublicCourseView, {
        course,
        outline,
        pageContent: emptyCoursePageContent(),
        signedIn: false,
      }),
    );
    expect(html).toContain('next-overview-hero');
    expect(html).toContain('next-module-folder');
    expect(html).toContain('/api/public/courses/sample-course/cover');
    expect(html).toContain(formatPrice(1490));
    expect(html).toContain('ลงทะเบียนคลาส');
    expect(html).not.toContain('https://');
    expect(html).toContain('เข้าสู่ระบบเพื่อเรียน');
    expect(html).toContain('ดูฟรี');
    expect(html).toContain('aria-label="ล็อก"');
    expect(html).not.toContain('เริ่มเรียน');
    expect(html).not.toContain('/api/learning/courses');
    expect(html).toContain('next-module-free');
  });

  it('sends signed-out visitors to the signup tab before a free lesson', () => {
    const source = readFileSync('apps/web/src/PublicCourseDetail.tsx', 'utf8');
    expect(source).toContain('window.location.assign(`${loginHref}&mode=register`)');
  });
});

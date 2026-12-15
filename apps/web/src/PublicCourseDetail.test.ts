import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatPrice, shop } from '@lms/shop';

import { emptyCoursePageContent } from './course-page-content';
import {
  findPublicCourse,
  overviewCourse,
  PublicCourseDetail,
  PublicCourseView,
  withCourseExtras,
} from './PublicCourseDetail';
import type { PublicOutline } from './PublicCourseOutline';
import { paidInThisBrowser, rememberPaidCourse, returnedFromPayment } from './public-catalog';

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
    expect(html).toContain('shop-instructor');
    expect(html).toContain(shop.instructor.name);
    // No long poster for a course without one in shop.config.json.
    expect(html).not.toContain('next-long-poster');
  });

  const page = (viewer: { signedIn: boolean; paid?: boolean; shopOwner?: boolean }) =>
    renderToStaticMarkup(
      createElement(PublicCourseView, {
        course,
        outline,
        pageContent: emptyCoursePageContent(),
        onBuyAgain: () => undefined,
        ...viewer,
      }),
    );

  it('asks someone who has paid to sign in instead of buying again', () => {
    const html = page({ signedIn: false, paid: true });
    expect(html).not.toContain('ลงทะเบียนคลาส');
    expect(html).toMatch(
      /class="next-primary-action" href="\/login\?next=[^"]+">เข้าสู่ระบบเพื่อเรียน/,
    );
    expect(html).toContain('ซื้อให้อีเมลอื่น');
  });

  it('waits for access after a signed-in payment instead of offering the course again', () => {
    const html = page({ signedIn: true, paid: true });
    expect(html).not.toContain('ลงทะเบียนคลาส');
    expect(html).not.toContain('ยังไม่มีสิทธิ์เรียนคอร์สนี้');
    expect(html).toContain('กำลังเปิดสิทธิ์เรียน');
  });

  it('never sells a course to the shop owner', () => {
    for (const paid of [false, true]) {
      const html = page({ signedIn: true, shopOwner: true, paid });
      expect(html).not.toContain('ลงทะเบียนคลาส');
      expect(html).not.toContain('ยังไม่มีสิทธิ์เรียนคอร์สนี้');
      expect(html).toContain('href="/admin/next?view=student"');
      expect(html).toContain('href="/classroom"');
    }
  });

  it('still sells to a signed-in member who has not bought the course', () => {
    expect(page({ signedIn: true })).toContain('ลงทะเบียนคลาส');
  });

  it('shows outcomes and audience from shop.config.json until the owner writes their own', () => {
    const extras = { outcomes: ['ถ่ายภาพได้คม'], audience: ['มือใหม่'] };
    const empty = emptyCoursePageContent();
    const filled = withCourseExtras(empty, extras);
    expect(filled.benefits.map(({ title }) => title)).toEqual(['ถ่ายภาพได้คม']);
    expect(filled.audience).toEqual(['มือใหม่']);
    expect(withCourseExtras({ ...empty, audience: ['ของร้าน'] }, extras).audience).toEqual([
      'ของร้าน',
    ]);
    expect(withCourseExtras(empty, {})).toEqual(empty);
    expect(page({ signedIn: false })).toContain(`สอนโดย ${shop.instructor.name}`);
  });

  it('counts a payment on Stripe, not one on the practice payment page', () => {
    expect(returnedFromPayment('?checkout=success')).toBe(true);
    expect(returnedFromPayment('?checkout=success&practice=1')).toBe(false);
    expect(returnedFromPayment('?checkout=cancel')).toBe(false);
    expect(returnedFromPayment('')).toBe(false);
  });

  it('remembers a paid course in this browser and survives unusable storage', () => {
    const saved = new Map<string, string>();
    const storage = () => ({
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    });
    expect(paidInThisBrowser('sample-course', storage)).toBe(false);
    rememberPaidCourse('sample-course', storage);
    rememberPaidCourse('sample-course', storage);
    expect(paidInThisBrowser('sample-course', storage)).toBe(true);
    expect(paidInThisBrowser('other-course', storage)).toBe(false);
    expect([...saved.values()]).toEqual(['["sample-course"]']);
    const blocked = () => {
      throw new Error('blocked');
    };
    expect(paidInThisBrowser('sample-course', blocked)).toBe(false);
    expect(() => rememberPaidCourse('sample-course', blocked)).not.toThrow();
  });

  it('sends signed-out visitors to the signup tab before a free lesson', () => {
    const source = readFileSync('apps/web/src/PublicCourseDetail.tsx', 'utf8');
    expect(source).toContain('window.location.assign(`${loginHref}&mode=register`)');
  });
});

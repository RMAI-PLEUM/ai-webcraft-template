import type { LearningCourseSummary } from '@lms/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { shop } from '@lms/shop';
import { CourseCard } from './StudentDashboard';

const course: LearningCourseSummary = {
  id: 'course',
  slug: 'example-course',
  title: 'Owned course',
  subtitle: null,
  description: 'Source description',
  publishedAt: '2026-09-28T00:00:00Z',
  thumbnailMediaId: 'private-cover',
  access: {
    allowed: true,
    reason: 'ALLOWED',
    evaluatedAt: '2026-09-28T00:00:00Z',
    nextChangeAt: null,
  },
};

describe('private catalog covers', () => {
  it('loads an accessible course cover through the bound course endpoint, never a storage URL', () => {
    const html = renderToStaticMarkup(createElement(CourseCard, { course, onOpen: vi.fn() }));
    expect(html).toContain('/api/learning/courses/example-course/thumbnail');
    expect(html).toContain('has-cover');
    expect(html).not.toContain('private-cover');
    expect(html).not.toContain('r2.cloudflarestorage.com');
  });
  it('shows a locked course its public catalog cover, never the private learner route', () => {
    const html = renderToStaticMarkup(
      createElement(CourseCard, {
        course: {
          ...course,
          access: { ...course.access, allowed: false, reason: 'NO_VALID_ENTITLEMENT' },
        },
        onOpen: vi.fn(),
      }),
    );
    expect(html).not.toContain('/thumbnail');
    expect(html).toContain('/api/public/courses/example-course/cover');
    expect(html).not.toContain('private-cover');
  });
  it('keeps the normal card usable when no cover is attached', () => {
    const html = renderToStaticMarkup(
      createElement(CourseCard, {
        course: { ...course, thumbnailMediaId: null },
        onOpen: vi.fn(),
      }),
    );
    expect(html).not.toContain('/thumbnail');
    expect(html).not.toContain('/cover');
    expect(html).toContain(shop.shortName);
    expect(html).toContain('Source description');
    expect(html).toContain('ดูรายละเอียดคอร์ส');
  });
});

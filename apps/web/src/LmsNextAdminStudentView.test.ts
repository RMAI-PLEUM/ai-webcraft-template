import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

import {
  LmsNextAdminStudentView,
  adminStudentCoursePreviewHref,
  studentCatalogFromAdminState,
} from './LmsNextAdminStudentView';
import type { NextAdminState } from './next-admin-api';

const published = {
  id: 'published-course',
  slug: 'sample',
  title: 'Sample course',
  subtitle: null,
  description: 'Published course',
  thumbnailMediaId: 'cover-id',
  status: 'PUBLISHED' as const,
  visibility: 'LISTED' as const,
  publishedAt: '2026-10-13T00:00:00.000Z',
  modules: [],
};

describe('admin learner-facing visual preview', () => {
  it('shows published courses without carrying progress or creating real entitlements', () => {
    const state: NextAdminState = {
      courses: [
        published,
        { ...published, id: 'draft-course', status: 'DRAFT', publishedAt: null },
        { ...published, id: 'archived-course', status: 'ARCHIVED' },
      ],
      covers: { 'published-course': '/api/admin/media/cover-id/image-preview' },
      coursePages: {},
    };

    const catalog = studentCatalogFromAdminState(state);

    expect(catalog.active).toHaveLength(1);
    expect(catalog.active[0]).toMatchObject({
      id: 'published-course',
      slug: 'sample',
      access: { allowed: true, reason: 'ALLOWED' },
    });
    expect(catalog.active[0]).not.toHaveProperty('progress');
    expect(catalog.locked).toEqual([]);
  });

  it('renders learner-facing catalog with an explicit admin-only preview notice', () => {
    const html = renderToStaticMarkup(
      createElement(LmsNextAdminStudentView, {
        state: { courses: [published], covers: {}, coursePages: {} },
      }),
    );
    expect(html).toContain('ตัวอย่างมุมนักเรียน');
    expect(html).toContain('ไม่บันทึกความคืบหน้า');
    expect(html).toContain('Sample course');
    expect(html).not.toContain('บันทึกฉบับร่าง');
  });

  it('keeps the course preview inside the admin route and encodes the course id', () => {
    expect(adminStudentCoursePreviewHref('course/test?x=1')).toBe(
      '/admin/next?view=course-preview&course=course%2Ftest%3Fx%3D1&from=student',
    );
  });
});

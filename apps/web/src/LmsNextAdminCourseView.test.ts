import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LmsNextAdminCourseView } from './LmsNextAdminCourseView';
import { demoCourse } from './demo-course';
import { emptyCoursePageContent } from './course-page-content';

afterEach(() => vi.unstubAllGlobals());

describe('saved admin course preview', () => {
  it('renders only the selected server-provided course and saved page content', () => {
    vi.stubGlobal('window', { location: { pathname: '/admin/next' } });
    const html = renderToStaticMarkup(
      createElement(LmsNextAdminCourseView, {
        courseId: demoCourse.id,
        state: {
          courses: [{ ...demoCourse, title: 'Saved staging course' }],
          covers: { [demoCourse.id]: '/api/admin/media/test-cover/image-preview' },
          coursePages: {
            [demoCourse.id]: {
              ...emptyCoursePageContent(),
              audience: ['เนื้อหาที่บันทึกจากระบบจริง'],
            },
          },
        },
      }),
    );
    expect(html).toContain('Saved staging course');
    expect(html).toContain('เนื้อหาที่บันทึกจากระบบจริง');
    expect(html).toContain('/api/admin/media/test-cover/image-preview');
    expect(html).toContain('ไม่เผยแพร่และไม่บันทึกความคืบหน้าการเรียน');
    expect(html).not.toContain('/preview/course');
  });
  it('does not substitute a different course when the requested course is missing', () => {
    const html = renderToStaticMarkup(
      createElement(LmsNextAdminCourseView, {
        courseId: 'missing',
        state: { courses: [demoCourse], covers: {}, coursePages: {} },
      }),
    );
    expect(html).toContain('ไม่พบคอร์สที่บันทึก');
    expect(html).not.toContain(demoCourse.title);
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LmsNextCoursePageEditor } from './LmsNextCoursePageEditor';
import { emptyCoursePageContent } from './course-page-content';

function render(runtimeCourseId?: string | null) {
  return renderToStaticMarkup(
    createElement(LmsNextCoursePageEditor, {
      content: emptyCoursePageContent(),
      onChange: vi.fn(),
      ...(runtimeCourseId !== undefined ? { runtimeCourseId } : {}),
    }),
  );
}

describe('course editor preview destination', () => {
  it('keeps browser-only design preview separate', () => {
    expect(render()).toContain('href="/preview/course"');
    expect(render()).toContain('ข้อมูลอยู่ในเบราว์เซอร์นี้เท่านั้น');
  });
  it('uses the protected saved admin snapshot, not synthetic or student-only routes', () => {
    const html = render('course/test?x=1');
    expect(html).toContain('/admin/next?view=course-preview&amp;course=course%2Ftest%3Fx%3D1');
    expect(html).toContain('นักเรียนจะเห็นการเปลี่ยนแปลงหลังเผยแพร่');
    expect(html).not.toContain('/preview/course');
    expect(html).not.toContain('ข้อมูลอยู่ในเบราว์เซอร์นี้เท่านั้น');
  });
  it('does not create a broken preview link for an unsaved new course', () => {
    const html = render(null);
    expect(html).not.toContain('target="_blank"');
    expect(html).toContain('บันทึกฉบับร่าง');
  });
});

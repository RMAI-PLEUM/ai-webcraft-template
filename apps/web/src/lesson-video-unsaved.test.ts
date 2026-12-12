import type { CourseTree } from '@lms/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InlineLessonVideo } from './InlineLessonVideo';
import { LmsNextAdminEditor } from './LmsNextAdminEditor';
import type { NextAdminRuntime } from './next-admin-api';

const note = 'บันทึกฉบับร่างก่อน';

function renderVideo(unsaved: boolean) {
  return renderToStaticMarkup(
    createElement(InlineLessonVideo, {
      lessonTitle: 'บทที่ 1',
      existingMediaId: null,
      previewOnly: false,
      unsaved,
      onBusyChange: vi.fn(),
      onAttach: vi.fn(),
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('lesson video while the draft has unsaved edits', () => {
  it('asks for a save first and keeps the uploader on the page', () => {
    const html = renderVideo(true);
    expect(html).toContain(note);
    // Unmounting it would drop a finished upload that is not attached yet.
    expect(html).toContain('type="file"');
  });

  it('shows no save note once the draft is saved', () => {
    expect(renderVideo(false)).not.toContain(note);
  });

  it('never prints source code on the lesson page', () => {
    vi.stubGlobal('window', {
      location: {
        href: 'http://localhost/admin/next?view=lesson&course=course-1&module=module-1&lesson=lesson-1',
        pathname: '/admin/next',
        search: '',
      },
    });
    const course = {
      id: 'course-1',
      slug: 'course-1',
      title: 'คอร์สทดสอบ',
      subtitle: 'คำอธิบาย',
      description: '',
      status: 'DRAFT',
      visibility: 'UNLISTED',
      publishedAt: null,
      thumbnailMediaId: null,
      modules: [
        {
          id: 'module-1',
          title: 'หมวด 1',
          position: 0,
          lessons: [
            {
              id: 'lesson-1',
              title: 'บทที่ 1',
              description: '',
              position: 0,
              videoMediaId: null,
              content: [],
            },
          ],
        },
      ],
    } as unknown as CourseTree;
    const runtime = {
      initial: { courses: [course], covers: {}, coursePages: {} },
    } as unknown as NextAdminRuntime;
    const html = renderToStaticMarkup(createElement(LmsNextAdminEditor, { runtime }));
    expect(html).toContain('วิดีโอของบทเรียน');
    expect(html).not.toContain('dirty');
    expect(html).not.toContain(note);
  });
});

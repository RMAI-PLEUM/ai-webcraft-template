import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StudentDashboard } from './StudentDashboard';
import { demoCatalog, demoCourse } from './demo-course';
import { CourseOpeningError, courseOpeningMessage, loadLearningCourse } from './course-opening';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('published course opening', () => {
  it('loads only the authorized published response using the existing cookie-owned session', async () => {
    const body = { access: { allowed: true }, course: demoCourse };
    const fetcher = vi.fn().mockResolvedValue(Response.json(body));
    vi.stubGlobal('fetch', fetcher);
    expect(await loadLearningCourse(demoCourse.slug)).toEqual(body);
    expect(fetcher).toHaveBeenCalledWith(`/api/learning/courses/${demoCourse.slug}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    });
  });

  it.each([401, 403, 404, 429, 500, 503])(
    'keeps an HTTP %s denial/error on the dashboard without reading its body',
    async (status) => {
      const json = vi.fn();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status, json }));
      await expect(loadLearningCourse(demoCourse.slug)).rejects.toMatchObject({
        kind: 'http',
        status,
        message: 'COURSE_OPEN_FAILED',
      });
      expect(json).not.toHaveBeenCalled();
    },
  );

  it('turns network failures into safe retry feedback without carrying transport details', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sensitive-transport-test-value')));
    await expect(loadLearningCourse(demoCourse.slug)).rejects.toMatchObject({ kind: 'network' });
    try {
      await loadLearningCourse(demoCourse.slug);
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain('sensitive-transport-test-value');
      expect(String(error)).not.toContain('sensitive-transport-test-value');
    }
  });

  it('makes timeouts recoverable rather than silently abandoning the click', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')),
    );
    await expect(loadLearningCourse(demoCourse.slug)).rejects.toMatchObject({ kind: 'timeout' });
    expect(courseOpeningMessage(new CourseOpeningError('timeout'))).toContain('ลองใหม่');
  });

  it.each([
    { access: { allowed: false }, course: demoCourse },
    { access: { allowed: true }, course: { ...demoCourse, slug: 'unexpected-course' } },
    { access: { allowed: true }, course: { ...demoCourse, modules: null } },
  ])('does not open denied or inconsistent success responses', async (body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
    await expect(loadLearningCourse(demoCourse.slug)).rejects.toMatchObject({ kind: 'response' });
  });

  it('handles a non-JSON success response without rendering or logging its body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>not a course</html>')));
    await expect(loadLearningCourse(demoCourse.slug)).rejects.toMatchObject({ kind: 'response' });
  });
});

describe('course-opening feedback', () => {
  function dashboard(error?: CourseOpeningError, loading = false) {
    vi.stubEnv('DEV', true);
    return renderToStaticMarkup(
      createElement(StudentDashboard, {
        previewCatalog: demoCatalog,
        courseOpening: { slug: demoCourse.slug, loading, ...(error ? { error } : {}) },
        onOpenCourse: vi.fn(),
        onOpenStudio: null,
      }),
    );
  }

  it('announces that the course is opening', () => {
    const html = dashboard(undefined, true);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('กำลังโหลดบทเรียนของคอร์สนี้');
  });

  it('puts clear network feedback and a retry action above the courses', () => {
    const html = dashboard(new CourseOpeningError('network'));
    expect(html).toContain('role="alert"');
    expect(html).toContain('ตรวจสอบการเชื่อมต่อ');
    expect(html).toContain('ลองเปิดคอร์สอีกครั้ง');
  });

  it('offers normal sign-in recovery for an expired session', () => {
    const html = dashboard(new CourseOpeningError('http', 401));
    expect(html).not.toContain('HTTP 401');
    expect(html).toContain('href="/login"');
    expect(html).toContain('กรุณาเข้าสู่ระบบอีกครั้ง');
  });
});

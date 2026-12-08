import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('./LmsNextAdmin', () => ({
  LmsNextAdmin: () => createElement('section', { 'data-connected-admin': true }),
}));

import { StudentDashboard } from './StudentDashboard';
import { demoCatalog } from './demo-course';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('course entry', () => {
  it('opens the connected inline catalog for an authorized admin', () => {
    const html = renderToStaticMarkup(
      createElement(StudentDashboard, { onOpenCourse: vi.fn(), onOpenStudio: vi.fn() }),
    );
    expect(html).toContain('data-connected-admin="true"');
    expect(html).not.toContain('<h1>คอร์สเรียน</h1>');
  });

  it('keeps the student catalog and never gives it the admin editor', () => {
    vi.stubGlobal('window', { location: { pathname: '/courses' } });
    const html = renderToStaticMarkup(
      createElement(StudentDashboard, {
        onOpenCourse: vi.fn(),
        onOpenStudio: null,
        previewCatalog: demoCatalog,
      }),
    );
    expect(html).not.toContain('data-connected-admin');
    expect(html).toContain(`href="/courses/${demoCatalog.active[0]!.slug}"`);
  });

  it('does not connect an explicit demo catalog to real admin data', () => {
    vi.stubGlobal('window', { location: { pathname: '/preview' } });
    const html = renderToStaticMarkup(
      createElement(StudentDashboard, {
        onOpenCourse: vi.fn(),
        onOpenStudio: vi.fn(),
        previewCatalog: demoCatalog,
      }),
    );
    expect(html).not.toContain('data-connected-admin');
  });
});

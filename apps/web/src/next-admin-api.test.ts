import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadNextAdminRuntime, editorPath, type EditorReceipt } from './next-admin-api';

afterEach(() => vi.unstubAllGlobals());
function receipt(): EditorReceipt {
  return {
    revision: 3,
    pageContent: { benefits: [], audience: [], notFor: [], faq: [] },
    course: {
      id: 'course-id',
      slug: 'real-course',
      title: 'Real course',
      subtitle: null,
      description: '',
      thumbnailMediaId: null,
      status: 'DRAFT',
      visibility: 'LISTED',
      publishedAt: null,
      modules: [],
    },
  };
}
function setup() {
  const value = receipt();
  let saved = value;
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/admin/courses') return Response.json({ courses: [{ ...value.course }] });
    if (path === editorPath(value.course.id)) {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        writes.push({ path, body });
        if (body.revision !== saved.revision)
          return Response.json({ error: { message: 'Conflict' } }, { status: 409 });
        saved = { ...body, revision: saved.revision + 1 };
      }
      return Response.json(saved);
    }
    if (path.endsWith('/archive')) {
      writes.push({ path, body: JSON.parse(String(init?.body)) });
      return Response.json({ archived: true });
    }
    if (path.endsWith('/publish')) {
      writes.push({ path, body: JSON.parse(String(init?.body)) });
      return Response.json({ publication: 1 });
    }
    throw new Error(`Unexpected local test path ${path}`);
  });
  vi.stubGlobal('fetch', fetcher);
  return { value, writes, fetcher };
}
describe('Next editor browser API adapter', () => {
  it('loads persisted API data and never reads browser preview storage', async () => {
    const { value } = setup();
    const storage = vi.fn(() => {
      throw new Error('must not load demo');
    });
    vi.stubGlobal('localStorage', { getItem: storage });
    const runtime = await loadNextAdminRuntime();
    expect(runtime.initial.courses).toEqual([value.course]);
    expect(storage).not.toHaveBeenCalled();
  });
  it('skips unchanged saves and uses the returned revision on the next edit', async () => {
    const { writes } = setup(),
      runtime = await loadNextAdminRuntime();
    await runtime.save(runtime.initial);
    expect(writes).toHaveLength(0);
    const next = structuredClone(runtime.initial);
    next.courses[0]!.title = 'First edit';
    const saved = await runtime.save(next);
    expect(writes[0]!.body.revision).toBe(3);
    saved.courses[0]!.title = 'Second edit';
    await runtime.save(saved);
    expect(writes[1]!.body.revision).toBe(4);
  });
  it('publishes only explicitly and uses the stable course identifier', async () => {
    const { writes } = setup(),
      runtime = await loadNextAdminRuntime();
    await runtime.save(runtime.initial);
    expect(writes).toHaveLength(0);
    await runtime.publish('course-id');
    expect(writes[0]).toMatchObject({
      path: '/api/admin/next/courses/course-id/publish',
      body: { revision: 3, typedConfirmation: 'PUBLISH COURSE' },
    });
  });
  it('archives removed courses rather than deleting records', async () => {
    const { writes } = setup(),
      runtime = await loadNextAdminRuntime();
    const saved = await runtime.save({ courses: [], covers: {}, coursePages: {} });
    expect(writes[0]).toMatchObject({
      path: '/api/admin/next/courses/course-id/archive',
      body: { revision: 3, typedConfirmation: 'ARCHIVE CONTENT' },
    });
    expect(saved.courses).toEqual([]);
  });
});

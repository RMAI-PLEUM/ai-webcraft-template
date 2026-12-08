import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadAdminClassroom, loadAdminClassroomCourse } from './admin-classroom';
import { demoCourse } from './demo-course';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('administrative Classroom uses existing permission-protected reads', () => {
  const row = {
    id: 'course-1',
    slug: 'course-1',
    title: 'Existing course',
    status: 'PUBLISHED',
    description: 'Description',
    thumbnail_media_id: 'cover/1',
  };
  it('loads real Admin cards without inventing enrollment, progress or access grants', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ courses: [row, { ...row, id: 'archived', status: 'ARCHIVED' }] }),
      );
    vi.stubGlobal('fetch', fetcher);
    const courses = await loadAdminClassroom();
    expect(courses).toHaveLength(1);
    expect(courses[0]?.thumbnailMediaId).toBe('cover/1');
    expect(courses[0]).not.toHaveProperty('access');
    expect(courses[0]).not.toHaveProperty('progress');
    expect(fetcher).toHaveBeenCalledWith(
      '/api/admin/courses',
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    );
  });
  it.each([401, 403, 404, 500])(
    'preserves a %s denial without consuming private error bodies',
    async (status) => {
      const json = vi.fn();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status, json }));
      await expect(loadAdminClassroom()).rejects.toMatchObject({ status, kind: 'http' });
      expect(json).not.toHaveBeenCalled();
    },
  );
  it('opens only the existing Admin preview endpoint for the selected course', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ course: demoCourse }));
    vi.stubGlobal('fetch', fetcher);
    expect(await loadAdminClassroomCourse(demoCourse.id)).toEqual(demoCourse);
    expect(fetcher).toHaveBeenCalledWith(
      `/api/admin/courses/${demoCourse.id}/preview`,
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });
  it('rejects a mismatched selected course instead of opening an arbitrary response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ course: demoCourse })));
    await expect(loadAdminClassroomCourse('different-id')).rejects.toMatchObject({
      kind: 'response',
    });
  });
  it.each([null, {}, { courses: [null] }, { courses: [{ ...row, status: 'UNKNOWN' }] }])(
    'rejects malformed catalog data without a demo fallback',
    async (body) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
      await expect(loadAdminClassroom()).rejects.toMatchObject({ kind: 'response' });
    },
  );
});

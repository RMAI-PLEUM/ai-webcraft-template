import { describe, expect, it, vi } from 'vitest';
import { bookmarkOwner, createOwnerVideoBookmark } from './owner-video-bookmark';
import { canRecordPlayback, restorePlaybackState } from './ProtectedVideo';

function fixture() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
  };
  const scope = { ownerId: 'owner-a', courseSlug: 'course-a', lessonId: 'lesson-a' };
  let time = 100_000;
  const create = (overrides = {}) =>
    createOwnerVideoBookmark(
      () => storage,
      { ...scope, ...overrides },
      () => time,
    );
  return {
    data,
    storage,
    create,
    advance: (amount: number) => {
      time += amount;
    },
  };
}

describe('owner-only browser video bookmarks', () => {
  it('does not enable persistence for students, anonymous users, or an empty owner ID', () => {
    expect(bookmarkOwner(null)).toBeNull();
    expect(bookmarkOwner({ id: 'student', role: 'student' })).toBeNull();
    expect(bookmarkOwner({ id: '', role: 'super_admin' })).toBeNull();
    expect(bookmarkOwner({ id: 'owner', role: 'super_admin' })).toBe('owner');
    expect(bookmarkOwner({ id: 'admin', role: 'admin' })).toBe('admin');
  });

  it('restores the last buffered timestamp after leaving and recreating the player', async () => {
    const f = fixture();
    const first = f.create();
    first.record('v1', 40);
    f.advance(200);
    first.record('v1', 40.2);
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    first.flush(); // pagehide, hidden tab or component unmount
    const returned = f.create();
    const video = { currentTime: 0, duration: 200, play: vi.fn() };
    await restorePlaybackState(video, { time: returned.read('v1'), resume: false });
    expect(video.currentTime).toBe(40.2);
    expect(video.play).not.toHaveBeenCalled();
  });

  it('keeps owners, courses, lessons and replaced media versions separate', () => {
    const f = fixture();
    f.create().record('v1', 80, true);
    expect(f.create({ ownerId: 'owner-b' }).read('v1')).toBe(0);
    expect(f.create({ courseSlug: 'course-b' }).read('v1')).toBe(0);
    expect(f.create({ lessonId: 'lesson-b' }).read('v1')).toBe(0);
    expect(f.create().read('v2')).toBe(0);
    expect(f.create().read('v1')).toBe(80);
  });

  it('saves pause/end immediately and allows an intentional rewind to zero', () => {
    const f = fixture();
    const bookmark = f.create();
    bookmark.record('v1', 45);
    bookmark.record('v1', 47, true);
    expect(f.create().read('v1')).toBe(47);
    bookmark.record('v1', 0, true);
    expect(f.create().read('v1')).toBe(0);
  });

  it('keeps transient source resets out of the existing playback callback', () => {
    expect(
      canRecordPlayback(false, { currentTime: 0, duration: 200, readyState: 4, seeking: false }),
    ).toBe(false);
    expect(
      canRecordPlayback(true, { currentTime: 0, duration: 200, readyState: 4, seeking: true }),
    ).toBe(false);
  });

  it('rejects invalid positions, corrupt and expired records', () => {
    const f = fixture();
    const bookmark = f.create();
    for (const position of [-1, NaN, Infinity]) expect(bookmark.record('v1', position)).toBe(false);
    expect(f.data.size).toBe(0);
    bookmark.record('v1', 80, true);
    f.advance(181 * 24 * 60 * 60 * 1000);
    expect(bookmark.read('v1')).toBe(0);
    for (const key of f.data.keys()) f.data.set(key, '{invalid');
    expect(bookmark.read('v1')).toBe(0);
  });

  it('does not crash playback when browser storage is unavailable', () => {
    const bookmark = createOwnerVideoBookmark(
      () => {
        throw new Error('Storage denied');
      },
      { ownerId: 'owner', courseSlug: 'course', lessonId: 'lesson' },
    );
    expect(bookmark.read('v1')).toBe(0);
    expect(bookmark.record('v1', 12, true)).toBe(false);
    expect(bookmark.flush()).toBe(false);
  });

  it('stores only position/time, never grants, URLs or learner completion', () => {
    const f = fixture();
    f.create().record('v1', 10, true);
    expect([...f.data.keys()][0]).toMatch(/^lms:owner-video:v1:/);
    expect(JSON.parse([...f.data.values()][0]!)).toEqual({ position: 10, at: 100_000 });
  });
});

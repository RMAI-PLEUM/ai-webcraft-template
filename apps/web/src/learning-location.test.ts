import { describe, expect, it } from 'vitest';
import { learningLocation, readLearningLocation } from './learning-location';
describe('learner deep links', () => {
  it('round trips encoded Thai course and lesson identifiers without adding an authorization bypass', () => {
    const url = new URL(learningLocation('คอร์ส/แรก', 'lesson/2'), 'https://fixture.example.test');
    expect(readLearningLocation(url)).toEqual({ slug: 'คอร์ส/แรก', lessonId: 'lesson/2' });
    expect(url.searchParams.has('preview')).toBe(false);
  });
  it.each(['/', '/login', '/account/security', '/api/admin/courses', '/learn/%ZZ'])(
    'does not interpret %s as a learner deep link',
    (path) =>
      expect(readLearningLocation(new URL(path, 'https://fixture.example.test'))).toBeNull(),
  );
  it('allows server progress to choose the lesson when none is supplied', () =>
    expect(readLearningLocation(new URL('/learn/sample', 'https://fixture.example.test'))).toEqual({
      slug: 'sample',
      lessonId: null,
    }));
});

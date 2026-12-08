import { describe, expect, it } from 'vitest';
import { safeLearnerDestination } from './learner-navigation';

describe('real LMS learner return links', () => {
  it('keeps a bookmarked course and lesson after login', () => {
    expect(safeLearnerDestination('/learn/sample-course?lesson=lesson-12')).toBe(
      '/learn/sample-course?lesson=lesson-12',
    );
    expect(safeLearnerDestination('/courses/sample-course/')).toBe('/courses/sample-course');
  });
  it.each(['/courses', '/account', '/account/profile', '/account/settings'] as const)(
    'returns to the existing %s page',
    (path) => expect(safeLearnerDestination(path)).toBe(path),
  );
  it('drops unrelated and unsafe query data', () => {
    expect(
      safeLearnerDestination(
        '/learn/sample?lesson=lesson-1&token=not-forwarded&next=https://example.test',
      ),
    ).toBe('/learn/sample?lesson=lesson-1');
    expect(safeLearnerDestination('/learn/sample?lesson=%2F%2Fevil.test')).toBe('/learn/sample');
  });
  it.each([
    null,
    '',
    '//evil.test/courses/sample',
    '/\\evil.test/courses/sample',
    'https://evil.test/learn/sample',
    'javascript:alert(1)',
    '/preview/lesson',
    '/admin/next',
    '/api/auth/sign-out',
    '/courses/%E0%A4%A',
    '/courses/%2F%2Fevil.test',
    '/learn/sample\n',
  ])('rejects an unsupported destination %s', (path) => {
    expect(safeLearnerDestination(path)).toBeNull();
  });
});

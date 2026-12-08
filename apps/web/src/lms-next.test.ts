import { describe, expect, it } from 'vitest';

import { nextCatalogLocation, nextOverviewLocation, readNextOverviewLocation } from './lms-next';

describe('course overview route', () => {
  it('serves the catalog from /courses', () => {
    expect(nextCatalogLocation).toBe('/courses');
  });

  it('round-trips a course slug without changing the existing lesson URL', () => {
    const path = nextOverviewLocation('sample-course');
    expect(path).toBe('/courses/sample-course');
    expect(readNextOverviewLocation(new URL(path, 'https://example.test'))).toBe('sample-course');
    expect(
      readNextOverviewLocation(new URL('/learn/sample-course', 'https://example.test')),
    ).toBeNull();
  });

  it('rejects malformed or unrelated routes', () => {
    expect(readNextOverviewLocation(new URL('/courses', 'https://example.test'))).toBeNull();
    expect(
      readNextOverviewLocation(new URL('/courses/%E0%A4%A', 'https://example.test')),
    ).toBeNull();
    expect(
      readNextOverviewLocation(new URL('/courses/sample/lessons/one', 'https://example.test')),
    ).toBeNull();
  });
});

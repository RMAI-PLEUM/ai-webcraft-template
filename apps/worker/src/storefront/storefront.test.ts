import { afterEach, describe, expect, it } from 'vitest';

import { communicationTestDatabase } from '../communication/test-database';
import {
  emptyStorefront,
  readStorefront,
  saveStorefront,
  storefrontInputSchema,
} from './storefront';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.sqlite.close()));

const valid = {
  category: ' ธุรกิจ ',
  badge: 'ลด 50%',
  price: 1490,
  compareAtPrice: 2980,
  comingSoon: false,
};

describe('course storefront input', () => {
  it('trims labels and turns blanks into null', () => {
    const parsed = storefrontInputSchema.parse({ ...valid, badge: '  ', category: ' ธุรกิจ ' });
    expect(parsed.category).toBe('ธุรกิจ');
    expect(parsed.badge).toBeNull();
  });

  it('rejects unknown fields and a full price not above the sale price', () => {
    for (const input of [
      { ...valid, compareAtPrice: 1490 },
      { ...valid, price: null },
      { ...valid, price: -1 },
      { ...valid, extra: true },
    ])
      expect(storefrontInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('course storefront persistence', () => {
  it('reads empty defaults, then upserts without touching the course row', async () => {
    const f = communicationTestDatabase();
    fixtures.push(f);
    const at = '2026-10-30T00:00:00.000Z';
    f.sqlite
      .prepare(
        `INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES ('owner','O','o@example.test',?,?)`,
      )
      .run(at, at);
    f.sqlite
      .prepare(
        `INSERT INTO course (id,slug,title,description,status,visibility,created_at,updated_at)
         VALUES ('c1','c1','Course','d','PUBLISHED','LISTED',?,?)`,
      )
      .run(at, at);
    expect(await readStorefront(f.database, 'c1')).toEqual(emptyStorefront);
    const input = storefrontInputSchema.parse(valid);
    await saveStorefront(f.database, 'c1', input, 'owner');
    const saved = await saveStorefront(f.database, 'c1', { ...input, comingSoon: true }, 'owner');
    expect(saved).toEqual({ ...input, comingSoon: true });
    expect(f.sqlite.prepare('SELECT title, updated_at FROM course WHERE id = ?').get('c1')).toEqual(
      { title: 'Course', updated_at: at },
    );
  });
});

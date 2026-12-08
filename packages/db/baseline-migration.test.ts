import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

function migrated(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync('packages/db/migrations')
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
    .sort())
    db.exec(readFileSync(`packages/db/migrations/${name}`, 'utf8'));
  return db;
}

describe('baseline migration', () => {
  it('creates the shop schema and passes integrity checks', () => {
    const db = migrated();
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    ).map((row) => row.name);
    for (const table of [
      'user',
      'app_account',
      'profile',
      'course',
      'lesson',
      'media',
      'entitlement',
      'lesson_progress',
      'purchase_provisioning',
      'communication_job',
      'course_storefront',
      'lesson_free_preview',
    ])
      expect(tables).toContain(table);
    // Only the fresh community feed tables are allowed; the stripped legacy tables stay out.
    const allowedCommunity = new Set(['community_post', 'community_reply']);
    expect(
      tables.filter(
        (name) =>
          /community|article|feedback|skool|migration_batch/.test(name) &&
          !allowedCommunity.has(name),
      ),
    ).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    db.close();
  });

  it('stores course prices in whole shop-currency units', () => {
    const db = migrated();
    const columns = (
      db.prepare('PRAGMA table_info(course_storefront)').all() as { name: string }[]
    ).map((row) => row.name);
    expect(columns).toEqual(expect.arrayContaining(['price', 'compare_at_price', 'coming_soon']));
    expect(columns).not.toContain('sale_page_url');
    db.close();
  });
});

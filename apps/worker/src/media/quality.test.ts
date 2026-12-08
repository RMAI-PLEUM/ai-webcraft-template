import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { attachVideoQuality, detachVideoQuality, playableVideoQualities } from './quality';

const at = '2026-10-16T00:00:00.000Z';

class Prepared {
  private values: SQLInputValue[] = [];
  constructor(private readonly statement: StatementSync) {}
  bind(...values: unknown[]) {
    this.values = values as SQLInputValue[];
    return this;
  }
  async first<T>() {
    return (this.statement.get(...this.values) as T | undefined) ?? null;
  }
  async all<T>() {
    return { results: this.statement.all(...this.values) as T[] };
  }
  async run() {
    return this.statement.run(...this.values);
  }
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  sqlite.exec(readFileSync('packages/db/migrations/0001_baseline.sql', 'utf8'));
  sqlite
    .prepare(
      `INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt",role)
    VALUES ('owner','Owner','owner@example.invalid',1,?,?, 'admin')`,
    )
    .run(at, at);
  const database = {
    prepare: (sql: string) => new Prepared(sqlite.prepare(sql)),
  } as unknown as D1Database;
  return { database, sqlite };
}

function video(sqlite: DatabaseSync, id: string, height: number, duration = 60) {
  sqlite
    .prepare(
      `INSERT INTO media (id,media_type,provider,status,display_name,created_at,updated_at)
    VALUES (?,'VIDEO','R2','ACTIVE',?,?,?)`,
    )
    .run(id, id, at, at);
  sqlite
    .prepare(
      `INSERT INTO media_version (id,media_id,version_number,provider,status,height,duration_seconds,created_at)
    VALUES (?, ?,1,'R2','ACTIVE',?,?,?)`,
    )
    .run(`v-${id}`, id, height, duration, at);
  sqlite.prepare('UPDATE media SET active_version_id=? WHERE id=?').run(`v-${id}`, id);
  sqlite
    .prepare(
      `INSERT INTO media_object (id,media_version_id,purpose,provider,storage_bucket,object_key,content_type,size_bytes,status,created_at,updated_at)
    VALUES (?,?,'DELIVERY','R2','delivery',?,'video/mp4',1000,'ACTIVE',?,?)`,
    )
    .run(`o-${id}`, `v-${id}`, `${id}.mp4`, at, at);
}

describe('linked R2 video qualities', () => {
  it('lists only reviewed linked files under the active lesson version', async () => {
    const { database, sqlite } = fixture();
    video(sqlite, 'primary', 1080);
    video(sqlite, 'small', 480);
    await attachVideoQuality(database, 'primary', 'small', 'owner');
    expect((await playableVideoQualities(database, 'primary')).map((item) => item.height)).toEqual([
      480, 1080,
    ]);
    sqlite.prepare("UPDATE media SET status='ARCHIVED' WHERE id='small'").run();
    expect((await playableVideoQualities(database, 'primary')).map((item) => item.height)).toEqual([
      1080,
    ]);
    sqlite.close();
  });

  it('rejects upscale, duration mismatch and duplicate quality; detaching preserves the file', async () => {
    const { database, sqlite } = fixture();
    video(sqlite, 'primary', 1080);
    video(sqlite, 'small', 480);
    video(sqlite, 'large', 1440);
    video(sqlite, 'different', 720, 90);
    await expect(attachVideoQuality(database, 'primary', 'large', 'owner')).rejects.toMatchObject({
      code: 'QUALITY_INVALID',
    });
    await expect(
      attachVideoQuality(database, 'primary', 'different', 'owner'),
    ).rejects.toMatchObject({ code: 'QUALITY_DURATION_MISMATCH' });
    await attachVideoQuality(database, 'primary', 'small', 'owner');
    await expect(attachVideoQuality(database, 'primary', 'small', 'owner')).rejects.toMatchObject({
      code: 'QUALITY_ALREADY_EXISTS',
    });
    await detachVideoQuality(database, 'primary', 'small');
    expect((await playableVideoQualities(database, 'primary')).map((item) => item.height)).toEqual([
      1080,
    ]);
    expect(sqlite.prepare("SELECT status FROM media WHERE id='small'").get()).toEqual({
      status: 'ACTIVE',
    });
    sqlite.close();
  });
});

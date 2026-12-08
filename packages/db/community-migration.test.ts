import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const at = '2026-09-18T12:00:00.000Z';

function migrated(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync('packages/db/migrations')
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
    .sort())
    db.exec(readFileSync(`packages/db/migrations/${name}`, 'utf8'));
  return db;
}

function insertUser(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES (?, ?, ?, 1, ?, ?)`,
  ).run(id, id, `${id}@example.invalid`, at, at);
}

function insertPost(db: DatabaseSync, id: string, body: string): void {
  db.prepare(
    `INSERT INTO community_post (id, author_user_id, body, pinned, created_at, updated_at)
     VALUES (?, 'member-1', ?, 0, ?, ?)`,
  ).run(id, body, at, at);
}

describe('community migration', () => {
  it('creates the community feed tables and indexes', () => {
    const db = migrated();
    const objects = (
      db.prepare("SELECT type, name FROM sqlite_master WHERE name LIKE 'community_%'").all() as {
        name: string;
        type: string;
      }[]
    ).map((row) => `${row.type}:${row.name}`);
    expect(objects).toEqual(
      expect.arrayContaining([
        'table:community_post',
        'table:community_reply',
        'index:community_post_feed_idx',
        'index:community_reply_post_time_idx',
      ]),
    );
    const postColumns = (
      db.prepare('PRAGMA table_info(community_post)').all() as { name: string }[]
    ).map((row) => row.name);
    expect(postColumns).toEqual(
      expect.arrayContaining([
        'id',
        'author_user_id',
        'body',
        'pinned',
        'created_at',
        'deleted_at',
      ]),
    );
    const replyColumns = (
      db.prepare('PRAGMA table_info(community_reply)').all() as { name: string }[]
    ).map((row) => row.name);
    expect(replyColumns).toEqual(
      expect.arrayContaining([
        'id',
        'post_id',
        'author_user_id',
        'body',
        'created_at',
        'deleted_at',
      ]),
    );
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    db.close();
  });

  it('enforces body length, pinned flag and foreign keys', () => {
    const db = migrated();
    insertUser(db, 'member-1');
    insertPost(db, 'post-1', 'hello');
    expect(() => insertPost(db, 'post-empty', '')).toThrow();
    expect(() => insertPost(db, 'post-long', 'x'.repeat(2001))).toThrow();
    insertPost(db, 'post-max', 'x'.repeat(2000));
    expect(() =>
      db
        .prepare(
          `INSERT INTO community_post (id, author_user_id, body, pinned, created_at, updated_at)
           VALUES ('post-pin', 'member-1', 'body', 2, ?, ?)`,
        )
        .run(at, at),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO community_post (id, author_user_id, body, pinned, created_at, updated_at)
           VALUES ('post-ghost', 'nobody', 'body', 0, ?, ?)`,
        )
        .run(at, at),
    ).toThrow();
    const reply = db.prepare(
      `INSERT INTO community_reply (id, post_id, author_user_id, body, created_at)
       VALUES (?, ?, 'member-1', ?, ?)`,
    );
    reply.run('reply-1', 'post-1', 'thanks', at);
    expect(() => reply.run('reply-long', 'post-1', 'x'.repeat(1001), at)).toThrow();
    expect(() => reply.run('reply-orphan', 'missing-post', 'body', at)).toThrow();
    db.close();
  });
});

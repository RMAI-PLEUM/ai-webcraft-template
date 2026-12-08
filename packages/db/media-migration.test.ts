import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const at = '2026-09-19T00:00:00.000Z';

function databaseFromEmpty(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  for (const migration of ['packages/db/migrations/0001_baseline.sql']) {
    database.exec(readFileSync(migration, 'utf8'));
  }
  return database;
}

function insertUser(database: DatabaseSync): void {
  database
    .prepare(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ('admin-1', 'Admin', 'admin@example.invalid', 1, ?, ?)`,
    )
    .run(at, at);
}

function insertMedia(database: DatabaseSync): void {
  insertUser(database);
  database
    .prepare(
      `INSERT INTO media
       (id, media_type, provider, status, display_name, created_by_user_id, created_at, updated_at)
       VALUES ('media-1', 'VIDEO', 'R2', 'UPLOADING', 'Course video', 'admin-1', ?, ?)`,
    )
    .run(at, at);
  database
    .prepare(
      `INSERT INTO media_version
       (id, media_id, version_number, provider, status, created_by_user_id, created_at)
       VALUES ('version-1', 'media-1', 1, 'R2', 'UPLOADING', 'admin-1', ?)`,
    )
    .run(at);
}

describe('media migration', () => {
  it('applies migrations 0001 through 0005 to an empty database', () => {
    const database = databaseFromEmpty();
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table'
           AND name IN ('media', 'media_version', 'media_object', 'media_upload_session',
             'course_media_resource', 'media_audit_event') ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { name: 'course_media_resource' },
      { name: 'media' },
      { name: 'media_audit_event' },
      { name: 'media_object' },
      { name: 'media_upload_session' },
      { name: 'media_version' },
    ]);
    database.close();
  });

  it('keeps versions and object identities immutable and unique', () => {
    const database = databaseFromEmpty();
    insertMedia(database);
    database
      .prepare(
        `INSERT INTO media_object
         (id, media_version_id, purpose, provider, storage_bucket, object_key, content_type,
          status, created_at, updated_at)
         VALUES ('object-1', 'version-1', 'MASTER', 'R2', 'master',
          'media/media-1/versions/version-1/source.mp4', 'video/mp4', 'UPLOADING', ?, ?)`,
      )
      .run(at, at);
    expect(() =>
      database
        .prepare("UPDATE media_object SET object_key = 'replacement.mp4' WHERE id = 'object-1'")
        .run(),
    ).toThrow(/immutable/i);
    expect(() =>
      database
        .prepare(
          `INSERT INTO media_object
           (id, media_version_id, purpose, provider, storage_bucket, object_key, content_type,
            status, created_at, updated_at)
           VALUES ('object-2', 'version-1', 'MASTER', 'R2', 'master', 'other.mp4',
            'video/mp4', 'UPLOADING', ?, ?)`,
        )
        .run(at, at),
    ).toThrow(/unique/i);
    database.close();
  });

  it('enforces upload lifecycle and exact media ownership', () => {
    const database = databaseFromEmpty();
    insertMedia(database);
    database
      .prepare(
        `INSERT INTO media_object
         (id, media_version_id, purpose, provider, storage_bucket, object_key, content_type,
          status, created_at, updated_at)
         VALUES ('object-1', 'version-1', 'MASTER', 'R2', 'master', 'source.mp4',
          'video/mp4', 'UPLOADING', ?, ?)`,
      )
      .run(at, at);
    expect(() =>
      database
        .prepare(
          `INSERT INTO media_upload_session
           (id, media_id, media_version_id, media_object_id, upload_type, purpose, status,
            expected_content_type, created_by_user_id, expires_at, last_activity_at, created_at)
           VALUES ('upload-1', 'missing', 'version-1', 'object-1', 'MULTIPART', 'MASTER',
            'CREATED', 'video/mp4', 'admin-1', ?, ?, ?)`,
        )
        .run(at, at, at),
    ).toThrow(/foreign key/i);
    database.close();
  });

  it('makes media audit events append-only', () => {
    const database = databaseFromEmpty();
    insertMedia(database);
    database
      .prepare(
        `INSERT INTO media_audit_event
         (id, actor_user_id, media_id, event_type, reason, occurred_at)
         VALUES ('audit-1', 'admin-1', 'media-1', 'MEDIA_CREATED', 'Initial upload', ?)`,
      )
      .run(at);
    expect(() =>
      database
        .prepare("UPDATE media_audit_event SET reason = 'changed' WHERE id = 'audit-1'")
        .run(),
    ).toThrow(/append-only/i);
    database.close();
  });
});

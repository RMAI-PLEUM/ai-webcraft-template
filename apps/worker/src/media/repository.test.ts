import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import type { AppError } from '../errors';
import {
  activateMediaVersion,
  beginUploadFinalization,
  completeUploadSession,
  createMediaVersion,
  createUploadSession,
  findPlayableVideo,
  findLessonImage,
  archiveMedia,
  getMediaDetail,
  getUploadSession,
  listStaleUploadSessions,
  markUploadFailed,
  requestMasterDeletion,
} from './repository';

const now = '2026-09-19T00:00:00.000Z';

class Prepared {
  private values: SQLInputValue[] = [];

  constructor(private readonly statement: StatementSync) {}

  bind(...values: unknown[]) {
    this.values = values as SQLInputValue[];
    return this;
  }

  async first<T>(): Promise<T | null> {
    return (this.statement.get(...this.values) as T | undefined) ?? null;
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.statement.all(...this.values) as T[] };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    const result = this.statement.run(...this.values);
    return { meta: { changes: Number(result.changes) } };
  }
}

function databaseFromEmpty(): { database: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const migration of ['packages/db/migrations/0001_baseline.sql']) {
    sqlite.exec(readFileSync(migration, 'utf8'));
  }
  const database = {
    batch: async (statements: Prepared[]) =>
      Promise.all(statements.map((statement) => statement.run())),
    prepare: (query: string) => new Prepared(sqlite.prepare(query)),
  } as unknown as D1Database;
  return { database, sqlite };
}

function insertUser(sqlite: DatabaseSync, id: string): void {
  sqlite
    .prepare(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", role)
       VALUES (?, ?, ?, 1, ?, ?, 'admin')`,
    )
    .run(id, id, `${id}@example.invalid`, now, now);
}

async function createVideo(database: D1Database, actorUserId: string) {
  return createMediaVersion(database, {
    actorUserId,
    displayName: 'Private course video',
    mediaType: 'VIDEO',
    objects: [
      { bucket: 'master-staging', contentType: 'video/mp4', purpose: 'MASTER' },
      { bucket: 'delivery-staging', contentType: 'video/mp4', purpose: 'DELIVERY' },
    ],
    originalFilename: 'mutable title.mp4',
    requestId: 'request-1',
    resumeCompatible: false,
  });
}

async function readyAndActivateDelivery(
  database: D1Database,
  actorUserId: string,
  mediaId: string,
  versionId: string,
  masterObjectId: string,
  objectId: string,
) {
  const masterUpload = await createUploadSession(database, {
    actorUserId,
    expectedSizeBytes: 2_000,
    mediaObjectId: masterObjectId,
    providerUploadId: 'test-master-upload',
    requestId: 'request-master-upload',
    uploadType: 'MULTIPART',
  });
  const masterFinalizing = await beginUploadFinalization(
    database,
    masterUpload.uploadSessionId,
    actorUserId,
  );
  await completeUploadSession(database, masterFinalizing, { sizeBytes: 2_000 });
  const upload = await createUploadSession(database, {
    actorUserId,
    expectedSizeBytes: 1_000,
    mediaObjectId: objectId,
    providerUploadId: null,
    requestId: 'request-upload',
    uploadType: 'DIRECT',
  });
  const finalizing = await beginUploadFinalization(database, upload.uploadSessionId, actorUserId);
  await completeUploadSession(database, finalizing, {
    audioCodec: 'aac',
    durationSeconds: 60,
    height: 1080,
    sizeBytes: 1_000,
    videoCodec: 'h264',
    width: 1920,
  });
  await activateMediaVersion(
    database,
    mediaId,
    versionId,
    actorUserId,
    'request-activate',
    'Reviewed delivery is ready',
  );
}

describe('media repository', () => {
  it('protects a current published cover after the draft cover is removed', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const created = await createVideo(database, 'admin-1');
    const master = created.objects.find((object) => object.purpose === 'MASTER')!;
    sqlite.prepare("UPDATE media_object SET status = 'READY' WHERE id = ?").run(master.id);
    sqlite
      .prepare(
        "INSERT INTO course (id,slug,title,status,visibility,created_at,updated_at) VALUES ('course','cover-course','Course','PUBLISHED','UNLISTED',?,?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO course_revision (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at) VALUES ('revision','course',1,'{}','test','admin-1',?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO course_publication (id,course_id,course_revision_id,publication_number,slug,title,description,thumbnail_media_id,visibility,reason,published_by_user_id,published_at) VALUES ('publication','course','revision',1,'cover-course','Course','',?,'UNLISTED','test','admin-1',?)",
      )
      .run(created.mediaId, now);
    sqlite
      .prepare("UPDATE course SET published_publication_id = 'publication' WHERE id = 'course'")
      .run();
    expect((await getMediaDetail(database, created.mediaId)).item.referenceCount).toBe(1);
    await expect(
      archiveMedia(database, {
        actorUserId: 'admin-1',
        mediaId: created.mediaId,
        reason: 'Draft cover was removed',
        requestId: 'cover-test',
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_STILL_REFERENCED' });
    await expect(
      requestMasterDeletion(database, {
        actorUserId: 'admin-1',
        mediaObjectId: master.id,
        reason: 'Draft cover was removed',
        requestId: 'cover-test',
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_STILL_REFERENCED' });
    sqlite.close();
  });
  it('allows only active raster image Delivery objects and protects lesson references', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const created = await createMediaVersion(database, {
      actorUserId: 'admin-1',
      displayName: 'Support image',
      mediaType: 'IMAGE',
      objects: [{ bucket: 'delivery-staging', contentType: 'image/jpeg', purpose: 'DELIVERY' }],
      originalFilename: 'qr.jpg',
      requestId: 'image-test',
      resumeCompatible: false,
    });
    await expect(findLessonImage(database, created.mediaId)).rejects.toMatchObject({
      code: 'IMAGE_NOT_READY',
    });
    sqlite
      .prepare("UPDATE media SET status = 'ACTIVE', active_version_id = ? WHERE id = ?")
      .run(created.versionId, created.mediaId);
    sqlite
      .prepare("UPDATE media_version SET status = 'ACTIVE' WHERE id = ?")
      .run(created.versionId);
    sqlite
      .prepare(
        "UPDATE media_object SET status = 'ACTIVE', size_bytes = 1024 WHERE media_version_id = ?",
      )
      .run(created.versionId);
    await expect(findLessonImage(database, created.mediaId)).resolves.toMatchObject({
      mediaType: 'IMAGE',
      purpose: 'DELIVERY',
      contentType: 'image/jpeg',
    });
    sqlite
      .prepare("UPDATE media_object SET content_type = 'image/svg+xml' WHERE media_version_id = ?")
      .run(created.versionId);
    await expect(findLessonImage(database, created.mediaId)).rejects.toMatchObject({
      code: 'IMAGE_NOT_READY',
    });
    sqlite
      .prepare("UPDATE media_object SET content_type = 'image/jpeg' WHERE media_version_id = ?")
      .run(created.versionId);
    sqlite
      .prepare(
        "INSERT INTO course (id,slug,title,status,visibility,created_at,updated_at) VALUES ('course','image-course','Image course','DRAFT','UNLISTED',?,?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO course_module (id,course_id,title,status,created_at,updated_at) VALUES ('module','course','Module','DRAFT',?,?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO lesson (id,course_id,module_id,slug,title,status,content_json,created_at,updated_at) VALUES ('lesson','course','module','image-lesson','Lesson','DRAFT',?,?,?)",
      )
      .run(
        JSON.stringify([{ type: 'image', mediaId: created.mediaId, alt: 'Support QR' }]),
        now,
        now,
      );
    expect((await getMediaDetail(database, created.mediaId)).item.referenceCount).toBe(1);
    await expect(
      archiveMedia(database, {
        actorUserId: 'admin-1',
        mediaId: created.mediaId,
        reason: 'Attempt to archive referenced image',
        requestId: 'image-test',
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_STILL_REFERENCED' });
    sqlite.close();
  });
  it('creates opaque immutable version paths without labels or PII', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const created = await createVideo(database, 'admin-1');
    expect(created.versionNumber).toBe(1);
    expect(created.objects.map((object) => object.key)).toEqual([
      `media/${created.mediaId}/versions/${created.versionId}/source.mp4`,
      `media/${created.mediaId}/versions/${created.versionId}/delivery.mp4`,
    ]);
    expect(created.objects.some((object) => object.key.includes('mutable'))).toBe(false);
    sqlite.close();
  });

  it('scopes upload sessions to the creating administrator and expected object', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    insertUser(sqlite, 'admin-2');
    const created = await createVideo(database, 'admin-1');
    const master = created.objects.find((object) => object.purpose === 'MASTER')!;
    const session = await createUploadSession(database, {
      actorUserId: 'admin-1',
      expectedSizeBytes: 5_000,
      mediaObjectId: master.id,
      providerUploadId: 'r2-upload-1',
      requestId: 'request-2',
      uploadType: 'MULTIPART',
    });
    await expect(
      getUploadSession(database, session.uploadSessionId, 'admin-2'),
    ).rejects.toMatchObject({
      code: 'UPLOAD_SESSION_NOT_FOUND',
    });
    expect(session.key).toBe(master.key);
    sqlite.close();
  });

  it('never reuses an object key after an upload reaches a failed state', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const created = await createVideo(database, 'admin-1');
    const delivery = created.objects.find((object) => object.purpose === 'DELIVERY')!;
    const upload = await createUploadSession(database, {
      actorUserId: 'admin-1',
      expectedSizeBytes: 1_000,
      mediaObjectId: delivery.id,
      providerUploadId: null,
      requestId: 'request-failed-upload',
      uploadType: 'DIRECT',
    });
    const finalizing = await beginUploadFinalization(database, upload.uploadSessionId, 'admin-1');
    await markUploadFailed(database, finalizing, 'MEDIA_OBJECT_INVALID');
    await expect(
      createUploadSession(database, {
        actorUserId: 'admin-1',
        expectedSizeBytes: 1_000,
        mediaObjectId: delivery.id,
        providerUploadId: null,
        requestId: 'request-retry-same-key',
        uploadType: 'DIRECT',
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_OBJECT_NOT_UPLOADABLE' });
    sqlite.close();
  });

  it('activates only a validated delivery and retains an old delivery for 30 days', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const first = await createVideo(database, 'admin-1');
    const firstMaster = first.objects.find((object) => object.purpose === 'MASTER')!;
    const firstDelivery = first.objects.find((object) => object.purpose === 'DELIVERY')!;
    await readyAndActivateDelivery(
      database,
      'admin-1',
      first.mediaId,
      first.versionId,
      firstMaster.id,
      firstDelivery.id,
    );
    expect((await findPlayableVideo(database, first.mediaId)).versionId).toBe(first.versionId);

    const second = await createMediaVersion(database, {
      actorUserId: 'admin-1',
      mediaId: first.mediaId,
      objects: [
        { bucket: 'master-staging', contentType: 'video/mp4', purpose: 'MASTER' },
        { bucket: 'delivery-staging', contentType: 'video/mp4', purpose: 'DELIVERY' },
      ],
      requestId: 'request-3',
      resumeCompatible: false,
    });
    expect((await findPlayableVideo(database, first.mediaId)).versionId).toBe(first.versionId);
    const secondMaster = second.objects.find((object) => object.purpose === 'MASTER')!;
    const secondDelivery = second.objects.find((object) => object.purpose === 'DELIVERY')!;
    await readyAndActivateDelivery(
      database,
      'admin-1',
      first.mediaId,
      second.versionId,
      secondMaster.id,
      secondDelivery.id,
    );
    expect((await findPlayableVideo(database, first.mediaId)).versionId).toBe(second.versionId);
    const retained = sqlite
      .prepare('SELECT status, retention_eligible_at FROM media_object WHERE id = ?')
      .get(firstDelivery.id) as { retention_eligible_at: string; status: string };
    expect(retained.status).toBe('UNUSED');
    expect(Date.parse(retained.retention_eligible_at)).toBeGreaterThan(
      Date.now() + 29 * 86_400_000,
    );
    const detail = await getMediaDetail(database, first.mediaId);
    expect(detail.versions).toHaveLength(2);
    expect(detail.versions[0]?.resumeCompatible).toBe(false);
    sqlite.close();
  });

  it('detects only expired and inactive multipart sessions', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const created = await createVideo(database, 'admin-1');
    const master = created.objects.find((object) => object.purpose === 'MASTER')!;
    const session = await createUploadSession(database, {
      actorUserId: 'admin-1',
      expectedSizeBytes: 5_000,
      mediaObjectId: master.id,
      providerUploadId: 'r2-upload-1',
      requestId: 'request-4',
      uploadType: 'MULTIPART',
    });
    sqlite
      .prepare(
        `UPDATE media_upload_session SET expires_at = '2026-09-19T01:00:00.000Z',
         last_activity_at = '2026-09-19T01:00:00.000Z' WHERE id = ?`,
      )
      .run(session.uploadSessionId);
    await expect(
      listStaleUploadSessions(database, Date.parse('2026-09-19T02:00:00.000Z')),
    ).resolves.toHaveLength(1);
    sqlite
      .prepare("UPDATE media_upload_session SET status = 'FINALIZING' WHERE id = ?")
      .run(session.uploadSessionId);
    await expect(
      listStaleUploadSessions(database, Date.parse('2026-09-19T02:00:00.000Z')),
    ).resolves.toHaveLength(0);
    sqlite.close();
  });

  it('refuses Master quarantine while Media remains actively referenced', async () => {
    const { database, sqlite } = databaseFromEmpty();
    insertUser(sqlite, 'admin-1');
    const created = await createVideo(database, 'admin-1');
    const master = created.objects.find((object) => object.purpose === 'MASTER')!;
    sqlite.prepare("UPDATE media_object SET status = 'READY' WHERE id = ?").run(master.id);
    sqlite
      .prepare(
        `INSERT INTO course
         (id, slug, title, description, status, visibility, sort_order, created_at, updated_at)
         VALUES ('course-1', 'course-one', 'Course', '', 'DRAFT', 'UNLISTED', 0, ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO course_module
         (id, course_id, title, description, sort_order, status, created_at, updated_at)
         VALUES ('module-1', 'course-1', 'Module', '', 0, 'DRAFT', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO lesson
         (id, course_id, module_id, slug, title, content_json, video_media_id, sort_order,
          status, created_at, updated_at)
         VALUES ('lesson-1', 'course-1', 'module-1', 'lesson', 'Lesson', '[]', ?, 0,
          'DRAFT', ?, ?)`,
      )
      .run(created.mediaId, now, now);
    await expect(
      requestMasterDeletion(database, {
        actorUserId: 'admin-1',
        mediaObjectId: master.id,
        reason: 'Retire unused source after review',
        requestId: 'request-5',
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AppError>>({ code: 'MEDIA_STILL_REFERENCED' }),
    );
    sqlite.close();
  });
});

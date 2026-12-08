import { afterEach, describe, expect, it } from 'vitest';
import { communicationTestDatabase } from '../communication/test-database';
import {
  createCourse,
  createModule,
  createLesson,
  getDraftCourse,
  getPublishedCourse,
  publishCourse,
} from './repository';

const openFixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => {
  for (const f of openFixtures.splice(0)) f.sqlite.close();
});

async function fixture() {
  const f = communicationTestDatabase();
  openFixtures.push(f);
  const time = '2026-09-29T08:00:00.000Z';
  f.sqlite
    .prepare('INSERT INTO "user" (id,name,email,createdAt,updatedAt,role) VALUES (?,?,?,?,?,?)')
    .run('fixture-owner', 'Fixture', 'fixture@example.test', time, time, 'super_admin');
  const audit = {
    actorUserId: 'fixture-owner',
    requestId: 'fixture-request',
    reason: 'Reviewed local fixture content.',
  };
  const id = await createCourse(
    f.database,
    {
      slug: 'publication-fixture',
      title: 'Fixture course',
      description: 'Fixture only',
      sortOrder: 0,
      subtitle: null,
      thumbnailMediaId: null,
      visibility: 'UNLISTED',
    },
    audit,
  );
  const moduleId = await createModule(
    f.database,
    id,
    { description: 'Fixture module', sortOrder: 0, title: 'Module' },
    audit,
  );
  const lessonId = await createLesson(
    f.database,
    id,
    moduleId,
    {
      content: [{ type: 'paragraph', text: 'Preserve this lesson.' }],
      requiredForCompletion: true,
      slug: 'fixture-lesson',
      sortOrder: 0,
      summary: 'Summary',
      title: 'Lesson',
      videoMediaId: null,
    },
    'Preserve this lesson.',
    audit,
  );
  return { ...f, id, moduleId, lessonId };
}

describe('lesson time', () => {
  it('publishes the minutes a teacher set for a lesson without a video', async () => {
    const f = await fixture();
    f.sqlite.prepare('UPDATE lesson SET estimated_minutes = 14 WHERE id = ?').run(f.lessonId);
    expect((await getDraftCourse(f.database, f.id)).modules[0]!.lessons[0]!.estimatedMinutes).toBe(
      14,
    );
    await publishCourse(f.database, f.id, 'Reviewed lesson time.', 'fixture-owner', 'time');
    const published = await getPublishedCourse(f.database, 'publication-fixture');
    expect(published?.modules[0]!.lessons[0]!.estimatedMinutes).toBe(14);
  });
});

describe('atomic publication and authoritative timestamp receipt', () => {
  it('returns the exact persisted timestamp and committed publication/revision', async () => {
    const f = await fixture();
    const result = await publishCourse(
      f.database,
      f.id,
      'Reviewed local fixture publication.',
      'fixture-owner',
      'fixture-publish',
    );
    const publication = f.sqlite
      .prepare('SELECT published_at,publication_number FROM course_publication WHERE course_id=?')
      .get(f.id)!;
    expect(result).toEqual({
      courseRevision: 1,
      publication: 1,
      publishedAt: publication.published_at,
      structuralChange: true,
    });
    const draft = await getDraftCourse(f.database, f.id);
    expect(draft.status).toBe('PUBLISHED');
    expect(draft.publishedAt).toBe(result.publishedAt);
    expect(draft.modules[0]!.lessons[0]!.status).toBe('PUBLISHED');
    const published = await getPublishedCourse(f.database, 'publication-fixture');
    expect(published?.publishedAt).toBe(result.publishedAt);
    expect(published?.modules[0]!.lessons[0]!.content).toEqual([
      { type: 'paragraph', text: 'Preserve this lesson.' },
    ]);
    expect(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM content_audit_event WHERE event_type=?')
        .get('COURSE_STRUCTURAL_REVISION_PUBLISHED')?.n,
    ).toBe(1);
  });

  it('reports a new publication but preserves the structural revision for an unchanged course', async () => {
    const f = await fixture();
    await publishCourse(
      f.database,
      f.id,
      'Reviewed first fixture publication.',
      'fixture-owner',
      'fixture-first',
    );
    const second = await publishCourse(
      f.database,
      f.id,
      'Reviewed second fixture publication.',
      'fixture-owner',
      'fixture-second',
    );
    expect(second).toMatchObject({ courseRevision: 1, publication: 2, structuralChange: false });
    expect(
      f.sqlite
        .prepare(
          'SELECT published_at FROM course_publication WHERE course_id=? AND publication_number=2',
        )
        .get(f.id)?.published_at,
    ).toBe(second.publishedAt);
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM course_revision WHERE course_id=?').get(f.id)?.n,
    ).toBe(1);
  });

  it('does not return a success receipt or retain partial publication if its audit fails', async () => {
    const f = await fixture();
    f.sqlite.exec(
      "CREATE TRIGGER reject_publication_audit BEFORE INSERT ON content_audit_event WHEN NEW.event_type='COURSE_STRUCTURAL_REVISION_PUBLISHED' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END",
    );
    await expect(
      publishCourse(
        f.database,
        f.id,
        'Reviewed local fixture publication.',
        'fixture-owner',
        'fixture-publish',
      ),
    ).rejects.toThrow('fixture audit failure');
    expect(
      f.sqlite.prepare('SELECT status,published_at FROM course WHERE id=?').get(f.id),
    ).toMatchObject({ status: 'DRAFT', published_at: null });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM course_publication').get()?.n).toBe(0);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM course_revision').get()?.n).toBe(0);
  });
});

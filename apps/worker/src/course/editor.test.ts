import { afterEach, describe, expect, it } from 'vitest';
import { communicationTestDatabase } from '../communication/test-database';
import { editorInputSchema, emptyPage, readEditor, saveEditor, type EditorInput } from './editor';
import { archiveContent, getPublishedCourse, publishCourse } from './repository';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.sqlite.close()));
function fixture() {
  const f = communicationTestDatabase();
  fixtures.push(f);
  const now = new Date().toISOString();
  f.sqlite
    .prepare('INSERT INTO "user"(id,name,email,role,createdAt,updatedAt) VALUES(?,?,?,?,?,?)')
    .run('editor-owner', 'Fixture', 'owner@example.test', 'super_admin', now, now);
  return f;
}
function input(): EditorInput {
  const id = crypto.randomUUID(),
    moduleId = crypto.randomUUID();
  return {
    revision: null,
    pageContent: structuredClone(emptyPage),
    course: {
      id,
      slug: `course-${id}`,
      title: 'Fixture course',
      subtitle: 'Fixture only',
      description: 'Description',
      visibility: 'LISTED',
      thumbnailMediaId: null,
      modules: [
        {
          id: moduleId,
          title: 'Module',
          description: '',
          lessons: [
            {
              id: crypto.randomUUID(),
              moduleId,
              slug: 'lesson',
              title: 'Lesson',
              summary: '',
              content: [{ type: 'paragraph', text: 'Private lesson' }],
              videoMediaId: null,
              requiredForCompletion: true,
            },
          ],
        },
      ],
    },
  };
}
const save = (f: ReturnType<typeof fixture>, value: EditorInput) =>
  saveEditor(f.database, value, 'editor-owner', 'test-request');
describe('LMS Next editor: real draft data, legacy compatibility and atomic writes', () => {
  it('does not archive a course if another editor has changed it', async () => {
    const f = fixture(),
      saved = await save(f, input());
    f.sqlite.prepare('UPDATE course SET title=? WHERE id=?').run('Newer title', saved.course.id);
    await expect(
      archiveContent(
        f.database,
        saved.course.id,
        { id: saved.course.id, type: 'COURSE' },
        { actorUserId: 'editor-owner', requestId: 'test', reason: 'Reviewed local archive' },
        saved.revision,
      ),
    ).rejects.toThrow();
    expect((await readEditor(f.database, saved.course.id)).course).toMatchObject({
      title: 'Newer title',
      status: 'DRAFT',
    });
  });
  it('validates empty titles, duplicate IDs and unsafe links before writing', () => {
    const value = input();
    value.course.title = ' ';
    expect(editorInputSchema.safeParse(value).success).toBe(false);
    value.course.title = 'Valid';
    value.course.modules.push(value.course.modules[0]!);
    expect(editorInputSchema.safeParse(value).success).toBe(false);
    const invalid = input();
    invalid.course.modules[0]!.lessons[0]!.content = [
      { type: 'link', text: 'bad', url: 'javascript:alert(1)' },
    ];
    expect(editorInputSchema.safeParse(invalid).success).toBe(false);
  });
  it('accepts the short IDs of the sample courses', () => {
    const value = input();
    value.course.id = 'c-voice';
    for (const [m, module] of value.course.modules.entries()) {
      module.id = `c-voice-m${m + 1}`;
      for (const [l, lesson] of module.lessons.entries()) {
        lesson.id = `c-voice-l${m + 1}${l + 1}`;
        lesson.moduleId = module.id;
      }
    }
    expect(editorInputSchema.safeParse(value).success).toBe(true);
  });
  it('creates once on save, preserves IDs, and rejects a replayed new-course request', async () => {
    const f = fixture(),
      value = input();
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM course').get()?.n).toBe(0);
    const saved = await save(f, value);
    expect(saved.course.id).toBe(value.course.id);
    expect(saved.course.modules[0]!.lessons[0]!.id).toBe(value.course.modules[0]!.lessons[0]!.id);
    await expect(save(f, value)).rejects.toMatchObject({ code: 'EDITOR_CONFLICT' });
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM course').get()?.n).toBe(1);
  });
  it('keeps published content unchanged until an explicit publication and supports legacy publish', async () => {
    const f = fixture(),
      value = input();
    value.pageContent.benefits = [
      { id: 'benefit', title: 'Published benefit', description: 'Public description' },
    ];
    await save(f, value);
    await expect(getPublishedCourse(f.database, value.course.slug)).rejects.toMatchObject({
      code: 'COURSE_NOT_FOUND',
    });
    await publishCourse(
      f.database,
      value.course.id,
      'Publish fixture content',
      'editor-owner',
      'test',
    );
    const published = await getPublishedCourse(f.database, value.course.slug);
    const loaded = await readEditor(f.database, value.course.id);
    loaded.course.title = 'New draft title';
    loaded.pageContent.benefits[0]!.title = 'Private draft benefit';
    const next = await save(f, editorInputSchema.parse(loaded));
    expect((await getPublishedCourse(f.database, value.course.slug))?.title).toBe(published?.title);
    const page = f.sqlite
      .prepare(
        'SELECT p.content_json FROM course c JOIN course_editor_published_page p ON p.publication_id=c.published_publication_id WHERE c.id=?',
      )
      .get(value.course.id);
    expect(JSON.parse(String(page?.content_json)).benefits[0].title).toBe('Published benefit');
    await publishCourse(
      f.database,
      value.course.id,
      'Reviewed new draft content',
      'editor-owner',
      'test',
      next.revision,
    );
    expect((await getPublishedCourse(f.database, value.course.slug))?.title).toBe(
      'New draft title',
    );
  });
  it('rejects stale edits including updates made by the original editor', async () => {
    const f = fixture(),
      saved = await save(f, input());
    f.sqlite
      .prepare('UPDATE lesson SET title=? WHERE id=?')
      .run('Legacy editor change', saved.course.modules[0]!.lessons[0]!.id);
    saved.course.title = 'Stale title';
    await expect(save(f, editorInputSchema.parse(saved))).rejects.toMatchObject({
      code: 'EDITOR_CONFLICT',
    });
    expect((await readEditor(f.database, saved.course.id)).course.title).toBe('Fixture course');
    expect(
      (await readEditor(f.database, saved.course.id)).course.modules[0]!.lessons[0]!.title,
    ).toBe('Legacy editor change');
    await expect(
      publishCourse(
        f.database,
        saved.course.id,
        'Stale publish attempt',
        'editor-owner',
        'test',
        saved.revision,
      ),
    ).rejects.toThrow();
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM course_publication').get()?.n).toBe(0);
  });
  it('rolls back course, children and page if the audit write fails', async () => {
    const f = fixture(),
      saved = await save(f, input());
    f.sqlite.exec(
      "CREATE TRIGGER fail_editor_audit BEFORE INSERT ON content_audit_event WHEN NEW.event_type='NEXT_EDITOR_DRAFT_SAVED' BEGIN SELECT RAISE(ABORT,'test failure'); END",
    );
    saved.course.title = 'Should rollback';
    saved.course.modules = [];
    await expect(save(f, editorInputSchema.parse(saved))).rejects.toThrow('test failure');
    const unchanged = await readEditor(f.database, saved.course.id);
    expect(unchanged.revision).toBe(saved.revision);
    expect(unchanged.course.title).toBe('Fixture course');
    expect(unchanged.course.modules).toHaveLength(1);
  });
  it('archives removed lessons without deleting their stable records or previous publication', async () => {
    const f = fixture(),
      value = input();
    await save(f, value);
    await publishCourse(
      f.database,
      value.course.id,
      'Publish fixture content',
      'editor-owner',
      'test',
    );
    const loaded = await readEditor(f.database, value.course.id),
      lessonId = loaded.course.modules[0]!.lessons[0]!.id;
    loaded.course.modules[0]!.lessons = [];
    await save(f, editorInputSchema.parse(loaded));
    expect(f.sqlite.prepare('SELECT status FROM lesson WHERE id=?').get(lessonId)?.status).toBe(
      'ARCHIVED',
    );
    expect(
      (await getPublishedCourse(f.database, value.course.slug))?.modules[0]!.lessons[0]!.id,
    ).toBe(lessonId);
  });
  it('rejects cross-course identifiers and media that bypasses the upload validation', async () => {
    const f = fixture(),
      a = await save(f, input()),
      b = await save(f, input());
    const stolen = editorInputSchema.parse(b);
    stolen.course.modules = a.course.modules;
    await expect(save(f, stolen)).rejects.toMatchObject({ code: 'EDITOR_CONFLICT' });
    expect((await readEditor(f.database, a.course.id)).course.modules).toHaveLength(1);
    const invalid = editorInputSchema.parse(a);
    invalid.course.modules[0]!.lessons[0]!.videoMediaId = 'unvalidated';
    await expect(save(f, invalid)).rejects.toMatchObject({ code: 'INVALID_LESSON_ATTACHMENT' });
    invalid.course.modules[0]!.lessons[0]!.videoMediaId = null;
    invalid.course.thumbnailMediaId = 'missing-image';
    await expect(save(f, invalid)).rejects.toMatchObject({ code: 'INVALID_IMAGE' });
  });
});

import type { CourseTree } from '@lms/contracts';
import { z } from 'zod';
import { AppError } from '../errors';
import { contentPlainText, lessonContentSchema, slugSchema } from './model';
import { getDraftCourse } from './repository';
import { recordIdSchema } from '../ids';

export const pageContentSchema = z.object({
  benefits: z
    .array(
      z.object({
        id: z.string().max(120),
        title: z.string().trim().min(1).max(300),
        description: z.string().trim().min(1).max(5000),
      }),
    )
    .max(24),
  audience: z.array(z.string().trim().min(1).max(2000)).max(24),
  notFor: z.array(z.string().trim().min(1).max(2000)).max(24),
  faq: z
    .array(
      z.object({
        id: z.string().max(120),
        question: z.string().trim().min(1).max(500),
        answer: z.string().trim().min(1).max(5000),
      }),
    )
    .max(24),
});
export const emptyPage = { benefits: [], audience: [], notFor: [], faq: [] };
const lessonSchema = z.object({
  id: recordIdSchema,
  moduleId: recordIdSchema,
  slug: slugSchema,
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(1000),
  content: lessonContentSchema,
  requiredForCompletion: z.boolean(),
  videoMediaId: z.string().max(120).nullable(),
});
export const editorInputSchema = z
  .object({
    revision: z.number().int().min(0).nullable(),
    course: z.object({
      id: recordIdSchema,
      slug: slugSchema,
      title: z.string().trim().min(1).max(160),
      subtitle: z.string().trim().max(240).nullable(),
      description: z.string().max(20000),
      visibility: z.enum(['LISTED', 'UNLISTED']),
      thumbnailMediaId: z.string().max(120).nullable(),
      modules: z
        .array(
          z.object({
            id: recordIdSchema,
            title: z.string().trim().min(1).max(160),
            description: z.string().max(5000),
            lessons: z.array(lessonSchema).max(500),
          }),
        )
        .max(100),
    }),
    pageContent: pageContentSchema,
  })
  .superRefine((input, ctx) => {
    const ids = input.course.modules.flatMap((m) => [m.id, ...m.lessons.map((l) => l.id)]);
    const slugs = input.course.modules.flatMap((m) => m.lessons.map((l) => l.slug));
    if (slugs.length > 500)
      ctx.addIssue({ code: 'custom', message: 'A course may contain at most 500 lessons' });
    if (
      new Set(ids).size !== ids.length ||
      new Set(slugs).size !== slugs.length ||
      input.course.modules.some((m) => m.lessons.some((l) => l.moduleId !== m.id))
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Duplicate or mismatched lesson/module identifiers',
      });
    }
  });
export type EditorInput = z.infer<typeof editorInputSchema>;

export async function readEditor(db: D1Database, id: string) {
  const version = await db
    .prepare('SELECT revision FROM course_editor_revision WHERE course_id=?')
    .bind(id)
    .first<{ revision: number }>();
  const course = await getDraftCourse(db, id);
  const page = await db
    .prepare('SELECT content_json FROM course_editor_page WHERE course_id=?')
    .bind(id)
    .first<{ content_json: string }>();
  if (!version)
    throw new AppError(
      'EDITOR_MIGRATION_REQUIRED',
      'Course editor is not configured',
      503,
      'invariant',
    );
  const after = await db
    .prepare('SELECT revision FROM course_editor_revision WHERE course_id=?')
    .bind(id)
    .first<{ revision: number }>();
  if (after?.revision !== version.revision)
    throw new AppError(
      'EDITOR_CONFLICT',
      'Course changed while loading. Please reload.',
      409,
      'invariant',
    );
  return {
    course: {
      ...course,
      modules: course.modules
        .filter((m) => m.status !== 'ARCHIVED')
        .map((m) => ({ ...m, lessons: m.lessons.filter((l) => l.status !== 'ARCHIVED') })),
    },
    revision: version.revision,
    pageContent: page ? pageContentSchema.parse(JSON.parse(page.content_json)) : emptyPage,
  };
}

export async function saveEditor(
  db: D1Database,
  input: EditorInput,
  actor: string,
  requestId: string,
) {
  const { course: next, revision } = input;
  const existing = await db
    .prepare('SELECT id, status, slug FROM course WHERE id=?')
    .bind(next.id)
    .first<{ id: string; status: string; slug: string }>();
  if (existing?.status === 'ARCHIVED')
    throw new AppError('COURSE_ARCHIVED', 'Archived courses cannot be edited', 409, 'invariant');
  if (Boolean(existing) !== (revision !== null))
    throw new AppError(
      'EDITOR_CONFLICT',
      'ข้อมูลคอร์สเปลี่ยนแล้ว กรุณาโหลดใหม่ก่อนบันทึก',
      409,
      'invariant',
    );
  if (existing && existing.slug !== next.slug)
    throw new AppError(
      'COURSE_SLUG_IMMUTABLE',
      'Course links cannot be changed',
      400,
      'validation',
    );
  const before: CourseTree | null = existing ? await getDraftCourse(db, next.id) : null;
  const allModules = before?.modules ?? [];
  const allLessons = allModules.flatMap((m) => m.lessons);
  // Media is attached only through the existing validated media workflow.
  for (const m of next.modules) {
    const oldModule = allModules.find((old) => old.id === m.id);
    if (oldModule?.status === 'ARCHIVED')
      throw new AppError(
        'CONTENT_ARCHIVED',
        'Archived modules cannot be restored here',
        409,
        'invariant',
      );
    for (const l of m.lessons) {
      const old = allLessons.find((old) => old.id === l.id);
      if (
        old?.status === 'ARCHIVED' ||
        (old && old.moduleId !== m.id) ||
        l.videoMediaId !== (old?.videoMediaId ?? null)
      )
        throw new AppError(
          'INVALID_LESSON_ATTACHMENT',
          'Use the media attachment workflow',
          400,
          'validation',
        );
    }
  }
  const images = new Set(
    next.modules.flatMap((m) =>
      m.lessons.flatMap((l) => l.content.flatMap((b) => (b.type === 'image' ? [b.mediaId] : []))),
    ),
  );
  if (next.thumbnailMediaId) images.add(next.thumbnailMediaId);
  for (const id of images) {
    const image = await db
      .prepare(
        "SELECT id FROM media WHERE id=? AND media_type='IMAGE' AND status='ACTIVE' AND active_version_id IS NOT NULL",
      )
      .bind(id)
      .first();
    if (!image)
      throw new AppError(
        'INVALID_IMAGE',
        'เลือกรูปภาพที่อัปโหลดและเปิดใช้งานแล้ว',
        400,
        'validation',
      );
  }
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (existing) {
    // CHECK rolls back the complete D1 batch if another editor (including legacy)
    // has changed any course/module/lesson since this screen was loaded.
    statements.push(
      db
        .prepare(
          'UPDATE course_editor_revision SET revision=CASE WHEN revision=? THEN revision ELSE -1 END WHERE course_id=?',
        )
        .bind(revision, next.id),
    );
    statements.push(
      db
        .prepare(
          'UPDATE course SET title=?, subtitle=?, description=?, visibility=?, thumbnail_media_id=?, updated_at=? WHERE id=?',
        )
        .bind(
          next.title,
          next.subtitle,
          next.description,
          next.visibility,
          next.thumbnailMediaId,
          now,
          next.id,
        ),
    );
  } else {
    statements.push(
      db
        .prepare(
          "INSERT INTO course(id,slug,title,subtitle,description,thumbnail_media_id,status,visibility,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,'DRAFT',?,0,?,?)",
        )
        .bind(
          next.id,
          next.slug,
          next.title,
          next.subtitle,
          next.description,
          next.thumbnailMediaId,
          next.visibility,
          now,
          now,
        ),
    );
  }
  next.modules.forEach((m, i) => {
    if (allModules.some((old) => old.id === m.id))
      statements.push(
        db
          .prepare(
            'UPDATE course_module SET title=?,description=?,sort_order=?,updated_at=? WHERE id=? AND course_id=?',
          )
          .bind(m.title, m.description, i, now, m.id, next.id),
      );
    else
      statements.push(
        db
          .prepare(
            "INSERT INTO course_module(id,course_id,title,description,sort_order,status,created_at,updated_at) VALUES(?,?,?,?,?,'DRAFT',?,?)",
          )
          .bind(m.id, next.id, m.title, m.description, i, now, now),
      );
    m.lessons.forEach((l, j) => {
      const values = [
        l.slug,
        l.title,
        l.summary,
        JSON.stringify(l.content),
        contentPlainText(l.content),
        j,
        l.requiredForCompletion ? 1 : 0,
        now,
      ];
      if (allLessons.some((old) => old.id === l.id))
        statements.push(
          db
            .prepare(
              'UPDATE lesson SET slug=?,title=?,summary=?,content_json=?,content_plain_text=?,sort_order=?,required_for_completion=?,updated_at=? WHERE id=? AND course_id=?',
            )
            .bind(...values, l.id, next.id),
        );
      else
        statements.push(
          db
            .prepare(
              "INSERT INTO lesson(slug,title,summary,content_json,content_plain_text,sort_order,required_for_completion,updated_at,id,course_id,module_id,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'DRAFT',?)",
            )
            .bind(...values, l.id, next.id, m.id, now),
        );
    });
  });
  const moduleIds = new Set(next.modules.map((m) => m.id));
  const lessonIds = new Set(next.modules.flatMap((m) => m.lessons.map((l) => l.id)));
  for (const l of allLessons.filter((l) => l.status !== 'ARCHIVED' && !lessonIds.has(l.id)))
    statements.push(
      db
        .prepare(
          "UPDATE lesson SET status='ARCHIVED',archived_at=?,updated_at=? WHERE id=? AND course_id=?",
        )
        .bind(now, now, l.id, next.id),
    );
  for (const m of allModules.filter((m) => m.status !== 'ARCHIVED' && !moduleIds.has(m.id)))
    statements.push(
      db
        .prepare(
          "UPDATE course_module SET status='ARCHIVED',archived_at=?,updated_at=? WHERE id=? AND course_id=?",
        )
        .bind(now, now, m.id, next.id),
    );
  statements.push(
    db
      .prepare(
        'INSERT INTO course_editor_page(course_id,content_json) VALUES(?,?) ON CONFLICT(course_id) DO UPDATE SET content_json=excluded.content_json',
      )
      .bind(next.id, JSON.stringify(input.pageContent)),
  );
  statements.push(
    db
      .prepare(
        "INSERT INTO content_audit_event(id,actor_user_id,course_id,entity_type,entity_id,event_type,metadata_json,request_id,occurred_at) VALUES(?,?,?,'COURSE',?,'NEXT_EDITOR_DRAFT_SAVED',?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        actor,
        next.id,
        next.id,
        JSON.stringify({
          removedModules: allModules
            .filter((m) => m.status !== 'ARCHIVED' && !moduleIds.has(m.id))
            .map((m) => m.id),
          removedLessons: allLessons
            .filter((l) => l.status !== 'ARCHIVED' && !lessonIds.has(l.id))
            .map((l) => l.id),
        }),
        requestId,
        now,
      ),
  );
  try {
    await db.batch(statements);
  } catch (error) {
    if (error instanceof Error && /CHECK constraint|UNIQUE constraint/i.test(error.message))
      throw new AppError(
        'EDITOR_CONFLICT',
        'มีข้อมูลเปลี่ยนหรือชื่อ URL ซ้ำ กรุณาโหลดคอร์สใหม่ก่อนบันทึก',
        409,
        'invariant',
      );
    throw error;
  }
  return readEditor(db, next.id);
}

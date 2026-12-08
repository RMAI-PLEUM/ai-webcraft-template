import type {
  CourseLesson,
  CourseModule,
  CourseTree,
  LessonContentBlock,
  PublishedCourseTree,
} from '@lms/contracts';

import { AppError } from '../errors';
import { lessonContentSchema, structuralShape, structureChanged } from './model';

interface CourseRow {
  description: string;
  id: string;
  published_at: string | null;
  slug: string;
  sort_order: number;
  status: CourseTree['status'];
  subtitle: string | null;
  thumbnail_media_id: string | null;
  title: string;
  visibility: CourseTree['visibility'];
}

interface ModuleRow {
  course_id?: string;
  description: string;
  id: string;
  sort_order: number;
  status: CourseModule['status'];
  title: string;
}

interface LessonRow {
  content_json: string;
  estimated_minutes?: number | null;
  id: string;
  module_id: string;
  required_for_completion: number;
  slug: string;
  sort_order: number;
  status: CourseLesson['status'];
  summary: string;
  title: string;
  video_media_id: string | null;
  /** Only the published snapshot reads this, from the video's active version. */
  video_duration_seconds?: number | null;
}

interface PublicationRow extends CourseRow {
  course_revision: number;
  publication: number;
  publication_id: string;
}

export interface AuditInput {
  actorUserId: string;
  courseId: string;
  entityId: string;
  entityType: 'COURSE' | 'LESSON' | 'MODULE' | 'PUBLICATION';
  eventType: string;
  metadata?: Record<string, unknown>;
  reason?: string;
  requestId: string;
}

export interface CourseCreateInput {
  description: string;
  slug: string;
  sortOrder: number;
  subtitle: string | null;
  thumbnailMediaId: string | null;
  title: string;
  visibility: CourseTree['visibility'];
}

export type CourseUpdateInput = Omit<CourseCreateInput, 'slug'>;

export interface ModuleInput {
  description: string;
  sortOrder: number;
  title: string;
}

export interface LessonInput {
  content: LessonContentBlock[];
  requiredForCompletion: boolean;
  slug: string;
  sortOrder: number;
  summary: string;
  title: string;
  videoMediaId: string | null;
}

export type LessonUpdateInput = Omit<LessonInput, 'videoMediaId'>;

function parseContent(json: string): LessonContentBlock[] {
  const parsed = lessonContentSchema.safeParse(JSON.parse(json));
  if (!parsed.success) {
    throw new AppError('CONTENT_CORRUPT', 'Stored lesson content is invalid', 500, 'invariant');
  }
  return parsed.data;
}

function lessonFromRow(row: LessonRow): CourseLesson {
  return {
    content: parseContent(row.content_json),
    ...(row.estimated_minutes ? { estimatedMinutes: row.estimated_minutes } : {}),
    id: row.id,
    moduleId: row.module_id,
    requiredForCompletion: row.required_for_completion === 1,
    slug: row.slug,
    sortOrder: row.sort_order,
    status: row.status,
    summary: row.summary,
    title: row.title,
    videoMediaId: row.video_media_id,
    ...(row.video_duration_seconds ? { videoDurationSeconds: row.video_duration_seconds } : {}),
  };
}

function treeFromRows(
  course: CourseRow,
  moduleRows: ModuleRow[],
  lessonRows: LessonRow[],
): CourseTree {
  const lessons = lessonRows.map(lessonFromRow);
  return {
    description: course.description,
    id: course.id,
    modules: moduleRows.map((module) => ({
      description: module.description,
      id: module.id,
      lessons: lessons.filter((lesson) => lesson.moduleId === module.id),
      sortOrder: module.sort_order,
      status: module.status,
      title: module.title,
    })),
    publishedAt: course.published_at,
    slug: course.slug,
    status: course.status,
    subtitle: course.subtitle,
    thumbnailMediaId: course.thumbnail_media_id,
    title: course.title,
    visibility: course.visibility,
  };
}

function auditStatement(database: D1Database, input: AuditInput): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO content_audit_event
       (id, actor_user_id, course_id, entity_type, entity_id, event_type, reason,
        metadata_json, request_id, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorUserId,
      input.courseId,
      input.entityType,
      input.entityId,
      input.eventType,
      input.reason ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.requestId,
      new Date().toISOString(),
    );
}

async function requireCourse(database: D1Database, courseId: string): Promise<CourseRow> {
  const course = await database
    .prepare('SELECT * FROM course WHERE id = ?')
    .bind(courseId)
    .first<CourseRow>();
  if (!course) throw new AppError('COURSE_NOT_FOUND', 'Course not found', 404, 'validation');
  return course;
}

function ensureAuthorable(course: CourseRow): void {
  if (course.status === 'ARCHIVED') {
    throw new AppError('COURSE_ARCHIVED', 'Archived courses cannot be edited', 409, 'invariant');
  }
}

export async function listCourses(database: D1Database): Promise<CourseRow[]> {
  const result = await database
    .prepare('SELECT * FROM course ORDER BY sort_order, updated_at DESC')
    .all<CourseRow>();
  return result.results;
}

export async function getDraftCourse(database: D1Database, courseId: string): Promise<CourseTree> {
  const course = await requireCourse(database, courseId);
  const [modules, lessons] = await Promise.all([
    database
      .prepare('SELECT * FROM course_module WHERE course_id = ? ORDER BY sort_order, created_at')
      .bind(courseId)
      .all<ModuleRow>(),
    database
      .prepare(
        'SELECT * FROM lesson WHERE course_id = ? ORDER BY module_id, sort_order, created_at',
      )
      .bind(courseId)
      .all<LessonRow>(),
  ]);
  return treeFromRows(course, modules.results, lessons.results);
}

export async function createCourse(
  database: D1Database,
  input: CourseCreateInput,
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await database.batch([
      database
        .prepare(
          `INSERT INTO course
           (id, slug, title, subtitle, description, thumbnail_media_id, status, visibility,
            sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?)`,
        )
        .bind(
          id,
          input.slug,
          input.title,
          input.subtitle,
          input.description,
          input.thumbnailMediaId,
          input.visibility,
          input.sortOrder,
          now,
          now,
        ),
      auditStatement(database, {
        ...audit,
        courseId: id,
        entityId: id,
        entityType: 'COURSE',
        eventType: 'COURSE_CREATED',
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('unique')) {
      throw new AppError('COURSE_SLUG_TAKEN', 'Course slug is already in use', 409, 'invariant');
    }
    throw error;
  }
  return id;
}

export async function updateCourse(
  database: D1Database,
  courseId: string,
  input: CourseUpdateInput,
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<void> {
  ensureAuthorable(await requireCourse(database, courseId));
  await database.batch([
    database
      .prepare(
        `UPDATE course SET title = ?, subtitle = ?, description = ?, thumbnail_media_id = ?,
         visibility = ?, sort_order = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(
        input.title,
        input.subtitle,
        input.description,
        input.thumbnailMediaId,
        input.visibility,
        input.sortOrder,
        new Date().toISOString(),
        courseId,
      ),
    auditStatement(database, {
      ...audit,
      courseId,
      entityId: courseId,
      entityType: 'COURSE',
      eventType: 'COURSE_UPDATED',
    }),
  ]);
}

export async function createModule(
  database: D1Database,
  courseId: string,
  input: ModuleInput,
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<string> {
  ensureAuthorable(await requireCourse(database, courseId));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `INSERT INTO course_module
         (id, course_id, title, description, sort_order, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?)`,
      )
      .bind(id, courseId, input.title, input.description, input.sortOrder, now, now),
    auditStatement(database, {
      ...audit,
      courseId,
      entityId: id,
      entityType: 'MODULE',
      eventType: 'MODULE_CREATED',
    }),
  ]);
  return id;
}

export async function updateModule(
  database: D1Database,
  courseId: string,
  moduleId: string,
  input: ModuleInput,
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<void> {
  ensureAuthorable(await requireCourse(database, courseId));
  const result = await database
    .prepare(
      `UPDATE course_module SET title = ?, description = ?, sort_order = ?, updated_at = ?
       WHERE id = ? AND course_id = ? AND status != 'ARCHIVED'`,
    )
    .bind(
      input.title,
      input.description,
      input.sortOrder,
      new Date().toISOString(),
      moduleId,
      courseId,
    )
    .run();
  if (!result.meta.changes)
    throw new AppError('MODULE_NOT_FOUND', 'Module not found', 404, 'validation');
  await auditStatement(database, {
    ...audit,
    courseId,
    entityId: moduleId,
    entityType: 'MODULE',
    eventType: 'MODULE_UPDATED',
  }).run();
}

export async function createLesson(
  database: D1Database,
  courseId: string,
  moduleId: string,
  input: LessonInput,
  plainText: string,
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<string> {
  ensureAuthorable(await requireCourse(database, courseId));
  const module = await database
    .prepare("SELECT id FROM course_module WHERE id = ? AND course_id = ? AND status != 'ARCHIVED'")
    .bind(moduleId, courseId)
    .first();
  if (!module) throw new AppError('MODULE_NOT_FOUND', 'Module not found', 404, 'validation');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await database.batch([
      database
        .prepare(
          `INSERT INTO lesson
           (id, course_id, module_id, slug, title, summary, content_json, content_plain_text,
            video_media_id, sort_order, required_for_completion, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`,
        )
        .bind(
          id,
          courseId,
          moduleId,
          input.slug,
          input.title,
          input.summary,
          JSON.stringify(input.content),
          plainText,
          input.videoMediaId,
          input.sortOrder,
          input.requiredForCompletion ? 1 : 0,
          now,
          now,
        ),
      auditStatement(database, {
        ...audit,
        courseId,
        entityId: id,
        entityType: 'LESSON',
        eventType: 'LESSON_CREATED',
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('unique')) {
      throw new AppError('LESSON_SLUG_TAKEN', 'Lesson slug is already in use', 409, 'invariant');
    }
    throw error;
  }
  return id;
}

export async function updateLesson(
  database: D1Database,
  courseId: string,
  lessonId: string,
  input: LessonUpdateInput,
  plainText: string,
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<void> {
  ensureAuthorable(await requireCourse(database, courseId));
  const existing = await database
    .prepare(
      'SELECT status, slug, required_for_completion FROM lesson WHERE id = ? AND course_id = ?',
    )
    .bind(lessonId, courseId)
    .first<{
      required_for_completion: number;
      slug: string;
      status: CourseLesson['status'];
    }>();
  if (!existing || existing.status === 'ARCHIVED') {
    throw new AppError('LESSON_NOT_FOUND', 'Lesson not found', 404, 'validation');
  }
  if (existing.status === 'PUBLISHED' && input.slug !== existing.slug) {
    throw new AppError(
      'LESSON_SLUG_IMMUTABLE',
      'A published lesson slug cannot be changed',
      409,
      'invariant',
    );
  }
  const requirementChanged =
    existing.required_for_completion !== (input.requiredForCompletion ? 1 : 0);
  await database.batch([
    database
      .prepare(
        `UPDATE lesson SET slug = ?, title = ?, summary = ?, content_json = ?,
         content_plain_text = ?, sort_order = ?, required_for_completion = ?,
         updated_at = ? WHERE id = ? AND course_id = ?`,
      )
      .bind(
        input.slug,
        input.title,
        input.summary,
        JSON.stringify(input.content),
        plainText,
        input.sortOrder,
        input.requiredForCompletion ? 1 : 0,
        new Date().toISOString(),
        lessonId,
        courseId,
      ),
    auditStatement(database, {
      ...audit,
      courseId,
      entityId: lessonId,
      entityType: 'LESSON',
      eventType: requirementChanged ? 'LESSON_REQUIREMENT_CHANGED' : 'LESSON_UPDATED',
      ...(requirementChanged
        ? {
            metadata: {
              fromRequired: existing.required_for_completion === 1,
              toRequired: input.requiredForCompletion,
            },
          }
        : {}),
    }),
  ]);
}

async function reorderEntities(
  database: D1Database,
  courseId: string,
  entity: 'lesson' | 'module',
  ids: string[],
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
  moduleId?: string,
): Promise<void> {
  ensureAuthorable(await requireCourse(database, courseId));
  const table = entity === 'module' ? 'course_module' : 'lesson';
  const scope = entity === 'module' ? 'course_id = ?' : 'course_id = ? AND module_id = ?';
  const bindings = entity === 'module' ? [courseId] : [courseId, moduleId];
  const current = await database
    .prepare(`SELECT id FROM ${table} WHERE ${scope} AND status != 'ARCHIVED' ORDER BY sort_order`)
    .bind(...bindings)
    .all<{ id: string }>();
  const expected = current.results.map((row) => row.id).sort();
  const received = [...new Set(ids)].sort();
  if (expected.length !== ids.length || JSON.stringify(expected) !== JSON.stringify(received)) {
    throw new AppError(
      'REORDER_SET_INVALID',
      'Reorder must contain every active item exactly once',
      400,
      'validation',
    );
  }
  await database.batch([
    ...ids.map((id, index) =>
      database
        .prepare(
          `UPDATE ${table} SET sort_order = ?, updated_at = ? WHERE id = ? AND course_id = ?`,
        )
        .bind(index, new Date().toISOString(), id, courseId),
    ),
    auditStatement(database, {
      ...audit,
      courseId,
      entityId: moduleId ?? courseId,
      entityType: entity === 'module' ? 'COURSE' : 'MODULE',
      eventType: entity === 'module' ? 'MODULES_REORDERED' : 'LESSONS_REORDERED',
      metadata: { ids },
    }),
  ]);
}

export async function reorderModules(
  database: D1Database,
  courseId: string,
  ids: string[],
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<void> {
  await reorderEntities(database, courseId, 'module', ids, audit);
}

export async function reorderLessons(
  database: D1Database,
  courseId: string,
  moduleId: string,
  ids: string[],
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
): Promise<void> {
  await reorderEntities(database, courseId, 'lesson', ids, audit, moduleId);
}

export async function archiveContent(
  database: D1Database,
  courseId: string,
  target: { id: string; type: 'COURSE' | 'LESSON' | 'MODULE' },
  audit: Omit<AuditInput, 'courseId' | 'entityId' | 'entityType' | 'eventType'>,
  editorRevision?: number,
): Promise<void> {
  const course = await requireCourse(database, courseId);
  ensureAuthorable(course);
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (editorRevision !== undefined)
    statements.push(
      database
        .prepare(
          'UPDATE course_editor_revision SET revision=CASE WHEN revision=? THEN revision ELSE -1 END WHERE course_id=?',
        )
        .bind(editorRevision, courseId),
    );
  if (target.type === 'COURSE') {
    statements.push(
      database
        .prepare(
          "UPDATE course SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE id = ?",
        )
        .bind(now, now, courseId),
      database
        .prepare(
          "UPDATE course_module SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE course_id = ? AND status != 'ARCHIVED'",
        )
        .bind(now, now, courseId),
      database
        .prepare(
          "UPDATE lesson SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE course_id = ? AND status != 'ARCHIVED'",
        )
        .bind(now, now, courseId),
    );
  } else if (target.type === 'MODULE') {
    statements.push(
      database
        .prepare(
          "UPDATE course_module SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE id = ? AND course_id = ? AND status != 'ARCHIVED'",
        )
        .bind(now, now, target.id, courseId),
      database
        .prepare(
          "UPDATE lesson SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE module_id = ? AND course_id = ? AND status != 'ARCHIVED'",
        )
        .bind(now, now, target.id, courseId),
    );
  } else {
    statements.push(
      database
        .prepare(
          "UPDATE lesson SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE id = ? AND course_id = ? AND status != 'ARCHIVED'",
        )
        .bind(now, now, target.id, courseId),
    );
  }
  statements.push(
    auditStatement(database, {
      ...audit,
      courseId,
      entityId: target.id,
      entityType: target.type,
      eventType: `${target.type}_ARCHIVED`,
    }),
  );
  const result = await database.batch(statements);
  if (!result[editorRevision === undefined ? 0 : 1]?.meta.changes) {
    throw new AppError(
      `${target.type}_NOT_FOUND`,
      `${target.type.toLowerCase()} not found`,
      404,
      'validation',
    );
  }
}

export interface PublishResult {
  courseRevision: number;
  publication: number;
  publishedAt: string;
  structuralChange: boolean;
}

export async function publishCourse(
  database: D1Database,
  courseId: string,
  reason: string,
  actorUserId: string,
  requestId: string,
  editorRevision?: number,
): Promise<PublishResult> {
  const tree = await getDraftCourse(database, courseId);
  if (tree.status === 'ARCHIVED') {
    throw new AppError('COURSE_ARCHIVED', 'Archived courses cannot be published', 409, 'invariant');
  }
  const activeModules = tree.modules.filter((module) => module.status !== 'ARCHIVED');
  const activeLessons = activeModules.flatMap((module) =>
    module.lessons.filter((lesson) => lesson.status !== 'ARCHIVED'),
  );
  if (activeModules.length === 0 || activeLessons.length === 0) {
    throw new AppError(
      'COURSE_EMPTY',
      'A course needs at least one active module and lesson before publishing',
      409,
      'invariant',
    );
  }
  const latestRevision = await database
    .prepare(
      'SELECT id, revision_number, structure_json FROM course_revision WHERE course_id = ? ORDER BY revision_number DESC LIMIT 1',
    )
    .bind(courseId)
    .first<{ id: string; revision_number: number; structure_json: string }>();
  const latestPublication = await database
    .prepare('SELECT max(publication_number) AS number FROM course_publication WHERE course_id = ?')
    .bind(courseId)
    .first<{ number: number | null }>();
  const structuralChange = structureChanged(latestRevision?.structure_json ?? null, tree.modules);
  const revisionId = structuralChange ? crypto.randomUUID() : latestRevision!.id;
  const revisionNumber = structuralChange
    ? (latestRevision?.revision_number ?? 0) + 1
    : latestRevision!.revision_number;
  const publicationId = crypto.randomUUID();
  const publicationNumber = (latestPublication?.number ?? 0) + 1;
  const now = new Date().toISOString();
  const modulePublicationIds = new Map(
    activeModules.map((module) => [module.id, crypto.randomUUID()]),
  );
  const statements: D1PreparedStatement[] = [];

  if (editorRevision !== undefined) {
    statements.push(
      database
        .prepare(
          'UPDATE course_editor_revision SET revision=CASE WHEN revision=? THEN revision ELSE -1 END WHERE course_id=?',
        )
        .bind(editorRevision, courseId),
    );
  }

  if (structuralChange) {
    statements.push(
      database
        .prepare(
          `INSERT INTO course_revision
           (id, course_id, revision_number, structure_json, reason, created_by_user_id, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          revisionId,
          courseId,
          revisionNumber,
          JSON.stringify(structuralShape(tree.modules)),
          reason,
          actorUserId,
          now,
        ),
      ...activeLessons
        .filter((lesson) => lesson.requiredForCompletion)
        .map((lesson) =>
          database
            .prepare(
              'INSERT INTO course_revision_required_lesson (course_revision_id, lesson_id) VALUES (?, ?)',
            )
            .bind(revisionId, lesson.id),
        ),
    );
  }

  statements.push(
    database
      .prepare(
        `INSERT INTO course_publication
         (id, course_id, course_revision_id, publication_number, slug, title, subtitle,
          description, thumbnail_media_id, visibility, reason, published_by_user_id, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        publicationId,
        courseId,
        revisionId,
        publicationNumber,
        tree.slug,
        tree.title,
        tree.subtitle,
        tree.description,
        tree.thumbnailMediaId,
        tree.visibility,
        reason,
        actorUserId,
        now,
      ),
    ...activeModules.map((module) =>
      database
        .prepare(
          `INSERT INTO course_publication_module
           (id, publication_id, source_module_id, title, description, sort_order)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          modulePublicationIds.get(module.id),
          publicationId,
          module.id,
          module.title,
          module.description,
          module.sortOrder,
        ),
    ),
    ...activeLessons.map((lesson) =>
      database
        .prepare(
          `INSERT INTO course_publication_lesson
           (id, publication_id, publication_module_id, source_lesson_id, slug, title, summary,
            content_json, content_plain_text, video_media_id, sort_order, required_for_completion,
            published_at, estimated_minutes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          publicationId,
          modulePublicationIds.get(lesson.moduleId),
          lesson.id,
          lesson.slug,
          lesson.title,
          lesson.summary,
          JSON.stringify(lesson.content),
          lesson.content
            .flatMap((block) =>
              block.type === 'list'
                ? block.items
                : [block.type === 'image' ? block.alt : block.text],
            )
            .join('\n'),
          lesson.videoMediaId,
          lesson.sortOrder,
          lesson.requiredForCompletion ? 1 : 0,
          now,
          lesson.estimatedMinutes ?? null,
        ),
    ),
    database
      .prepare(
        `UPDATE course SET status = 'PUBLISHED', published_publication_id = ?,
         published_at = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(publicationId, now, now, courseId),
    database
      .prepare(
        "UPDATE course_module SET status = 'PUBLISHED', updated_at = ? WHERE course_id = ? AND status = 'DRAFT'",
      )
      .bind(now, courseId),
    database
      .prepare(
        "UPDATE lesson SET status = 'PUBLISHED', published_at = coalesce(published_at, ?), updated_at = ? WHERE course_id = ? AND status = 'DRAFT'",
      )
      .bind(now, now, courseId),
    auditStatement(database, {
      actorUserId,
      courseId,
      entityId: publicationId,
      entityType: 'PUBLICATION',
      eventType: structuralChange ? 'COURSE_STRUCTURAL_REVISION_PUBLISHED' : 'COURSE_PUBLISHED',
      metadata: { publicationNumber, revisionNumber, structuralChange },
      reason,
      requestId,
    }),
  );
  await database.batch(statements);
  return {
    courseRevision: revisionNumber,
    publication: publicationNumber,
    publishedAt: now,
    structuralChange,
  };
}

export async function getPublishedCourse(
  database: D1Database,
  slug: string,
): Promise<PublishedCourseTree> {
  const publication = await database
    .prepare(
      `SELECT c.id, cp.id AS publication_id, cp.slug, cp.title, cp.subtitle, cp.description,
              cp.thumbnail_media_id, cp.visibility, cp.published_at, 'PUBLISHED' AS status,
              0 AS sort_order, cp.publication_number AS publication,
              cr.revision_number AS course_revision
       FROM course c
       JOIN course_publication cp ON cp.id = c.published_publication_id
       JOIN course_revision cr ON cr.id = cp.course_revision_id
       WHERE lower(c.slug) = lower(?) AND c.status = 'PUBLISHED'`,
    )
    .bind(slug)
    .first<PublicationRow>();
  if (!publication) {
    throw new AppError('COURSE_NOT_FOUND', 'Published course not found', 404, 'validation');
  }
  const [modules, lessons] = await Promise.all([
    database
      .prepare(
        `SELECT source_module_id AS id, title, description, sort_order, 'PUBLISHED' AS status
         FROM course_publication_module WHERE publication_id = ? ORDER BY sort_order`,
      )
      .bind(publication.publication_id)
      .all<ModuleRow>(),
    database
      .prepare(
        `SELECT cpl.source_lesson_id AS id, cpm.source_module_id AS module_id, cpl.slug,
                cpl.title, cpl.summary, cpl.content_json, cpl.video_media_id, cpl.sort_order,
                cpl.required_for_completion, 'PUBLISHED' AS status, cpl.estimated_minutes,
                mv.duration_seconds AS video_duration_seconds
         FROM course_publication_lesson cpl
         JOIN course_publication_module cpm ON cpm.id = cpl.publication_module_id
         LEFT JOIN media m ON m.id = cpl.video_media_id AND m.status = 'ACTIVE'
         LEFT JOIN media_version mv ON mv.id = m.active_version_id AND mv.status = 'ACTIVE'
         WHERE cpl.publication_id = ?
         ORDER BY cpm.sort_order, cpl.sort_order`,
      )
      .bind(publication.publication_id)
      .all<LessonRow>(),
  ]);
  return {
    ...treeFromRows(publication, modules.results, lessons.results),
    courseRevision: publication.course_revision,
    publication: publication.publication,
    publishedAt: publication.published_at!,
    status: 'PUBLISHED',
  };
}

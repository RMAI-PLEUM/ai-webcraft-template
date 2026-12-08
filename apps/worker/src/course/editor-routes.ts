import type { Hono } from 'hono';
import { z } from 'zod';
import { createAuth } from '../auth/better-auth';
import { requirePermission, type AppContext } from '../auth/routes';
import { courseResourceBySlug, resolveCourseAccess } from '../access/repository';
import { AppError } from '../errors';
import {
  freePreviewLesson,
  listFreePreviewLessonIds,
  publicOutline,
  setFreePreview,
} from '../storefront/free-preview';
import { readStorefront, saveStorefront, storefrontInputSchema } from '../storefront/storefront';
import type { AppEnvironment } from '../types';
import { editorInputSchema, emptyPage, pageContentSchema, readEditor, saveEditor } from './editor';
import { archiveContent, publishCourse } from './repository';

export function requireEditorOrigin(context: AppContext) {
  if (context.req.header('Origin') !== context.get('config').publicAppUrl.origin)
    throw new AppError('ORIGIN_DENIED', 'ต้องส่งคำขอจากเว็บไซต์นี้', 403, 'authorization');
}

async function requireCourse(context: AppContext, courseId: string) {
  const course = await context.env.DB.prepare(
    "SELECT id FROM course WHERE id = ? AND status != 'ARCHIVED'",
  )
    .bind(courseId)
    .first<{ id: string }>();
  if (!course) throw new AppError('COURSE_NOT_FOUND', 'ไม่พบคอร์ส', 404, 'validation');
}

export function registerCourseEditorRoutes(app: Hono<AppEnvironment>) {
  app.use('/api/admin/next/*', async (context, next) => {
    context.header('Cache-Control', 'no-store, private');
    if (!['GET', 'HEAD'].includes(context.req.method)) requireEditorOrigin(context);
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:preview',
    );
    await next();
  });
  app.get('/api/admin/next/courses/:courseId/storefront', async (context) => {
    const courseId = context.req.param('courseId');
    await requireCourse(context, courseId);
    return context.json({ storefront: await readStorefront(context.env.DB, courseId) });
  });
  app.put('/api/admin/next/courses/:courseId/storefront', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:manage',
    );
    const courseId = context.req.param('courseId');
    await requireCourse(context, courseId);
    const parsed = storefrontInputSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      throw new AppError(
        'INVALID_STOREFRONT',
        parsed.error.issues[0]?.message ?? 'ข้อมูลหน้าร้านไม่ถูกต้อง',
        400,
        'validation',
      );
    return context.json({
      storefront: await saveStorefront(context.env.DB, courseId, parsed.data, actor.user.id),
    });
  });
  app.get('/api/admin/next/courses/:courseId/free-previews', async (context) => {
    const courseId = context.req.param('courseId');
    await requireCourse(context, courseId);
    return context.json({ lessonIds: await listFreePreviewLessonIds(context.env.DB, courseId) });
  });
  app.put('/api/admin/next/courses/:courseId/lessons/:lessonId/free-preview', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:manage',
    );
    const courseId = context.req.param('courseId');
    await requireCourse(context, courseId);
    const parsed = z
      .object({ freePreview: z.boolean() })
      .strict()
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('INVALID_REQUEST', 'ข้อมูลไม่ถูกต้อง', 400, 'validation');
    return context.json({
      lessonIds: await setFreePreview(
        context.env.DB,
        courseId,
        context.req.param('lessonId'),
        parsed.data.freePreview,
        actor.user.id,
      ),
    });
  });
  app.get('/api/admin/next/courses/:courseId/editor', async (context) =>
    context.json(await readEditor(context.env.DB, context.req.param('courseId'))),
  );
  app.post('/api/admin/next/courses/:courseId/archive', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:manage',
    );
    const parsed = z
      .object({
        revision: z.number().int().min(0),
        reason: z.string().trim().min(10).max(500),
        typedConfirmation: z.literal('ARCHIVE CONTENT'),
      })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('INVALID_REQUEST', 'กรุณายืนยันการนำคอร์สออก', 400, 'validation');
    const id = context.req.param('courseId');
    try {
      await archiveContent(
        context.env.DB,
        id,
        { id, type: 'COURSE' },
        {
          actorUserId: actor.user.id,
          requestId: context.get('requestId'),
          reason: parsed.data.reason,
        },
        parsed.data.revision,
      );
    } catch (error) {
      if (error instanceof Error && /CHECK constraint/i.test(error.message))
        throw new AppError(
          'EDITOR_CONFLICT',
          'คอร์สมีการเปลี่ยนแปลง กรุณาโหลดใหม่ก่อนนำออก',
          409,
          'invariant',
        );
      throw error;
    }
    return context.json({ archived: true });
  });
  app.put('/api/admin/next/courses/:courseId/editor', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:manage',
    );
    const parsed = editorInputSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success || parsed.data.course.id !== context.req.param('courseId'))
      throw new AppError(
        'INVALID_EDITOR_CONTENT',
        'กรุณาตรวจชื่อ หัวข้อ เนื้อหา และลิงก์ให้ครบถ้วน',
        400,
        'validation',
      );
    return context.json(
      await saveEditor(context.env.DB, parsed.data, actor.user.id, context.get('requestId')),
    );
  });
  app.post('/api/admin/next/courses/:courseId/publish', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:manage',
    );
    const parsed = z
      .object({
        revision: z.number().int().min(0),
        reason: z.string().trim().min(10).max(500),
        typedConfirmation: z.literal('PUBLISH COURSE'),
      })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('INVALID_REQUEST', 'ยืนยันการเผยแพร่ให้ครบ', 400, 'validation');
    const current = await readEditor(context.env.DB, context.req.param('courseId'));
    if (current.revision !== parsed.data.revision)
      throw new AppError('EDITOR_CONFLICT', 'ข้อมูลเปลี่ยนแล้ว กรุณาโหลดใหม่', 409, 'invariant');
    try {
      return context.json(
        await publishCourse(
          context.env.DB,
          current.course.id,
          parsed.data.reason,
          actor.user.id,
          context.get('requestId'),
          parsed.data.revision,
        ),
      );
    } catch (error) {
      if (error instanceof Error && /CHECK constraint/i.test(error.message))
        throw new AppError('EDITOR_CONFLICT', 'ข้อมูลเปลี่ยนแล้ว กรุณาโหลดใหม่', 409, 'invariant');
      throw error;
    }
  });
  // Public outline: module and lesson titles, durations and free-preview flags only.
  app.get('/api/public/courses/:slug/outline', async (context) => {
    const outline = await publicOutline(context.env.DB, context.req.param('slug'));
    if (!outline) throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    context.header('Cache-Control', 'public, max-age=60');
    return context.json({ outline });
  });
  // A free-preview lesson for any signed-in account. Other lessons keep the entitlement check.
  app.get('/api/learning/courses/:slug/preview/:lessonId', async (context) => {
    await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'course:read-published',
    );
    const { courseTitle, lesson } = await freePreviewLesson(
      context.env.DB,
      context.req.param('slug'),
      context.req.param('lessonId'),
    );
    context.header('Cache-Control', 'private, no-store');
    return context.json({
      courseTitle,
      lesson: {
        id: lesson.id,
        title: lesson.title,
        content: lesson.content,
        hasVideo: Boolean(lesson.videoMediaId),
      },
    });
  });
  // Safe public course description only. Never return lesson content or media IDs.
  app.get('/api/public/courses/:slug/page', async (context) => {
    const row = await context.env.DB.prepare(
      "SELECT p.content_json FROM course c JOIN course_publication cp ON cp.id=c.published_publication_id LEFT JOIN course_editor_published_page p ON p.publication_id=cp.id WHERE c.slug=? AND c.status='PUBLISHED' AND cp.visibility='LISTED'",
    )
      .bind(context.req.param('slug'))
      .first<{ content_json: string | null }>();
    if (!row) throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    return context.json({
      pageContent: row.content_json
        ? pageContentSchema.parse(JSON.parse(row.content_json))
        : emptyPage,
    });
  });
  app.get('/api/learning/courses/:slug/page', async (context) => {
    const actor = await requirePermission(
      context,
      createAuth(context.env.DB, context.get('config')),
      'access:read-self',
    );
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, actor.user.id, resource);
    if (!access.allowed)
      throw new AppError('COURSE_ACCESS_DENIED', access.reason, 403, 'authorization');
    const row = await context.env.DB.prepare(
      'SELECT p.content_json FROM course c LEFT JOIN course_editor_published_page p ON p.publication_id=c.published_publication_id WHERE c.id=?',
    )
      .bind(resource.id)
      .first<{ content_json: string | null }>();
    context.header('Cache-Control', 'no-store, private');
    return context.json({
      pageContent: row?.content_json
        ? pageContentSchema.parse(JSON.parse(row.content_json))
        : emptyPage,
    });
  });
}

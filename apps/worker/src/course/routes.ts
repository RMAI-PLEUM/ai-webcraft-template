import type { LearningCourseResponse } from '@lms/contracts';
import type { Hono } from 'hono';
import { z } from 'zod';

import { createAuth } from '../auth/better-auth';
import { requirePermission, roleFor } from '../auth/routes';
import {
  courseResourceBySlug,
  publicAccessDecision,
  resolveCourseAccess,
} from '../access/repository';
import { AppError } from '../errors';
import { courseProgressSummary } from '../progress/repository';
import type { AppEnvironment } from '../types';
import { adjacentLessonIds, contentPlainText, lessonContentSchema, slugSchema } from './model';
import {
  archiveContent,
  createCourse,
  createLesson,
  createModule,
  getDraftCourse,
  getPublishedCourse,
  listCourses,
  publishCourse,
  reorderLessons,
  reorderModules,
  updateCourse,
  updateLesson,
  updateModule,
} from './repository';
import { recordIdSchema } from '../ids';

const courseBody = z.object({
  description: z.string().trim().max(20_000).default(''),
  slug: slugSchema,
  sortOrder: z.number().int().min(0).default(0),
  subtitle: z.string().trim().max(240).nullable().default(null),
  thumbnailMediaId: z.string().trim().min(1).max(120).nullable().default(null),
  title: z.string().trim().min(1).max(160),
  visibility: z.enum(['LISTED', 'UNLISTED']).default('UNLISTED'),
});
const courseUpdateBody = courseBody.omit({ slug: true });
const moduleBody = z.object({
  description: z.string().trim().max(5_000).default(''),
  sortOrder: z.number().int().min(0),
  title: z.string().trim().min(1).max(160),
});
const lessonBody = z.object({
  content: lessonContentSchema,
  requiredForCompletion: z.boolean().default(true),
  slug: slugSchema,
  sortOrder: z.number().int().min(0),
  summary: z.string().trim().max(1_000).default(''),
  title: z.string().trim().min(1).max(160),
  videoMediaId: z.null().default(null),
});
const lessonUpdateBody = lessonBody.omit({ videoMediaId: true });
const reorderBody = z.object({ ids: z.array(recordIdSchema).min(1).max(500) });
const publishBody = z.object({
  reason: z.string().trim().min(10).max(500),
  typedConfirmation: z.literal('PUBLISH COURSE'),
});
const archiveBody = z.object({
  reason: z.string().trim().min(10).max(500),
  typedConfirmation: z.literal('ARCHIVE CONTENT'),
});

function parseBody<T>(result: { data?: T; success: boolean }): T {
  if (!result.success) {
    throw new AppError('INVALID_REQUEST', 'The request is invalid', 400, 'validation');
  }
  return result.data as T;
}

async function jsonBody(context: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  return context.req.json().catch(() => null);
}

export function registerCourseRoutes(app: Hono<AppEnvironment>): void {
  app.get('/api/learning/courses/:slug', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Use the admin preview endpoint for administrative access',
        403,
        'authorization',
      );
    }
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed) {
      throw new AppError('COURSE_ACCESS_DENIED', access.reason, 403, 'authorization');
    }
    const response: LearningCourseResponse = {
      access: publicAccessDecision(access),
      course: await getPublishedCourse(context.env.DB, context.req.param('slug')),
      progress: await courseProgressSummary(context.env.DB, session.user.id, {
        id: resource.id,
        slug: resource.slug,
        title: resource.title,
      }),
    };
    return context.json(response);
  });

  app.get('/api/learning/courses/:slug/lessons/:lessonId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Use the admin preview endpoint for administrative access',
        403,
        'authorization',
      );
    }
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed) {
      throw new AppError('COURSE_ACCESS_DENIED', access.reason, 403, 'authorization');
    }
    const course = await getPublishedCourse(context.env.DB, context.req.param('slug'));
    const lessonId = context.req.param('lessonId');
    const lesson = course.modules
      .flatMap((module) => module.lessons)
      .find((item) => item.id === lessonId);
    if (!lesson)
      throw new AppError('LESSON_NOT_FOUND', 'Published lesson not found', 404, 'validation');
    return context.json({
      access: publicAccessDecision(access),
      course,
      lesson,
      navigation: adjacentLessonIds(course.modules, lesson.id),
    });
  });

  app.get('/api/admin/courses', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'course:preview');
    const courses = await listCourses(context.env.DB);
    return context.json({ courses });
  });

  app.post('/api/admin/courses', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(courseBody.safeParse(await jsonBody(context)));
    const id = await createCourse(context.env.DB, body, {
      actorUserId: actor.user.id,
      requestId: context.get('requestId'),
    });
    return context.json({ id }, 201);
  });

  app.get('/api/admin/courses/:courseId/preview', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'course:preview');
    return context.json({
      course: await getDraftCourse(context.env.DB, context.req.param('courseId')),
    });
  });

  app.put('/api/admin/courses/:courseId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(courseUpdateBody.safeParse(await jsonBody(context)));
    await updateCourse(context.env.DB, context.req.param('courseId'), body, {
      actorUserId: actor.user.id,
      requestId: context.get('requestId'),
    });
    return context.json({ updated: true });
  });

  app.post('/api/admin/courses/:courseId/modules', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(moduleBody.safeParse(await jsonBody(context)));
    const id = await createModule(context.env.DB, context.req.param('courseId'), body, {
      actorUserId: actor.user.id,
      requestId: context.get('requestId'),
    });
    return context.json({ id }, 201);
  });

  app.put('/api/admin/courses/:courseId/modules/:moduleId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(moduleBody.safeParse(await jsonBody(context)));
    await updateModule(
      context.env.DB,
      context.req.param('courseId'),
      context.req.param('moduleId'),
      body,
      { actorUserId: actor.user.id, requestId: context.get('requestId') },
    );
    return context.json({ updated: true });
  });

  app.put('/api/admin/courses/:courseId/modules-order', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(reorderBody.safeParse(await jsonBody(context)));
    await reorderModules(context.env.DB, context.req.param('courseId'), body.ids, {
      actorUserId: actor.user.id,
      requestId: context.get('requestId'),
    });
    return context.json({ updated: true });
  });

  app.post('/api/admin/courses/:courseId/modules/:moduleId/lessons', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(lessonBody.safeParse(await jsonBody(context)));
    const id = await createLesson(
      context.env.DB,
      context.req.param('courseId'),
      context.req.param('moduleId'),
      body,
      contentPlainText(body.content),
      { actorUserId: actor.user.id, requestId: context.get('requestId') },
    );
    return context.json({ id }, 201);
  });

  app.put('/api/admin/courses/:courseId/lessons/:lessonId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(lessonUpdateBody.safeParse(await jsonBody(context)));
    await updateLesson(
      context.env.DB,
      context.req.param('courseId'),
      context.req.param('lessonId'),
      body,
      contentPlainText(body.content),
      { actorUserId: actor.user.id, requestId: context.get('requestId') },
    );
    return context.json({ updated: true });
  });

  app.put('/api/admin/courses/:courseId/modules/:moduleId/lessons-order', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(reorderBody.safeParse(await jsonBody(context)));
    await reorderLessons(
      context.env.DB,
      context.req.param('courseId'),
      context.req.param('moduleId'),
      body.ids,
      { actorUserId: actor.user.id, requestId: context.get('requestId') },
    );
    return context.json({ updated: true });
  });

  app.post('/api/admin/courses/:courseId/publish', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(publishBody.safeParse(await jsonBody(context)));
    return context.json(
      await publishCourse(
        context.env.DB,
        context.req.param('courseId'),
        body.reason,
        actor.user.id,
        context.get('requestId'),
      ),
    );
  });

  app.post('/api/admin/courses/:courseId/archive', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(archiveBody.safeParse(await jsonBody(context)));
    const courseId = context.req.param('courseId');
    await archiveContent(
      context.env.DB,
      courseId,
      { id: courseId, type: 'COURSE' },
      {
        actorUserId: actor.user.id,
        reason: body.reason,
        requestId: context.get('requestId'),
      },
    );
    return context.json({ archived: true });
  });

  app.post('/api/admin/courses/:courseId/modules/:moduleId/archive', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(archiveBody.safeParse(await jsonBody(context)));
    await archiveContent(
      context.env.DB,
      context.req.param('courseId'),
      { id: context.req.param('moduleId'), type: 'MODULE' },
      { actorUserId: actor.user.id, reason: body.reason, requestId: context.get('requestId') },
    );
    return context.json({ archived: true });
  });

  app.post('/api/admin/courses/:courseId/lessons/:lessonId/archive', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'course:manage');
    const body = parseBody(archiveBody.safeParse(await jsonBody(context)));
    await archiveContent(
      context.env.DB,
      context.req.param('courseId'),
      { id: context.req.param('lessonId'), type: 'LESSON' },
      { actorUserId: actor.user.id, reason: body.reason, requestId: context.get('requestId') },
    );
    return context.json({ archived: true });
  });
}

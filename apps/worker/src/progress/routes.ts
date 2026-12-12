import type { Hono } from 'hono';
import { z } from 'zod';

import { courseResourceBySlug, resolveCourseAccess } from '../access/repository';
import { createAuth } from '../auth/better-auth';
import { type AppContext, requirePermission, roleFor } from '../auth/routes';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import { demoMode } from '../demo/demo-mode';
import {
  adminLearningView,
  checkpointLessonProgress,
  completeLesson,
  courseProgressSummary,
  startLessonProgress,
} from './repository';
import { recordIdSchema } from '../ids';

const checkpointBody = z.object({
  ended: z.boolean().default(false),
  mediaVersionId: recordIdSchema,
  playbackSessionId: z.uuid(),
  positionSeconds: z.number().finite().nonnegative(),
  sequence: z.number().int().positive(),
});

function parseBody<T>(result: { data?: T; success: boolean }): T {
  if (!result.success) {
    throw new AppError('INVALID_REQUEST', 'The request is invalid', 400, 'validation');
  }
  return result.data as T;
}

async function studentCourse(context: AppContext) {
  const auth = createAuth(context.env.DB, context.get('config'));
  const session = await requirePermission(context, auth, 'learning:write-self');
  if (roleFor(session) !== 'student') {
    throw new AppError(
      'STUDENT_ROUTE_REQUIRED',
      'Student access is required',
      403,
      'authorization',
    );
  }
  const slug = context.req.param('slug');
  if (!slug) throw new AppError('COURSE_NOT_FOUND', 'Course not found', 404, 'validation');
  const course = await courseResourceBySlug(context.env.DB, slug);
  const access = await resolveCourseAccess(context.env.DB, session.user.id, course);
  if (!access.allowed) {
    throw new AppError('COURSE_ACCESS_DENIED', access.reason, 403, 'authorization');
  }
  return { course, session };
}

export function registerProgressRoutes(app: Hono<AppEnvironment>): void {
  app.get('/api/learning/courses/:slug/progress', async (context) => {
    const { course, session } = await studentCourse(context);
    return context.json(
      await courseProgressSummary(context.env.DB, session.user.id, {
        id: course.id,
        slug: course.slug,
        title: course.title,
      }),
    );
  });

  app.post('/api/learning/courses/:slug/lessons/:lessonId/progress/start', async (context) => {
    const { course, session } = await studentCourse(context);
    return context.json(
      await startLessonProgress(
        context.env.DB,
        session.user.id,
        course.id,
        context.req.param('lessonId'),
        new Date(),
        { save: !demoMode(context.env) },
      ),
    );
  });

  app.post('/api/learning/courses/:slug/lessons/:lessonId/progress/checkpoint', async (context) => {
    const { course, session } = await studentCourse(context);
    const body = parseBody(checkpointBody.safeParse(await context.req.json().catch(() => null)));
    return context.json(
      await checkpointLessonProgress(context.env.DB, {
        ...body,
        courseId: course.id,
        lessonId: context.req.param('lessonId'),
        userId: session.user.id,
      }),
    );
  });

  app.post('/api/learning/courses/:slug/lessons/:lessonId/complete', async (context) => {
    const { course, session } = await studentCourse(context);
    return context.json(
      await completeLesson(
        context.env.DB,
        session.user.id,
        course.id,
        context.req.param('lessonId'),
      ),
    );
  });

  app.get('/api/admin/users/:userId/learning', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'learning:read-admin');
    return context.json(await adminLearningView(context.env.DB, context.req.param('userId')));
  });
}

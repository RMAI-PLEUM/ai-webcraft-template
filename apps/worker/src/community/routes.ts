import { COMMUNITY_POST_MAX_LENGTH, COMMUNITY_REPLY_MAX_LENGTH } from '@lms/contracts';
import type { Hono } from 'hono';
import { z } from 'zod';

import { hasAnyActiveCourseAccess } from '../access/repository';
import { createAuth } from '../auth/better-auth';
import { roleFor, sessionFor, type AppContext } from '../auth/routes';
import { enforceRateLimit } from '../auth/security';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import {
  createPost,
  createReply,
  deletePost,
  deleteReply,
  listFeed,
  setPinned,
  viewerFor,
  type CommunityViewer,
} from './repository';

const RATE_WINDOW_SECONDS = 15 * 60;
const postBody = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_POST_MAX_LENGTH) })
  .strict();
const replyBody = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_REPLY_MAX_LENGTH) })
  .strict();
const pinBody = z.object({ pinned: z.boolean() }).strict();

function sameOrigin(context: AppContext) {
  if (context.req.header('Origin') !== context.get('config').publicAppUrl.origin)
    throw new AppError('ORIGIN_DENIED', 'ต้องส่งคำขอจากเว็บไซต์นี้', 403, 'authorization');
}

async function parse<T>(context: AppContext, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await context.req.json().catch(() => null));
  if (!result.success)
    throw new AppError('INVALID_REQUEST', 'The request is invalid', 400, 'validation');
  return result.data;
}

/**
 * Every community endpoint: anonymous → 401; teachers (admin, super_admin) always pass;
 * students pass only with at least one currently effective course entitlement → else 403.
 */
async function communityViewer(context: AppContext): Promise<CommunityViewer> {
  context.header('Cache-Control', 'no-store, private');
  const session = await sessionFor(context, createAuth(context.env.DB, context.get('config')));
  const role = roleFor(session);
  const isTeacher = role === 'admin' || role === 'super_admin';
  if (!isTeacher && !(await hasAnyActiveCourseAccess(context.env.DB, session.user.id))) {
    throw new AppError(
      'COMMUNITY_ACCESS_REQUIRED',
      'Community access requires an active course',
      403,
      'authorization',
    );
  }
  return viewerFor(context.env.DB, session.user.id, isTeacher);
}

async function rateLimit(
  context: AppContext,
  scope: string,
  viewer: CommunityViewer,
  limit: number,
) {
  await enforceRateLimit(context.env.DB, scope, viewer.id, {
    limit,
    windowSeconds: RATE_WINDOW_SECONDS,
  });
}

export function registerCommunityRoutes(app: Hono<AppEnvironment>) {
  app.get('/api/community/posts', async (context) => {
    const viewer = await communityViewer(context);
    return context.json(await listFeed(context.env.DB, viewer));
  });

  app.post('/api/community/posts', async (context) => {
    sameOrigin(context);
    const viewer = await communityViewer(context);
    const input = await parse(context, postBody);
    await rateLimit(context, 'COMMUNITY_POST', viewer, 20);
    return context.json(await createPost(context.env.DB, viewer, input.body), 201);
  });

  app.post('/api/community/posts/:postId/replies', async (context) => {
    sameOrigin(context);
    const viewer = await communityViewer(context);
    const input = await parse(context, replyBody);
    await rateLimit(context, 'COMMUNITY_REPLY', viewer, 40);
    return context.json(
      await createReply(context.env.DB, viewer, context.req.param('postId'), input.body),
      201,
    );
  });

  app.delete('/api/community/posts/:postId', async (context) => {
    sameOrigin(context);
    const viewer = await communityViewer(context);
    await rateLimit(context, 'COMMUNITY_MODERATE', viewer, 60);
    await deletePost(context.env.DB, viewer, context.req.param('postId'));
    return context.body(null, 204);
  });

  app.delete('/api/community/posts/:postId/replies/:replyId', async (context) => {
    sameOrigin(context);
    const viewer = await communityViewer(context);
    await rateLimit(context, 'COMMUNITY_MODERATE', viewer, 60);
    await deleteReply(
      context.env.DB,
      viewer,
      context.req.param('postId'),
      context.req.param('replyId'),
    );
    return context.body(null, 204);
  });

  app.post('/api/community/posts/:postId/pin', async (context) => {
    sameOrigin(context);
    const viewer = await communityViewer(context);
    if (!viewer.isTeacher)
      throw new AppError(
        'COMMUNITY_FORBIDDEN',
        'You do not have permission for this action',
        403,
        'authorization',
      );
    const input = await parse(context, pinBody);
    await rateLimit(context, 'COMMUNITY_MODERATE', viewer, 60);
    return context.json(
      await setPinned(context.env.DB, viewer, context.req.param('postId'), input.pinned),
    );
  });
}

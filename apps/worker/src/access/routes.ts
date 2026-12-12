import type { Hono } from 'hono';
import { z } from 'zod';

import { createAuth } from '../auth/better-auth';
import { requirePermission, requireRecentAuth, roleFor } from '../auth/routes';
import { stripeConfigured } from '../payments/routes';
import { demoCheckoutEnabled } from '../payments/demo-checkout';
import { storefrontFromRow, type StorefrontRow } from '../storefront/storefront';
import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import {
  adminAccessSummary,
  changeEntitlementStatus,
  courseResourceBySlug,
  createAccessBlock,
  createManualGrant,
  liftAccessBlock,
  listLearningCourses,
  previewEntitlementRevocation,
  resolveCourseAccess,
} from './repository';
import { recordIdSchema } from '../ids';

const isoTimestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/, 'Expected a UTC ISO timestamp')
  .refine((value) => !Number.isNaN(Date.parse(value)), { message: 'Expected a valid timestamp' });
const reason = z.string().trim().min(10).max(500);
const manualGrantBody = z.object({
  courseId: recordIdSchema,
  expiresAt: isoTimestamp.nullable().default(null),
  reason,
  sourceId: z.string().trim().min(8).max(120),
  startsAt: isoTimestamp.optional(),
  userId: z.string().trim().min(1).max(120),
});
const entitlementActionBody = z.object({ reason });
const revokeBody = entitlementActionBody.extend({
  previewAcknowledged: z.literal(true),
  typedConfirmation: z.literal('REVOKE ENTITLEMENT'),
});
const accessBlockBody = z.discriminatedUnion('scopeType', [
  z.object({
    expiresAt: isoTimestamp.nullable().default(null),
    reason,
    scopeType: z.literal('USER'),
    startsAt: isoTimestamp.optional(),
    typedConfirmation: z.literal('CREATE ACCESS BLOCK'),
    userId: z.string().trim().min(1).max(120),
  }),
  z.object({
    courseId: recordIdSchema,
    expiresAt: isoTimestamp.nullable().default(null),
    reason,
    scopeType: z.literal('RESOURCE'),
    startsAt: isoTimestamp.optional(),
    typedConfirmation: z.literal('CREATE ACCESS BLOCK'),
    userId: z.string().trim().min(1).max(120),
  }),
]);
const liftBody = z.object({
  reason,
  typedConfirmation: z.literal('LIFT ACCESS BLOCK'),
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

function validateWindow(startsAt: string, expiresAt: string | null): void {
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(startsAt)) {
    throw new AppError(
      'INVALID_ACCESS_WINDOW',
      'Expiration must be after the start time',
      400,
      'validation',
    );
  }
}

export function registerAccessRoutes(app: Hono<AppEnvironment>): void {
  app.get('/api/public/courses', async (context) => {
    const courses = await context.env.DB.prepare(
      `SELECT cp.slug, cp.title, cp.subtitle, cp.description,
              cp.published_at AS publishedAt,
              cp.thumbnail_media_id IS NOT NULL AS hasCover,
              s.category, s.badge, s.price, s.compare_at_price,
              COALESCE(s.coming_soon, 0) AS coming_soon
       FROM course c JOIN course_publication cp ON cp.id=c.published_publication_id
       LEFT JOIN course_storefront s ON s.course_id=c.id
       WHERE c.status='PUBLISHED' AND cp.visibility='LISTED'
       ORDER BY c.sort_order, cp.published_at DESC LIMIT 100`,
    ).all<
      {
        slug: string;
        title: string;
        subtitle: string | null;
        description: string;
        publishedAt: string;
        hasCover: number;
      } & StorefrontRow
    >();
    // Local previews without Stripe test keys sell through the simulated checkout page.
    const canSell =
      stripeConfigured(context.env) || demoCheckoutEnabled(context.env, stripeConfigured);
    // Never expose media IDs: the cover is served by slug from the published snapshot.
    const results = courses.results.map((row) => ({
      slug: row.slug,
      title: row.title,
      subtitle: row.subtitle,
      description: row.description,
      publishedAt: row.publishedAt,
      hasCover: row.hasCover === 1,
      ...storefrontFromRow(row),
      checkoutAvailable: canSell && row.coming_soon !== 1 && (row.price ?? 0) > 0,
    }));
    context.header('Cache-Control', 'public, max-age=60');
    return context.json({ courses: results });
  });

  app.get('/api/learning/courses', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'access:read-self');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Use the admin preview endpoints for administrative access',
        403,
        'authorization',
      );
    }
    return context.json(await listLearningCourses(context.env.DB, session.user.id));
  });

  app.get('/api/access/courses/:courseSlug', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'access:read-self');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Student access is required',
        403,
        'authorization',
      );
    }
    const course = await courseResourceBySlug(context.env.DB, context.req.param('courseSlug'));
    const decision = await resolveCourseAccess(context.env.DB, session.user.id, course);
    return context.json({
      access: {
        allowed: decision.allowed,
        evaluatedAt: decision.evaluatedAt,
        nextChangeAt: decision.nextChangeAt,
        reason: decision.reason,
      },
      course: { id: course.id, slug: course.slug, title: course.title },
    });
  });

  app.get('/api/admin/users/:userId/access', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'access:summary');
    return context.json(await adminAccessSummary(context.env.DB, context.req.param('userId')));
  });

  app.post('/api/admin/entitlements/manual', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'access:manage');
    await requireRecentAuth(context, actor);
    const body = parseBody(manualGrantBody.safeParse(await jsonBody(context)));
    const startsAt = body.startsAt ?? new Date().toISOString();
    validateWindow(startsAt, body.expiresAt);
    const result = await createManualGrant(
      context.env.DB,
      {
        courseId: body.courseId,
        expiresAt: body.expiresAt,
        sourceId: body.sourceId,
        startsAt,
        userId: body.userId,
      },
      { actorUserId: actor.user.id, reason: body.reason, requestId: context.get('requestId') },
    );
    return context.json(result, result.created ? 201 : 200);
  });

  app.get('/api/admin/entitlements/:entitlementId/revoke-preview', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'access:manage');
    return context.json(
      await previewEntitlementRevocation(context.env.DB, context.req.param('entitlementId')),
    );
  });

  app.post('/api/admin/entitlements/:entitlementId/suspend', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'access:manage');
    await requireRecentAuth(context, actor);
    const body = parseBody(entitlementActionBody.safeParse(await jsonBody(context)));
    await changeEntitlementStatus(context.env.DB, context.req.param('entitlementId'), 'SUSPEND', {
      actorUserId: actor.user.id,
      reason: body.reason,
      requestId: context.get('requestId'),
    });
    return context.json({ suspended: true });
  });

  app.post('/api/admin/entitlements/:entitlementId/restore', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'access:manage');
    await requireRecentAuth(context, actor);
    const body = parseBody(entitlementActionBody.safeParse(await jsonBody(context)));
    await changeEntitlementStatus(context.env.DB, context.req.param('entitlementId'), 'RESTORE', {
      actorUserId: actor.user.id,
      reason: body.reason,
      requestId: context.get('requestId'),
    });
    return context.json({ restored: true });
  });

  app.post('/api/admin/entitlements/:entitlementId/revoke', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'access:manage');
    await requireRecentAuth(context, actor);
    const body = parseBody(revokeBody.safeParse(await jsonBody(context)));
    await changeEntitlementStatus(context.env.DB, context.req.param('entitlementId'), 'REVOKE', {
      actorUserId: actor.user.id,
      reason: body.reason,
      requestId: context.get('requestId'),
    });
    return context.json({ revoked: true });
  });

  app.post('/api/admin/access-blocks', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'access:block');
    await requireRecentAuth(context, actor);
    const body = parseBody(accessBlockBody.safeParse(await jsonBody(context)));
    const startsAt = body.startsAt ?? new Date().toISOString();
    validateWindow(startsAt, body.expiresAt);
    const id = await createAccessBlock(
      context.env.DB,
      {
        expiresAt: body.expiresAt,
        resourceId: body.scopeType === 'RESOURCE' ? body.courseId : null,
        scopeType: body.scopeType,
        startsAt,
        userId: body.userId,
      },
      { actorUserId: actor.user.id, reason: body.reason, requestId: context.get('requestId') },
    );
    return context.json({ id }, 201);
  });

  app.post('/api/admin/access-blocks/:blockId/lift', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'access:block');
    await requireRecentAuth(context, actor);
    const body = parseBody(liftBody.safeParse(await jsonBody(context)));
    await liftAccessBlock(context.env.DB, context.req.param('blockId'), {
      actorUserId: actor.user.id,
      reason: body.reason,
      requestId: context.get('requestId'),
    });
    return context.json({ lifted: true });
  });
}

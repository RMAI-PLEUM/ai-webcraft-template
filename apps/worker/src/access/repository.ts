import type {
  CourseAccessDecision,
  LearningCourseCatalogResponse,
  LearningCourseSummary,
} from '@lms/contracts';

import { AppError } from '../errors';
import {
  globalContinueLearning,
  lessonTitlesForCurrentCourses,
  progressSummariesForCourses,
} from '../progress/repository';
import {
  resolveEffectiveAccess,
  type AccessBlockEvidence,
  type AccessDecision,
  type EntitlementEvidence,
  type EntitlementSourceType,
  type EntitlementStatus,
} from './model';

interface EntitlementRow {
  created_at: string;
  created_by_user_id: string | null;
  expires_at: string | null;
  granted_at: string;
  id: string;
  reason: string | null;
  resource_id: string;
  resource_type: string;
  revoked_at: string | null;
  source_id: string;
  source_type: EntitlementSourceType;
  starts_at: string;
  status: EntitlementStatus;
  suspended_at: string | null;
  updated_at: string;
  user_id: string;
}

interface AccessBlockRow {
  created_at: string;
  created_by_user_id: string | null;
  expires_at: string | null;
  id: string;
  lifted_at: string | null;
  lifted_by_user_id: string | null;
  reason: string;
  resource_id: string | null;
  resource_type: string | null;
  scope_type: 'RESOURCE' | 'USER';
  starts_at: string;
  status: 'ACTIVE' | 'LIFTED';
  updated_at: string;
  user_id: string;
}

interface CourseResourceRow {
  description: string;
  id: string;
  published_at: string | null;
  slug: string;
  status: 'ARCHIVED' | 'DRAFT' | 'PUBLISHED';
  subtitle: string | null;
  thumbnail_media_id: string | null;
  title: string;
  visibility: 'LISTED' | 'UNLISTED';
}

export interface MutationAudit {
  actorUserId: string;
  reason: string;
  requestId: string;
}

export interface ManualGrantInput {
  courseId: string;
  expiresAt: string | null;
  sourceId: string;
  startsAt: string;
  userId: string;
}

export interface AccessBlockInput {
  expiresAt: string | null;
  resourceId: string | null;
  scopeType: 'RESOURCE' | 'USER';
  startsAt: string;
  userId: string;
}

export interface EntitlementView {
  createdAt: string;
  expiresAt: string | null;
  grantedAt: string;
  id: string;
  reason: string | null;
  resourceId: string;
  resourceType: string;
  revokedAt: string | null;
  sourceId: string;
  sourceType: EntitlementSourceType;
  startsAt: string;
  status: EntitlementStatus;
  suspendedAt: string | null;
}

export interface AccessBlockView {
  createdAt: string;
  expiresAt: string | null;
  id: string;
  liftedAt: string | null;
  reason: string;
  resourceId: string | null;
  resourceType: string | null;
  scopeType: 'RESOURCE' | 'USER';
  startsAt: string;
  status: 'ACTIVE' | 'LIFTED';
}

function entitlementEvidence(row: EntitlementRow): EntitlementEvidence {
  return {
    expiresAt: row.expires_at,
    id: row.id,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    sourceId: row.source_id,
    sourceType: row.source_type,
    startsAt: row.starts_at,
    status: row.status,
    userId: row.user_id,
  };
}

function blockEvidence(row: AccessBlockRow): AccessBlockEvidence {
  return {
    expiresAt: row.expires_at,
    id: row.id,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    scopeType: row.scope_type,
    startsAt: row.starts_at,
    status: row.status,
    userId: row.user_id,
  };
}

export function publicAccessDecision(decision: AccessDecision): CourseAccessDecision {
  return {
    allowed: decision.allowed,
    evaluatedAt: decision.evaluatedAt,
    nextChangeAt: decision.nextChangeAt,
    reason: decision.reason,
  };
}

function entitlementView(row: EntitlementRow): EntitlementView {
  return {
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    grantedAt: row.granted_at,
    id: row.id,
    reason: row.reason,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    revokedAt: row.revoked_at,
    sourceId: row.source_id,
    sourceType: row.source_type,
    startsAt: row.starts_at,
    status: row.status,
    suspendedAt: row.suspended_at,
  };
}

function blockView(row: AccessBlockRow): AccessBlockView {
  return {
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    id: row.id,
    liftedAt: row.lifted_at,
    reason: row.reason,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    scopeType: row.scope_type,
    startsAt: row.starts_at,
    status: row.status,
  };
}

async function courseById(database: D1Database, courseId: string): Promise<CourseResourceRow> {
  const course = await database
    .prepare(
      `SELECT id, slug, title, subtitle, description, thumbnail_media_id, status, visibility,
              published_at FROM course WHERE id = ?`,
    )
    .bind(courseId)
    .first<CourseResourceRow>();
  if (!course) throw new AppError('COURSE_NOT_FOUND', 'Course not found', 404, 'validation');
  return course;
}

export async function courseResourceBySlug(
  database: D1Database,
  slug: string,
): Promise<CourseResourceRow> {
  const course = await database
    .prepare(
      `SELECT id, slug, title, subtitle, description, thumbnail_media_id, status, visibility,
              published_at FROM course WHERE lower(slug) = lower(?)`,
    )
    .bind(slug)
    .first<CourseResourceRow>();
  if (!course || course.status !== 'PUBLISHED') {
    throw new AppError('COURSE_NOT_FOUND', 'Published course not found', 404, 'validation');
  }
  return course;
}

async function accessEvidence(database: D1Database, userId: string) {
  const [account, grants, blocks] = await Promise.all([
    database
      .prepare('SELECT status FROM app_account WHERE user_id = ?')
      .bind(userId)
      .first<{ status: string }>(),
    database
      .prepare('SELECT * FROM entitlement WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<EntitlementRow>(),
    database
      .prepare('SELECT * FROM access_block WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<AccessBlockRow>(),
  ]);
  return {
    accountActive: account?.status === 'ACTIVE',
    blocks: blocks.results,
    grants: grants.results,
  };
}

export async function resolveCourseAccess(
  database: D1Database,
  userId: string,
  course: CourseResourceRow,
  now = new Date(),
): Promise<AccessDecision> {
  const evidence = await accessEvidence(database, userId);
  return resolveEffectiveAccess(
    {
      accountActive: evidence.accountActive,
      blocks: evidence.blocks.map(blockEvidence),
      entitlements: evidence.grants.map(entitlementEvidence),
      resourceAvailable: course.status === 'PUBLISHED',
      resourceId: course.id,
      resourceType: 'COURSE',
      userId,
    },
    now,
  );
}

/**
 * True when the user currently has effective access to at least one published course.
 * Uses the same resolver as the learner catalog, so expired, not-started, suspended, revoked
 * and blocked entitlements (user- or course-scoped) never count.
 */
export async function hasAnyActiveCourseAccess(
  database: D1Database,
  userId: string,
  now = new Date(),
): Promise<boolean> {
  const [evidence, courses] = await Promise.all([
    accessEvidence(database, userId),
    database
      .prepare(
        `SELECT DISTINCT c.id FROM entitlement e JOIN course c ON c.id = e.resource_id
         WHERE e.user_id = ? AND e.resource_type = 'COURSE' AND c.status = 'PUBLISHED'`,
      )
      .bind(userId)
      .all<{ id: string }>(),
  ]);
  const blocks = evidence.blocks.map(blockEvidence);
  const entitlements = evidence.grants.map(entitlementEvidence);
  return courses.results.some(
    (course) =>
      resolveEffectiveAccess(
        {
          accountActive: evidence.accountActive,
          blocks,
          entitlements,
          resourceAvailable: true,
          resourceId: course.id,
          resourceType: 'COURSE',
          userId,
        },
        now,
      ).allowed,
  );
}

export async function listLearningCourses(
  database: D1Database,
  userId: string,
  now = new Date(),
): Promise<LearningCourseCatalogResponse> {
  const [coursesResult, evidence] = await Promise.all([
    database
      .prepare(
        `SELECT id, slug, title, subtitle, description, thumbnail_media_id, status, visibility,
                published_at FROM course WHERE status = 'PUBLISHED' ORDER BY sort_order, updated_at DESC`,
      )
      .all<CourseResourceRow>(),
    accessEvidence(database, userId),
  ]);
  const active: LearningCourseSummary[] = [];
  const locked: LearningCourseSummary[] = [];
  for (const course of coursesResult.results) {
    const access = resolveEffectiveAccess(
      {
        accountActive: evidence.accountActive,
        blocks: evidence.blocks.map(blockEvidence),
        entitlements: evidence.grants.map(entitlementEvidence),
        resourceAvailable: true,
        resourceId: course.id,
        resourceType: 'COURSE',
        userId,
      },
      now,
    );
    const summary: LearningCourseSummary = {
      access: publicAccessDecision(access),
      description: course.description,
      id: course.id,
      publishedAt: course.published_at!,
      slug: course.slug,
      subtitle: course.subtitle,
      thumbnailMediaId: course.thumbnail_media_id,
      title: course.title,
    };
    if (access.allowed) active.push(summary);
    else if (course.visibility === 'LISTED') locked.push(summary);
  }
  const progress = await progressSummariesForCourses(database, userId, active);
  for (const course of active) {
    const summary = progress.get(course.id);
    if (summary) course.progress = summary;
  }
  const lessonTitles = await lessonTitlesForCurrentCourses(
    database,
    active.map((course) => course.id),
  );
  return {
    active,
    continueLearning: globalContinueLearning(active, progress, lessonTitles),
    locked,
  };
}

function auditStatement(
  database: D1Database,
  input: MutationAudit & {
    accessBlockId?: string;
    after?: unknown;
    before?: unknown;
    entitlementId?: string;
    eventType: string;
    resourceId?: string | null;
    resourceType?: string | null;
    subjectUserId: string;
  },
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO access_audit_event
       (id, actor_user_id, subject_user_id, resource_type, resource_id, entitlement_id,
        access_block_id, event_type, reason, before_json, after_json, request_id, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorUserId,
      input.subjectUserId,
      input.resourceType ?? null,
      input.resourceId ?? null,
      input.entitlementId ?? null,
      input.accessBlockId ?? null,
      input.eventType,
      input.reason,
      input.before === undefined ? null : JSON.stringify(input.before),
      input.after === undefined ? null : JSON.stringify(input.after),
      input.requestId,
      new Date().toISOString(),
    );
}

export async function createManualGrant(
  database: D1Database,
  input: ManualGrantInput,
  audit: MutationAudit,
): Promise<{ created: boolean; id: string }> {
  await courseById(database, input.courseId);
  const user = await database
    .prepare('SELECT id FROM "user" WHERE id = ?')
    .bind(input.userId)
    .first();
  if (!user) throw new AppError('USER_NOT_FOUND', 'User not found', 404, 'validation');
  const existing = await database
    .prepare(
      `SELECT id FROM entitlement WHERE user_id = ? AND resource_type = 'COURSE'
       AND resource_id = ? AND source_type = 'MANUAL' AND source_id = ?`,
    )
    .bind(input.userId, input.courseId, input.sourceId)
    .first<{ id: string }>();
  if (existing) return { created: false, id: existing.id };
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const after = {
    expiresAt: input.expiresAt,
    id,
    resourceId: input.courseId,
    resourceType: 'COURSE',
    sourceId: input.sourceId,
    sourceType: 'MANUAL',
    startsAt: input.startsAt,
    status: 'ACTIVE',
    userId: input.userId,
  };
  try {
    await database.batch([
      database
        .prepare(
          `INSERT INTO entitlement
           (id, user_id, resource_type, resource_id, source_type, source_id, status, starts_at,
            expires_at, granted_at, created_by_user_id, reason, created_at, updated_at)
           VALUES (?, ?, 'COURSE', ?, 'MANUAL', ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          input.userId,
          input.courseId,
          input.sourceId,
          input.startsAt,
          input.expiresAt,
          now,
          audit.actorUserId,
          audit.reason,
          now,
          now,
        ),
      auditStatement(database, {
        ...audit,
        after,
        entitlementId: id,
        eventType: 'ENTITLEMENT_GRANTED',
        resourceId: input.courseId,
        resourceType: 'COURSE',
        subjectUserId: input.userId,
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('unique')) {
      const concurrent = await database
        .prepare(
          `SELECT id FROM entitlement WHERE user_id = ? AND resource_type = 'COURSE'
           AND resource_id = ? AND source_type = 'MANUAL' AND source_id = ?`,
        )
        .bind(input.userId, input.courseId, input.sourceId)
        .first<{ id: string }>();
      if (concurrent) return { created: false, id: concurrent.id };
    }
    throw error;
  }
  return { created: true, id };
}

async function requireEntitlement(database: D1Database, id: string): Promise<EntitlementRow> {
  const row = await database
    .prepare('SELECT * FROM entitlement WHERE id = ?')
    .bind(id)
    .first<EntitlementRow>();
  if (!row) throw new AppError('ENTITLEMENT_NOT_FOUND', 'Entitlement not found', 404, 'validation');
  return row;
}

export async function changeEntitlementStatus(
  database: D1Database,
  id: string,
  action: 'RESTORE' | 'REVOKE' | 'SUSPEND',
  audit: MutationAudit,
): Promise<void> {
  const before = await requireEntitlement(database, id);
  const allowed: Record<typeof action, EntitlementStatus[]> = {
    RESTORE: ['SUSPENDED'],
    REVOKE: ['ACTIVE', 'SUSPENDED'],
    SUSPEND: ['ACTIVE'],
  };
  if (!allowed[action].includes(before.status)) {
    throw new AppError(
      'ENTITLEMENT_STATE_INVALID',
      `Cannot ${action.toLowerCase()} an entitlement in ${before.status} state`,
      409,
      'invariant',
    );
  }
  const now = new Date().toISOString();
  const status: EntitlementStatus =
    action === 'RESTORE' ? 'ACTIVE' : action === 'REVOKE' ? 'REVOKED' : 'SUSPENDED';
  const eventType = {
    RESTORE: 'ENTITLEMENT_RESTORED',
    REVOKE: 'ENTITLEMENT_REVOKED',
    SUSPEND: 'ENTITLEMENT_SUSPENDED',
  }[action];
  const after = {
    ...entitlementView(before),
    revokedAt: action === 'REVOKE' ? now : before.revoked_at,
    status,
    suspendedAt: action === 'SUSPEND' ? now : action === 'RESTORE' ? null : before.suspended_at,
  };
  await database.batch([
    database
      .prepare(
        `UPDATE entitlement SET status = ?, suspended_at = ?, revoked_at = ?,
         updated_at = ? WHERE id = ?`,
      )
      .bind(status, after.suspendedAt, after.revokedAt, now, id),
    auditStatement(database, {
      ...audit,
      after,
      before: entitlementView(before),
      entitlementId: id,
      eventType,
      resourceId: before.resource_id,
      resourceType: before.resource_type,
      subjectUserId: before.user_id,
    }),
  ]);
}

export async function previewEntitlementRevocation(
  database: D1Database,
  id: string,
  now = new Date(),
) {
  const target = await requireEntitlement(database, id);
  const course = await courseById(database, target.resource_id);
  const evidence = await accessEvidence(database, target.user_id);
  const before = resolveEffectiveAccess(
    {
      accountActive: evidence.accountActive,
      blocks: evidence.blocks.map(blockEvidence),
      entitlements: evidence.grants.map(entitlementEvidence),
      resourceAvailable: course.status === 'PUBLISHED',
      resourceId: target.resource_id,
      resourceType: target.resource_type,
      userId: target.user_id,
    },
    now,
  );
  const after = resolveEffectiveAccess(
    {
      accountActive: evidence.accountActive,
      blocks: evidence.blocks.map(blockEvidence),
      entitlements: evidence.grants.map((row) =>
        entitlementEvidence(row.id === id ? { ...row, status: 'REVOKED' } : row),
      ),
      resourceAvailable: course.status === 'PUBLISHED',
      resourceId: target.resource_id,
      resourceType: target.resource_type,
      userId: target.user_id,
    },
    now,
  );
  return {
    after: publicAccessDecision(after),
    before: publicAccessDecision(before),
    entitlement: entitlementView(target),
    removesEffectiveAccess: before.allowed && !after.allowed,
  };
}

export async function createAccessBlock(
  database: D1Database,
  input: AccessBlockInput,
  audit: MutationAudit,
): Promise<string> {
  const user = await database
    .prepare('SELECT id FROM "user" WHERE id = ?')
    .bind(input.userId)
    .first();
  if (!user) throw new AppError('USER_NOT_FOUND', 'User not found', 404, 'validation');
  if (input.scopeType === 'RESOURCE') await courseById(database, input.resourceId!);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const after = {
    expiresAt: input.expiresAt,
    id,
    resourceId: input.resourceId,
    resourceType: input.scopeType === 'RESOURCE' ? 'COURSE' : null,
    scopeType: input.scopeType,
    startsAt: input.startsAt,
    status: 'ACTIVE',
    userId: input.userId,
  };
  await database.batch([
    database
      .prepare(
        `INSERT INTO access_block
         (id, user_id, scope_type, resource_type, resource_id, status, starts_at, expires_at,
          reason, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.userId,
        input.scopeType,
        input.scopeType === 'RESOURCE' ? 'COURSE' : null,
        input.resourceId,
        input.startsAt,
        input.expiresAt,
        audit.reason,
        audit.actorUserId,
        now,
        now,
      ),
    auditStatement(database, {
      ...audit,
      accessBlockId: id,
      after,
      eventType: 'ACCESS_BLOCK_CREATED',
      resourceId: input.resourceId,
      resourceType: input.scopeType === 'RESOURCE' ? 'COURSE' : null,
      subjectUserId: input.userId,
    }),
  ]);
  return id;
}

export async function liftAccessBlock(
  database: D1Database,
  id: string,
  audit: MutationAudit,
): Promise<void> {
  const before = await database
    .prepare('SELECT * FROM access_block WHERE id = ?')
    .bind(id)
    .first<AccessBlockRow>();
  if (!before)
    throw new AppError('ACCESS_BLOCK_NOT_FOUND', 'Access block not found', 404, 'validation');
  if (before.status !== 'ACTIVE') {
    throw new AppError(
      'ACCESS_BLOCK_ALREADY_LIFTED',
      'Access block is already lifted',
      409,
      'invariant',
    );
  }
  const now = new Date().toISOString();
  const after = { ...blockView(before), liftedAt: now, status: 'LIFTED' };
  await database.batch([
    database
      .prepare(
        `UPDATE access_block SET status = 'LIFTED', lifted_by_user_id = ?, lifted_at = ?,
         updated_at = ? WHERE id = ?`,
      )
      .bind(audit.actorUserId, now, now, id),
    auditStatement(database, {
      ...audit,
      accessBlockId: id,
      after,
      before: blockView(before),
      eventType: 'ACCESS_BLOCK_LIFTED',
      resourceId: before.resource_id,
      resourceType: before.resource_type,
      subjectUserId: before.user_id,
    }),
  ]);
}

export async function adminAccessSummary(database: D1Database, userId: string, now = new Date()) {
  const [evidence, courses] = await Promise.all([
    accessEvidence(database, userId),
    database
      .prepare(
        `SELECT id, slug, title, subtitle, description, thumbnail_media_id, status, visibility,
                published_at FROM course
         WHERE id IN (
           SELECT resource_id FROM entitlement WHERE user_id = ? AND resource_type = 'COURSE'
           UNION SELECT resource_id FROM access_block
             WHERE user_id = ? AND resource_type = 'COURSE' AND resource_id IS NOT NULL
         ) ORDER BY updated_at DESC`,
      )
      .bind(userId, userId)
      .all<CourseResourceRow>(),
  ]);
  return {
    blocks: evidence.blocks.map(blockView),
    entitlements: evidence.grants.map(entitlementView),
    resources: courses.results.map((course) => ({
      access: publicAccessDecision(
        resolveEffectiveAccess(
          {
            accountActive: evidence.accountActive,
            blocks: evidence.blocks.map(blockEvidence),
            entitlements: evidence.grants.map(entitlementEvidence),
            resourceAvailable: course.status === 'PUBLISHED',
            resourceId: course.id,
            resourceType: 'COURSE',
            userId,
          },
          now,
        ),
      ),
      id: course.id,
      slug: course.slug,
      status: course.status,
      title: course.title,
    })),
    userId,
  };
}

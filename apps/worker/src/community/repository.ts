import type {
  CommunityAuthor,
  CommunityFeedResponse,
  CommunityPost,
  CommunityReply,
} from '@lms/contracts';

import { AppError } from '../errors';

export const COMMUNITY_FEED_LIMIT = 50;

/** The signed-in caller; `isTeacher` drives canDelete/canPin. */
export type CommunityViewer = CommunityAuthor;

interface AuthorColumns {
  author_display_name: string;
  author_id: string;
  author_is_teacher: number;
}

interface PostRow extends AuthorColumns {
  body: string;
  created_at: string;
  id: string;
  pinned: number;
}

interface ReplyRow extends AuthorColumns {
  body: string;
  created_at: string;
  id: string;
  post_id: string;
}

const AUTHOR_SELECT = `u.id AS author_id,
  COALESCE(NULLIF(trim(pr.display_name), ''), u.name) AS author_display_name,
  CASE WHEN u.role IN ('admin', 'super_admin') THEN 1 ELSE 0 END AS author_is_teacher`;

const POST_SELECT = `SELECT p.id, p.body, p.pinned, p.created_at, ${AUTHOR_SELECT}
  FROM community_post p
  JOIN "user" u ON u.id = p.author_user_id
  LEFT JOIN profile pr ON pr.user_id = u.id`;

const REPLY_SELECT = `SELECT r.id, r.post_id, r.body, r.created_at, ${AUTHOR_SELECT}
  FROM community_reply r
  JOIN "user" u ON u.id = r.author_user_id
  LEFT JOIN profile pr ON pr.user_id = u.id`;

function author(row: AuthorColumns): CommunityAuthor {
  return {
    displayName: row.author_display_name,
    id: row.author_id,
    isTeacher: row.author_is_teacher === 1,
  };
}

function replyView(row: ReplyRow, viewer: CommunityViewer): CommunityReply {
  return {
    author: author(row),
    body: row.body,
    canDelete: viewer.isTeacher || row.author_id === viewer.id,
    createdAt: row.created_at,
    id: row.id,
  };
}

function postView(row: PostRow, replies: CommunityReply[], viewer: CommunityViewer): CommunityPost {
  return {
    author: author(row),
    body: row.body,
    canDelete: viewer.isTeacher || row.author_id === viewer.id,
    canPin: viewer.isTeacher,
    createdAt: row.created_at,
    id: row.id,
    pinned: row.pinned === 1,
    replies,
  };
}

function notFound(): AppError {
  return new AppError('COMMUNITY_NOT_FOUND', 'ไม่พบโพสต์นี้', 404, 'validation');
}

export async function viewerFor(
  database: D1Database,
  userId: string,
  isTeacher: boolean,
): Promise<CommunityViewer> {
  const row = await database
    .prepare(
      `SELECT COALESCE(NULLIF(trim(pr.display_name), ''), u.name) AS displayName
       FROM "user" u LEFT JOIN profile pr ON pr.user_id = u.id WHERE u.id = ?`,
    )
    .bind(userId)
    .first<{ displayName: string }>();
  return { displayName: row?.displayName ?? '', id: userId, isTeacher };
}

async function repliesFor(
  database: D1Database,
  postIds: string[],
  viewer: CommunityViewer,
): Promise<Map<string, CommunityReply[]>> {
  const grouped = new Map<string, CommunityReply[]>(postIds.map((id) => [id, []]));
  if (!postIds.length) return grouped;
  const rows = await database
    .prepare(
      `${REPLY_SELECT}
       WHERE r.deleted_at IS NULL AND r.post_id IN (SELECT value FROM json_each(?))
       ORDER BY r.created_at ASC, r.rowid ASC`,
    )
    .bind(JSON.stringify(postIds))
    .all<ReplyRow>();
  for (const row of rows.results) grouped.get(row.post_id)?.push(replyView(row, viewer));
  return grouped;
}

export async function listFeed(
  database: D1Database,
  viewer: CommunityViewer,
): Promise<CommunityFeedResponse> {
  const posts = await database
    .prepare(
      `${POST_SELECT}
       WHERE p.deleted_at IS NULL
       ORDER BY p.pinned DESC, p.created_at DESC, p.rowid DESC
       LIMIT ?`,
    )
    .bind(COMMUNITY_FEED_LIMIT)
    .all<PostRow>();
  const replies = await repliesFor(
    database,
    posts.results.map((row) => row.id),
    viewer,
  );
  return {
    posts: posts.results.map((row) => postView(row, replies.get(row.id) ?? [], viewer)),
    viewer,
  };
}

export async function getPost(
  database: D1Database,
  postId: string,
  viewer: CommunityViewer,
): Promise<CommunityPost> {
  const row = await database
    .prepare(`${POST_SELECT} WHERE p.id = ? AND p.deleted_at IS NULL`)
    .bind(postId)
    .first<PostRow>();
  if (!row) throw notFound();
  const replies = await repliesFor(database, [row.id], viewer);
  return postView(row, replies.get(row.id) ?? [], viewer);
}

export async function createPost(
  database: D1Database,
  viewer: CommunityViewer,
  body: string,
): Promise<CommunityPost> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await database
    .prepare(
      `INSERT INTO community_post (id, author_user_id, body, pinned, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`,
    )
    .bind(id, viewer.id, body, now, now)
    .run();
  return getPost(database, id, viewer);
}

export async function createReply(
  database: D1Database,
  viewer: CommunityViewer,
  postId: string,
  body: string,
): Promise<CommunityReply> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  // Insert only while the parent post is live, so a reply can never attach to a deleted post.
  const result = await database
    .prepare(
      `INSERT INTO community_reply (id, post_id, author_user_id, body, created_at)
       SELECT ?, p.id, ?, ?, ? FROM community_post p WHERE p.id = ? AND p.deleted_at IS NULL`,
    )
    .bind(id, viewer.id, body, now, postId)
    .run();
  if (!result.meta.changes) throw notFound();
  const row = await database.prepare(`${REPLY_SELECT} WHERE r.id = ?`).bind(id).first<ReplyRow>();
  if (!row) throw notFound();
  return replyView(row, viewer);
}

function forbidden(): AppError {
  return new AppError(
    'COMMUNITY_FORBIDDEN',
    'You do not have permission for this action',
    403,
    'authorization',
  );
}

export async function deletePost(
  database: D1Database,
  viewer: CommunityViewer,
  postId: string,
): Promise<void> {
  const row = await database
    .prepare('SELECT author_user_id FROM community_post WHERE id = ? AND deleted_at IS NULL')
    .bind(postId)
    .first<{ author_user_id: string }>();
  if (!row) throw notFound();
  if (!viewer.isTeacher && row.author_user_id !== viewer.id) throw forbidden();
  const now = new Date().toISOString();
  await database
    .prepare(
      `UPDATE community_post SET deleted_at = ?, deleted_by_user_id = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .bind(now, viewer.id, now, postId)
    .run();
}

export async function deleteReply(
  database: D1Database,
  viewer: CommunityViewer,
  postId: string,
  replyId: string,
): Promise<void> {
  const row = await database
    .prepare(
      `SELECT r.author_user_id FROM community_reply r
       JOIN community_post p ON p.id = r.post_id
       WHERE r.id = ? AND r.post_id = ? AND r.deleted_at IS NULL AND p.deleted_at IS NULL`,
    )
    .bind(replyId, postId)
    .first<{ author_user_id: string }>();
  if (!row) throw notFound();
  if (!viewer.isTeacher && row.author_user_id !== viewer.id) throw forbidden();
  await database
    .prepare(
      `UPDATE community_reply SET deleted_at = ?, deleted_by_user_id = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .bind(new Date().toISOString(), viewer.id, replyId)
    .run();
}

export async function setPinned(
  database: D1Database,
  viewer: CommunityViewer,
  postId: string,
  pinned: boolean,
): Promise<CommunityPost> {
  if (!viewer.isTeacher) throw forbidden();
  const result = await database
    .prepare(
      `UPDATE community_post SET pinned = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .bind(pinned ? 1 : 0, new Date().toISOString(), postId)
    .run();
  if (!result.meta.changes) throw notFound();
  return getPost(database, postId, viewer);
}

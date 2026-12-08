-- Community feed (layout D): text-only posts and one level of replies.
-- Additive only. Bodies are stored as plain text exactly as submitted (after
-- trimming); clients must escape them. Rows are soft-deleted via deleted_at.

CREATE TABLE community_post (
  id TEXT NOT NULL PRIMARY KEY,
  author_user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by_user_id TEXT REFERENCES "user" (id) ON DELETE SET NULL
);

CREATE TABLE community_reply (
  id TEXT NOT NULL PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES community_post (id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by_user_id TEXT REFERENCES "user" (id) ON DELETE SET NULL
);

-- Feed order: live posts, pinned first, then newest.
CREATE INDEX community_post_feed_idx
  ON community_post (pinned DESC, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX community_post_author_idx ON community_post (author_user_id, created_at);

-- Replies of a post, oldest first.
CREATE INDEX community_reply_post_time_idx
  ON community_reply (post_id, created_at)
  WHERE deleted_at IS NULL;

CREATE INDEX community_reply_author_idx ON community_reply (author_user_id, created_at);

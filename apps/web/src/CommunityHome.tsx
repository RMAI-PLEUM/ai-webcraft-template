import {
  COMMUNITY_POST_MAX_LENGTH,
  COMMUNITY_REPLY_MAX_LENGTH,
  type CommunityAuthor,
  type CommunityFeedResponse,
  type CommunityPost,
} from '@lms/contracts';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import {
  CommunityRequestError,
  communityApi,
  communityAuthorLabel,
  communityErrorMessage,
  communityParticipants,
  communityTime,
  initialOf,
  sortCommunityPosts,
} from './community-api';

type FeedState =
  | { status: 'loading' }
  | { status: 'error'; message: string; code: number }
  | { status: 'ready'; feed: CommunityFeedResponse };

function Avatar({ author }: { author: CommunityAuthor }) {
  return (
    <span className={`community-avatar${author.isTeacher ? ' is-teacher' : ''}`} aria-hidden="true">
      {initialOf(author.displayName)}
    </span>
  );
}

function Composer({
  label,
  placeholder,
  maxLength,
  submitLabel,
  onSubmit,
  compact = false,
}: {
  label: string;
  placeholder: string;
  maxLength: number;
  submitLabel: string;
  onSubmit: (body: string) => Promise<void>;
  compact?: boolean;
}) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setMessage('');
    try {
      await onSubmit(text);
      setBody('');
    } catch (cause) {
      setMessage(communityErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={`community-composer${compact ? ' is-compact' : ''}`} onSubmit={submit}>
      <label>
        <span className="sr-only">{label}</span>
        <textarea
          value={body}
          maxLength={maxLength}
          rows={compact ? 1 : 3}
          placeholder={placeholder}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      <div className="community-composer-actions">
        {!compact && (
          <small aria-live="polite">
            {body.length}/{maxLength}
          </small>
        )}
        <button className="primary-button" type="submit" disabled={busy || !body.trim()}>
          {busy ? 'กำลังส่ง…' : submitLabel}
        </button>
      </div>
      {message && (
        <p className="community-error" role="alert">
          {message}
        </p>
      )}
    </form>
  );
}

function PostCard({ post, onChanged }: { post: CommunityPost; onChanged: () => Promise<void> }) {
  const [message, setMessage] = useState('');
  async function run(action: () => Promise<unknown>) {
    setMessage('');
    try {
      await action();
      await onChanged();
    } catch (cause) {
      setMessage(communityErrorMessage(cause));
    }
  }
  return (
    <article className={`community-post${post.author.isTeacher ? ' is-teacher' : ''}`}>
      <Avatar author={post.author} />
      <div className="community-post-body">
        <header>
          <strong>{communityAuthorLabel(post.author)}</strong>
          {post.author.isTeacher && (
            <span className="community-name">{post.author.displayName}</span>
          )}
          {post.pinned && <span className="community-pin">ปักหมุด</span>}
          <time dateTime={post.createdAt}>{communityTime(post.createdAt)}</time>
        </header>
        <p className="community-text">{post.body}</p>
        {(post.canPin || post.canDelete) && (
          <div className="community-post-actions">
            {post.canPin && (
              <button
                type="button"
                className="text-button"
                onClick={() => void run(() => communityApi.pin(post.id, !post.pinned))}
              >
                {post.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'}
              </button>
            )}
            {post.canDelete && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  if (window.confirm('ลบโพสต์นี้?')) void run(() => communityApi.remove(post.id));
                }}
              >
                ลบ
              </button>
            )}
          </div>
        )}
        {post.replies.length > 0 && (
          <ul className="community-replies" aria-label="ความคิดเห็น">
            {post.replies.map((reply) => (
              <li key={reply.id}>
                <Avatar author={reply.author} />
                <div>
                  <strong>{reply.author.displayName}</strong>
                  {reply.author.isTeacher && <span className="community-pin">ทีมงาน</span>}
                  <time dateTime={reply.createdAt}>{communityTime(reply.createdAt)}</time>
                  <p className="community-text">{reply.body}</p>
                  {reply.canDelete && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        if (window.confirm('ลบความคิดเห็นนี้?'))
                          void run(() => communityApi.removeReply(post.id, reply.id));
                      }}
                    >
                      ลบ
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <Composer
          compact
          label={`ตอบกลับโพสต์ของ ${post.author.displayName}`}
          placeholder="เขียนความคิดเห็น…"
          maxLength={COMMUNITY_REPLY_MAX_LENGTH}
          submitLabel="ตอบ"
          onSubmit={async (body) => {
            await communityApi.reply(post.id, body);
            await onChanged();
          }}
        />
        {message && (
          <p className="community-error" role="alert">
            {message}
          </p>
        )}
      </div>
    </article>
  );
}

/** Loads and renders the feed. Exported pieces are pure so tests can render them directly. */
export function CommunityFeedView({
  state,
  onChanged,
}: {
  state: FeedState;
  onChanged: () => Promise<void>;
}) {
  if (state.status === 'loading')
    return (
      <p className="layout-status" role="status">
        กำลังโหลดชุมชน…
      </p>
    );
  if (state.status === 'error')
    return (
      <div className="community-gate" role="alert">
        <p>{state.message}</p>
        {state.code === 401 && (
          <a className="primary-button" href="/login">
            เข้าสู่ระบบ
          </a>
        )}
      </div>
    );
  const { feed } = state;
  return (
    <>
      <div className="community-compose-card">
        <Avatar author={feed.viewer} />
        <Composer
          label="เขียนโพสต์ใหม่"
          placeholder={
            feed.viewer.isTeacher ? 'ประกาศถึงนักเรียนทุกคน…' : 'เขียนอะไรถึงเพื่อนๆ ในกลุ่ม…'
          }
          maxLength={COMMUNITY_POST_MAX_LENGTH}
          submitLabel="โพสต์"
          onSubmit={async (body) => {
            await communityApi.post(body);
            await onChanged();
          }}
        />
      </div>
      {feed.posts.length ? (
        sortCommunityPosts(feed.posts).map((post) => (
          <PostCard key={post.id} post={post} onChanged={onChanged} />
        ))
      ) : (
        <p className="layout-status">ยังไม่มีโพสต์ เริ่มทักทายเพื่อนๆ ได้เลย</p>
      )}
    </>
  );
}

export function CommunityMembers({ posts }: { posts: CommunityPost[] }) {
  const people = communityParticipants(posts);
  return (
    <section className="community-members" aria-labelledby="community-members-title">
      <h2 id="community-members-title">สมาชิกที่ร่วมพูดคุย</h2>
      {people.length ? (
        <ul>
          {people.map((person) => (
            <li key={person.id}>
              <Avatar author={person} />
              <span>{person.displayName}</span>
              {person.isTeacher && <span className="community-pin">ทีมงาน</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p>ยังไม่มีใครโพสต์ในชุมชน</p>
      )}
    </section>
  );
}

/** Fetches the feed and turns the outcome into a render state (never throws). */
async function loadFeedState(signal?: AbortSignal): Promise<FeedState> {
  try {
    return { status: 'ready', feed: await communityApi.feed(signal) };
  } catch (cause) {
    const code = cause instanceof CommunityRequestError ? cause.status : 0;
    return { status: 'error', code, message: communityErrorMessage(cause) };
  }
}

function useCommunityFeed() {
  const [state, setState] = useState<FeedState>({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    void loadFeedState(controller.signal).then((next) => {
      if (!controller.signal.aborted) setState(next);
    });
    return () => controller.abort();
  }, []);
  const reload = useCallback(async () => setState(await loadFeedState()), []);
  return { state, reload };
}

export type CommunityTab = 'community' | 'members';

export const COMMUNITY_TABS: Array<[CommunityTab, string, string]> = [
  ['community', 'ชุมชน', '/community'],
  ['members', 'สมาชิก', '/community/members'],
];

export function communityTabOf(pathname: string): CommunityTab {
  if (pathname.startsWith('/community/members')) return 'members';
  return 'community';
}

/** The community module: feed and members as tabs. Any template can show it. */
export function CommunityHome({
  tab,
  aside,
}: {
  tab: CommunityTab;
  /** Optional side column, e.g. the learner's current course. */
  aside?: ReactNode;
}) {
  const { state, reload } = useCommunityFeed();
  return (
    <div className="community-home">
      <div className="community-head">
        <h1>ชุมชน</h1>
        <nav className="community-tabs" aria-label="เมนูชุมชน">
          {COMMUNITY_TABS.map(([value, label, href]) => (
            <a key={value} href={href} aria-current={tab === value ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
      </div>
      <div className="community-grid">
        <section
          className="community-feed"
          aria-label={COMMUNITY_TABS.find(([value]) => value === tab)?.[1]}
        >
          {tab === 'members' && state.status === 'ready' ? (
            <CommunityMembers posts={state.feed.posts} />
          ) : (
            <CommunityFeedView state={state} onChanged={reload} />
          )}
        </section>
        {aside && <aside className="community-course-card">{aside}</aside>}
      </div>
    </div>
  );
}

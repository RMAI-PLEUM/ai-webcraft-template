import { shop } from '@lms/shop';
import type {
  CommunityAuthor,
  CommunityFeedResponse,
  CommunityPost,
  CommunityReply,
} from '@lms/contracts';

export class CommunityRequestError extends Error {
  constructor(readonly status: number) {
    super(`Community request failed with ${status}`);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    ...(init?.body ? { headers: { 'content-type': 'application/json' } } : {}),
  });
  if (!response.ok) throw new CommunityRequestError(response.status);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const communityApi = {
  feed: (signal?: AbortSignal) =>
    request<CommunityFeedResponse>('/api/community/posts', signal ? { signal } : undefined),
  post: (body: string) =>
    request<CommunityPost>('/api/community/posts', {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
  reply: (postId: string, body: string) =>
    request<CommunityReply>(`/api/community/posts/${encodeURIComponent(postId)}/replies`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
  remove: (postId: string) =>
    request<unknown>(`/api/community/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' }),
  removeReply: (postId: string, replyId: string) =>
    request<unknown>(
      `/api/community/posts/${encodeURIComponent(postId)}/replies/${encodeURIComponent(replyId)}`,
      { method: 'DELETE' },
    ),
  pin: (postId: string, pinned: boolean) =>
    request<unknown>(`/api/community/posts/${encodeURIComponent(postId)}/pin`, {
      method: 'POST',
      body: JSON.stringify({ pinned }),
    }),
};

/** Everyone who has posted or replied, teachers first, each listed once. */
export function communityParticipants(posts: CommunityPost[]): CommunityAuthor[] {
  const seen = new Map<string, CommunityAuthor>();
  for (const post of posts) {
    for (const author of [post.author, ...post.replies.map((reply) => reply.author)]) {
      if (!seen.has(author.id)) seen.set(author.id, author);
    }
  }
  return [...seen.values()].sort(
    (left, right) =>
      Number(right.isTeacher) - Number(left.isTeacher) ||
      left.displayName.localeCompare(right.displayName, 'th'),
  );
}

/** Teacher posts first (pinned), then newest. The API already sorts; this keeps UI updates stable. */
export function sortCommunityPosts(posts: CommunityPost[]): CommunityPost[] {
  return [...posts].sort(
    (left, right) =>
      Number(right.pinned) - Number(left.pinned) || right.createdAt.localeCompare(left.createdAt),
  );
}

export function communityAuthorLabel(author: CommunityAuthor): string {
  return author.isTeacher ? `ประกาศจาก${shop.shortName}` : author.displayName;
}

export function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toLocaleUpperCase('th') ?? '?';
}

export function communityTime(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'เมื่อสักครู่';
  if (minutes < 60) return `${minutes} นาทีที่แล้ว`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ชั่วโมงที่แล้ว`;
  return new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
}

export function communityErrorMessage(cause: unknown): string {
  const status = cause instanceof CommunityRequestError ? cause.status : 0;
  if (status === 401) return 'กรุณาเข้าสู่ระบบเพื่อเข้าชุมชน';
  if (status === 403) return 'ชุมชนเปิดสำหรับสมาชิกที่มีคอร์สอยู่เท่านั้น';
  if (status === 400) return 'ข้อความว่างหรือยาวเกินไป';
  if (status === 429) return 'ส่งถี่เกินไป รอสักครู่แล้วลองใหม่';
  return 'ทำรายการไม่สำเร็จ ลองอีกครั้ง';
}

export interface MemberProfile {
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  bio: string | null;
  joinedAt: string;
  avatar: string | null;
}
export interface MemberSelf {
  profile: MemberProfile;
  summary: { started: number; completed: number };
  activity: Array<{ day: string; count: number }>;
  timeZone: string;
}
export interface PublicMemberProfile {
  profile: MemberProfile;
  activity: Array<{ day: string; count: number }>;
  timeZone: string;
}
export interface MemberRow {
  id: string;
  email: string;
  displayName: string;
  username: string | null;
  avatar: string | null;
  status: string;
  joinedAt: string;
  joinedFrom: string | null;
  sourceSystem: string | null;
}
export interface MemberList {
  members: MemberRow[];
  total: number;
  page: number;
  pageSize: number;
}
export interface SharedInvitation {
  id: string;
  expiresAt: string;
  revokedAt: string | null;
  uses: number;
  maxUses: number;
  courseTitle: string;
}
export class MemberApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function memberRequest<T>(
  path: string,
  body?: unknown,
  method = 'POST',
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    method: body === undefined ? 'GET' : method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
      : AbortSignal.timeout(20_000),
  });
  const result = (await response.json().catch(() => null)) as T & { error?: { message?: string } };
  if (!response.ok)
    throw new MemberApiError(
      response.status,
      result?.error?.message ?? 'ดำเนินการไม่ได้ กรุณาลองใหม่',
    );
  if (!result || typeof result !== 'object') throw new Error('MEMBER_RESPONSE_INVALID');
  return result;
}
export function readInvitation(url: URL): string {
  const fragment = new URLSearchParams(url.hash.slice(1));
  const compact = fragment.get('i') ?? '';
  if (/^[a-zA-Z0-9_-]{22,256}$/.test(compact)) return compact;
  const legacy = fragment.get('invite') ?? '';
  return /^[a-zA-Z0-9_-]{32,256}$/.test(legacy) ? legacy : '';
}
export function activityCalendar(activity: MemberSelf['activity'], now = new Date()) {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const today = new Date(`${day}T00:00:00Z`);
  const start = new Date(today);
  start.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 25 * 7);
  const counts = new Map(activity.map((item) => [item.day, item.count]));
  return Array.from({ length: 182 }, (_, index) => {
    const date = new Date(start.getTime() + index * 86400_000);
    const key = date.toISOString().slice(0, 10);
    const count = counts.get(key) ?? 0;
    return { day: key, count, future: key > day, level: Math.min(4, count) };
  });
}
export async function prepareAvatar(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 4_000_000)
    throw new Error('เลือกรูป JPEG, PNG หรือ WebP ไม่เกิน 4 MB');
  const decoded = await decodeAvatarImage(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 384;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('เตรียมรูปไม่ได้ กรุณาลองใหม่');
    const side = Math.min(decoded.width, decoded.height);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 384, 384);
    context.drawImage(
      decoded.source,
      (decoded.width - side) / 2,
      (decoded.height - side) / 2,
      side,
      side,
      0,
      0,
      384,
      384,
    );
    const data = canvas.toDataURL('image/jpeg', 0.8);
    if (data.length > 180_000) throw new Error('รูปใหญ่เกินไป กรุณาเลือกรูปที่เล็กลง');
    return data;
  } finally {
    decoded.release();
  }
}

async function decodeAvatarImage(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Some mobile WebViews expose createImageBitmap but cannot decode camera/gallery files.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('เปิดรูปไม่ได้ กรุณาเลือกรูปอื่น'));
    });
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

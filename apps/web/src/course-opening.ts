import type { LearningCourseResponse } from '@lms/contracts';

export type CourseOpeningErrorKind = 'http' | 'network' | 'response' | 'timeout';

export class CourseOpeningError extends Error {
  constructor(
    readonly kind: CourseOpeningErrorKind,
    readonly status?: number,
  ) {
    // Never copy response bodies, transport errors, URLs or credentials into diagnostics.
    super('COURSE_OPEN_FAILED');
    this.name = 'CourseOpeningError';
  }
}

export interface CourseOpeningState {
  slug: string;
  loading: boolean;
  error?: CourseOpeningError;
}

export function courseOpeningMessage(error: CourseOpeningError): string {
  if (error.status === 401) return 'กรุณาเข้าสู่ระบบอีกครั้ง แล้วกลับมาเปิดคอร์สนี้';
  if (error.status === 403)
    return 'ยังเปิดคอร์สนี้ไม่ได้ กรุณาตรวจสอบบัญชีที่เข้าสู่ระบบ หรือติดต่อผู้ดูแล';
  if (error.status === 404) return 'ไม่พบคอร์สที่พร้อมเรียน กรุณาลองใหม่หรือติดต่อผู้ดูแล';
  if (error.status === 429) return 'มีคำขอมากเกินไป กรุณารอสักครู่แล้วลองใหม่';
  if (error.kind === 'timeout') return 'โหลดคอร์สนานเกินไป กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่';
  if (error.kind === 'network')
    return 'เชื่อมต่อคอร์สไม่สำเร็จ กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่';
  return 'โหลดคอร์สไม่สำเร็จ กรุณาลองใหม่หรือติดต่อผู้ดูแล';
}

export async function loadLearningCourse(slug: string): Promise<LearningCourseResponse> {
  let response: Response;
  try {
    response = await fetch(`/api/learning/courses/${encodeURIComponent(slug)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
  } catch (cause) {
    throw new CourseOpeningError(
      cause instanceof Error && ['TimeoutError', 'AbortError'].includes(cause.name)
        ? 'timeout'
        : 'network',
    );
  }
  if (!response.ok) throw new CourseOpeningError('http', response.status);
  try {
    const body = (await response.json()) as LearningCourseResponse;
    if (
      !body ||
      !body.access?.allowed ||
      !body.course ||
      typeof body.course.id !== 'string' ||
      body.course.slug !== slug ||
      !Array.isArray(body.course.modules)
    )
      throw new CourseOpeningError('response');
    return body;
  } catch {
    throw new CourseOpeningError('response');
  }
}

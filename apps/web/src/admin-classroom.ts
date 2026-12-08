import type { CourseTree } from '@lms/contracts';

import { CourseOpeningError } from './course-opening';

export interface AdminClassroomCourse {
  id: string;
  slug: string;
  title: string;
  description: string;
  subtitle: string | null;
  thumbnailMediaId: string | null;
  status: CourseTree['status'];
}

async function readAdmin(path: string, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000),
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
    return await response.json();
  } catch {
    throw new CourseOpeningError('response');
  }
}

export async function loadAdminClassroom(signal?: AbortSignal): Promise<AdminClassroomCourse[]> {
  const body = (await readAdmin('/api/admin/courses', signal)) as {
    courses?: Array<Record<string, unknown>>;
  } | null;
  if (!Array.isArray(body?.courses)) throw new CourseOpeningError('response');
  return body.courses
    .map((row) => {
      if (
        !row ||
        typeof row.id !== 'string' ||
        typeof row.slug !== 'string' ||
        typeof row.title !== 'string' ||
        !['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(String(row.status))
      )
        throw new CourseOpeningError('response');
      return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        description: typeof row.description === 'string' ? row.description : '',
        subtitle: typeof row.subtitle === 'string' ? row.subtitle : null,
        thumbnailMediaId:
          typeof row.thumbnail_media_id === 'string' ? row.thumbnail_media_id : null,
        status: row.status as CourseTree['status'],
      };
    })
    .filter((course) => course.status !== 'ARCHIVED');
}

export async function loadAdminClassroomCourse(courseId: string): Promise<CourseTree> {
  const body = (await readAdmin(`/api/admin/courses/${encodeURIComponent(courseId)}/preview`)) as {
    course?: CourseTree;
  } | null;
  if (
    !body?.course ||
    body.course.id !== courseId ||
    typeof body.course.slug !== 'string' ||
    typeof body.course.title !== 'string' ||
    !Array.isArray(body.course.modules)
  )
    throw new CourseOpeningError('response');
  return body.course;
}

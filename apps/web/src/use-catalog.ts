import type {
  LearningCourseCatalogResponse,
  LearningCourseResponse,
  LearningCourseSummary,
} from '@lms/contracts';
import { useEffect, useState } from 'react';

import { loadLearningCourse } from './course-opening';
import {
  clearNavigationCache,
  navigationGeneration,
  readNavigationCache,
  writeNavigationCache,
} from './navigation-cache';

export const emptyCatalog: LearningCourseCatalogResponse = { active: [], locked: [] };

export type CatalogStatus = 'loading' | 'ready' | 'error';

export interface CatalogState {
  catalog: LearningCourseCatalogResponse;
  status: CatalogStatus;
  /** HTTP status of a failed load (401 means signed out). */
  errorCode: number | null;
  /** True for the shop owner and admins: signed in, but this route only answers students. */
  shopOwner?: boolean;
  reload: () => void;
}

/**
 * Whether a refused catalog means the session itself is no longer good. The shop owner is refused
 * too (STUDENT_ROUTE_REQUIRED) while properly signed in: resetting then remounts the page, which
 * asks again, and the page never finishes loading.
 */
export async function catalogRefusalEndsSession(response: Response): Promise<boolean> {
  if (response.status === 401) return true;
  if (response.status !== 403) return false;
  const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
  return body?.error?.code !== 'STUDENT_ROUTE_REQUIRED';
}

/**
 * The learner's catalog from `/api/learning/courses`, or a fixed preview for tests. Pass
 * `enabled: false` for the owner and admins: that route only answers students.
 */
export function useLearnerCatalog(
  preview?: LearningCourseCatalogResponse,
  enabled = true,
): CatalogState {
  const [cached] = useState(() =>
    preview ? null : readNavigationCache<LearningCourseCatalogResponse>('learner-catalog'),
  );
  const [catalog, setCatalog] = useState(preview ?? cached ?? emptyCatalog);
  const [status, setStatus] = useState<CatalogStatus>(preview || cached ? 'ready' : 'loading');
  const [errorCode, setErrorCode] = useState<number | null>(null);
  const [shopOwner, setShopOwner] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (preview || !enabled) return;
    const controller = new AbortController();
    const ticket = navigationGeneration();
    void fetch('/api/learning/courses', { signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted || ticket !== navigationGeneration()) return;
        if (!response.ok) {
          const sessionEnded = await catalogRefusalEndsSession(response);
          if (controller.signal.aborted || ticket !== navigationGeneration()) return;
          if (sessionEnded) clearNavigationCache();
          setShopOwner(!sessionEnded && response.status === 403);
          setErrorCode(response.status);
          setStatus('error');
          return;
        }
        const loaded = (await response.json()) as LearningCourseCatalogResponse;
        if (controller.signal.aborted || ticket !== navigationGeneration()) return;
        writeNavigationCache('learner-catalog', loaded, ticket);
        setCatalog(loaded);
        setErrorCode(null);
        setShopOwner(false);
        setStatus('ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error');
      });
    return () => controller.abort();
  }, [preview, enabled, reloadKey]);

  return { catalog, status, errorCode, shopOwner, reload: () => setReloadKey((key) => key + 1) };
}

export type CourseTrees = Record<string, LearningCourseResponse>;

/**
 * Full course trees (modules, lessons, progress) for the courses the learner owns. Pages that
 * show lessons outside a course page (new lessons, boards, search) use these.
 */
export function useCourseTrees(courses: LearningCourseSummary[], preview?: CourseTrees) {
  const [trees, setTrees] = useState<CourseTrees>(preview ?? {});
  const key = courses
    .filter((course) => course.access.allowed)
    .map((course) => course.slug)
    .join('|');
  useEffect(() => {
    if (preview || !key) return;
    let cancelled = false;
    void Promise.allSettled(key.split('|').map((slug) => loadLearningCourse(slug))).then(
      (results) => {
        if (cancelled) return;
        const loaded: CourseTrees = {};
        for (const result of results)
          if (result.status === 'fulfilled') loaded[result.value.course.slug] = result.value;
        setTrees(loaded);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, preview]);
  return trees;
}

export function allCourses(catalog: LearningCourseCatalogResponse): LearningCourseSummary[] {
  return [...catalog.active, ...catalog.locked];
}

/** The course to feature first: the one the learner was last in, else any unfinished one. */
export function featuredCourse(
  catalog: LearningCourseCatalogResponse,
): LearningCourseSummary | null {
  const lastSlug = catalog.continueLearning?.courseSlug;
  return (
    catalog.active.find((course) => course.slug === lastSlug) ??
    catalog.active.find((course) => !course.progress?.currentRevisionCompleted) ??
    catalog.active[0] ??
    catalog.locked[0] ??
    null
  );
}

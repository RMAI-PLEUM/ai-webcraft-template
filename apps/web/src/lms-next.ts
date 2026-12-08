// Learner-facing routes for the course catalog and course overview pages.
export const nextCatalogLocation = '/courses';

export function nextOverviewLocation(slug: string): `/courses/${string}` {
  return `/courses/${encodeURIComponent(slug)}`;
}

export function readNextOverviewLocation(url: URL): string | null {
  const match = /^\/courses\/([^/]+)\/?$/.exec(url.pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

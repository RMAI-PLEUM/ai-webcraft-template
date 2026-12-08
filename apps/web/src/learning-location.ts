export function learningLocation(slug: string, lessonId?: string | null): string {
  return `/learn/${encodeURIComponent(slug)}${lessonId ? `?lesson=${encodeURIComponent(lessonId)}` : ''}`;
}
export function readLearningLocation(url: URL): { slug: string; lessonId: string | null } | null {
  const match = /^\/learn\/([^/]+)\/?$/.exec(url.pathname);
  if (!match?.[1]) return null;
  try {
    return { slug: decodeURIComponent(match[1]), lessonId: url.searchParams.get('lesson') };
  } catch {
    return null;
  }
}

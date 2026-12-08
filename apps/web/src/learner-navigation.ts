export type LearnerReturnDestination =
  | '/'
  | '/classroom'
  | '/courses'
  | '/account'
  | '/account/profile'
  | '/account/settings'
  | '/my-courses'
  | '/search'
  | '/notifications'
  | '/saved'
  | '/certificates'
  | `/courses/${string}`
  | `/learn/${string}`;

// A login return path is navigation only, never a grant of course access.
// Keep only known learner paths; do not forward arbitrary query parameters.
export function safeLearnerDestination(value: string | null): LearnerReturnDestination | null {
  if (
    !value ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    [...value].some((character) => character.charCodeAt(0) <= 32 || character === '\\')
  )
    return null;
  const url = new URL(value, 'https://learner.invalid');
  if (url.origin !== 'https://learner.invalid') return null;
  if (
    [
      '/',
      '/classroom',
      '/courses',
      '/account',
      '/account/profile',
      '/account/settings',
      '/my-courses',
      '/search',
      '/notifications',
      '/saved',
      '/certificates',
    ].includes(url.pathname)
  )
    return url.pathname as LearnerReturnDestination;
  const match = /^\/(courses|learn)\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/?$/.exec(url.pathname);
  if (!match) return null;
  if (match[1] === 'courses') return `/courses/${match[2]}`;
  const lesson = url.searchParams.get('lesson');
  return `/learn/${match[2]}${lesson && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(lesson) ? `?lesson=${encodeURIComponent(lesson)}` : ''}`;
}

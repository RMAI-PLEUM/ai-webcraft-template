import {
  activeTheme,
  isThemeCode,
  shop,
  type FamilyId,
  type ThemeCode,
  type ThemeDefinition,
  type ThemeStructure,
} from '@lms/shop';

/** The design families (A–F). The theme code's letter picks one, its digit the variant. */
export type ShopFamily = FamilyId;

const PREVIEW_KEY = 'lms-theme-preview';

/**
 * Development-only theme preview: `?theme=B4` on any page (kept for the browser tab).
 * Production builds always use shop.config.json, so visitors can never switch it.
 */
export function previewThemeCode(
  search: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
  enabled: boolean,
): ThemeCode | null {
  if (!enabled) return null;
  const requested = new URLSearchParams(search).get('theme')?.trim().toUpperCase();
  if (requested === 'CONFIG') {
    storage?.removeItem(PREVIEW_KEY);
    return null;
  }
  if (requested && isThemeCode(requested)) {
    storage?.setItem(PREVIEW_KEY, requested);
    return requested;
  }
  const stored = storage?.getItem(PREVIEW_KEY) ?? '';
  return isThemeCode(stored) ? stored : null;
}

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * True while a developer previews a template with `?theme=` (dev and demo builds only). Template
 * previews browse as the sample student without signing in; see demo-preview.tsx.
 */
export function themePreviewActive(): boolean {
  if (!(import.meta.env.DEV || __LMS_DEMO__) || typeof window === 'undefined') return false;
  return previewThemeCode(window.location?.search ?? '', sessionStore(), true) !== null;
}

/** Pages opened from a one-time account link: set a password, or reset it. */
const ACCOUNT_LINK_PAGES = new Set(['/activate', '/reset-password']);

/**
 * A set-password link opened in a tab that was previewing a template (`?theme=`) would be sent to
 * the home page, because the preview browses as the sample student and skips account pages. On a
 * local shop the link wins and the preview ends for that tab. The public demo keeps its own rules.
 */
export function accountLinkEndsPreview(pathname: string, demoBuild: boolean): boolean {
  return !demoBuild && ACCOUNT_LINK_PAGES.has(pathname);
}

/** Ends a template preview for this tab: the shop's own theme and real sign-in again. */
export function endThemePreview(): void {
  sessionStore()?.removeItem(PREVIEW_KEY);
  resolved = null;
}

let resolved: ThemeDefinition | null = null;

/** The theme in use: shop.config.json, or the dev preview override. */
export function currentTheme(): ThemeDefinition {
  if (resolved) return resolved;
  const preview =
    typeof window === 'undefined'
      ? null
      : previewThemeCode(
          window.location?.search ?? '',
          sessionStore(),
          import.meta.env.DEV || __LMS_DEMO__,
        );
  resolved = activeTheme(preview ? { ...shop, theme: preview } : shop);
  return resolved;
}

export function familyOf(theme: Pick<ThemeDefinition, 'family'>): ShopFamily {
  const id = theme.family.id;
  return id === 'B' || id === 'C' || id === 'D' || id === 'E' || id === 'F' ? id : 'A';
}

/** Family of the running app. Tests pass an explicit family instead of calling this. */
export function shopFamily(): ShopFamily {
  return familyOf(currentTheme());
}

/** How the running variant arranges its pages (nav, hero, cards, lessons, progress). */
export function themeStructure(): ThemeStructure {
  return currentTheme().structure;
}

/** The community module (ชุมชน, สมาชิก) is a shop feature any template can show. */
export function communityEnabled(config: Pick<typeof shop, 'features'> = shop): boolean {
  return config.features.community;
}

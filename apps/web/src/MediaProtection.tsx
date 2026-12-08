import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { loadSelfAccount } from './account-security';
import { navigationGeneration } from './navigation-cache';
import './media-protection.css';

// Browser affordances only, never authorization or DRM. Media requests must
// still pass the existing server-side session and course-access checks.
export const MediaDownloadAllowed = createContext(false);

export function canDownloadMedia(role: unknown): boolean {
  return role === 'admin' || role === 'super_admin';
}

export const protectedMediaSelector = 'img, picture, video, audio, .custom-video-player';

export function preventMediaSave(
  allowed: boolean,
  event: { target: unknown; preventDefault: () => void },
): void {
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  if (!allowed && typeof target?.closest === 'function' && target.closest(protectedMediaSelector))
    event.preventDefault();
}

export function mediaControlsList(allowed: boolean, existing?: string): string | undefined {
  if (allowed) return existing;
  return [...new Set([...(existing?.split(/\s+/).filter(Boolean) ?? []), 'nodownload'])].join(' ');
}

export function useMediaDownloadAllowed() {
  return useContext(MediaDownloadAllowed);
}

export function MediaProtection({ children }: { children: ReactNode }) {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const generation = navigationGeneration();
    void loadSelfAccount(abort.signal)
      .then((account) => {
        if (!abort.signal.aborted && generation === navigationGeneration())
          setAllowed(canDownloadMedia(account.role));
      })
      .catch(() => {
        // Anonymous/failed reads keep the restrictive presentation default.
      });
    return () => abort.abort();
  }, []);

  return (
    <MediaDownloadAllowed.Provider value={allowed}>
      <div
        className="media-protection-boundary"
        data-media-download={allowed ? 'allowed' : 'restricted'}
        onContextMenuCapture={(event) => preventMediaSave(allowed, event)}
        onDragStartCapture={(event) => preventMediaSave(allowed, event)}
      >
        {children}
      </div>
    </MediaDownloadAllowed.Provider>
  );
}

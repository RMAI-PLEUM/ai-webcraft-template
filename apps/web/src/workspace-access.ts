import { useEffect, useState } from 'react';

import { loadSelfAccount, type SelfAccount } from './account-security';
import { navigationIdentity } from './navigation-cache';

// Presentation only: every administrative API still checks its server-side permission.
// Unknown, unauthenticated and malformed self-state must not expose workspace controls.
export function canOpenWorkspace(account: Pick<SelfAccount, 'role'> | null): boolean {
  return account?.role === 'admin' || account?.role === 'super_admin';
}

export function isWorkspaceView(view: string): boolean {
  return ['access', 'media', 'provisioning', 'studio'].includes(view);
}

export function useWorkspaceAccess(): boolean {
  const [account, setAccount] = useState<Pick<SelfAccount, 'role'> | null>(navigationIdentity);
  useEffect(() => {
    if (
      [
        '/activate',
        '/login',
        '/forgot-password',
        '/reset-password',
        '/activation/request',
        '/account/security',
      ].includes(window.location.pathname)
    )
      return;
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then((self) => {
        if (!controller.signal.aborted) setAccount(self);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAccount(null);
      });
    return () => controller.abort();
  }, []);
  return canOpenWorkspace(account);
}

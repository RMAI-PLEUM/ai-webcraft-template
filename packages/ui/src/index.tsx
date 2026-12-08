import type { ReactNode } from 'react';

export interface FoundationStatusProps {
  children: ReactNode;
  state: 'loading' | 'ready' | 'error';
}

export function FoundationStatus({ children, state }: FoundationStatusProps) {
  return (
    <div className={`status status--${state}`} aria-live="polite" data-state={state}>
      {state === 'ready' && <span className="status-dot" aria-hidden="true" />}
      {children}
    </div>
  );
}

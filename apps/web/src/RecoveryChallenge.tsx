import { useEffect, useRef, useState } from 'react';

type Turnstile = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}
let scriptReady: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (scriptReady) return scriptReady;
  scriptReady = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve() : reject(new Error('CHALLENGE_UNAVAILABLE'));
    script.onerror = () => {
      script.remove();
      reject(new Error('CHALLENGE_UNAVAILABLE'));
    };
    document.head.appendChild(script);
  }).catch((error) => {
    scriptReady = null;
    throw error;
  });
  return scriptReady;
}

export function RecoveryChallenge({
  onToken,
  attempt,
}: {
  onToken: (token: string) => void;
  attempt: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'shown' | 'ready' | 'error'>('loading');
  const [usesWidget, setUsesWidget] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let widget: string | null = null;
    onToken('');
    async function start() {
      try {
        const response = await fetch('/api/account/recovery-config', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('CHALLENGE_UNAVAILABLE');
        const config = (await response.json()) as { mode?: string; siteKey?: unknown };
        if (disposed) return;
        if (import.meta.env.DEV && config.mode === 'local') {
          onToken('local-turnstile-pass');
          setUsesWidget(false);
          setStatus('ready');
          return;
        }
        if (
          config.mode !== 'cloudflare' ||
          typeof config.siteKey !== 'string' ||
          !/^0x[a-zA-Z0-9_-]{10,100}$/.test(config.siteKey)
        )
          throw new Error('CHALLENGE_UNAVAILABLE');
        await loadScript();
        if (disposed || !container.current || !window.turnstile) return;
        widget = window.turnstile.render(container.current, {
          sitekey: config.siteKey,
          theme: 'light',
          // Compact is 150px wide; flexible has a 300px minimum that overflows
          // narrow forms. Keep one size across rotations without resetting tokens.
          size: 'compact',
          callback: (token: string) => {
            if (!disposed) {
              onToken(token);
              setStatus('ready');
            }
          },
          'expired-callback': () => {
            if (!disposed) {
              onToken('');
              setStatus('error');
            }
          },
          'error-callback': () => {
            if (!disposed) {
              onToken('');
              setStatus('error');
            }
          },
          'timeout-callback': () => {
            if (!disposed) {
              onToken('');
              setStatus('error');
            }
          },
        });
        setStatus((current) => (current === 'loading' ? 'shown' : current));
      } catch {
        if (!disposed) {
          onToken('');
          setStatus('error');
        }
      }
    }
    void start();
    return () => {
      disposed = true;
      controller.abort();
      if (widget) window.turnstile?.remove(widget);
    };
  }, [attempt, retry, onToken]);
  return (
    <div className={`recovery-challenge${usesWidget && status !== 'error' ? ' has-widget' : ''}`}>
      <div ref={container} />
      {status === 'loading' && <p role="status">กำลังเตรียมการยืนยันความปลอดภัย…</p>}
      {status === 'error' && (
        <>
          <p role="alert">ยังยืนยันความปลอดภัยไม่ได้ กรุณาลองใหม่</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setStatus('loading');
              setRetry((value) => value + 1);
            }}
          >
            ลองยืนยันใหม่
          </button>
        </>
      )}
    </div>
  );
}

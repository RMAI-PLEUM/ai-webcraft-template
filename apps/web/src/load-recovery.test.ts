import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = /<script id="load-recovery">([\s\S]*?)<\/script>/.exec(page)?.[1] ?? '';
const origin = 'https://shop.example.test';

interface FakeElement {
  tagName: string;
  textContent?: string;
  href?: string;
  children: FakeElement[];
}

/** Runs the page's own inline script against a small stand-in for the browser. */
function open(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  const listeners: Record<string, (event: { target: unknown }) => void> = {};
  const reload = vi.fn();
  const element = (tagName: string): FakeElement & Record<string, unknown> => {
    const children: FakeElement[] = [];
    return {
      tagName: tagName.toUpperCase(),
      children,
      style: {},
      setAttribute: () => undefined,
      appendChild: (child: FakeElement) => children.push(child),
    };
  };
  const body = element('body');
  const head = element('head');
  new Function('document', 'location', 'sessionStorage', 'navigator', source)(
    {
      body,
      head,
      createElement: element,
      addEventListener: (type: string, run: (typeof listeners)[string]) => (listeners[type] = run),
    },
    { origin, reload },
    storage,
    { onLine: true },
  );
  return {
    body,
    head,
    reload,
    fail: (target: unknown) => listeners['error']!({ target }),
    loaded: (target: unknown) => listeners['load']!({ target }),
  };
}

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

const script = { tagName: 'SCRIPT', src: `${origin}/assets/index-a.js` };
const styles = { tagName: 'LINK', rel: 'stylesheet', href: `${origin}/assets/index-a.css` };

describe('recovering from a page and files of two different versions', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('runs before the app code', () => {
    expect(source).not.toBe('');
    expect(page.indexOf('id="load-recovery"')).toBeLessThan(page.indexOf('type="module"'));
  });

  it('reloads when the app code did not load, then stops and offers a button', () => {
    const storage = memory();
    for (let visit = 0; visit < 5; visit += 1) {
      const tab = open(storage);
      tab.fail(script);
      vi.advanceTimersByTime(10_000);
      expect(tab.reload).toHaveBeenCalledTimes(1);
    }
    const last = open(storage);
    last.fail(script);
    vi.advanceTimersByTime(60_000);
    expect(last.reload).not.toHaveBeenCalled();
    expect(last.body.children[0]?.children[0]?.textContent).toBe('โหลดหน้านี้ใหม่');
  });

  it('starts counting again once the app code loads', () => {
    const storage = memory();
    open(storage).fail(script);
    open(storage).loaded(script);
    expect(storage.getItem('shop-load-recovery')).toBeNull();
  });

  it('never loops when the browser cannot remember the tries', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    const tab = open({ getItem: blocked, setItem: blocked, removeItem: blocked });
    tab.fail(script);
    vi.advanceTimersByTime(60_000);
    expect(tab.reload).not.toHaveBeenCalled();
    expect(tab.body.children).toHaveLength(1);
  });

  it('fetches styles again without reloading, so a one-time link is not lost', () => {
    const tab = open(memory());
    tab.fail(styles);
    vi.advanceTimersByTime(10_000);
    expect(tab.head.children[0]?.href).toBe(`${styles.href}?retry=1`);
    expect(tab.reload).not.toHaveBeenCalled();
  });

  it('notices a page served as styles, which the browser reports as loaded but empty', () => {
    const tab = open(memory());
    tab.loaded({ ...styles, sheet: { cssRules: [{}] } });
    vi.advanceTimersByTime(10_000);
    expect(tab.head.children).toHaveLength(0);
    tab.loaded({ ...styles, sheet: { cssRules: [] } });
    vi.advanceTimersByTime(10_000);
    expect(tab.head.children).toHaveLength(1);
  });

  it('ignores pictures and files from other sites', () => {
    const tab = open(memory());
    tab.fail({ tagName: 'IMG', src: `${origin}/assets/cover.webp` });
    tab.fail({ tagName: 'SCRIPT', src: 'https://js.example.com/assets/x.js' });
    vi.advanceTimersByTime(60_000);
    expect(tab.reload).not.toHaveBeenCalled();
    expect(tab.body.children).toHaveLength(0);
  });
});

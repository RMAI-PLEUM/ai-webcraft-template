import { useCallback, useEffect, useState } from 'react';

/** A bookmarked course or lesson. Kept in this browser only; nothing is sent to the server. */
export interface SavedItem {
  kind: 'course' | 'lesson';
  courseSlug: string;
  lessonId?: string;
  title: string;
  savedAt: string;
}

const KEY = 'lms-saved-items';
const CHANGED = 'lms:saved-items';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSavedItems(store: Pick<Storage, 'getItem'> | null = storage()): SavedItem[] {
  try {
    const parsed = JSON.parse(store?.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is SavedItem =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as SavedItem).courseSlug === 'string' &&
            typeof (item as SavedItem).title === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

export function savedKey(item: Pick<SavedItem, 'courseSlug' | 'lessonId'>): string {
  return `${item.courseSlug}#${item.lessonId ?? ''}`;
}

/** Adds the item, or removes it if it was already saved. Returns the new list. */
export function toggleSavedItem(
  list: SavedItem[],
  item: Omit<SavedItem, 'savedAt'>,
  now = new Date(),
): SavedItem[] {
  const key = savedKey(item);
  return list.some((saved) => savedKey(saved) === key)
    ? list.filter((saved) => savedKey(saved) !== key)
    : [{ ...item, savedAt: now.toISOString() }, ...list].slice(0, 100);
}

export function useSavedItems() {
  const [items, setItems] = useState<SavedItem[]>(() =>
    typeof window === 'undefined' ? [] : readSavedItems(),
  );
  useEffect(() => {
    const sync = () => setItems(readSavedItems());
    window.addEventListener(CHANGED, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGED, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const toggle = useCallback((item: Omit<SavedItem, 'savedAt'>) => {
    const next = toggleSavedItem(readSavedItems(), item);
    storage()?.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  const isSaved = useCallback(
    (item: Pick<SavedItem, 'courseSlug' | 'lessonId'>) =>
      items.some((saved) => savedKey(saved) === savedKey(item)),
    [items],
  );
  return { items, toggle, isSaved };
}

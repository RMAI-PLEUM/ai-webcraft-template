import { useEffect, useSyncExternalStore, type MouseEvent } from 'react';
import {
  clearNavigationCache,
  navigationGeneration,
  subscribeNavigationReset,
} from './navigation-cache';

const routeEvent = 'lms:navigate';
export const beforeNavigateEvent = 'lms:before-navigate';
const scrollPositions = new Map<string, number>();
const currentRoute = () => window.location.pathname + window.location.search;
const subscribeRoute = (notify: () => void) => {
  let previous = currentRoute();
  const changed = () => {
    previous = currentRoute();
    notify();
  };
  const back = () => {
    // Query-only history is owned by the existing editor/lesson router.
    if (
      previous.split('?')[0] !== window.location.pathname &&
      !window.dispatchEvent(new Event(beforeNavigateEvent, { cancelable: true }))
    ) {
      window.history.pushState(null, '', previous);
      return;
    }
    changed();
  };
  window.addEventListener(routeEvent, changed);
  window.addEventListener('popstate', back);
  return () => {
    window.removeEventListener(routeEvent, changed);
    window.removeEventListener('popstate', back);
  };
};
export function isTabDestination(url: URL) {
  return !url.search && !url.hash && url.pathname === '/courses';
}
export function followTabLink(event: MouseEvent<HTMLAnchorElement>) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.currentTarget.target ||
    event.currentTarget.hasAttribute('download')
  )
    return;
  const url = new URL(event.currentTarget.href);
  // Preview fixtures and all auth/payment/external links retain native navigation.
  if (
    url.origin !== window.location.origin ||
    !isTabDestination(url) ||
    window.location.pathname.startsWith('/preview')
  )
    return;
  event.preventDefault();
  if (currentRoute() === url.pathname) return;
  if (!window.dispatchEvent(new Event(beforeNavigateEvent, { cancelable: true }))) return;
  scrollPositions.set(currentRoute(), window.scrollY);
  window.history.pushState(null, '', url.pathname);
  window.dispatchEvent(new Event(routeEvent));
}
export function useClientNavigation() {
  const route = useSyncExternalStore(subscribeRoute, currentRoute, () => '/');
  const epoch = useSyncExternalStore(subscribeNavigationReset, navigationGeneration, () => 0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: scrollPositions.get(route) ?? 0, behavior: 'instant' });
    });
    const rememberScroll = () => scrollPositions.set(route, window.scrollY);
    window.addEventListener('scroll', rememberScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', rememberScroll);
    };
  }, [route]);
  useEffect(() => {
    const reset = (event: StorageEvent) => {
      if (event.key === 'lms-navigation-reset') clearNavigationCache();
    };
    window.addEventListener('storage', reset);
    const unsubscribe = subscribeNavigationReset(() => scrollPositions.clear());
    return () => {
      window.removeEventListener('storage', reset);
      unsubscribe();
    };
  }, []);
  return { route, epoch };
}

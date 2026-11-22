/**
 * Typed History API navigation model for Sigmath Notebook.
 *
 * Keeps URLs human-readable (`/`, `/library`, `/notebooks/:id`, `/settings`,
 * `/notebooks/:id/settings`) without using a hash-router so private `#invite=`
 * fragments and `?cloud_auth=...` OAuth callback query parameters remain
 * completely intact. Never encodes private notebook source text into URLs.
 */

export type AppRoute =
  | { readonly kind: 'home' }
  | { readonly kind: 'library' }
  | { readonly kind: 'notebook'; readonly notebookId: string }
  | { readonly kind: 'global-settings' }
  | { readonly kind: 'notebook-settings'; readonly notebookId: string };

const VALID_ROUTE_NOTEBOOK_ID = /^[A-Za-z0-9_-]{1,128}$/;

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (!VALID_ROUTE_NOTEBOOK_ID.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function parseAppRoute(pathname: string): {
  readonly route: AppRoute;
  readonly isCanonical: boolean;
} {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/') {
    return { route: { kind: 'home' }, isCanonical: pathname === '/' || pathname === '' };
  }
  if (normalized === '/library') {
    return { route: { kind: 'library' }, isCanonical: pathname === '/library' };
  }
  if (normalized === '/settings') {
    return { route: { kind: 'global-settings' }, isCanonical: pathname === '/settings' };
  }

  const segments = normalized.slice(1).split('/');
  if (segments[0] === 'notebooks' && segments.length === 2) {
    const notebookId = decodeSegment(segments[1]);
    if (notebookId) {
      const canonical = formatAppRoute({ kind: 'notebook', notebookId });
      return {
        route: { kind: 'notebook', notebookId },
        isCanonical: pathname === canonical,
      };
    }
  }
  if (segments[0] === 'notebooks' && segments.length === 3 && segments[2] === 'settings') {
    const notebookId = decodeSegment(segments[1]);
    if (notebookId) {
      const canonical = formatAppRoute({ kind: 'notebook-settings', notebookId });
      return {
        route: { kind: 'notebook-settings', notebookId },
        isCanonical: pathname === canonical,
      };
    }
  }

  return { route: { kind: 'home' }, isCanonical: false };
}

export function formatAppRoute(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return '/';
    case 'library':
      return '/library';
    case 'global-settings':
      return '/settings';
    case 'notebook':
      return `/notebooks/${encodeURIComponent(route.notebookId)}`;
    case 'notebook-settings':
      return `/notebooks/${encodeURIComponent(route.notebookId)}/settings`;
  }
}

export function areAppRoutesEqual(a: AppRoute, b: AppRoute): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'notebook' && b.kind === 'notebook') {
    return a.notebookId === b.notebookId;
  }
  if (a.kind === 'notebook-settings' && b.kind === 'notebook-settings') {
    return a.notebookId === b.notebookId;
  }
  return true;
}

export type SidebarContext = 'global' | 'notebook';

export function getSidebarContext(route: AppRoute): SidebarContext {
  return route.kind === 'notebook' || route.kind === 'notebook-settings' ? 'notebook' : 'global';
}

export function getRouteNotebookId(route: AppRoute): string | null {
  if (route.kind === 'notebook' || route.kind === 'notebook-settings') {
    return route.notebookId;
  }
  return null;
}

export function buildUrlPreservingQueryAndHash(
  route: AppRoute,
  currentSearch: string,
  currentHash: string,
): string {
  return `${formatAppRoute(route)}${currentSearch}${currentHash}`;
}

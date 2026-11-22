import { describe, expect, it } from 'vitest';
import {
  areAppRoutesEqual,
  buildUrlPreservingQueryAndHash,
  formatAppRoute,
  getRouteNotebookId,
  getSidebarContext,
  parseAppRoute,
} from './navigation';

describe('navigation route parsing and formatting', () => {
  it('parses and formats all canonical Sigmath Notebook routes', () => {
    expect(parseAppRoute('/')).toEqual({ route: { kind: 'home' }, isCanonical: true });
    expect(parseAppRoute('/library')).toEqual({ route: { kind: 'library' }, isCanonical: true });
    expect(parseAppRoute('/settings')).toEqual({
      route: { kind: 'global-settings' },
      isCanonical: true,
    });
    expect(parseAppRoute('/notebooks/nb_alpha-01')).toEqual({
      route: { kind: 'notebook', notebookId: 'nb_alpha-01' },
      isCanonical: true,
    });
    expect(parseAppRoute('/notebooks/nb_alpha-01/settings')).toEqual({
      route: { kind: 'notebook-settings', notebookId: 'nb_alpha-01' },
      isCanonical: true,
    });

    expect(formatAppRoute({ kind: 'home' })).toBe('/');
    expect(formatAppRoute({ kind: 'library' })).toBe('/library');
    expect(formatAppRoute({ kind: 'global-settings' })).toBe('/settings');
    expect(formatAppRoute({ kind: 'notebook', notebookId: 'nb_alpha-01' })).toBe(
      '/notebooks/nb_alpha-01',
    );
    expect(formatAppRoute({ kind: 'notebook-settings', notebookId: 'nb_alpha-01' })).toBe(
      '/notebooks/nb_alpha-01/settings',
    );
  });

  it('rejects malformed or unsafe notebook route IDs and falls back cleanly to home', () => {
    expect(parseAppRoute('/unknown/path')).toEqual({ route: { kind: 'home' }, isCanonical: false });
    expect(parseAppRoute('/notebooks/bad%20id')).toEqual({
      route: { kind: 'home' },
      isCanonical: false,
    });
    expect(parseAppRoute('/notebooks/%E0%A4%A')).toEqual({
      route: { kind: 'home' },
      isCanonical: false,
    });
    expect(parseAppRoute(`/notebooks/${'a'.repeat(129)}`)).toEqual({
      route: { kind: 'home' },
      isCanonical: false,
    });
    expect(parseAppRoute('/notebooks/nb-1/')).toEqual({
      route: { kind: 'notebook', notebookId: 'nb-1' },
      isCanonical: false,
    });
  });

  it('preserves OAuth query parameters and #invite fragments when normalizing paths', () => {
    expect(
      buildUrlPreservingQueryAndHash(
        { kind: 'home' },
        '?cloud_auth=completed',
        '#invite=secret_token_demo',
      ),
    ).toBe('/?cloud_auth=completed#invite=secret_token_demo');

    expect(areAppRoutesEqual({ kind: 'notebook', notebookId: 'a' }, { kind: 'notebook', notebookId: 'a' })).toBe(true);
    expect(areAppRoutesEqual({ kind: 'notebook', notebookId: 'a' }, { kind: 'notebook', notebookId: 'b' })).toBe(false);
    expect(getRouteNotebookId({ kind: 'notebook-settings', notebookId: 'nb-9' })).toBe('nb-9');
    expect(getRouteNotebookId({ kind: 'global-settings' })).toBeNull();
  });

  it('derives mutually exclusive global vs notebook sidebar contexts for every AppRoute', () => {
    expect(getSidebarContext({ kind: 'home' })).toBe('global');
    expect(getSidebarContext({ kind: 'library' })).toBe('global');
    expect(getSidebarContext({ kind: 'global-settings' })).toBe('global');
    expect(getSidebarContext({ kind: 'notebook', notebookId: 'nb-1' })).toBe('notebook');
    expect(getSidebarContext({ kind: 'notebook-settings', notebookId: 'nb-1' })).toBe('notebook');
  });
});

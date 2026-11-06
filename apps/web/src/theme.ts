export type Theme = 'light' | 'dark';
export const THEME_KEY = 'research-notebook-theme';
export function resolveTheme(preference: string|null, systemDark: boolean): Theme {
  return preference === 'light' || preference === 'dark' ? preference : systemDark ? 'dark' : 'light';
}
export function readTheme(store: Pick<Storage,'getItem'>, systemDark: boolean): Theme {
  try { return resolveTheme(store.getItem(THEME_KEY),systemDark); }
  catch { return resolveTheme(null,systemDark); }
}
export function writeTheme(store: Pick<Storage,'setItem'>, theme: Theme): boolean {
  try { store.setItem(THEME_KEY,theme); return true; } catch { return false; }
}

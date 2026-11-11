import type { ReactNode } from 'react';

/** Codex-owned presentation contract v1. No persistence/runtime authority. */
export type CellView = Readonly<{ id: string; source: string }>;
export type NotebookView = Readonly<{ id: string; title: string; cells: readonly CellView[] }>;
export type LibraryItem = Readonly<{ id: string; title: string; cellCount: number; updatedLabel: string }>;
export interface NotebookWorkspaceProps {
  theme: 'light' | 'dark';
  themeNotice: string;
  items: readonly LibraryItem[];
  note: NotebookView | null;
  dirty: boolean;
  busy: boolean;
  loading: boolean;
  error: string;
  invalid: number;
  previews: ReadonlySet<string>;
  active: string | null;
  sidebar: boolean;
  state: string;
  toggleTheme(): void;
  toggleSidebar(): void;
  newNote(): void;
  select(id: string): void;
  persist(): void;
  refresh(): void;
  rename(title: string): void;
  updateSource(id: string, source: string): void;
  insert(at: number): void;
  remove(id: string): void;
  mode(id: string, preview: boolean): void;
  previewAll(): void;
  activate(id: string): void;
  renderMarkdown(source: string): ReactNode;
}

import type { ReactNode } from 'react';

/** Codex-owned presentation contract (CELL-CORE-01B four-cell extension). No persistence/runtime authority. */
export type CellViewKind = 'markdown' | 'plot' | 'python' | 'lean';
export type PlotCoordinateSystemView = 'cartesian_2d' | 'parametric_2d' | 'polar_2d';
export type PlotConfigView = Readonly<{
  coordinateSystem: PlotCoordinateSystemView;
  variable: string;
  xMin: number;
  xMax: number;
  yMin: number | null;
  yMax: number | null;
  samples: number;
  showGrid: boolean;
  xLabel: string;
  yLabel: string;
}>;
export type PlotConfigPatch = Partial<PlotConfigView>;
export type PlotConfigUpdateResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; error: string }>;
export type PlotRenderContext = Readonly<{
  cellId: string;
  index: number;
  theme: 'light' | 'dark';
}>;
export type PythonCellRenderContext = Readonly<{
  cellId: string;
  index: number;
  source: string;
  theme: 'light' | 'dark';
  busy: boolean;
}>;
export type LeanCellRenderContext = Readonly<{
  cellId: string;
  index: number;
  source: string;
  theme: 'light' | 'dark';
  busy: boolean;
}>;
export type CodeEditorRenderContext = Readonly<{
  cellId: string;
  index: number;
  language: 'python' | 'lean';
  ariaLabel: string;
  source: string;
  placeholder: string;
  disabled: boolean;
  onChange: (nextSource: string) => void;
}>;

export type CellView = Readonly<{
  id: string;
  type?: CellViewKind;
  source: string;
  plotConfig?: PlotConfigView;
}>;
export type NotebookView = Readonly<{ id: string; title: string; cells: readonly CellView[] }>;
export type LibraryItem = Readonly<{ id: string; title: string; cellCount: number; updatedLabel: string }>;
export interface NotebookWorkspaceProps {
  /** Opaque application-owned controls; no credentials or networking state in view props.
   * Optional for existing callers. Rendering is reserved for UI-008B.
   */
  applicationActions?: ReactNode;
  /** When true, renders only the document workspace pane inside the global Sigmath App Shell
   * without duplicating the top navbar or notebook-list sidebar. Defaults to false for standalone
   * UI Lab preview compatibility.
   */
  embedded?: boolean;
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
  insert(at: number, kind?: CellViewKind): void;
  reorder?(fromIndex: number, toIndex: number): void;
  updatePlotConfig?(id: string, patch: PlotConfigPatch): PlotConfigUpdateResult;
  remove(id: string): void;
  mode(id: string, preview: boolean): void;
  previewAll(): void;
  activate(id: string): void;
  renderMarkdown(source: string): ReactNode;
  renderPlot?(source: string, config: PlotConfigView, context: PlotRenderContext): ReactNode;
  renderPythonToolbar?(context: PythonCellRenderContext): ReactNode;
  renderPythonOutput?(context: PythonCellRenderContext): ReactNode;
  renderLeanToolbar?(context: LeanCellRenderContext): ReactNode;
  renderLeanOutput?(context: LeanCellRenderContext): ReactNode;
  renderCodeEditor?(context: CodeEditorRenderContext): ReactNode;
}

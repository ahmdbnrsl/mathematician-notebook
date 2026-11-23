/**
 * CELL-CORE-01A — Pure Four-Cell Mathematical Research Domain Contract.
 *
 * Strictly pure TypeScript module with ZERO React, IndexedDB, network, or runtime
 * execution dependencies. Establishes the validated discriminated union for all
 * four approved Sigmath Notebook cell categories (`DEC-002`):
 *   1. `'markdown'` — Markdown + LaTeX prose
 *   2. `'plot'`     — Declarative mathematical plotting specification (never JS eval)
 *   3. `'python'`   — Untrusted plain-text Python source (manual execution only)
 *   4. `'lean'`     — Untrusted plain-text Lean 4 source (manual execution only)
 *
 * Security & product invariants:
 * - Zero automatic execution on create, validate, normalize, save, import, or sync.
 * - Execution outputs, runtime state, and credentials are strictly forbidden inside
 *   canonical cell source/config records.
 * - Arbitrary unvalidated config bags are rejected; every config variant uses a
 *   strict exact-key schema with explicit `configVersion`.
 * - Unknown cell kinds and malformed configs fail closed without coercion.
 */

export type CellKind = 'markdown' | 'plot' | 'python' | 'lean';

export const SUPPORTED_CELL_KINDS: readonly CellKind[] = Object.freeze([
  'markdown',
  'plot',
  'python',
  'lean',
]);

export const CELL_DOMAIN_LIMITS = Object.freeze({
  maxCellsPerNotebook: 1_000,
  maxEdgesPerNotebook: 5_000,
  maxCellSourceLength: 100_000,
  maxTitleLength: 1_000,
  maxPlotAxisLabelLength: 120,
  minPlotSamples: 16,
  maxPlotSamples: 2_000,
  maxPlotCoordinateMagnitude: 1e12,
  maxPayloadDepth: 6,
});

export const CELL_CONFIG_VERSIONS = Object.freeze({
  plot: 1 as const,
  python: 1 as const,
  lean: 1 as const,
});

export const LOCAL_IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PLOT_VARIABLE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,15}$/;

export type PlotCoordinateSystem = 'cartesian_2d' | 'parametric_2d' | 'polar_2d';

const ALLOWED_PLOT_COORDINATE_SYSTEMS = new Set<PlotCoordinateSystem>([
  'cartesian_2d',
  'parametric_2d',
  'polar_2d',
]);

/**
 * Keys strictly forbidden anywhere inside canonical notebook cell records or configs.
 * Prevents execution output leakage, credential persistence, ownership spoofing,
 * and prototype-pollution payloads.
 */
export const FORBIDDEN_CELL_RECORD_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'outputs',
  'output',
  'executionResult',
  'executionStatus',
  'lastOutcome',
  'lastSuccessfulOutcome',
  'activeRun',
  'stdout',
  'stderr',
  'proofStatus',
  'readiness',
  'freshness',
  'session',
  'cookie',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'secret',
  'credentials',
  'password',
  'databaseUrl',
  'owner',
  'ownerId',
  'ownerUserId',
  'role',
  'accessRole',
  'permissions',
  'cloudLink',
  'linkedAccountUserId',
]);

export interface PlotCellConfig {
  readonly configVersion: typeof CELL_CONFIG_VERSIONS.plot;
  readonly coordinateSystem: PlotCoordinateSystem;
  readonly variable: string;
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number | null;
  readonly yMax: number | null;
  readonly samples: number;
  readonly showGrid: boolean;
  readonly xLabel: string;
  readonly yLabel: string;
}

export interface PythonCellConfig {
  readonly configVersion: typeof CELL_CONFIG_VERSIONS.python;
  readonly language: 'python3';
  /** Execution is strictly manual (`DEC-005` / PRD). Automatic execution is disallowed. */
  readonly executionMode: 'manual';
}

export interface LeanCellConfig {
  readonly configVersion: typeof CELL_CONFIG_VERSIONS.lean;
  readonly language: 'lean4';
  /** Proof checking is strictly manual (`DEC-005` / PRD). Automatic execution is disallowed. */
  readonly executionMode: 'manual';
}

export interface MarkdownCell {
  readonly id: string;
  readonly type: 'markdown';
  readonly source: string;
  readonly order: number;
}

export interface PlotCell {
  readonly id: string;
  readonly type: 'plot';
  /** Declarative mathematical expression text — never executable JavaScript. */
  readonly source: string;
  readonly order: number;
  readonly config: PlotCellConfig;
}

export interface PythonCell {
  readonly id: string;
  readonly type: 'python';
  /** Untrusted plain-text Python source — never auto-executed. */
  readonly source: string;
  readonly order: number;
  readonly config: PythonCellConfig;
}

export interface LeanCell {
  readonly id: string;
  readonly type: 'lean';
  /** Untrusted plain-text Lean 4 source — never auto-executed. */
  readonly source: string;
  readonly order: number;
  readonly config: LeanCellConfig;
}

export type NotebookCell = MarkdownCell | PlotCell | PythonCell | LeanCell;

export const DEFAULT_PLOT_CELL_CONFIG: PlotCellConfig = Object.freeze({
  configVersion: CELL_CONFIG_VERSIONS.plot,
  coordinateSystem: 'cartesian_2d' as const,
  variable: 'x',
  xMin: -10,
  xMax: 10,
  yMin: null,
  yMax: null,
  samples: 256,
  showGrid: true,
  xLabel: '',
  yLabel: '',
});

export const DEFAULT_PYTHON_CELL_CONFIG: PythonCellConfig = Object.freeze({
  configVersion: CELL_CONFIG_VERSIONS.python,
  language: 'python3' as const,
  executionMode: 'manual' as const,
});

export const DEFAULT_LEAN_CELL_CONFIG: LeanCellConfig = Object.freeze({
  configVersion: CELL_CONFIG_VERSIONS.lean,
  language: 'lean4' as const,
  executionMode: 'manual' as const,
});

export type CellValidationErrorCode =
  | 'INVALID_CELL_SHAPE'
  | 'FORBIDDEN_FIELD'
  | 'EXCESSIVE_NESTING'
  | 'INVALID_CELL_ID'
  | 'UNSUPPORTED_CELL_KIND'
  | 'INVALID_CELL_SOURCE'
  | 'SOURCE_TOO_LARGE'
  | 'INVALID_CELL_ORDER'
  | 'INVALID_CELL_CONFIG'
  | 'UNSUPPORTED_CONFIG_VERSION';

export type CellValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; code: CellValidationErrorCode; message: string }>;

function ok<T>(value: T): CellValidationResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function fail<T>(code: CellValidationErrorCode, message: string): CellValidationResult<T> {
  return Object.freeze({ ok: false as const, code, message });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasExactKeys(
  obj: Record<string, unknown>,
  sortedExpected: readonly string[],
): boolean {
  const actual = Object.keys(obj).sort();
  if (actual.length !== sortedExpected.length) return false;
  for (let i = 0; i < sortedExpected.length; i += 1) {
    if (actual[i] !== sortedExpected[i]) return false;
  }
  return true;
}

export function inspectForbiddenKeysTree(
  value: unknown,
  depth = 0,
): CellValidationResult<true> {
  if (depth > CELL_DOMAIN_LIMITS.maxPayloadDepth) {
    return fail('EXCESSIVE_NESTING', 'Cell record exceeds maximum nesting depth.');
  }
  if (value === null || typeof value !== 'object') {
    return ok(true);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const child = inspectForbiddenKeysTree(item, depth + 1);
      if (!child.ok) return child;
    }
    return ok(true);
  }
  if (!isPlainObject(value)) {
    return fail('INVALID_CELL_SHAPE', 'Cell record contains non-plain object instances.');
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CELL_RECORD_KEYS.has(key)) {
      return fail(
        'FORBIDDEN_FIELD',
        `Cell record contains forbidden non-source field '${key}'.`,
      );
    }
    const child = inspectForbiddenKeysTree(value[key], depth + 1);
    if (!child.ok) return child;
  }
  return ok(true);
}

export function isSupportedCellKind(value: unknown): value is CellKind {
  return value === 'markdown' || value === 'plot' || value === 'python' || value === 'lean';
}

function isFinitePlotBound(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= CELL_DOMAIN_LIMITS.maxPlotCoordinateMagnitude
  );
}

export function validatePlotCellConfig(raw: unknown): CellValidationResult<PlotCellConfig> {
  const safe = inspectForbiddenKeysTree(raw);
  if (!safe.ok) return safe;
  if (!isPlainObject(raw)) {
    return fail('INVALID_CELL_CONFIG', 'Plot cell config must be a plain object.');
  }
  if (
    !hasExactKeys(raw, [
      'configVersion',
      'coordinateSystem',
      'samples',
      'showGrid',
      'variable',
      'xLabel',
      'xMax',
      'xMin',
      'yLabel',
      'yMax',
      'yMin',
    ])
  ) {
    return fail('INVALID_CELL_CONFIG', 'Plot cell config has missing or unexpected fields.');
  }
  if (raw.configVersion !== CELL_CONFIG_VERSIONS.plot) {
    return fail(
      'UNSUPPORTED_CONFIG_VERSION',
      `Unsupported plot cell configVersion '${String(raw.configVersion)}'.`,
    );
  }
  if (
    typeof raw.coordinateSystem !== 'string' ||
    !ALLOWED_PLOT_COORDINATE_SYSTEMS.has(raw.coordinateSystem as PlotCoordinateSystem)
  ) {
    return fail(
      'INVALID_CELL_CONFIG',
      `Unsupported plot coordinateSystem '${String(raw.coordinateSystem)}'.`,
    );
  }
  if (typeof raw.variable !== 'string' || !PLOT_VARIABLE_PATTERN.test(raw.variable)) {
    return fail(
      'INVALID_CELL_CONFIG',
      'Plot variable must be a valid mathematical identifier (1..16 ASCII letters/digits/underscore, starting with a letter).',
    );
  }
  if (!isFinitePlotBound(raw.xMin) || !isFinitePlotBound(raw.xMax) || raw.xMin >= raw.xMax) {
    return fail('INVALID_CELL_CONFIG', 'Plot xMin and xMax must be finite numbers with xMin < xMax.');
  }
  if (raw.yMin !== null && !isFinitePlotBound(raw.yMin)) {
    return fail('INVALID_CELL_CONFIG', 'Plot yMin must be null or a finite number.');
  }
  if (raw.yMax !== null && !isFinitePlotBound(raw.yMax)) {
    return fail('INVALID_CELL_CONFIG', 'Plot yMax must be null or a finite number.');
  }
  if (raw.yMin !== null && raw.yMax !== null && (raw.yMin as number) >= (raw.yMax as number)) {
    return fail('INVALID_CELL_CONFIG', 'Plot yMin must be strictly less than yMax when both are set.');
  }
  if (
    typeof raw.samples !== 'number' ||
    !Number.isSafeInteger(raw.samples) ||
    raw.samples < CELL_DOMAIN_LIMITS.minPlotSamples ||
    raw.samples > CELL_DOMAIN_LIMITS.maxPlotSamples
  ) {
    return fail(
      'INVALID_CELL_CONFIG',
      `Plot samples must be an integer between ${CELL_DOMAIN_LIMITS.minPlotSamples} and ${CELL_DOMAIN_LIMITS.maxPlotSamples}.`,
    );
  }
  if (typeof raw.showGrid !== 'boolean') {
    return fail('INVALID_CELL_CONFIG', 'Plot showGrid must be a boolean.');
  }
  if (
    typeof raw.xLabel !== 'string' ||
    raw.xLabel.length > CELL_DOMAIN_LIMITS.maxPlotAxisLabelLength ||
    typeof raw.yLabel !== 'string' ||
    raw.yLabel.length > CELL_DOMAIN_LIMITS.maxPlotAxisLabelLength
  ) {
    return fail(
      'INVALID_CELL_CONFIG',
      `Plot axis labels must be strings up to ${CELL_DOMAIN_LIMITS.maxPlotAxisLabelLength} characters.`,
    );
  }

  return ok(
    Object.freeze({
      configVersion: CELL_CONFIG_VERSIONS.plot,
      coordinateSystem: raw.coordinateSystem as PlotCoordinateSystem,
      variable: raw.variable,
      xMin: raw.xMin,
      xMax: raw.xMax,
      yMin: raw.yMin as number | null,
      yMax: raw.yMax as number | null,
      samples: raw.samples,
      showGrid: raw.showGrid,
      xLabel: raw.xLabel,
      yLabel: raw.yLabel,
    }),
  );
}

export function validatePythonCellConfig(raw: unknown): CellValidationResult<PythonCellConfig> {
  const safe = inspectForbiddenKeysTree(raw);
  if (!safe.ok) return safe;
  if (!isPlainObject(raw)) {
    return fail('INVALID_CELL_CONFIG', 'Python cell config must be a plain object.');
  }
  if (!hasExactKeys(raw, ['configVersion', 'executionMode', 'language'])) {
    return fail('INVALID_CELL_CONFIG', 'Python cell config has missing or unexpected fields.');
  }
  if (raw.configVersion !== CELL_CONFIG_VERSIONS.python) {
    return fail(
      'UNSUPPORTED_CONFIG_VERSION',
      `Unsupported Python cell configVersion '${String(raw.configVersion)}'.`,
    );
  }
  if (raw.language !== 'python3') {
    return fail('INVALID_CELL_CONFIG', `Unsupported Python language '${String(raw.language)}'.`);
  }
  if (raw.executionMode !== 'manual') {
    return fail(
      'INVALID_CELL_CONFIG',
      "Python cell executionMode must be 'manual'; automatic execution is disallowed.",
    );
  }
  return ok(
    Object.freeze({
      configVersion: CELL_CONFIG_VERSIONS.python,
      language: 'python3' as const,
      executionMode: 'manual' as const,
    }),
  );
}

export function validateLeanCellConfig(raw: unknown): CellValidationResult<LeanCellConfig> {
  const safe = inspectForbiddenKeysTree(raw);
  if (!safe.ok) return safe;
  if (!isPlainObject(raw)) {
    return fail('INVALID_CELL_CONFIG', 'Lean cell config must be a plain object.');
  }
  if (!hasExactKeys(raw, ['configVersion', 'executionMode', 'language'])) {
    return fail('INVALID_CELL_CONFIG', 'Lean cell config has missing or unexpected fields.');
  }
  if (raw.configVersion !== CELL_CONFIG_VERSIONS.lean) {
    return fail(
      'UNSUPPORTED_CONFIG_VERSION',
      `Unsupported Lean cell configVersion '${String(raw.configVersion)}'.`,
    );
  }
  if (raw.language !== 'lean4') {
    return fail('INVALID_CELL_CONFIG', `Unsupported Lean language '${String(raw.language)}'.`);
  }
  if (raw.executionMode !== 'manual') {
    return fail(
      'INVALID_CELL_CONFIG',
      "Lean cell executionMode must be 'manual'; automatic execution is disallowed.",
    );
  }
  return ok(
    Object.freeze({
      configVersion: CELL_CONFIG_VERSIONS.lean,
      language: 'lean4' as const,
      executionMode: 'manual' as const,
    }),
  );
}

/**
 * Strictly validates any single `NotebookCell` variant (`markdown`, `plot`, `python`, `lean`).
 * Preserves `source` text verbatim (never mutates, strips, or evaluates source).
 */
export function validateNotebookCell(
  raw: unknown,
  expectedOrder?: number,
): CellValidationResult<NotebookCell> {
  const safe = inspectForbiddenKeysTree(raw);
  if (!safe.ok) return safe;
  if (!isPlainObject(raw)) {
    return fail('INVALID_CELL_SHAPE', 'Cell record must be a plain object.');
  }
  if (typeof raw.id !== 'string' || !LOCAL_IDENTIFIER_PATTERN.test(raw.id)) {
    return fail('INVALID_CELL_ID', 'Cell id must match ^[A-Za-z0-9_-]{1,128}$.');
  }
  if (!isSupportedCellKind(raw.type)) {
    return fail(
      'UNSUPPORTED_CELL_KIND',
      `Unsupported cell kind '${String(raw.type)}'. Expected markdown, plot, python, or lean.`,
    );
  }
  if (typeof raw.source !== 'string') {
    return fail('INVALID_CELL_SOURCE', `Cell '${raw.id}' source must be a string.`);
  }
  if (raw.source.length > CELL_DOMAIN_LIMITS.maxCellSourceLength) {
    return fail(
      'SOURCE_TOO_LARGE',
      `Cell '${raw.id}' source exceeds the ${CELL_DOMAIN_LIMITS.maxCellSourceLength}-character limit.`,
    );
  }
  if (
    typeof raw.order !== 'number' ||
    !Number.isSafeInteger(raw.order) ||
    raw.order < 0 ||
    (expectedOrder !== undefined && raw.order !== expectedOrder)
  ) {
    return fail(
      'INVALID_CELL_ORDER',
      expectedOrder !== undefined
        ? `Cell '${raw.id}' has order ${String(raw.order)}, expected ${expectedOrder}.`
        : `Cell '${raw.id}' has invalid order ${String(raw.order)}.`,
    );
  }

  if (raw.type === 'markdown') {
    if (!hasExactKeys(raw, ['id', 'order', 'source', 'type'])) {
      return fail(
        'INVALID_CELL_SHAPE',
        `Markdown cell '${raw.id}' has missing or unexpected fields.`,
      );
    }
    return ok(
      Object.freeze({
        id: raw.id,
        type: 'markdown' as const,
        source: raw.source,
        order: raw.order,
      }),
    );
  }

  if (!hasExactKeys(raw, ['config', 'id', 'order', 'source', 'type'])) {
    return fail(
      'INVALID_CELL_SHAPE',
      `${raw.type} cell '${raw.id}' must define exact fields id, type, source, order, and config.`,
    );
  }

  if (raw.type === 'plot') {
    const cfg = validatePlotCellConfig(raw.config);
    if (!cfg.ok) return cfg;
    return ok(
      Object.freeze({
        id: raw.id,
        type: 'plot' as const,
        source: raw.source,
        order: raw.order,
        config: cfg.value,
      }),
    );
  }

  if (raw.type === 'python') {
    const cfg = validatePythonCellConfig(raw.config);
    if (!cfg.ok) return cfg;
    return ok(
      Object.freeze({
        id: raw.id,
        type: 'python' as const,
        source: raw.source,
        order: raw.order,
        config: cfg.value,
      }),
    );
  }

  const cfg = validateLeanCellConfig(raw.config);
  if (!cfg.ok) return cfg;
  return ok(
    Object.freeze({
      id: raw.id,
      type: 'lean' as const,
      source: raw.source,
      order: raw.order,
      config: cfg.value,
    }),
  );
}

/** Pure, validated constructors for each of the four cell kinds (never executes anything). */
export function createMarkdownCell(args: {
  readonly id: string;
  readonly source?: string;
  readonly order?: number;
}): CellValidationResult<MarkdownCell> {
  const res = validateNotebookCell({
    id: args.id,
    type: 'markdown',
    source: args.source ?? '',
    order: args.order ?? 0,
  });
  return res as CellValidationResult<MarkdownCell>;
}

export function createPlotCell(args: {
  readonly id: string;
  readonly source?: string;
  readonly order?: number;
  readonly config?: Partial<Omit<PlotCellConfig, 'configVersion'>>;
}): CellValidationResult<PlotCell> {
  const res = validateNotebookCell({
    id: args.id,
    type: 'plot',
    source: args.source ?? '',
    order: args.order ?? 0,
    config: {
      ...DEFAULT_PLOT_CELL_CONFIG,
      ...(args.config ?? {}),
      configVersion: CELL_CONFIG_VERSIONS.plot,
    },
  });
  return res as CellValidationResult<PlotCell>;
}

export function createPythonCell(args: {
  readonly id: string;
  readonly source?: string;
  readonly order?: number;
}): CellValidationResult<PythonCell> {
  const res = validateNotebookCell({
    id: args.id,
    type: 'python',
    source: args.source ?? '',
    order: args.order ?? 0,
    config: DEFAULT_PYTHON_CELL_CONFIG,
  });
  return res as CellValidationResult<PythonCell>;
}

export function createLeanCell(args: {
  readonly id: string;
  readonly source?: string;
  readonly order?: number;
}): CellValidationResult<LeanCell> {
  const res = validateNotebookCell({
    id: args.id,
    type: 'lean',
    source: args.source ?? '',
    order: args.order ?? 0,
    config: DEFAULT_LEAN_CELL_CONFIG,
  });
  return res as CellValidationResult<LeanCell>;
}

export function cloneNormalizedCell(cell: NotebookCell, order: number): NotebookCell {
  if (cell.type === 'markdown') {
    return Object.freeze({
      id: cell.id,
      type: 'markdown' as const,
      source: cell.source,
      order,
    });
  }
  if (cell.type === 'plot') {
    return Object.freeze({
      id: cell.id,
      type: 'plot' as const,
      source: cell.source,
      order,
      config: Object.freeze({ ...cell.config }),
    });
  }
  if (cell.type === 'python') {
    return Object.freeze({
      id: cell.id,
      type: 'python' as const,
      source: cell.source,
      order,
      config: Object.freeze({ ...cell.config }),
    });
  }
  return Object.freeze({
    id: cell.id,
    type: 'lean' as const,
    source: cell.source,
    order,
    config: Object.freeze({ ...cell.config }),
  });
}

export interface CellKindSummary {
  readonly totalCells: number;
  readonly isMarkdownOnly: boolean;
  readonly counts: Readonly<Record<CellKind, number>>;
  readonly nonMarkdownKinds: readonly CellKind[];
}

export function inspectNotebookCellKinds(
  cells: readonly { readonly type: string }[],
): CellKindSummary {
  const counts: Record<CellKind, number> = {
    markdown: 0,
    plot: 0,
    python: 0,
    lean: 0,
  };
  const nonMarkdown: CellKind[] = [];
  const seenNonMarkdown = new Set<CellKind>();

  for (const cell of cells) {
    if (isSupportedCellKind(cell.type)) {
      counts[cell.type] += 1;
      if (cell.type !== 'markdown' && !seenNonMarkdown.has(cell.type)) {
        seenNonMarkdown.add(cell.type);
        nonMarkdown.push(cell.type);
      }
    }
  }

  return Object.freeze({
    totalCells: cells.length,
    isMarkdownOnly: cells.every((c) => c.type === 'markdown'),
    counts: Object.freeze(counts),
    nonMarkdownKinds: Object.freeze(nonMarkdown),
  });
}

export function hasNonMarkdownCells(cells: readonly { readonly type: string }[]): boolean {
  return cells.some((c) => c.type !== 'markdown');
}

// ---------------------------------------------------------------------------
// Editor & Runtime Capability Contract (Prepared for CELL-CORE-01B)
// ---------------------------------------------------------------------------

export type CellEditorSupportStatus = 'supported' | 'unavailable';

export interface CellKindCapability {
  readonly kind: CellKind;
  readonly label: string;
  readonly editorStatus: CellEditorSupportStatus;
  readonly canCreateInCurrentEditor: boolean;
  readonly canEditInCurrentEditor: boolean;
  readonly canExecuteInCurrentApp: boolean;
  readonly cloudSyncV1Supported: boolean;
  readonly backupV2Supported: boolean;
  readonly summary: string;
  readonly unavailableReason: string | null;
}

export const CELL_KIND_CAPABILITIES: Readonly<Record<CellKind, CellKindCapability>> =
  Object.freeze({
    markdown: Object.freeze({
      kind: 'markdown' as const,
      label: 'Markdown + LaTeX',
      editorStatus: 'supported' as const,
      canCreateInCurrentEditor: true,
      canEditInCurrentEditor: true,
      canExecuteInCurrentApp: false,
      cloudSyncV1Supported: true,
      backupV2Supported: true,
      summary: 'Editorial prose and KaTeX mathematical notation.',
      unavailableReason: null,
    }),
    plot: Object.freeze({
      kind: 'plot' as const,
      label: 'Interactive Plot',
      editorStatus: 'unavailable' as const,
      canCreateInCurrentEditor: false,
      canEditInCurrentEditor: false,
      canExecuteInCurrentApp: false,
      cloudSyncV1Supported: false,
      backupV2Supported: false,
      summary: 'Declarative mathematical plotting specification (non-JS).',
      unavailableReason:
        'Interactive Plot cell editing and safe mathematical plotting are not yet integrated in the workspace UI (planned for CELL-CORE-01B).',
    }),
    python: Object.freeze({
      kind: 'python' as const,
      label: 'Python',
      editorStatus: 'unavailable' as const,
      canCreateInCurrentEditor: false,
      canEditInCurrentEditor: false,
      canExecuteInCurrentApp: false,
      cloudSyncV1Supported: false,
      backupV2Supported: false,
      summary: 'Untrusted plain-text Python source for future manual local execution.',
      unavailableReason:
        'Python cell editing and local CPython execution are not yet integrated in the notebook UI.',
    }),
    lean: Object.freeze({
      kind: 'lean' as const,
      label: 'Lean 4',
      editorStatus: 'unavailable' as const,
      canCreateInCurrentEditor: false,
      canEditInCurrentEditor: false,
      canExecuteInCurrentApp: false,
      cloudSyncV1Supported: false,
      backupV2Supported: false,
      summary: 'Untrusted plain-text Lean 4 source for future manual proof checking.',
      unavailableReason:
        'Lean 4 cell editing and local proof-checking integration are not yet enabled in the notebook UI.',
    }),
  });

export function getCellKindCapability(kind: CellKind): CellKindCapability {
  return CELL_KIND_CAPABILITIES[kind];
}

export interface NotebookEditorCompatibility {
  readonly editableInMarkdownWorkspace: boolean;
  readonly unsupportedKinds: readonly CellKind[];
  readonly reason: string | null;
}

/**
 * Evaluates whether a notebook can be safely opened and edited by the current
 * Markdown-only workspace without risking source or configuration loss.
 */
export function evaluateNotebookEditorCompatibility(
  cells: readonly { readonly type: string }[],
): NotebookEditorCompatibility {
  const summary = inspectNotebookCellKinds(cells);
  if (summary.isMarkdownOnly) {
    return Object.freeze({
      editableInMarkdownWorkspace: true,
      unsupportedKinds: Object.freeze([]),
      reason: null,
    });
  }
  const labels = summary.nonMarkdownKinds.map((k) => CELL_KIND_CAPABILITIES[k].label).join(', ');
  return Object.freeze({
    editableInMarkdownWorkspace: false,
    unsupportedKinds: summary.nonMarkdownKinds,
    reason: `This notebook contains ${labels} cells that cannot be edited by the current Markdown-only editor without risking source/config loss.`,
  });
}

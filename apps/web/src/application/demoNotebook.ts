/**
 * NEXT-052 — Canonical Mathematical Demo Notebook Factory.
 *
 * Creates an unlinked local Schema v3 notebook containing all four approved Sigmath
 * cell categories (`markdown`, `plot`, `python`, `lean`) with:
 * - Fresh notebook & cell UUIDs on every creation (never overwrites existing notebooks).
 * - Deterministic collision-safe naming (`Sum of Squares — A Mathematical Exploration`, `(2)`, `(3)`...).
 * - Zero cloud linking, zero pre-populated outputs, zero execution dependencies, zero auto-execution.
 * - Honest mathematical prose distinguishing finite arithmetic verification from general proof.
 */

import {
  createLeanCell,
  createMarkdownCell,
  createPlotCell,
  createPythonCell,
} from '../domain/notebookCells';
import {
  createMultiCellNotebookDraft,
  validateNotebookV3,
  type NotebookV3,
} from '../domain/notebookSchema';

export const DEMO_NOTEBOOK_BASE_TITLE = 'Sum of Squares — A Mathematical Exploration';

export const DEMO_MARKDOWN_SOURCE = `# Sum of Squares — A Mathematical Exploration

Consider the quadratic function

$$
f(x) = x^2
$$

and the finite sum of the first four positive squares:

$$
\\sum_{k=1}^{4} k^2 = 1 + 4 + 9 + 16 = 30.
$$

This local notebook brings together all four Sigmath cell categories:

1. **Markdown + LaTeX** for structured mathematical exposition.
2. **Interactive Plot** to visualize $f(x) = x^2$ over $x \\in [-4, 4]$.
3. **Python 3** to compute the list of squares and their finite sum numerically.
4. **Lean 4** to check the exact finite arithmetic identity in standalone core Lean.

> **Mathematical scope note:** Visualizing the parabola, computing the sum in Python, and checking this finite identity in Lean 4 each verify only the $n = 4$ case. Together they illustrate Sigmath's workflow — they do **not** constitute a general proof of the closed-form identity $\\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}$.`;

export const DEMO_PLOT_SOURCE = 'x^2';

export const DEMO_PYTHON_SOURCE = [
  'values = [n**2 for n in range(1, 5)]',
  'print(values)',
  'print(sum(values))',
].join('\n');

export const DEMO_LEAN_SOURCE = [
  'theorem sum_first_four :',
  '    (1 : Nat)^2 + 2^2 + 3^2 + 4^2 = 30 := by',
  '  decide',
].join('\n');

/**
 * Allocates a deterministic, collision-safe local title for the demo notebook without
 * mutating or overwriting any existing notebook title.
 */
export function nextDemoNotebookTitle(
  existingTitles: Iterable<string>,
  baseTitle: string = DEMO_NOTEBOOK_BASE_TITLE,
): string {
  const taken = new Set(existingTitles);
  if (!taken.has(baseTitle)) return baseTitle;
  let suffix = 2;
  while (taken.has(`${baseTitle} (${suffix})`)) {
    suffix += 1;
  }
  return `${baseTitle} (${suffix})`;
}

/**
 * Builds a freshly allocated, strictly validated Schema v3 four-cell demo notebook draft
 * (`revision: 0`, `edges: []`, zero outputs, unlinked local storage only).
 */
export function buildDemoNotebookDraft(existingTitles: Iterable<string>): NotebookV3 {
  const title = nextDemoNotebookTitle(existingTitles);
  const now = new Date().toISOString();
  const base = createMultiCellNotebookDraft({
    id: crypto.randomUUID(),
    title,
    now,
  });

  const md = createMarkdownCell({
    id: crypto.randomUUID(),
    source: DEMO_MARKDOWN_SOURCE,
    order: 0,
  });
  const plot = createPlotCell({
    id: crypto.randomUUID(),
    source: DEMO_PLOT_SOURCE,
    order: 1,
    config: {
      coordinateSystem: 'cartesian_2d',
      variable: 'x',
      xMin: -4,
      xMax: 4,
      yMin: -1,
      yMax: 18,
      samples: 256,
      showGrid: true,
      xLabel: 'x',
      yLabel: 'f(x)',
    },
  });
  const py = createPythonCell({
    id: crypto.randomUUID(),
    source: DEMO_PYTHON_SOURCE,
    order: 2,
  });
  const lean = createLeanCell({
    id: crypto.randomUUID(),
    source: DEMO_LEAN_SOURCE,
    order: 3,
  });

  if (!md.ok || !plot.ok || !py.ok || !lean.ok) {
    throw new Error('Failed to build canonical four-cell demo notebook draft.');
  }

  const candidate: NotebookV3 = {
    ...base,
    cells: [md.value, plot.value, py.value, lean.value],
    edges: [],
  };

  const validated = validateNotebookV3(candidate);
  if (!validated.ok) {
    throw new Error(`Demo notebook validation failed: ${validated.message}`);
  }
  return validated.value;
}

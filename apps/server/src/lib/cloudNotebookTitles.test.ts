import { describe, expect, it } from 'vitest';
import {
  allocateCloudNotebookTitle,
  cloudNotebookTitleCollisionKey,
  normalizeCloudNotebookTitle,
} from './cloudNotebookTitles';
import { MAX_NOTEBOOK_TITLE_LENGTH } from './validation';

describe('CLOUD-NAME-01 Pure Cloud Notebook Title Allocator', () => {
  it('allocates exact title first, then lowest unused (2), (3), ... on collisions', () => {
    expect(allocateCloudNotebookTitle('Research Notes', [])).toBe('Research Notes');
    expect(allocateCloudNotebookTitle('Research Notes', ['Research Notes'])).toBe(
      'Research Notes (2)',
    );
    expect(
      allocateCloudNotebookTitle('Research Notes', ['Research Notes', 'Research Notes (2)']),
    ).toBe('Research Notes (3)');
  });

  it('reuses the lowest unused suffix >= 2 when an earlier numbered notebook was soft-deleted', () => {
    expect(
      allocateCloudNotebookTitle('Research Notes', ['Research Notes', 'Research Notes (3)']),
    ).toBe('Research Notes (2)');
    expect(
      allocateCloudNotebookTitle('Research Notes', [
        'Research Notes',
        'Research Notes (2)',
        'Research Notes (4)',
      ]),
    ).toBe('Research Notes (3)');
  });

  it('avoids naive numeric suffix accumulation and handles existing suffix collisions', () => {
    // Explicit "(2)" when free is kept verbatim.
    expect(allocateCloudNotebookTitle('Research Notes (2)', ['Research Notes'])).toBe(
      'Research Notes (2)',
    );

    // Explicit "(2)" when already taken advances to "(3)", never "(2) (2)".
    expect(
      allocateCloudNotebookTitle('Research Notes (2)', ['Research Notes', 'Research Notes (2)']),
    ).toBe('Research Notes (3)');

    // Explicit "(3)" when taken and "(2)" is free picks lowest unused "(2)".
    expect(
      allocateCloudNotebookTitle('Research Notes (3)', ['Research Notes', 'Research Notes (3)']),
    ).toBe('Research Notes (2)');

    // Standalone "(2)" with empty stem does not drop the title.
    expect(allocateCloudNotebookTitle('(2)', ['(2)'])).toBe('(2) (2)');
  });

  it('handles historical pre-existing duplicate records without mutating them', () => {
    expect(
      allocateCloudNotebookTitle('NEXT-040 acceptance', [
        'NEXT-040 acceptance',
        'NEXT-040 acceptance',
      ]),
    ).toBe('NEXT-040 acceptance (2)');
  });

  it('detects collisions case-insensitively with whitespace and Unicode NFC normalization while preserving user casing', () => {
    expect(normalizeCloudNotebookTitle('  Riemann\t\nZeta   Notes  ')).toBe('Riemann Zeta Notes');
    expect(cloudNotebookTitleCollisionKey('Cafe\u0301')).toBe(
      cloudNotebookTitleCollisionKey('Caf\u00e9'),
    );

    expect(
      allocateCloudNotebookTitle('  research   notes  ', ['Research Notes']),
    ).toBe('research notes (2)');

    // Combining acute accent (NFD) collides with precomposed NFC title
    expect(allocateCloudNotebookTitle('Cafe\u0301 Proofs', ['Caf\u00e9 Proofs'])).toBe(
      'Caf\u00e9 Proofs (2)',
    );
  });

  it('preserves LaTeX and supplementary Unicode safely within the 200-character limit', () => {
    const latexTitle = '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2} — 𝕏';
    expect(allocateCloudNotebookTitle(latexTitle, [])).toBe(latexTitle);
    expect(allocateCloudNotebookTitle(latexTitle, [latexTitle])).toBe(`${latexTitle} (2)`);

    // Exact 200-char ASCII title colliding truncates base cleanly so result is exact 200 chars
    const maxTitle = 'A'.repeat(MAX_NOTEBOOK_TITLE_LENGTH);
    const second = allocateCloudNotebookTitle(maxTitle, [maxTitle]);
    expect(second.length).toBe(MAX_NOTEBOOK_TITLE_LENGTH);
    expect(second).toBe(`${'A'.repeat(196)} (2)`);

    const third = allocateCloudNotebookTitle(maxTitle, [maxTitle, second]);
    expect(third.length).toBe(MAX_NOTEBOOK_TITLE_LENGTH);
    expect(third).toBe(`${'A'.repeat(196)} (3)`);

    // Supplementary character 𝕏 (2 UTF-16 code units) right at truncation boundary is never split
    const boundaryTitle = `${'a'.repeat(195)}𝕏${'b'.repeat(3)}`;
    expect(boundaryTitle.length).toBe(200);
    const allocatedBoundary = allocateCloudNotebookTitle(boundaryTitle, [boundaryTitle]);
    expect(allocatedBoundary.length).toBeLessThanOrEqual(MAX_NOTEBOOK_TITLE_LENGTH);
    expect(allocatedBoundary).toBe(`${'a'.repeat(195)} (2)`);
    expect(allocatedBoundary).not.toMatch(/[\uD800-\uDFFF]/);
  });
});

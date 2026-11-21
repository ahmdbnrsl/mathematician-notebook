import { MAX_NOTEBOOK_TITLE_LENGTH } from './validation';

const CONTROL_CHARS_PATTERN = /[\u0000-\u001F\u007F]/g;
const TRAILING_COPY_SUFFIX_PATTERN = /^(.*?)\s+\(([2-9]\d*)\)$/;

/**
 * Normalizes a cloud notebook title for storage and comparison:
 * strips control characters, collapses consecutive whitespace to single spaces,
 * trims leading/trailing whitespace, and applies Unicode NFC normalization.
 */
export function normalizeCloudNotebookTitle(raw: string): string {
  return raw
    .replace(CONTROL_CHARS_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC');
}

/**
 * Canonical collision key for duplicate detection within a single owner's active
 * owned cloud notebooks: Unicode NFC + whitespace-normalized + lowercase.
 * User casing is preserved in the allocated display title.
 */
export function cloudNotebookTitleCollisionKey(title: string): string {
  return normalizeCloudNotebookTitle(title).toLowerCase();
}

/**
 * Truncates `base` strictly on Unicode code-point boundaries so that
 * `(truncatedBase + suffix).length <= maxLength` (UTF-16 code units, which also
 * guarantees PostgreSQL `char_length(...) <= maxLength`), never splits surrogate
 * pairs, and trims trailing whitespace before appending the suffix.
 */
function truncateBaseForSuffix(base: string, suffix: string, maxLength: number): string {
  const maxBaseLength = Math.max(0, maxLength - suffix.length);
  if (base.length <= maxBaseLength) {
    return base.trimEnd();
  }

  let acc = '';
  for (const codePoint of base) {
    if (acc.length + codePoint.length > maxBaseLength) break;
    acc += codePoint;
  }

  const trimmed = acc.trimEnd();
  if (trimmed.length > 0) return trimmed;
  return acc;
}

/**
 * Deterministically allocates a duplicate-safe cloud notebook title scoped to
 * one owner's active owned notebooks (`CLOUD-NAME-01`).
 *
 * Collision policy:
 * 1. Normalize `requestedTitle` (control-char strip, whitespace collapse, trim, NFC).
 * 2. Compare case-insensitively (`cloudNotebookTitleCollisionKey`) against `existingOwnedTitles`.
 * 3. If no active owned notebook collides, return the normalized requested title verbatim.
 * 4. On collision, avoid naive suffix accumulation (`Notes (2) (2)`): if the requested
 *    title ends with ` (N)` (`N >= 2`) and has a non-empty stem, use that stem as base.
 * 5. Pick the lowest unused `n >= 2` such that `${base} (${n})` fits within `maxLength`
 *    (default 200 UTF-16 code units / <= 200 PostgreSQL characters) and does not collide.
 */
export function allocateCloudNotebookTitle(
  requestedTitle: string,
  existingOwnedTitles: Iterable<string>,
  maxLength: number = MAX_NOTEBOOK_TITLE_LENGTH,
): string {
  const normalized = normalizeCloudNotebookTitle(requestedTitle);
  if (normalized.length === 0) {
    throw new Error('Requested cloud notebook title cannot be empty.');
  }
  const boundedRequested =
    normalized.length <= maxLength
      ? normalized
      : truncateBaseForSuffix(normalized, '', maxLength);

  const taken = new Set<string>();
  for (const existing of existingOwnedTitles) {
    const key = cloudNotebookTitleCollisionKey(existing);
    if (key.length > 0) taken.add(key);
  }

  if (!taken.has(cloudNotebookTitleCollisionKey(boundedRequested))) {
    return boundedRequested;
  }

  const suffixMatch = TRAILING_COPY_SUFFIX_PATTERN.exec(boundedRequested);
  const stemCandidate = suffixMatch ? suffixMatch[1].trim() : '';
  const base = stemCandidate.length > 0 ? stemCandidate : boundedRequested;

  let n = 2;
  while (true) {
    const suffix = ` (${n})`;
    const candidateBase = truncateBaseForSuffix(base, suffix, maxLength);
    const candidate = `${candidateBase}${suffix}`;
    if (!taken.has(cloudNotebookTitleCollisionKey(candidate))) {
      return candidate;
    }
    n += 1;
  }
}

/**
 * NEXT-052 — Lightweight Offline O(n) Syntax Tokenizer for Python 3 and Lean 4.
 *
 * Security & fidelity invariants:
 * - Pure deterministic linear character scanner (zero regex backtracking, zero external deps).
 * - Exact lossless round-trip: `tokenizeCode(src, lang).map(t => t.text).join('') === src`
 *   for every possible input string (preserving Unicode math symbols, tabs, CRLF, etc.).
 * - Returns plain token descriptors rendered as React text nodes (never `dangerouslySetInnerHTML`).
 */

export type CodeLanguage = 'python' | 'lean';

export type CodeTokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'tactic'
  | 'builtin'
  | 'type'
  | 'operator'
  | 'warning';

export interface CodeToken {
  readonly kind: CodeTokenKind;
  readonly text: string;
}

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
  'match',
  'case',
]);

const PYTHON_BUILTINS = new Set([
  'abs',
  'all',
  'any',
  'bool',
  'dict',
  'enumerate',
  'filter',
  'float',
  'int',
  'isinstance',
  'len',
  'list',
  'map',
  'max',
  'min',
  'pow',
  'print',
  'range',
  'round',
  'set',
  'sorted',
  'str',
  'sum',
  'tuple',
  'type',
  'zip',
]);

const LEAN_KEYWORDS = new Set([
  'axiom',
  'by',
  'class',
  'def',
  'deriving',
  'do',
  'else',
  'end',
  'example',
  'exists',
  'forall',
  'fun',
  'have',
  'if',
  'import',
  'in',
  'inductive',
  'instance',
  'lemma',
  'let',
  'match',
  'namespace',
  'noncomputable',
  'open',
  'partial',
  'private',
  'protected',
  'section',
  'set_option',
  'show',
  'structure',
  'termination_by',
  'then',
  'theorem',
  'universe',
  'variable',
  'where',
  'with',
]);

const LEAN_TACTICS = new Set([
  'apply',
  'assumption',
  'cases',
  'constructor',
  'decide',
  'exact',
  'induction',
  'intro',
  'intros',
  'linarith',
  'omega',
  'rfl',
  'ring',
  'rw',
  'simp',
  'trivial',
]);

const LEAN_WARNINGS = new Set(['sorry', 'admit']);

const LEAN_TYPES = new Set([
  'Bool',
  'Char',
  'False',
  'Float',
  'Int',
  'IO',
  'List',
  'Nat',
  'Option',
  'Prop',
  'Sort',
  'String',
  'True',
  'Type',
  'Unit',
]);

const UNICODE_MATH_OPERATORS = new Set([
  '∀',
  '∃',
  '→',
  '↔',
  '∧',
  '∨',
  '¬',
  '⊢',
  '≤',
  '≥',
  '≠',
  '×',
  '∈',
  '∉',
  '⊆',
  'λ',
  '∘',
]);

function isAsciiDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    ch === '_' ||
    (c > 127 && !UNICODE_MATH_OPERATORS.has(ch))
  );
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isAsciiDigit(ch) || ch === "'";
}

function pushToken(tokens: CodeToken[], kind: CodeTokenKind, text: string) {
  if (text.length === 0) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === kind) {
    tokens[tokens.length - 1] = { kind, text: last.text + text };
    return;
  }
  tokens.push({ kind, text });
}

function tokenizePython(source: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];

    // Line comment
    if (ch === '#') {
      const start = i;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') i += 1;
      pushToken(tokens, 'comment', source.slice(start, i));
      continue;
    }

    // String prefix (r, f, b, u, rf, fr, br, rb) followed by quote
    if (
      (ch === 'r' || ch === 'R' || ch === 'f' || ch === 'F' || ch === 'b' || ch === 'B' || ch === 'u' || ch === 'U') &&
      i + 1 < len &&
      (source[i + 1] === '"' ||
        source[i + 1] === "'" ||
        (i + 2 < len &&
          'rRfFbBuU'.includes(source[i + 1]) &&
          (source[i + 2] === '"' || source[i + 2] === "'")))
    ) {
      const start = i;
      i += 'rRfFbBuU'.includes(source[i + 1]) ? 2 : 1;
      const quote = source[i];
      const triple = source.slice(i, i + 3) === quote.repeat(3);
      i += triple ? 3 : 1;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (triple) {
          if (source.slice(i, i + 3) === quote.repeat(3)) {
            i += 3;
            break;
          }
        } else if (source[i] === quote || source[i] === '\n' || source[i] === '\r') {
          if (source[i] === quote) i += 1;
          break;
        }
        i += 1;
      }
      pushToken(tokens, 'string', source.slice(start, i));
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const start = i;
      const quote = ch;
      const triple = source.slice(i, i + 3) === quote.repeat(3);
      i += triple ? 3 : 1;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (triple) {
          if (source.slice(i, i + 3) === quote.repeat(3)) {
            i += 3;
            break;
          }
        } else if (source[i] === quote || source[i] === '\n' || source[i] === '\r') {
          if (source[i] === quote) i += 1;
          break;
        }
        i += 1;
      }
      pushToken(tokens, 'string', source.slice(start, i));
      continue;
    }

    // Number literal
    if (isAsciiDigit(ch)) {
      const start = i;
      while (i < len && /[0-9a-fA-FxXoObB._eE]/.test(source[i])) {
        if ((source[i] === 'e' || source[i] === 'E') && i + 1 < len && (source[i + 1] === '+' || source[i + 1] === '-')) {
          i += 2;
          continue;
        }
        i += 1;
      }
      pushToken(tokens, 'number', source.slice(start, i));
      continue;
    }

    // Identifier / keyword / builtin
    if (isIdentStart(ch)) {
      const start = i;
      while (i < len && isIdentPart(source[i])) i += 1;
      const word = source.slice(start, i);
      const kind: CodeTokenKind = PYTHON_KEYWORDS.has(word)
        ? 'keyword'
        : PYTHON_BUILTINS.has(word)
          ? 'builtin'
          : 'plain';
      pushToken(tokens, kind, word);
      continue;
    }

    // Operators
    if ('=+-*/%<>!&|^~@:'.includes(ch)) {
      pushToken(tokens, 'operator', ch);
      i += 1;
      continue;
    }

    pushToken(tokens, 'plain', ch);
    i += 1;
  }

  return tokens;
}

function tokenizeLean(source: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // Line comment `-- ...`
    if (ch === '-' && next === '-') {
      const start = i;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') i += 1;
      pushToken(tokens, 'comment', source.slice(start, i));
      continue;
    }

    // Nested block comment `/- ... -/`
    if (ch === '/' && next === '-') {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === '/' && i + 1 < len && source[i + 1] === '-') {
          depth += 1;
          i += 2;
        } else if (source[i] === '-' && i + 1 < len && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      pushToken(tokens, 'comment', source.slice(start, i));
      continue;
    }

    // String literal `"..."`
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      pushToken(tokens, 'string', source.slice(start, i));
      continue;
    }

    // Lean command `#eval`, `#check`, `#print`, `#reduce`
    if (ch === '#' && i + 1 < len && isIdentStart(source[i + 1])) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source[i])) i += 1;
      pushToken(tokens, 'keyword', source.slice(start, i));
      continue;
    }

    // Number literal
    if (isAsciiDigit(ch)) {
      const start = i;
      while (i < len && /[0-9a-fA-FxX._]/.test(source[i])) i += 1;
      pushToken(tokens, 'number', source.slice(start, i));
      continue;
    }

    // Unicode mathematical operator
    if (UNICODE_MATH_OPERATORS.has(ch)) {
      pushToken(tokens, 'operator', ch);
      i += 1;
      continue;
    }

    // Identifier / keyword / tactic / warning / type
    if (isIdentStart(ch)) {
      const start = i;
      while (i < len && isIdentPart(source[i])) i += 1;
      const word = source.slice(start, i);
      const kind: CodeTokenKind = LEAN_WARNINGS.has(word)
        ? 'warning'
        : LEAN_KEYWORDS.has(word)
          ? 'keyword'
          : LEAN_TACTICS.has(word)
            ? 'tactic'
            : LEAN_TYPES.has(word)
              ? 'type'
              : 'plain';
      pushToken(tokens, kind, word);
      continue;
    }

    // Multi-char & ASCII operators (`:=`, `->`, `=>`, `:`, `=`, `+`, `^`, etc.)
    if (
      (ch === ':' && next === '=') ||
      (ch === '-' && next === '>') ||
      (ch === '=' && next === '>')
    ) {
      pushToken(tokens, 'operator', ch + next);
      i += 2;
      continue;
    }
    if ('=+-*/^<>:|'.includes(ch)) {
      pushToken(tokens, 'operator', ch);
      i += 1;
      continue;
    }

    pushToken(tokens, 'plain', ch);
    i += 1;
  }

  return tokens;
}

export function tokenizeCode(source: string, language: CodeLanguage): readonly CodeToken[] {
  if (source.length === 0) return [];
  return language === 'lean' ? tokenizeLean(source) : tokenizePython(source);
}

/**
 * PLOT-01 — Safe, Bounded, Deterministic Mathematical Expression Parser, Evaluator & Sampler.
 *
 * Security & correctness invariants:
 * - Zero `eval`, `Function`, dynamic `import()`, remote calls, or JavaScript execution.
 * - Hand-written tokenizer + recursive-descent parser targeting a strictly restricted math AST.
 * - Enforces hard limits on expression length, token count, AST depth, AST node count,
 *   per-point evaluation steps, sample count (`16..2000`), and coordinate magnitudes.
 * - Handles domain errors (`sqrt(-1)`, `log(0)`, `1/0`, `tan(pi/2)`), `NaN`, and `±Infinity`
 *   without throwing or crashing.
 * - Splits curve segments at discontinuities and vertical asymptotes so false connecting
 *   lines are never drawn across poles (e.g., `1/x`, `tan(x)`).
 */

import { CELL_DOMAIN_LIMITS } from './notebookCells';

export const PLOT_MATH_LIMITS = Object.freeze({
  maxExpressionLength: 2_000,
  maxTokens: 512,
  maxAstDepth: 32,
  maxAstNodes: 256,
  maxEvalOpsPerPoint: 512,
  minSamples: CELL_DOMAIN_LIMITS.minPlotSamples,
  maxSamples: CELL_DOMAIN_LIMITS.maxPlotSamples,
  maxCoordinateMagnitude: CELL_DOMAIN_LIMITS.maxPlotCoordinateMagnitude,
  maxOutputMagnitude: 1e9,
  minViewportSpan: 1e-9,
  maxViewportSpan: 2e12,
});

export type PlotFunctionName = 'sin' | 'cos' | 'tan' | 'sqrt' | 'abs' | 'exp' | 'log';

export const SUPPORTED_PLOT_FUNCTIONS: ReadonlySet<PlotFunctionName> = new Set<PlotFunctionName>([
  'sin',
  'cos',
  'tan',
  'sqrt',
  'abs',
  'exp',
  'log',
]);

export type PlotConstantName = 'pi' | 'e';

export const PLOT_CONSTANTS: Readonly<Record<PlotConstantName, number>> = Object.freeze({
  pi: Math.PI,
  e: Math.E,
});

export type PlotBinaryOperator = '+' | '-' | '*' | '/' | '^';
export type PlotUnaryOperator = '+' | '-';

export type PlotAstNode =
  | Readonly<{ kind: 'number'; value: number }>
  | Readonly<{ kind: 'constant'; name: PlotConstantName; value: number }>
  | Readonly<{ kind: 'variable'; name: string }>
  | Readonly<{ kind: 'unary'; operator: PlotUnaryOperator; operand: PlotAstNode }>
  | Readonly<{
      kind: 'binary';
      operator: PlotBinaryOperator;
      left: PlotAstNode;
      right: PlotAstNode;
    }>
  | Readonly<{ kind: 'call'; fn: PlotFunctionName; arg: PlotAstNode }>;

export interface ParsedPlotExpression {
  readonly source: string;
  readonly variable: string;
  readonly ast: PlotAstNode;
  readonly nodeCount: number;
  readonly maxDepth: number;
}

export type PlotParseErrorCode =
  | 'EMPTY_EXPRESSION'
  | 'EXPRESSION_TOO_LONG'
  | 'TOO_MANY_TOKENS'
  | 'INVALID_CHARACTER'
  | 'INVALID_NUMBER'
  | 'UNKNOWN_IDENTIFIER'
  | 'UNKNOWN_FUNCTION'
  | 'UNEXPECTED_TOKEN'
  | 'UNCLOSED_PARENTHESIS'
  | 'AST_DEPTH_EXCEEDED'
  | 'AST_NODE_LIMIT_EXCEEDED'
  | 'INVALID_VARIABLE';

export type PlotParseResult =
  | Readonly<{ ok: true; value: ParsedPlotExpression }>
  | Readonly<{
      ok: false;
      code: PlotParseErrorCode;
      message: string;
      position?: number;
    }>;

const VARIABLE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,15}$/;

type Token =
  | Readonly<{ kind: 'number'; value: number; raw: string; pos: number }>
  | Readonly<{ kind: 'ident'; name: string; pos: number }>
  | Readonly<{ kind: 'op'; value: PlotBinaryOperator; pos: number }>
  | Readonly<{ kind: 'lparen'; pos: number }>
  | Readonly<{ kind: 'rparen'; pos: number }>
  | Readonly<{ kind: 'eof'; pos: number }>;

type PlotParseFailure = Extract<PlotParseResult, { readonly ok: false }>;

function parseError(
  code: PlotParseErrorCode,
  message: string,
  position?: number,
): PlotParseFailure {
  return Object.freeze(
    position !== undefined
      ? { ok: false as const, code, message, position }
      : { ok: false as const, code, message },
  );
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch) || ch === '_';
}

function tokenize(
  source: string,
): Readonly<{ ok: true; tokens: readonly Token[] }> | PlotParseFailure {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    if (tokens.length >= PLOT_MATH_LIMITS.maxTokens) {
      return parseError(
        'TOO_MANY_TOKENS',
        `Expression exceeds maximum token limit (${PLOT_MATH_LIMITS.maxTokens}).`,
        i,
      );
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ kind: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ kind: 'lparen', pos: i });
      i += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ kind: 'rparen', pos: i });
      i += 1;
      continue;
    }

    if (isDigit(ch) || ch === '.') {
      const start = i;
      let hasDigitsBeforeDot = false;
      let hasDigitsAfterDot = false;

      while (i < len && isDigit(source[i])) {
        hasDigitsBeforeDot = true;
        i += 1;
      }
      if (i < len && source[i] === '.') {
        i += 1;
        while (i < len && isDigit(source[i])) {
          hasDigitsAfterDot = true;
          i += 1;
        }
      }
      if (i < len && source[i] === '.') {
        return parseError(
          'INVALID_NUMBER',
          `Invalid numeric literal near column ${start + 1} (multiple decimal points).`,
          start,
        );
      }
      if (!hasDigitsBeforeDot && !hasDigitsAfterDot) {
        return parseError(
          'INVALID_NUMBER',
          `Invalid numeric literal '.' at column ${start + 1}.`,
          start,
        );
      }

      if (i < len && (source[i] === 'e' || source[i] === 'E')) {
        const expStart = i;
        i += 1;
        if (i < len && (source[i] === '+' || source[i] === '-')) {
          i += 1;
        }
        const expDigitsStart = i;
        while (i < len && isDigit(source[i])) {
          i += 1;
        }
        if (i === expDigitsStart) {
          return parseError(
            'INVALID_NUMBER',
            `Incomplete scientific-notation exponent near column ${expStart + 1}.`,
            expStart,
          );
        }
      }

      const raw = source.slice(start, i);
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        return parseError(
          'INVALID_NUMBER',
          `Numeric literal '${raw}' at column ${start + 1} is out of finite range.`,
          start,
        );
      }
      tokens.push({ kind: 'number', value, raw, pos: start });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source[i])) {
        i += 1;
      }
      const name = source.slice(start, i);
      tokens.push({ kind: 'ident', name, pos: start });
      continue;
    }

    return parseError(
      'INVALID_CHARACTER',
      `Unsupported character '${ch}' at column ${i + 1}. Only mathematical operators (+, -, *, /, ^), parentheses, numbers, functions, constants, and '${'x'}'/configured variable are allowed.`,
      i,
    );
  }

  tokens.push({ kind: 'eof', pos: len });
  return { ok: true as const, tokens };
}

/**
 * Parses a declarative mathematical expression into a bounded, immutable AST.
 *
 * Operator precedence (lowest to highest):
 *   1. `+`, `-` (left-associative)
 *   2. `*`, `/` (left-associative)
 *   3. Unary `+`, `-` (binds looser than `^`, so `-x^2` parses as `-(x^2)` and `exp(-x^2)` is Gaussian)
 *   4. `^` (right-associative; exponent allows unary sign so `2^-3` parses as `2^(-3)`)
 *   5. Primary: numbers, constants (`pi`, `e`), configured variable, function calls, `(expr)`
 */
export function parsePlotExpression(source: string, variable = 'x'): PlotParseResult {
  if (typeof variable !== 'string' || !VARIABLE_PATTERN.test(variable)) {
    return parseError(
      'INVALID_VARIABLE',
      'Configured plot variable must be a valid mathematical identifier.',
    );
  }
  if (typeof source !== 'string') {
    return parseError('EMPTY_EXPRESSION', 'Plot expression must be a string.');
  }
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    return parseError('EMPTY_EXPRESSION', 'Enter a mathematical expression to plot.');
  }
  if (source.length > PLOT_MATH_LIMITS.maxExpressionLength) {
    return parseError(
      'EXPRESSION_TOO_LONG',
      `Expression exceeds maximum length (${PLOT_MATH_LIMITS.maxExpressionLength} characters).`,
    );
  }

  const lexed = tokenize(source);
  if (!lexed.ok) return lexed;
  const { tokens } = lexed;

  let cursor = 0;
  let nodeCount = 0;
  let maxDepthSeen = 0;

  function peek(): Token {
    return tokens[cursor] ?? tokens[tokens.length - 1];
  }

  function advance(): Token {
    const tok = peek();
    if (cursor < tokens.length - 1) cursor += 1;
    return tok;
  }

  function trackNode<T extends PlotAstNode>(node: T, depth: number): T {
    if (depth > PLOT_MATH_LIMITS.maxAstDepth) {
      throw {
        code: 'AST_DEPTH_EXCEEDED' as PlotParseErrorCode,
        message: `Expression nesting exceeds maximum depth (${PLOT_MATH_LIMITS.maxAstDepth}).`,
        position: peek().pos,
      };
    }
    nodeCount += 1;
    if (nodeCount > PLOT_MATH_LIMITS.maxAstNodes) {
      throw {
        code: 'AST_NODE_LIMIT_EXCEEDED' as PlotParseErrorCode,
        message: `Expression exceeds maximum complexity (${PLOT_MATH_LIMITS.maxAstNodes} AST nodes).`,
        position: peek().pos,
      };
    }
    if (depth > maxDepthSeen) maxDepthSeen = depth;
    return Object.freeze(node);
  }

  function parseAddSub(depth: number): PlotAstNode {
    let left = parseMulDiv(depth);
    while (true) {
      const tok = peek();
      if (tok.kind === 'op' && (tok.value === '+' || tok.value === '-')) {
        advance();
        const right = parseMulDiv(depth + 1);
        left = trackNode({ kind: 'binary', operator: tok.value, left, right }, depth + 1);
      } else {
        break;
      }
    }
    return left;
  }

  function parseMulDiv(depth: number): PlotAstNode {
    let left = parseUnary(depth);
    while (true) {
      const tok = peek();
      if (tok.kind === 'op' && (tok.value === '*' || tok.value === '/')) {
        advance();
        const right = parseUnary(depth + 1);
        left = trackNode({ kind: 'binary', operator: tok.value, left, right }, depth + 1);
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(depth: number): PlotAstNode {
    const tok = peek();
    if (tok.kind === 'op' && (tok.value === '+' || tok.value === '-')) {
      advance();
      const operand = parseUnary(depth + 1);
      return trackNode({ kind: 'unary', operator: tok.value, operand }, depth + 1);
    }
    return parsePower(depth);
  }

  function parsePower(depth: number): PlotAstNode {
    const base = parsePrimary(depth);
    const tok = peek();
    if (tok.kind === 'op' && tok.value === '^') {
      advance();
      // Right-associative; exponent accepts unary sign (e.g., 2^-3, 2^3^2)
      const exponent = parseUnary(depth + 1);
      return trackNode({ kind: 'binary', operator: '^', left: base, right: exponent }, depth + 1);
    }
    return base;
  }

  function parsePrimary(depth: number): PlotAstNode {
    const tok = peek();

    if (tok.kind === 'number') {
      advance();
      return trackNode({ kind: 'number', value: tok.value }, depth + 1);
    }

    if (tok.kind === 'lparen') {
      const openPos = tok.pos;
      advance();
      const inner = parseAddSub(depth + 1);
      const close = peek();
      if (close.kind !== 'rparen') {
        throw {
          code: 'UNCLOSED_PARENTHESIS' as PlotParseErrorCode,
          message: `Unclosed parenthesis opened at column ${openPos + 1}.`,
          position: openPos,
        };
      }
      advance();
      return inner;
    }

    if (tok.kind === 'ident') {
      advance();
      const next = peek();
      if (next.kind === 'lparen') {
        if (!SUPPORTED_PLOT_FUNCTIONS.has(tok.name as PlotFunctionName)) {
          throw {
            code: 'UNKNOWN_FUNCTION' as PlotParseErrorCode,
            message: `Unknown function '${tok.name}' at column ${tok.pos + 1}. Supported functions: sin, cos, tan, sqrt, abs, exp, log.`,
            position: tok.pos,
          };
        }
        const openPos = next.pos;
        advance(); // consume '('
        if (peek().kind === 'rparen') {
          throw {
            code: 'UNEXPECTED_TOKEN' as PlotParseErrorCode,
            message: `Function '${tok.name}()' at column ${tok.pos + 1} requires an argument.`,
            position: openPos,
          };
        }
        const arg = parseAddSub(depth + 1);
        if (peek().kind !== 'rparen') {
          throw {
            code: 'UNCLOSED_PARENTHESIS' as PlotParseErrorCode,
            message: `Expected ')' to close call '${tok.name}(' at column ${openPos + 1}.`,
            position: peek().pos,
          };
        }
        advance(); // consume ')'
        return trackNode({ kind: 'call', fn: tok.name as PlotFunctionName, arg }, depth + 1);
      }

      if (tok.name === variable) {
        return trackNode({ kind: 'variable', name: tok.name }, depth + 1);
      }
      if (tok.name === 'pi' || tok.name === 'e') {
        return trackNode(
          { kind: 'constant', name: tok.name, value: PLOT_CONSTANTS[tok.name] },
          depth + 1,
        );
      }
      if (SUPPORTED_PLOT_FUNCTIONS.has(tok.name as PlotFunctionName)) {
        throw {
          code: 'UNEXPECTED_TOKEN' as PlotParseErrorCode,
          message: `Function '${tok.name}' at column ${tok.pos + 1} must be called with parentheses, e.g. ${tok.name}(${variable}).`,
          position: tok.pos,
        };
      }
      throw {
        code: 'UNKNOWN_IDENTIFIER' as PlotParseErrorCode,
        message: `Unknown identifier '${tok.name}' at column ${tok.pos + 1}. Use '${variable}', constants (pi, e), or supported functions (sin, cos, tan, sqrt, abs, exp, log).`,
        position: tok.pos,
      };
    }

    if (tok.kind === 'eof') {
      throw {
        code: 'UNEXPECTED_TOKEN' as PlotParseErrorCode,
        message: `Unexpected end of expression at column ${tok.pos + 1}.`,
        position: tok.pos,
      };
    }

    throw {
      code: 'UNEXPECTED_TOKEN' as PlotParseErrorCode,
      message: `Unexpected token '${tok.kind === 'op' ? tok.value : ')'}' at column ${tok.pos + 1}.`,
      position: tok.pos,
    };
  }

  try {
    const ast = parseAddSub(0);
    const trailing = peek();
    if (trailing.kind !== 'eof') {
      const label =
        trailing.kind === 'ident'
          ? trailing.name
          : trailing.kind === 'number'
            ? trailing.raw
            : trailing.kind === 'op'
              ? trailing.value
              : trailing.kind === 'lparen'
                ? '('
                : ')';
      const hint =
        trailing.kind === 'ident' || trailing.kind === 'lparen'
          ? ` Use explicit '*' for multiplication (e.g. 2*${variable}).`
          : '';
      return parseError(
        'UNEXPECTED_TOKEN',
        `Unexpected token '${label}' at column ${trailing.pos + 1}.${hint}`,
        trailing.pos,
      );
    }
    return Object.freeze({
      ok: true as const,
      value: Object.freeze({
        source,
        variable,
        ast,
        nodeCount,
        maxDepth: maxDepthSeen,
      }),
    });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
      const typed = err as { code: PlotParseErrorCode; message: string; position?: number };
      return parseError(typed.code, typed.message, typed.position);
    }
    return parseError('UNEXPECTED_TOKEN', 'Could not parse mathematical expression.');
  }
}

/**
 * Deterministically evaluates a parsed mathematical AST at a single real value `xValue`.
 * Returns `NaN` for any domain error, division by zero, overflow beyond `±1e9`, or budget exhaustion.
 * Never throws.
 */
export function evaluatePlotAst(ast: PlotAstNode, xValue: number): number {
  if (!Number.isFinite(xValue)) return Number.NaN;
  let ops = 0;

  function evalNode(node: PlotAstNode): number {
    ops += 1;
    if (ops > PLOT_MATH_LIMITS.maxEvalOpsPerPoint) return Number.NaN;

    switch (node.kind) {
      case 'number':
        return node.value;
      case 'constant':
        return node.value;
      case 'variable':
        return xValue;
      case 'unary': {
        const val = evalNode(node.operand);
        if (!Number.isFinite(val)) return Number.NaN;
        return node.operator === '-' ? -val : val;
      }
      case 'binary': {
        const left = evalNode(node.left);
        if (!Number.isFinite(left)) return Number.NaN;
        const right = evalNode(node.right);
        if (!Number.isFinite(right)) return Number.NaN;

        let out: number;
        switch (node.operator) {
          case '+':
            out = left + right;
            break;
          case '-':
            out = left - right;
            break;
          case '*':
            out = left * right;
            break;
          case '/':
            if (right === 0) return Number.NaN;
            out = left / right;
            break;
          case '^':
            out = Math.pow(left, right);
            break;
        }
        return Number.isFinite(out) && Math.abs(out) <= PLOT_MATH_LIMITS.maxOutputMagnitude
          ? out
          : Number.NaN;
      }
      case 'call': {
        const arg = evalNode(node.arg);
        if (!Number.isFinite(arg)) return Number.NaN;
        let out: number;
        switch (node.fn) {
          case 'sin':
            out = Math.sin(arg);
            break;
          case 'cos':
            out = Math.cos(arg);
            break;
          case 'tan':
            // Guard exact/near-exact odd multiples of pi/2 to avoid spurious huge values
            if (Math.abs(Math.cos(arg)) < 1e-12) return Number.NaN;
            out = Math.tan(arg);
            break;
          case 'sqrt':
            if (arg < 0) return Number.NaN;
            out = Math.sqrt(arg);
            break;
          case 'abs':
            out = Math.abs(arg);
            break;
          case 'exp':
            out = Math.exp(arg);
            break;
          case 'log':
            if (arg <= 0) return Number.NaN;
            out = Math.log(arg);
            break;
        }
        return Number.isFinite(out) && Math.abs(out) <= PLOT_MATH_LIMITS.maxOutputMagnitude
          ? out
          : Number.NaN;
      }
    }
  }

  return evalNode(ast);
}

// ---------------------------------------------------------------------------
// Curve Sampling, Robust Auto-Y Scaling, Discontinuity Segmentation & Ticks
// ---------------------------------------------------------------------------

export interface PlotPoint {
  readonly x: number;
  readonly y: number;
}

export interface PlotViewport {
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
}

export interface SampleCartesianPlotInput {
  readonly source: string;
  readonly variable: string;
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number | null;
  readonly yMax: number | null;
  readonly samples: number;
}

export interface SampledCartesianPlot {
  readonly status: 'ready';
  readonly parsed: ParsedPlotExpression;
  readonly viewport: PlotViewport;
  readonly autoScaledY: boolean;
  readonly segments: readonly (readonly PlotPoint[])[];
  readonly totalValidSamples: number;
  readonly domainErrorCount: number;
  readonly discontinuitySplits: number;
}

export type CartesianPlotSampleResult =
  | SampledCartesianPlot
  | Readonly<{ status: 'empty'; message: string }>
  | Readonly<{ status: 'error'; code: PlotParseErrorCode; message: string; position?: number }>
  | Readonly<{
      status: 'out_of_domain';
      parsed: ParsedPlotExpression;
      viewport: PlotViewport;
      message: string;
    }>;

function clampSamples(samples: number): number {
  if (!Number.isFinite(samples)) return 256;
  return Math.max(
    PLOT_MATH_LIMITS.minSamples,
    Math.min(PLOT_MATH_LIMITS.maxSamples, Math.round(samples)),
  );
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, q * (sorted.length - 1)));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Computes clean Y bounds when `yMin` or `yMax` is null, resisting extreme pole spikes
 * (such as `1/x` or `tan(x)`) so the mathematical shape stays legible.
 */
export function computeAutoYBounds(
  validYs: readonly number[],
  fixedYMin: number | null,
  fixedYMax: number | null,
): PlotViewport['yMin'] extends number ? { readonly yMin: number; readonly yMax: number } : never {
  if (fixedYMin !== null && fixedYMax !== null && fixedYMin < fixedYMax) {
    return { yMin: fixedYMin, yMax: fixedYMax };
  }

  if (validYs.length === 0) {
    const lo = fixedYMin ?? -5;
    const hi = fixedYMax ?? (lo + 10);
    return lo < hi ? { yMin: lo, yMax: hi } : { yMin: -5, yMax: 5 };
  }

  const sorted = [...validYs].sort((a, b) => a - b);
  const fullMin = sorted[0];
  const fullMax = sorted[sorted.length - 1];
  const fullSpan = fullMax - fullMin;

  let baseMin = fullMin;
  let baseMax = fullMax;

  // Resist near-asymptote spikes using trimmed quantiles when extreme outliers dominate
  if (sorted.length >= 16 && fullSpan > 0) {
    const q05 = quantile(sorted, 0.05);
    const q95 = quantile(sorted, 0.95);
    const innerSpan = q95 - q05;
    if (innerSpan > 0 && fullSpan > innerSpan * 6) {
      const trimPad = Math.max(innerSpan * 0.6, 1);
      baseMin = Math.max(fullMin, q05 - trimPad);
      baseMax = Math.min(fullMax, q95 + trimPad);
    } else if (innerSpan === 0 && fullSpan > 10) {
      baseMin = q05 - 5;
      baseMax = q95 + 5;
    }
  }

  let span = baseMax - baseMin;
  if (span < 1e-9) {
    const pad = Math.max(Math.abs(baseMin) * 0.2, 1);
    baseMin -= pad;
    baseMax += pad;
    span = baseMax - baseMin;
  } else {
    const pad = span * 0.1;
    baseMin -= pad;
    baseMax += pad;
  }

  let yMin = fixedYMin !== null ? fixedYMin : baseMin;
  let yMax = fixedYMax !== null ? fixedYMax : baseMax;
  if (yMin >= yMax) {
    if (fixedYMin !== null && fixedYMax === null) {
      yMax = fixedYMin + Math.max(span, 2);
    } else if (fixedYMax !== null && fixedYMin === null) {
      yMin = fixedYMax - Math.max(span, 2);
    } else {
      yMin = -5;
      yMax = 5;
    }
  }
  return { yMin, yMax };
}

/**
 * Determines whether the transition between two adjacent finite samples crosses a
 * discontinuity or vertical asymptote (e.g., `1/x` at 0 or `tan(x)` at `±pi/2`).
 */
function isDiscontinuityTransition(
  ast: PlotAstNode,
  a: PlotPoint,
  b: PlotPoint,
  viewport: PlotViewport,
): boolean {
  const ySpan = Math.max(viewport.yMax - viewport.yMin, 1e-9);
  const dy = Math.abs(b.y - a.y);

  // 1. Opposite-side off-screen flip (classic asymptote crossing viewport)
  const aAbove = a.y > viewport.yMax;
  const aBelow = a.y < viewport.yMin;
  const bAbove = b.y > viewport.yMax;
  const bBelow = b.y < viewport.yMin;
  if ((aAbove && bBelow) || (aBelow && bAbove)) {
    return true;
  }

  // 2. Large vertical jump relative to viewport height -> probe intermediate points
  if (dy > ySpan * 0.45) {
    const dx = b.x - a.x;
    const probes = [0.25, 0.5, 0.75];
    const maxEndpointAbs = Math.max(Math.abs(a.y), Math.abs(b.y));
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    let prevProbeY = a.y;
    const expectedSign = b.y >= a.y ? 1 : -1;
    let nonMonotonic = false;

    for (const t of probes) {
      const py = evaluatePlotAst(ast, a.x + dx * t);
      if (!Number.isFinite(py)) {
        return true;
      }
      // Approaching a vertical asymptote causes probe magnitude to exceed endpoints
      if (Math.abs(py) > maxEndpointAbs * 1.25 + ySpan * 0.25) {
        return true;
      }
      if (py < minY - dy * 0.35 || py > maxY + dy * 0.35) {
        return true;
      }
      if ((py - prevProbeY) * expectedSign < -dy * 0.1) {
        nonMonotonic = true;
      }
      prevProbeY = py;
    }

    // Opposite-sign jump across zero where probes fail monotonicity indicates pole/jump
    if (nonMonotonic && dy > ySpan * 0.75) {
      return true;
    }
    if (a.y * b.y < 0 && dy > ySpan * 1.5) {
      // Check closer to midpoint for steep odd-pole blowup
      const midL = evaluatePlotAst(ast, a.x + dx * 0.49);
      const midR = evaluatePlotAst(ast, a.x + dx * 0.51);
      if (
        !Number.isFinite(midL) ||
        !Number.isFinite(midR) ||
        Math.abs(midL) > maxEndpointAbs ||
        Math.abs(midR) > maxEndpointAbs ||
        Math.abs(midR - midL) > dy * 0.65
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Parses, evaluates, auto-scales, and segments a Cartesian 2D mathematical expression
 * across `[xMin, xMax]` respecting `samples` (`16..2000`).
 */
export function sampleCartesianPlot(input: SampleCartesianPlotInput): CartesianPlotSampleResult {
  const parsed = parsePlotExpression(input.source, input.variable);
  if (!parsed.ok) {
    if (parsed.code === 'EMPTY_EXPRESSION') {
      return Object.freeze({ status: 'empty' as const, message: parsed.message });
    }
    return Object.freeze({
      status: 'error' as const,
      code: parsed.code,
      message: parsed.message,
      ...(parsed.position !== undefined ? { position: parsed.position } : {}),
    });
  }

  if (
    !Number.isFinite(input.xMin) ||
    !Number.isFinite(input.xMax) ||
    input.xMin >= input.xMax
  ) {
    return Object.freeze({
      status: 'error' as const,
      code: 'UNEXPECTED_TOKEN' as const,
      message: 'Plot X bounds must be finite numbers with xMin < xMax.',
    });
  }

  const samples = clampSamples(input.samples);
  const rawPoints: (PlotPoint | null)[] = [];
  const validYs: number[] = [];
  let domainErrorCount = 0;

  const spanX = input.xMax - input.xMin;
  for (let i = 0; i < samples; i += 1) {
    const x = i === samples - 1 ? input.xMax : input.xMin + (spanX * i) / (samples - 1);
    const y = evaluatePlotAst(parsed.value.ast, x);
    if (Number.isFinite(y)) {
      rawPoints.push({ x, y });
      validYs.push(y);
    } else {
      rawPoints.push(null);
      domainErrorCount += 1;
    }
  }

  const yBounds = computeAutoYBounds(validYs, input.yMin, input.yMax);
  const viewport: PlotViewport = Object.freeze({
    xMin: input.xMin,
    xMax: input.xMax,
    yMin: yBounds.yMin,
    yMax: yBounds.yMax,
  });

  if (validYs.length === 0) {
    return Object.freeze({
      status: 'out_of_domain' as const,
      parsed: parsed.value,
      viewport,
      message: `Expression has no real finite values over [${formatTickValue(input.xMin)}, ${formatTickValue(input.xMax)}]. Adjust the domain bounds or expression.`,
    });
  }

  const segments: PlotPoint[][] = [];
  let current: PlotPoint[] = [];
  let discontinuitySplits = 0;

  for (let i = 0; i < rawPoints.length; i += 1) {
    const pt = rawPoints[i];
    if (pt === null) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    if (current.length > 0) {
      const prev = current[current.length - 1];
      if (isDiscontinuityTransition(parsed.value.ast, prev, pt, viewport)) {
        segments.push(current);
        current = [pt];
        discontinuitySplits += 1;
        continue;
      }
    }
    current.push(pt);
  }
  if (current.length > 0) {
    segments.push(current);
  }

  return Object.freeze({
    status: 'ready' as const,
    parsed: parsed.value,
    viewport,
    autoScaledY: input.yMin === null || input.yMax === null,
    segments: Object.freeze(segments.map((seg) => Object.freeze(seg))),
    totalValidSamples: validYs.length,
    domainErrorCount,
    discontinuitySplits,
  });
}

// ---------------------------------------------------------------------------
// Nice Tick Calculation & Viewport Math Helpers (Pan / Zoom)
// ---------------------------------------------------------------------------

export interface PlotTick {
  readonly value: number;
  readonly label: string;
}

export function formatTickValue(value: number): string {
  if (!Number.isFinite(value)) return '';
  if (Math.abs(value) < 1e-12) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e5 || abs < 1e-3) {
    return value.toExponential(1).replace(/\.0e/, 'e').replace('e+', 'e');
  }
  const rounded = Number(value.toPrecision(6));
  return String(rounded);
}

export function computeNiceTicks(min: number, max: number, targetCount = 6): readonly PlotTick[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
    return Object.freeze([]);
  }
  const span = max - min;
  const roughStep = span / Math.max(2, targetCount);
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  const niceFactor =
    normalized <= 1.5 ? 1 : normalized <= 3 ? 2 : normalized <= 7 ? 5 : 10;
  const step = niceFactor * magnitude;
  if (!Number.isFinite(step) || step <= 0) return Object.freeze([]);

  const first = Math.ceil((min - step * 1e-9) / step) * step;
  const ticks: PlotTick[] = [];
  const maxIterations = 32;
  for (let i = 0; i < maxIterations; i += 1) {
    const val = first + i * step;
    if (val > max + step * 1e-9) break;
    const clean = Math.abs(val) < step * 1e-9 ? 0 : Number(val.toPrecision(10));
    if (clean >= min - step * 1e-9 && clean <= max + step * 1e-9) {
      ticks.push(Object.freeze({ value: clean, label: formatTickValue(clean) }));
    }
  }
  return Object.freeze(ticks);
}

/**
 * Safely zooms a viewport around a mathematical anchor `(anchorX, anchorY)` by `scaleFactor`
 * (`< 1` zooms in, `> 1` zooms out), clamping within finite coordinate bounds.
 */
export function zoomViewport(
  viewport: PlotViewport,
  scaleFactor: number,
  anchorX?: number,
  anchorY?: number,
): PlotViewport {
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return viewport;
  const cx = anchorX !== undefined && Number.isFinite(anchorX)
    ? anchorX
    : (viewport.xMin + viewport.xMax) / 2;
  const cy = anchorY !== undefined && Number.isFinite(anchorY)
    ? anchorY
    : (viewport.yMin + viewport.yMax) / 2;

  const nextXMin = cx + (viewport.xMin - cx) * scaleFactor;
  const nextXMax = cx + (viewport.xMax - cx) * scaleFactor;
  const nextYMin = cy + (viewport.yMin - cy) * scaleFactor;
  const nextYMax = cy + (viewport.yMax - cy) * scaleFactor;

  const spanX = nextXMax - nextXMin;
  const spanY = nextYMax - nextYMin;
  if (
    !Number.isFinite(spanX) ||
    !Number.isFinite(spanY) ||
    spanX < PLOT_MATH_LIMITS.minViewportSpan ||
    spanY < PLOT_MATH_LIMITS.minViewportSpan ||
    spanX > PLOT_MATH_LIMITS.maxViewportSpan ||
    spanY > PLOT_MATH_LIMITS.maxViewportSpan ||
    Math.abs(nextXMin) > PLOT_MATH_LIMITS.maxCoordinateMagnitude ||
    Math.abs(nextXMax) > PLOT_MATH_LIMITS.maxCoordinateMagnitude ||
    Math.abs(nextYMin) > PLOT_MATH_LIMITS.maxCoordinateMagnitude ||
    Math.abs(nextYMax) > PLOT_MATH_LIMITS.maxCoordinateMagnitude
  ) {
    return viewport;
  }

  return Object.freeze({
    xMin: nextXMin,
    xMax: nextXMax,
    yMin: nextYMin,
    yMax: nextYMax,
  });
}

/**
 * Safely pans a viewport by mathematical delta `(deltaX, deltaY)` without overflowing bounds.
 */
export function panViewport(
  viewport: PlotViewport,
  deltaX: number,
  deltaY: number,
): PlotViewport {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return viewport;
  const nextXMin = viewport.xMin + deltaX;
  const nextXMax = viewport.xMax + deltaX;
  const nextYMin = viewport.yMin + deltaY;
  const nextYMax = viewport.yMax + deltaY;

  if (
    !Number.isFinite(nextXMin) ||
    !Number.isFinite(nextXMax) ||
    !Number.isFinite(nextYMin) ||
    !Number.isFinite(nextYMax) ||
    Math.abs(nextXMin) > PLOT_MATH_LIMITS.maxCoordinateMagnitude ||
    Math.abs(nextXMax) > PLOT_MATH_LIMITS.maxCoordinateMagnitude ||
    Math.abs(nextYMin) > PLOT_MATH_LIMITS.maxCoordinateMagnitude ||
    Math.abs(nextYMax) > PLOT_MATH_LIMITS.maxCoordinateMagnitude
  ) {
    return viewport;
  }

  return Object.freeze({
    xMin: nextXMin,
    xMax: nextXMax,
    yMin: nextYMin,
    yMax: nextYMax,
  });
}

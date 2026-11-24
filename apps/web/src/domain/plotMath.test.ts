import { describe, expect, it } from 'vitest';
import {
  PLOT_MATH_LIMITS,
  computeAutoYBounds,
  computeNiceTicks,
  evaluatePlotAst,
  panViewport,
  parsePlotExpression,
  sampleCartesianPlot,
  zoomViewport,
} from './plotMath';

function evalExpr(source: string, x: number, variable = 'x'): number {
  const parsed = parsePlotExpression(source, variable);
  if (!parsed.ok) {
    throw new Error(`Expected '${source}' to parse, got ${parsed.code}: ${parsed.message}`);
  }
  return evaluatePlotAst(parsed.value.ast, x);
}

describe('PLOT-01 safe mathematical parser & evaluator', () => {
  it('enforces exact mathematical operator precedence, unary minus vs exponent, and right-associative powers', () => {
    // Unary minus binds looser than exponent: -x^2 = -(x^2)
    expect(evalExpr('-x^2', 3)).toBe(-9);
    expect(evalExpr('(-x)^2', 3)).toBe(9);
    // Gaussian bell curve: exp(-x^2) at x=2 is exp(-4), NOT exp(+4)!
    expect(evalExpr('exp(-x^2)', 2)).toBeCloseTo(Math.exp(-4), 12);
    // Right-associative power: 2^3^2 = 2^(3^2) = 512, not (2^3)^2 = 64
    expect(evalExpr('2^3^2', 0)).toBe(512);
    // Negative exponent: 2^-3 = 0.125
    expect(evalExpr('2^-3', 0)).toBeCloseTo(0.125, 12);
    // Standard PEMDAS arithmetic
    expect(evalExpr('1 + 2 * 3 - 4 / 2', 0)).toBe(5);
    expect(evalExpr('(1 + 2) * (3 - 4) / 2', 0)).toBe(-1.5);
    expect(evalExpr('--x', 4)).toBe(4);
    expect(evalExpr('+3.5e-1 * 2', 0)).toBeCloseTo(0.7, 12);
  });

  it('evaluates all supported functions, constants, nested expressions, and custom independent variables accurately', () => {
    expect(evalExpr('sin(x)', Math.PI / 2)).toBeCloseTo(1, 12);
    expect(evalExpr('cos(pi)', 0)).toBeCloseTo(-1, 12);
    expect(evalExpr('tan(pi / 4)', 0)).toBeCloseTo(1, 12);
    expect(evalExpr('log(e^3)', 0)).toBeCloseTo(3, 12);
    expect(evalExpr('sin(x) + 0.5*cos(2*x)', 1.2)).toBeCloseTo(
      Math.sin(1.2) + 0.5 * Math.cos(2.4),
      12,
    );
    expect(evalExpr('sqrt(abs(x))', -9)).toBeCloseTo(3, 12);
    expect(evalExpr('log(exp(abs(t) + 1))', -4, 't')).toBeCloseTo(5, 12);
    expect(evalExpr('sin(theta)^2 + cos(theta)^2', 1.7, 'theta')).toBeCloseTo(1, 12);
  });

  it('rejects unknown identifiers, unknown functions, JS injection attempts, and malformed syntax cleanly', () => {
    const unknownVar = parsePlotExpression('sin(y)', 'x');
    expect(unknownVar.ok).toBe(false);
    if (!unknownVar.ok) expect(unknownVar.code).toBe('UNKNOWN_IDENTIFIER');

    const unknownFn = parsePlotExpression('eval(x)', 'x');
    expect(unknownFn.ok).toBe(false);
    if (!unknownFn.ok) expect(unknownFn.code).toBe('UNKNOWN_FUNCTION');

    const jsAttempts = [
      'window.alert(1)',
      '(() => 1)()',
      'Function("return 1")()',
      'process.exit(1)',
      'x; alert(1)',
      'constructor(x)',
      'sin()',
      'sin(x',
      'sin(x))',
      '1..2 + x',
      '1e + x',
      '2x',
      'sin',
    ];
    for (const bad of jsAttempts) {
      const res = parsePlotExpression(bad, 'x');
      expect(res.ok, `Expected '${bad}' to be rejected`).toBe(false);
    }

    const empty = parsePlotExpression('   ', 'x');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe('EMPTY_EXPRESSION');
  });

  it('enforces expression length, token, AST depth, and AST node resource limits', () => {
    const tooLong = 'x+'.repeat(PLOT_MATH_LIMITS.maxExpressionLength) + '1';
    const longRes = parsePlotExpression(tooLong);
    expect(longRes.ok).toBe(false);
    if (!longRes.ok) expect(longRes.code).toBe('EXPRESSION_TOO_LONG');

    const tooDeep = '('.repeat(40) + 'x' + ')'.repeat(40);
    const deepRes = parsePlotExpression(tooDeep);
    expect(deepRes.ok).toBe(false);
    if (!deepRes.ok) expect(deepRes.code).toBe('AST_DEPTH_EXCEEDED');

    const tooManyTokens = Array.from({ length: 300 }, () => 'x').join('+');
    const tokRes = parsePlotExpression(tooManyTokens);
    expect(tokRes.ok).toBe(false);
    if (!tokRes.ok) {
      expect(['TOO_MANY_TOKENS', 'AST_NODE_LIMIT_EXCEEDED']).toContain(tokRes.code);
    }
  });

  it('handles division by zero, negative sqrt, non-positive log, tan poles, and out-of-domain intervals gracefully', () => {
    expect(Number.isNaN(evalExpr('1/x', 0))).toBe(true);
    expect(Number.isNaN(evalExpr('sqrt(x)', -4))).toBe(true);
    expect(Number.isNaN(evalExpr('log(x)', 0))).toBe(true);
    expect(Number.isNaN(evalExpr('log(x)', -2))).toBe(true);
    expect(Number.isNaN(evalExpr('tan(x)', Math.PI / 2))).toBe(true);
    expect(Number.isNaN(evalExpr('exp(1000)', 0))).toBe(true);

    const outOfDomain = sampleCartesianPlot({
      source: 'sqrt(-1 - x^2)',
      variable: 'x',
      xMin: -5,
      xMax: 5,
      yMin: null,
      yMax: null,
      samples: 128,
    });
    expect(outOfDomain.status).toBe('out_of_domain');
  });

  it('splits discontinuities and vertical asymptotes cleanly without false connecting lines across 1/x and tan(x)', () => {
    // 1/x with even sample count (so x=0 is straddled, not hit directly!) MUST still split into >= 2 segments
    const invX = sampleCartesianPlot({
      source: '1/x',
      variable: 'x',
      xMin: -5,
      xMax: 5,
      yMin: -10,
      yMax: 10,
      samples: 200,
    });
    expect(invX.status).toBe('ready');
    if (invX.status !== 'ready') return;
    expect(invX.segments.length).toBeGreaterThanOrEqual(2);
    // Verify no single segment crosses from x < 0 to x > 0
    for (const seg of invX.segments) {
      const hasNeg = seg.some((p) => p.x < 0);
      const hasPos = seg.some((p) => p.x > 0);
      expect(hasNeg && hasPos).toBe(false);
    }

    // tan(x) over [-4, 4] crosses -pi/2 and +pi/2 -> must split into at least 3 continuous branches
    const tanPlot = sampleCartesianPlot({
      source: 'tan(x)',
      variable: 'x',
      xMin: -4,
      xMax: 4,
      yMin: -6,
      yMax: 6,
      samples: 300,
    });
    expect(tanPlot.status).toBe('ready');
    if (tanPlot.status !== 'ready') return;
    expect(tanPlot.segments.length).toBeGreaterThanOrEqual(3);
    expect(tanPlot.discontinuitySplits).toBeGreaterThanOrEqual(2);

    // Smooth curve sin(x) + 0.5*cos(2*x) MUST remain a single continuous segment
    const smooth = sampleCartesianPlot({
      source: 'sin(x) + 0.5*cos(2*x)',
      variable: 'x',
      xMin: -6.28,
      xMax: 6.28,
      yMin: null,
      yMax: null,
      samples: 256,
    });
    expect(smooth.status).toBe('ready');
    if (smooth.status !== 'ready') return;
    expect(smooth.segments.length).toBe(1);
    expect(smooth.discontinuitySplits).toBe(0);
    // Exact range of sin(x) + 0.5*cos(2*x) = -(sin(x) - 0.5)^2 + 0.75 is [-1.5, 0.75]
    expect(smooth.viewport.yMin).toBeLessThan(-1.5);
    expect(smooth.viewport.yMax).toBeGreaterThan(0.75);
    expect(smooth.viewport.yMax).toBeLessThan(1.1);
  });

  it('auto-scales Y bounds robustly and keeps viewport pan/zoom/ticks finite and bounded', () => {
    const constantBounds = computeAutoYBounds([3, 3, 3, 3], null, null);
    expect(constantBounds.yMin).toBeLessThan(3);
    expect(constantBounds.yMax).toBeGreaterThan(3);

    const vp = { xMin: -10, xMax: 10, yMin: -5, yMax: 5 };
    const zoomedIn = zoomViewport(vp, 0.5, 0, 0);
    expect(zoomedIn.xMin).toBeCloseTo(-5, 10);
    expect(zoomedIn.xMax).toBeCloseTo(5, 10);
    expect(zoomedIn.yMin).toBeCloseTo(-2.5, 10);
    expect(zoomedIn.yMax).toBeCloseTo(2.5, 10);

    const panned = panViewport(vp, 3, -2);
    expect(panned).toEqual({ xMin: -7, xMax: 13, yMin: -7, yMax: 3 });

    // Non-finite pan/zoom inputs are safely ignored without corrupting viewport
    expect(zoomViewport(vp, Number.NaN)).toEqual(vp);
    expect(panViewport(vp, Number.POSITIVE_INFINITY, 0)).toEqual(vp);

    const ticks = computeNiceTicks(-10, 10, 6);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.some((t) => t.value === 0)).toBe(true);
  });
});

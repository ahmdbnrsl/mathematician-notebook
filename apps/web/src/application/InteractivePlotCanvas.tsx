import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type { PlotConfigView } from '../contracts/notebook-view';
import {
  computeNiceTicks,
  evaluatePlotAst,
  formatTickValue,
  panViewport,
  sampleCartesianPlot,
  zoomViewport,
  type PlotPoint,
  type PlotViewport,
} from '../domain/plotMath';
import './interactivePlot.css';

export interface InteractivePlotCanvasProps {
  readonly cellId: string;
  readonly index: number;
  readonly source: string;
  readonly config: PlotConfigView;
  readonly theme: 'light' | 'dark';
}

interface PlotMargins {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

function buildSegmentPath(
  points: readonly PlotPoint[],
  toSvgX: (x: number) => number,
  toSvgY: (y: number) => number,
  minSvgY: number,
  maxSvgY: number,
): string {
  if (points.length === 0) return '';
  const clampY = (py: number) => Math.max(minSvgY, Math.min(maxSvgY, py));
  if (points.length === 1) {
    const x = toSvgX(points[0].x).toFixed(2);
    const y = clampY(toSvgY(points[0].y)).toFixed(2);
    return `M ${x} ${y} L ${(Number(x) + 0.01).toFixed(2)} ${y}`;
  }
  const cmds: string[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const sx = toSvgX(points[i].x);
    const sy = clampY(toSvgY(points[i].y));
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
    cmds.push(`${cmds.length === 0 ? 'M' : 'L'} ${sx.toFixed(2)} ${sy.toFixed(2)}`);
  }
  return cmds.join(' ');
}

function coordinateSystemDisplayName(kind: PlotConfigView['coordinateSystem']): string {
  switch (kind) {
    case 'cartesian_2d':
      return 'Cartesian 2D';
    case 'parametric_2d':
      return 'Parametric 2D';
    case 'polar_2d':
      return 'Polar 2D';
  }
}

export function InteractivePlotCanvas({
  cellId,
  index,
  source,
  config,
  theme,
}: InteractivePlotCanvasProps) {
  const clipId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const [containerWidth, setContainerWidth] = useState(640);
  // Transient pan/zoom override — NEVER mutates persisted PlotCellConfig!
  const [overrideViewport, setOverrideViewport] = useState<PlotViewport | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hoverPoint, setHoverPoint] = useState<PlotPoint | null>(null);

  const dragStateRef = useRef<{
    readonly pointerId: number;
    readonly startClientX: number;
    readonly startClientY: number;
    readonly startViewport: PlotViewport;
  } | null>(null);

  // Reset transient pan/zoom whenever persisted config bounds or coordinate system change.
  useEffect(() => {
    setOverrideViewport(null);
    setHoverPoint(null);
  }, [
    cellId,
    config.coordinateSystem,
    config.xMin,
    config.xMax,
    config.yMin,
    config.yMax,
  ]);

  // Observe available container width for responsive SVG rendering (zero horizontal overflow).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.floor(el.getBoundingClientRect().width);
      if (next > 0) setContainerWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isCartesian = config.coordinateSystem === 'cartesian_2d';

  const sampled = useMemo(() => {
    if (!isCartesian) return null;
    return sampleCartesianPlot({
      source,
      variable: config.variable,
      xMin: overrideViewport ? overrideViewport.xMin : config.xMin,
      xMax: overrideViewport ? overrideViewport.xMax : config.xMax,
      yMin: overrideViewport ? overrideViewport.yMin : config.yMin,
      yMax: overrideViewport ? overrideViewport.yMax : config.yMax,
      samples: config.samples,
    });
  }, [
    isCartesian,
    source,
    config.variable,
    config.xMin,
    config.xMax,
    config.yMin,
    config.yMax,
    config.samples,
    overrideViewport,
  ]);

  const activeViewport: PlotViewport | null =
    sampled && (sampled.status === 'ready' || sampled.status === 'out_of_domain')
      ? sampled.viewport
      : overrideViewport;

  const activeViewportRef = useRef<PlotViewport | null>(activeViewport);
  activeViewportRef.current = activeViewport;

  const svgWidth = Math.max(240, Math.min(containerWidth, 920));
  const isCompact = svgWidth < 440;
  const svgHeight = isCompact ? 248 : 316;

  const hasXLabel = config.xLabel.trim().length > 0;
  const hasYLabel = config.yLabel.trim().length > 0;

  const margins: PlotMargins = useMemo(
    () => ({
      top: 16,
      right: 16,
      bottom: hasXLabel ? 44 : 28,
      left: hasYLabel ? (isCompact ? 62 : 66) : isCompact ? 46 : 50,
    }),
    [hasXLabel, hasYLabel, isCompact],
  );

  const plotW = Math.max(80, svgWidth - margins.left - margins.right);
  const plotH = Math.max(80, svgHeight - margins.top - margins.bottom);

  const toSvgX = useCallback(
    (x: number, vp: PlotViewport) =>
      margins.left + ((x - vp.xMin) / (vp.xMax - vp.xMin)) * plotW,
    [margins.left, plotW],
  );

  const toSvgY = useCallback(
    (y: number, vp: PlotViewport) =>
      margins.top + ((vp.yMax - y) / (vp.yMax - vp.yMin)) * plotH,
    [margins.top, plotH],
  );

  const applyZoom = useCallback(
    (scaleFactor: number, anchorX?: number, anchorY?: number) => {
      const current = activeViewportRef.current;
      if (!current) return;
      const next = zoomViewport(current, scaleFactor, anchorX, anchorY);
      if (next !== current) {
        setOverrideViewport(next);
      }
    },
    [],
  );

  const applyPan = useCallback((deltaX: number, deltaY: number) => {
    const current = activeViewportRef.current;
    if (!current) return;
    const next = panViewport(current, deltaX, deltaY);
    if (next !== current) {
      setOverrideViewport(next);
    }
  }, []);

  const resetViewport = useCallback(() => {
    setOverrideViewport(null);
    setHoverPoint(null);
  }, []);

  // Non-passive wheel listener for smooth zoom-at-cursor without browser passive warnings.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !isCartesian) return;
    const onWheel = (event: WheelEvent) => {
      const vp = activeViewportRef.current;
      if (!vp) return;
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const fracX = Math.max(0, Math.min(1, (px - margins.left) / plotW));
      const fracY = Math.max(0, Math.min(1, (py - margins.top) / plotH));
      const anchorX = vp.xMin + fracX * (vp.xMax - vp.xMin);
      const anchorY = vp.yMax - fracY * (vp.yMax - vp.yMin);
      const scale = event.deltaY < 0 ? 0.85 : 1.18;
      applyZoom(scale, anchorX, anchorY);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [applyZoom, isCartesian, margins.left, margins.top, plotH, plotW]);

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !activeViewport) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startViewport: activeViewport,
    };
    setDragging(true);
    setHoverPoint(null);
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragStateRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      const dxPx = event.clientX - drag.startClientX;
      const dyPx = event.clientY - drag.startClientY;
      const spanX = drag.startViewport.xMax - drag.startViewport.xMin;
      const spanY = drag.startViewport.yMax - drag.startViewport.yMin;
      const deltaX = -(dxPx / plotW) * spanX;
      const deltaY = (dyPx / plotH) * spanY;
      setOverrideViewport(panViewport(drag.startViewport, deltaX, deltaY));
      return;
    }

    if (sampled && sampled.status === 'ready' && activeViewport && svgRef.current) {
      const rect = svgRef.current.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      if (
        px >= margins.left &&
        px <= margins.left + plotW &&
        py >= margins.top &&
        py <= margins.top + plotH
      ) {
        const xVal =
          activeViewport.xMin + ((px - margins.left) / plotW) * (activeViewport.xMax - activeViewport.xMin);
        const yVal = evaluatePlotAst(sampled.parsed.ast, xVal);
        if (Number.isFinite(yVal)) {
          setHoverPoint({ x: xVal, y: yVal });
          return;
        }
      }
      setHoverPoint(null);
    }
  };

  const handlePointerUpOrCancel = (event: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragStateRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragStateRef.current = null;
      setDragging(false);
    }
  };

  const handleCanvasKeyDown = (event: React.KeyboardEvent<SVGSVGElement>) => {
    const vp = activeViewportRef.current;
    if (!vp) return;
    const stepX = (vp.xMax - vp.xMin) * 0.12;
    const stepY = (vp.yMax - vp.yMin) * 0.12;
    switch (event.key) {
      case '+':
      case '=':
        event.preventDefault();
        applyZoom(0.75);
        break;
      case '-':
      case '_':
        event.preventDefault();
        applyZoom(1.3333);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        applyPan(-stepX, 0);
        break;
      case 'ArrowRight':
        event.preventDefault();
        applyPan(stepX, 0);
        break;
      case 'ArrowUp':
        event.preventDefault();
        applyPan(0, stepY);
        break;
      case 'ArrowDown':
        event.preventDefault();
        applyPan(0, -stepY);
        break;
      case '0':
        event.preventDefault();
        resetViewport();
        break;
      default:
        break;
    }
  };

  const n = index + 1;

  // Non-Cartesian coordinate systems remain explicitly gated — never secretly plotted as Cartesian.
  if (!isCartesian) {
    return (
      <div
        ref={containerRef}
        className="sig-plot-stage is-unsupported"
        data-theme={theme}
        data-testid={`plot-stage-${cellId}`}
      >
        <div
          className="sig-plot-state-box is-notice"
          role="status"
          data-testid="plot-coord-unsupported"
        >
          <strong>Renderer for this coordinate system is not yet available</strong>
          <p>
            {coordinateSystemDisplayName(config.coordinateSystem)} expression and settings remain
            safely saved locally without alteration. Cartesian 2D is currently supported for live
            interactive plotting.
          </p>
        </div>
      </div>
    );
  }

  if (!sampled || sampled.status === 'empty') {
    return (
      <div
        ref={containerRef}
        className="sig-plot-stage is-empty"
        data-theme={theme}
        data-testid={`plot-stage-${cellId}`}
      >
        <div className="sig-plot-state-box is-empty" role="status" data-testid="plot-empty-state">
          <strong>Interactive Cartesian 2D Plot</strong>
          <p>
            Enter a declarative mathematical expression above (for example,{' '}
            <code>sin({config.variable}) + 0.5 * cos(2*{config.variable})</code>) to render the
            curve.
          </p>
        </div>
      </div>
    );
  }

  if (sampled.status === 'error') {
    return (
      <div
        ref={containerRef}
        className="sig-plot-stage is-error"
        data-theme={theme}
        data-testid={`plot-stage-${cellId}`}
      >
        <div
          className="sig-plot-state-box is-error"
          role="alert"
          data-testid="plot-expression-error"
        >
          <strong>Expression could not be plotted</strong>
          <p>{sampled.message}</p>
        </div>
      </div>
    );
  }

  const vp = sampled.viewport;
  const xTicks = computeNiceTicks(vp.xMin, vp.xMax, isCompact ? 4 : 7);
  const yTicks = computeNiceTicks(vp.yMin, vp.yMax, isCompact ? 4 : 6);

  const axisXZero = vp.yMin <= 0 && vp.yMax >= 0 ? toSvgY(0, vp) : null;
  const axisYZero = vp.xMin <= 0 && vp.xMax >= 0 ? toSvgX(0, vp) : null;

  const minClipY = margins.top - plotH * 2;
  const maxClipY = margins.top + plotH * 3;

  const segmentPaths =
    sampled.status === 'ready'
      ? sampled.segments
          .map((seg) =>
            buildSegmentPath(
              seg,
              (x) => toSvgX(x, vp),
              (y) => toSvgY(y, vp),
              minClipY,
              maxClipY,
            ),
          )
          .filter((d) => d.length > 0)
      : [];

  const isViewportModified = overrideViewport !== null;
  const hoverSvgX =
    hoverPoint && hoverPoint.x >= vp.xMin && hoverPoint.x <= vp.xMax
      ? toSvgX(hoverPoint.x, vp)
      : null;
  const hoverSvgY =
    hoverPoint && hoverPoint.y >= vp.yMin && hoverPoint.y <= vp.yMax
      ? toSvgY(hoverPoint.y, vp)
      : null;

  return (
    <div
      ref={containerRef}
      className="sig-plot-stage"
      data-theme={theme}
      data-testid={`plot-stage-${cellId}`}
    >
      <div className="sig-plot-toolbar">
        <div className="sig-plot-readout-group">
          <span className="sig-plot-viewport-readout" data-testid="plot-viewport-readout">
            {config.variable}: [{formatTickValue(vp.xMin)}, {formatTickValue(vp.xMax)}] · y: [
            {formatTickValue(vp.yMin)}, {formatTickValue(vp.yMax)}]
          </span>
          {hoverPoint && (
            <span className="sig-plot-cursor-readout" data-testid="plot-cursor-readout">
              ({formatTickValue(hoverPoint.x)}, {formatTickValue(hoverPoint.y)})
            </span>
          )}
        </div>
        <div className="sig-plot-controls" role="group" aria-label={`Plot viewport controls ${n}`}>
          <button
            type="button"
            className="sig-plot-ctrl-btn"
            aria-label={`Zoom in plot ${n}`}
            title="Zoom in (+)"
            onClick={() => applyZoom(0.75)}
          >
            <ZoomIn size={13} aria-hidden="true" />
            <span>Zoom in</span>
          </button>
          <button
            type="button"
            className="sig-plot-ctrl-btn"
            aria-label={`Zoom out plot ${n}`}
            title="Zoom out (-)"
            onClick={() => applyZoom(1.3333)}
          >
            <ZoomOut size={13} aria-hidden="true" />
            <span>Zoom out</span>
          </button>
          <button
            type="button"
            className="sig-plot-ctrl-btn"
            aria-label={`Reset plot viewport ${n}`}
            title="Reset viewport (0)"
            disabled={!isViewportModified}
            onClick={resetViewport}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div className="sig-plot-canvas-wrap">
        <svg
          ref={svgRef}
          className={`sig-plot-svg ${dragging ? 'is-dragging' : ''}`}
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          role="img"
          tabIndex={0}
          aria-label={`Cartesian 2D plot ${n} of ${source.trim()}`}
          data-testid="plot-svg"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          onPointerLeave={() => {
            if (!dragStateRef.current) setHoverPoint(null);
          }}
          onKeyDown={handleCanvasKeyDown}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={margins.left} y={margins.top} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {/* Plot area surface */}
          <rect
            className="sig-plot-bg"
            x={margins.left}
            y={margins.top}
            width={plotW}
            height={plotH}
            rx={3}
          />

          {/* Optional Gridlines */}
          {config.showGrid && (
            <g className="sig-plot-grid" data-testid="plot-grid" aria-hidden="true">
              {xTicks.map((tick) => {
                const x = toSvgX(tick.value, vp);
                return (
                  <line
                    key={`gx-${tick.value}`}
                    x1={x}
                    y1={margins.top}
                    x2={x}
                    y2={margins.top + plotH}
                  />
                );
              })}
              {yTicks.map((tick) => {
                const y = toSvgY(tick.value, vp);
                return (
                  <line
                    key={`gy-${tick.value}`}
                    x1={margins.left}
                    y1={y}
                    x2={margins.left + plotW}
                    y2={y}
                  />
                );
              })}
            </g>
          )}

          {/* Coordinate Axes (x = 0, y = 0) */}
          <g className="sig-plot-axes" aria-hidden="true">
            {axisXZero !== null && (
              <line
                className="sig-plot-axis-zero"
                x1={margins.left}
                y1={axisXZero}
                x2={margins.left + plotW}
                y2={axisXZero}
              />
            )}
            {axisYZero !== null && (
              <line
                className="sig-plot-axis-zero"
                x1={axisYZero}
                y1={margins.top}
                x2={axisYZero}
                y2={margins.top + plotH}
              />
            )}
            <rect
              className="sig-plot-frame"
              x={margins.left}
              y={margins.top}
              width={plotW}
              height={plotH}
              fill="none"
            />
          </g>

          {/* Clipped Mathematical Curve Segments */}
          <g clipPath={`url(#${clipId})`} className="sig-plot-curves" data-testid="plot-curves">
            {segmentPaths.map((d, segIndex) => (
              <path
                key={segIndex}
                d={d}
                className="sig-plot-curve"
                data-testid="plot-curve-segment"
                fill="none"
              />
            ))}

            {hoverSvgX !== null && hoverSvgY !== null && (
              <g className="sig-plot-hover" aria-hidden="true">
                <line
                  className="sig-plot-crosshair"
                  x1={hoverSvgX}
                  y1={margins.top}
                  x2={hoverSvgX}
                  y2={margins.top + plotH}
                />
                <circle className="sig-plot-hover-dot" cx={hoverSvgX} cy={hoverSvgY} r={3.5} />
              </g>
            )}
          </g>

          {/* X Axis Ticks & Labels */}
          <g className="sig-plot-ticks" aria-hidden="true">
            {xTicks.map((tick) => {
              const x = toSvgX(tick.value, vp);
              return (
                <g key={`tx-${tick.value}`} transform={`translate(${x}, ${margins.top + plotH})`}>
                  <line className="sig-plot-tick-mark" x1={0} y1={0} x2={0} y2={4} />
                  <text className="sig-plot-tick-label" x={0} y={16} textAnchor="middle">
                    {tick.label}
                  </text>
                </g>
              );
            })}
            {yTicks.map((tick) => {
              const y = toSvgY(tick.value, vp);
              return (
                <g key={`ty-${tick.value}`} transform={`translate(${margins.left}, ${y})`}>
                  <line className="sig-plot-tick-mark" x1={-4} y1={0} x2={0} y2={0} />
                  <text
                    className="sig-plot-tick-label"
                    x={-8}
                    y={3.5}
                    textAnchor="end"
                  >
                    {tick.label}
                  </text>
                </g>
              );
            })}
          </g>

          {/* Optional Axis Labels */}
          {hasXLabel && (
            <text
              className="sig-plot-axis-label"
              data-testid="plot-x-axis-label"
              x={margins.left + plotW / 2}
              y={svgHeight - 8}
              textAnchor="middle"
            >
              {config.xLabel}
            </text>
          )}
          {hasYLabel && (
            <text
              className="sig-plot-axis-label"
              data-testid="plot-y-axis-label"
              x={14}
              y={margins.top + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 14 ${margins.top + plotH / 2})`}
            >
              {config.yLabel}
            </text>
          )}
        </svg>

        {sampled.status === 'out_of_domain' && (
          <div className="sig-plot-domain-overlay" role="status" data-testid="plot-domain-notice">
            {sampled.message}
          </div>
        )}
      </div>

      <div className="sig-plot-footer" data-testid="plot-meta-footer">
        <span>
          Cartesian 2D · {config.samples} samples
          {sampled.status === 'ready' && sampled.discontinuitySplits > 0
            ? ` · ${sampled.segments.length} continuous segments`
            : ''}
          {sampled.status === 'ready' && sampled.domainErrorCount > 0
            ? ` · ${sampled.domainErrorCount} out-of-domain points skipped`
            : ''}
        </span>
        <span className="sig-plot-interaction-hint">
          Drag to pan · Scroll or buttons to zoom · Viewport changes stay transient
        </span>
      </div>
    </div>
  );
}

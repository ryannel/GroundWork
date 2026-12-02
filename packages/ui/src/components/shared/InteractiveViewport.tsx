import { Expand, HelpCircle, Maximize2, Minimize2, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export interface ContentBounds {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
}

export interface MinimapItem {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color?: string;
  readonly isContainer?: boolean;
}

export interface ViewportFocusTarget {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
  readonly zoom?: number;
  /** When true, pan only if the target box is clipped outside the visible viewport (preserves zoom). */
  readonly onlyIfOffscreen?: boolean;
  readonly seq: number;
}

interface Props {
  /** Logical SVG coordinate bounds of the content, used by auto-fit & Fit button. */
  bounds: ContentBounds;
  /** Changing this key triggers an automatic re-fit (e.g. layout changed or graph changed). */
  fitKey?: string | number;
  /** Minimum zoom scale (default 0.25) */
  minZoom?: number;
  /** Maximum zoom scale (default 2.6) */
  maxZoom?: number;
  /** Cap initial auto-fit zoom so small diagrams stay crisp (default 1.05) */
  maxFitZoom?: number;
  /** Show Full-Screen toggle button (default true) */
  allowFullscreen?: boolean;
  /** Optional header rendered at the top of the viewport when in Full-Screen mode */
  fullscreenHeader?: ReactNode;
  /** Optional right-side drawer (e.g. QuickPeekDrawer) rendered inside Full-Screen mode */
  fullscreenSide?: ReactNode;
  /** Optional breadcrumb / scope bar rendered at top-left above or beside toolbar */
  breadcrumb?: ReactNode;
  /** Extra toolbar pills rendered next to the Zoom/Fit/Full-Screen group */
  toolbarExtra?: ReactNode;
  /** Optional legend rendered at bottom-left */
  legend?: ReactNode;
  /** Optional tooltip hint shown on the toolbar ? button */
  hint?: string;
  /** Optional minimap node rectangles rendered in bottom-right corner when diagram is large */
  minimapItems?: readonly MinimapItem[];
  /** Incrementing seq pans/zooms viewport to center on (x, y) in SVG coordinates */
  focusTarget?: ViewportFocusTarget | null;
  /** Inline style overrides for the non-fullscreen container */
  style?: React.CSSProperties;
  /** Optional className for container */
  className?: string;
  /** Called when the user clicks empty canvas background without dragging */
  onBackgroundClick?: () => void;
  /** Called when the pointer moves across elements inside the canvas container */
  onMouseOver?: React.MouseEventHandler<HTMLDivElement>;
  /** Called when the pointer leaves the canvas container */
  onMouseLeave?: () => void;
  /** Called when the user pans or zooms the viewport */
  onPanOrZoom?: () => void;
  /** Called whenever zoom changes (use a stable callback that only updates state on threshold crossings) */
  onZoomChange?: (zoom: number) => void;
  /** Content rendered inside the transformed `<g>` of the SVG, OR render prop receiving transform */
  children: ReactNode | ((transform: { x: number; y: number; zoom: number }) => ReactNode);
  /** Optional SVG `<defs>` placed in the root SVG */
  svgDefs?: ReactNode;
}

/**
 * Shared Interactive Viewport for System Map, Flow Walkthrough, and Database ER Diagram.
 * Optimized for:
 *  - MacBook Trackpad (2-finger pan, 2-finger pinch-to-zoom anchored at cursor)
 *  - Mouse (drag background to pan, Cmd/Ctrl+scroll zoom-to-cursor, double-click Fit)
 *  - Touch / iPad / Mobile (1-finger drag pan, 2-finger pinch-zoom around midpoint)
 *  - Interactive Minimap & Full-Screen exploration mode (with Esc to exit)
 */
export function InteractiveViewport({
  bounds,
  fitKey,
  minZoom = 0.25,
  maxZoom = 2.6,
  maxFitZoom = 1.05,
  allowFullscreen = true,
  fullscreenHeader,
  fullscreenSide,
  breadcrumb,
  toolbarExtra,
  legend,
  hint,
  minimapItems,
  focusTarget,
  style,
  className = "",
  onBackgroundClick,
  onMouseOver,
  onMouseLeave,
  onPanOrZoom,
  onZoomChange,
  children,
  svgDefs,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ x: 32, y: 32, zoom: 1 });
  const { x: panX, y: panY, zoom } = view;
  const [isPanning, setIsPanning] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Ref updated synchronously on every gesture so rapid 120Hz trackpad/wheel events never read stale state
  const transformRef = useRef({ x: 32, y: 32, zoom: 1 });

  const commitView = useCallback(
    (next: { x: number; y: number; zoom: number }) => {
      const zoomChanged = next.zoom !== transformRef.current.zoom;
      transformRef.current = next;
      setView(next);
      if (zoomChanged) onZoomChange?.(next.zoom);
    },
    [onZoomChange],
  );

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number; midX: number; midY: number; panX: number; panY: number } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const dragMovedRef = useRef(false);
  const wasPinchRef = useRef(false);

  const clampZoom = useCallback((z: number) => Math.max(minZoom, Math.min(maxZoom, z)), [minZoom, maxZoom]);

  const zoomAroundPoint = useCallback(
    (clientX: number, clientY: number, targetZoom: number) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const cur = transformRef.current;
      const nextZoom = clampZoom(targetZoom);
      const ratio = nextZoom / cur.zoom;
      const nextX = px - (px - cur.x) * ratio;
      const nextY = py - (py - cur.y) * ratio;
      commitView({ x: nextX, y: nextY, zoom: nextZoom });
    },
    [clampZoom, commitView],
  );

  const hasLegend = Boolean(legend);

  const fitToView = useCallback(() => {
    const el = containerRef.current;
    if (!el || bounds.width <= 0 || bounds.height <= 0) return;
    const rect = el.getBoundingClientRect();
    const viewW = rect.width || 960;
    const viewH = rect.height || 540;
    const padX = 40;
    const padTop = 64;
    const padBottom = hasLegend ? 56 : 36;
    const availW = Math.max(160, viewW - padX * 2);
    const availH = Math.max(160, viewH - padTop - padBottom);
    const scale = Math.max(minZoom, Math.min(maxFitZoom, Math.min(availW / bounds.width, availH / bounds.height)));
    const nextZoom = +scale.toFixed(3);
    const nextX = Math.round((viewW - bounds.width * nextZoom) / 2 - bounds.minX * nextZoom);
    const nextY = Math.round(padTop + (availH - bounds.height * nextZoom) / 2 - bounds.minY * nextZoom);
    commitView({ x: nextX, y: nextY, zoom: nextZoom });
  }, [bounds.minX, bounds.minY, bounds.width, bounds.height, hasLegend, maxFitZoom, minZoom, commitView]);

  const fitToViewRef = useRef(fitToView);
  fitToViewRef.current = fitToView;

  // Fit only when fitKey or fullscreen mode changes (not on every bounds change),
  // so expanding/collapsing individual nodes preserves the user's pan & zoom.
  useEffect(() => {
    const raf = requestAnimationFrame(() => fitToViewRef.current());
    return () => cancelAnimationFrame(raf);
  }, [fitKey, isFullscreen]);

  // Esc exits fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen]);

  const onPanOrZoomRef = useRef(onPanOrZoom);
  onPanOrZoomRef.current = onPanOrZoom;

  // Native non-passive wheel & Safari gesture listeners for rock-solid MacBook trackpad ergonomics!
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      onPanOrZoomRef.current?.();
      // macOS trackpad pinch sends wheel events with ctrlKey === true!
      // Cmd/Ctrl + mouse wheel also zooms around cursor.
      if (e.ctrlKey || e.metaKey) {
        const cur = transformRef.current;
        const factor = Math.exp(-e.deltaY * 0.0085);
        zoomAroundPoint(e.clientX, e.clientY, cur.zoom * factor);
      } else {
        // Two-finger trackpad scroll pans smoothly in 2D!
        const cur = transformRef.current;
        commitView({
          x: cur.x - e.deltaX,
          y: cur.y - e.deltaY,
          zoom: cur.zoom,
        });
      }
    };

    let gestureBaseZoom = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBaseZoom = transformRef.current.zoom;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof ge.scale === "number" && ge.scale > 0) {
        const rect = el.getBoundingClientRect();
        const cx = typeof ge.clientX === "number" ? ge.clientX : rect.left + rect.width / 2;
        const cy = typeof ge.clientY === "number" ? ge.clientY : rect.top + rect.height / 2;
        zoomAroundPoint(cx, cy, gestureBaseZoom * ge.scale);
      }
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, [zoomAroundPoint, commitView, isFullscreen]);

  // Pointer events: unified Mouse drag + Touch 1-finger pan + Touch 2-finger pinch!
  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-no-pan], .node-card, .canvas-toolbar, .canvas-bottom-left, .canvas-legend, .canvas-minimap, button, a, input, select")) {
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      setIsPanning(true);
      onPanOrZoomRef.current?.();
      dragMovedRef.current = false;
      wasPinchRef.current = false;
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: transformRef.current.x,
        panY: transformRef.current.y,
      };
      pinchStartRef.current = null;
    } else if (pointersRef.current.size === 2) {
      wasPinchRef.current = true;
      const [p1, p2] = [...pointersRef.current.values()];
      if (p1 && p2) {
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
        pinchStartRef.current = {
          dist,
          zoom: transformRef.current.zoom,
          midX: (p1.x + p2.x) / 2,
          midY: (p1.y + p2.y) / 2,
          panX: transformRef.current.x,
          panY: transformRef.current.y,
        };
        dragStartRef.current = null;
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const [p1, p2] = [...pointersRef.current.values()];
      if (!p1 || !p2) return;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const start = pinchStartRef.current;
      const nextZoom = clampZoom(start.zoom * (dist / start.dist));
      const curMidX = (p1.x + p2.x) / 2 - rect.left;
      const curMidY = (p1.y + p2.y) / 2 - rect.top;
      const startMidX = start.midX - rect.left;
      const startMidY = start.midY - rect.top;
      const ratio = nextZoom / start.zoom;
      commitView({
        x: curMidX - (startMidX - start.panX) * ratio,
        y: curMidY - (startMidY - start.panY) * ratio,
        zoom: nextZoom,
      });
    } else if (pointersRef.current.size === 1 && dragStartRef.current) {
      const start = dragStartRef.current;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5) {
        dragMovedRef.current = true;
      }
      commitView({
        x: start.panX + (e.clientX - start.x),
        y: start.panY + (e.clientY - start.y),
        zoom: transformRef.current.zoom,
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const start = dragStartRef.current;
    const isClick =
      e.type === "pointerup" &&
      pointersRef.current.size === 1 &&
      start !== null &&
      !dragMovedRef.current &&
      !wasPinchRef.current &&
      Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 5;

    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchStartRef.current = null;
    if (pointersRef.current.size === 0) {
      setIsPanning(false);
      dragStartRef.current = null;
      if (isClick) {
        onBackgroundClick?.();
      }
    } else if (pointersRef.current.size === 1) {
      const [rem] = [...pointersRef.current.values()];
      if (rem) {
        dragStartRef.current = {
          x: rem.x,
          y: rem.y,
          panX: transformRef.current.x,
          panY: transformRef.current.y,
        };
      }
    }
  };

  const zoomByStep = (delta: number) => {
    const el = containerRef.current;
    if (!el) {
      const cur = transformRef.current;
      commitView({ x: cur.x, y: cur.y, zoom: clampZoom(+(cur.zoom + delta).toFixed(2)) });
      return;
    }
    const rect = el.getBoundingClientRect();
    zoomAroundPoint(rect.left + rect.width / 2, rect.top + rect.height / 2, transformRef.current.zoom + delta);
  };

  // Pan/zoom smoothly to an explicit focusTarget (e.g. Quick Filter jump or keeping selected card visible when Inspector opens)
  useEffect(() => {
    if (!focusTarget) return;
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewW = rect.width || 960;
      const viewH = rect.height || 540;
      const cur = transformRef.current;
      if (focusTarget.onlyIfOffscreen) {
        const w = focusTarget.width ?? 0;
        const h = focusTarget.height ?? 0;
        const left = focusTarget.x * cur.zoom + cur.x;
        const right = (focusTarget.x + w) * cur.zoom + cur.x;
        const top = focusTarget.y * cur.zoom + cur.y;
        const bottom = (focusTarget.y + h) * cur.zoom + cur.y;
        const padX = 28;
        const padTop = 64;
        const padBottom = 48;
        let dx = 0;
        let dy = 0;
        if (right > viewW - padX) dx = viewW - padX - right;
        else if (left < padX) dx = padX - left;
        if (bottom > viewH - padBottom) dy = viewH - padBottom - bottom;
        else if (top < padTop) dy = padTop - top;
        if (dx !== 0 || dy !== 0) {
          commitView({ x: Math.round(cur.x + dx), y: Math.round(cur.y + dy), zoom: cur.zoom });
        }
        return;
      }
      const nextZoom = clampZoom(focusTarget.zoom ?? Math.max(cur.zoom, 0.85));
      const cx = focusTarget.x + (focusTarget.width ?? 0) / 2;
      const cy = focusTarget.y + (focusTarget.height ?? 0) / 2;
      const nextX = Math.round(viewW / 2 - cx * nextZoom);
      const nextY = Math.round(viewH / 2 - cy * nextZoom);
      commitView({ x: nextX, y: nextY, zoom: nextZoom });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusTarget, clampZoom, commitView]);

  // Interactive Minimap (bottom-right) for spatial orientation on large graphs
  const minimapW = 168;
  const minimapH = 104;
  const [viewportWidth, setViewportWidth] = useState(960);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setViewportWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen]);

  const showMinimap = Boolean(
    viewportWidth >= 680 && minimapItems && minimapItems.length >= 6 && bounds.width > 0 && bounds.height > 0,
  );
  const minimapDragRef = useRef(false);

  const panFromMinimapEvent = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const el = containerRef.current;
      if (!el || bounds.width <= 0 || bounds.height <= 0) return;
      const mmRect = e.currentTarget.getBoundingClientRect();
      const pad = 8;
      const scale = Math.min((minimapW - pad * 2) / bounds.width, (minimapH - pad * 2) / bounds.height);
      const offX = (minimapW - bounds.width * scale) / 2 - bounds.minX * scale;
      const offY = (minimapH - bounds.height * scale) / 2 - bounds.minY * scale;
      const worldX = (e.clientX - mmRect.left - offX) / scale;
      const worldY = (e.clientY - mmRect.top - offY) / scale;
      const viewRect = el.getBoundingClientRect();
      const cur = transformRef.current;
      commitView({
        x: Math.round(viewRect.width / 2 - worldX * cur.zoom),
        y: Math.round(viewRect.height / 2 - worldY * cur.zoom),
        zoom: cur.zoom,
      });
    },
    [bounds.minX, bounds.minY, bounds.width, bounds.height, commitView],
  );

  const viewportBody = (
    <div
      ref={containerRef}
      className={`canvas-shell ${isPanning ? "panning" : ""} ${className}`}
      style={{
        touchAction: "none",
        ...(!isFullscreen ? style : { flex: 1, borderRadius: 0, border: "none" }),
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onMouseOver={onMouseOver}
      onMouseLeave={onMouseLeave}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("[data-no-pan], .node-card, .canvas-toolbar, .canvas-legend, .canvas-minimap, button, input, select")) return;
        fitToView();
      }}
    >
      <div className="canvas-toolbar">
        <div className="canvas-toolbar-left">
          {breadcrumb}
        </div>
        <div className="canvas-toolbar-right">
          {toolbarExtra}
        </div>
      </div>

      <div
        className="canvas-stage"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: Math.max(1, Math.ceil(bounds.minX + bounds.width + 200)),
          height: Math.max(1, Math.ceil(bounds.minY + bounds.height + 200)),
          transform: `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`,
          transformOrigin: "0 0",
          willChange: "transform",
        }}
      >
        <svg
          width="100%"
          height="100%"
          style={{ display: "block", overflow: "visible" }}
        >
          {svgDefs}
          <g>
            {typeof children === "function" ? children({ x: panX, y: panY, zoom }) : children}
          </g>
        </svg>
      </div>

      <div className="canvas-bottom-left" data-no-pan>
        <div className="pill-group">
          <button className="icon-btn" onClick={() => zoomByStep(-0.18)} title="Zoom out">
            <Minus size={13} />
          </button>
          <span className="mono" style={{ padding: "0 3px", color: "var(--text-muted)", minWidth: 36, textAlign: "center", fontSize: 11 }}>
            {Math.round(zoom * 100)}%
          </span>
          <button className="icon-btn" onClick={() => zoomByStep(0.18)} title="Zoom in">
            <Plus size={13} />
          </button>
          <button className="icon-btn" onClick={fitToView} title="Fit diagram to screen (or double-click background)">
            <Maximize2 size={12} /> Fit
          </button>
          {allowFullscreen && (
            <button
              className={`icon-btn ${isFullscreen ? "active" : ""}`}
              onClick={() => setIsFullscreen((v) => !v)}
              title={isFullscreen ? "Exit Full Screen (Esc)" : "Explore Full Screen"}
            >
              {isFullscreen ? <Minimize2 size={12} /> : <Expand size={12} />}
            </button>
          )}
          {hint && (
            <span className="icon-btn" style={{ cursor: "help", padding: "4px 5px" }} title={hint}>
              <HelpCircle size={13} />
            </span>
          )}
        </div>
        {legend && <div className="canvas-legend">{legend}</div>}
      </div>

      {showMinimap && (() => {
        const pad = 8;
        const scale = Math.min((minimapW - pad * 2) / bounds.width, (minimapH - pad * 2) / bounds.height);
        const offX = (minimapW - bounds.width * scale) / 2 - bounds.minX * scale;
        const offY = (minimapH - bounds.height * scale) / 2 - bounds.minY * scale;
        const viewW = containerRef.current?.clientWidth || 960;
        const viewH = containerRef.current?.clientHeight || 540;
        const vx = (-panX / zoom) * scale + offX;
        const vy = (-panY / zoom) * scale + offY;
        const vw = (viewW / zoom) * scale;
        const vh = (viewH / zoom) * scale;
        return (
          <div className="canvas-minimap" data-no-pan title="Click or drag to pan viewport">
            <svg
              width={minimapW}
              height={minimapH}
              style={{ display: "block", cursor: "crosshair" }}
              onPointerDown={(e) => {
                e.stopPropagation();
                minimapDragRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                panFromMinimapEvent(e);
              }}
              onPointerMove={(e) => {
                if (!minimapDragRef.current) return;
                e.stopPropagation();
                panFromMinimapEvent(e);
              }}
              onPointerUp={(e) => {
                minimapDragRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              {minimapItems!.map((item) => (
                <rect
                  key={item.id}
                  x={item.x * scale + offX}
                  y={item.y * scale + offY}
                  width={Math.max(2, item.width * scale)}
                  height={Math.max(2, item.height * scale)}
                  rx={item.isContainer ? 3 : 1.5}
                  fill={item.isContainer ? "var(--accent-soft)" : (item.color ?? "var(--text-muted)")}
                  fillOpacity={item.isContainer ? 0.35 : 0.65}
                  stroke={item.isContainer ? "var(--border-strong)" : "none"}
                  strokeWidth={item.isContainer ? 0.75 : 0}
                />
              ))}
              <rect
                x={Math.max(1, Math.min(minimapW - 8, vx))}
                y={Math.max(1, Math.min(minimapH - 8, vy))}
                width={Math.max(10, Math.min(minimapW - 2, vw))}
                height={Math.max(10, Math.min(minimapH - 2, vh))}
                rx={3}
                fill="var(--accent)"
                fillOpacity={0.08}
                stroke="var(--accent)"
                strokeOpacity={0.65}
                strokeWidth={1.25}
              />
            </svg>
          </div>
        );
      })()}
    </div>
  );

  if (isFullscreen) {
    return (
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 90,
          background: "var(--bg)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {fullscreenHeader && (
          <div style={{ flexShrink: 0, background: "var(--surface)", borderBottom: "1px solid var(--border)", padding: "10px 18px" }}>
            {fullscreenHeader}
          </div>
        )}
        <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
          {viewportBody}
          {fullscreenSide}
        </div>
      </div>
    );
  }

  return viewportBody;
}

import { Expand, HelpCircle, Maximize2, Minimize2, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

function formatZoomReadout(zoom: number): string {
  return `${zoom >= 0.01 ? Math.round(zoom * 100) : (zoom * 100).toPrecision(2)}%`;
}

export interface ContentBounds {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
}

export function fitContentToViewport(
  bounds: ContentBounds,
  viewWidth: number,
  viewHeight: number,
  maxFitZoom: number,
  hasLegend: boolean,
): { x: number; y: number; zoom: number } {
  const padTop = 64;
  const availableWidth = Math.max(160, viewWidth - 80);
  const availableHeight = Math.max(160, viewHeight - padTop - (hasLegend ? 56 : 36));
  const zoom = Math.min(maxFitZoom, availableWidth / bounds.width, availableHeight / bounds.height);
  return {
    x: Math.round((viewWidth - bounds.width * zoom) / 2 - bounds.minX * zoom),
    y: Math.round(padTop + (availableHeight - bounds.height * zoom) / 2 - bounds.minY * zoom),
    zoom,
  };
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
  /**
   * Keep a toggled node spatially anchored across a layout change:
   * compensates pan by (oldX - newX, oldY - newY) at the current zoom, then
   * gently nudges pan (and zooms out only if the box exceeds the viewport) so
   * the expanded/collapsed node stays comfortably visible.
   */
  readonly anchor?: {
    readonly oldX: number;
    readonly oldY: number;
    readonly newX: number;
    readonly newY: number;
    readonly ensureVisible?: boolean;
  };
  /** Smoothly animate the viewport transition (default false for instant jump). */
  readonly animate?: boolean;
  /** Optional shared performance.now() start timestamp to stay in lockstep with layout tweens. */
  readonly startedAt?: number;
  /** Animation duration in ms (default 280). */
  readonly durationMs?: number;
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
  /** Optional contextual floating bar rendered at bottom-center */
  bottomCenter?: ReactNode;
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
  /** Optional HTML overlay rendered inside the transformed stage above the SVG (avoids slow SVG foreignObject) */
  htmlOverlay?: ReactNode;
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
  bottomCenter,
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
  htmlOverlay,
  svgDefs,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement | null>(null);
  const minimapViewportRef = useRef<SVGRectElement | null>(null);
  const minimapGeomRef = useRef<{ scale: number; offX: number; offY: number; minimapW: number; minimapH: number } | null>(null);
  const [view, setView] = useState({ x: 32, y: 32, zoom: 1 });
  const isRenderProp = typeof children === "function";
  const [isPanning, setIsPanning] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Ref updated synchronously on every gesture so rapid 120Hz trackpad/wheel events never read stale state
  const transformRef = useRef({ x: 32, y: 32, zoom: 1 });
  const cameraAnimRafRef = useRef<number | null>(null);
  const isInteractingRef = useRef(false);
  const isPointerDraggingRef = useRef(false);
  const wheelIdleTimerRef = useRef<number | null>(null);

  const setInteracting = useCallback((active: boolean) => {
    if (isInteractingRef.current === active) return;
    isInteractingRef.current = active;
    containerRef.current?.classList.toggle("is-interacting", active);
  }, []);

  const markWheelInteraction = useCallback(() => {
    const wasInteracting = isInteractingRef.current;
    setInteracting(true);
    if (!wasInteracting) onPanOrZoomRef.current?.();
    if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current);
    wheelIdleTimerRef.current = window.setTimeout(() => {
      wheelIdleTimerRef.current = null;
      if (!isPointerDraggingRef.current) setInteracting(false);
    }, 120);
  }, [setInteracting]);

  useEffect(() => {
    return () => {
      if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current);
    };
  }, []);

  const applyTransformToDom = useCallback((next: { x: number; y: number; zoom: number }) => {
    const stage = stageRef.current;
    if (stage) {
      stage.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.zoom})`;
    }
    const readout = zoomReadoutRef.current;
    if (readout) {
      readout.textContent = formatZoomReadout(next.zoom);
    }
    const mmRect = minimapViewportRef.current;
    const geom = minimapGeomRef.current;
    const container = containerRef.current;
    if (mmRect && geom && container) {
      const viewW = container.clientWidth || 960;
      const viewH = container.clientHeight || 540;
      const vx = (-next.x / next.zoom) * geom.scale + geom.offX;
      const vy = (-next.y / next.zoom) * geom.scale + geom.offY;
      const vw = (viewW / next.zoom) * geom.scale;
      const vh = (viewH / next.zoom) * geom.scale;
      mmRect.setAttribute("x", String(Math.max(1, Math.min(geom.minimapW - 8, vx))));
      mmRect.setAttribute("y", String(Math.max(1, Math.min(geom.minimapH - 8, vy))));
      mmRect.setAttribute("width", String(Math.max(10, Math.min(geom.minimapW - 2, vw))));
      mmRect.setAttribute("height", String(Math.max(10, Math.min(geom.minimapH - 2, vh))));
    }
  }, []);

  const cancelCameraAnim = useCallback(() => {
    if (cameraAnimRafRef.current !== null) {
      cancelAnimationFrame(cameraAnimRafRef.current);
      cameraAnimRafRef.current = null;
    }
  }, []);

  useEffect(() => cancelCameraAnim, [cancelCameraAnim]);

  const commitView = useCallback(
    (next: { x: number; y: number; zoom: number }) => {
      const zoomChanged = next.zoom !== transformRef.current.zoom;
      transformRef.current = next;
      applyTransformToDom(next);
      if (isRenderProp) setView(next);
      if (zoomChanged) onZoomChange?.(next.zoom);
    },
    [applyTransformToDom, isRenderProp, onZoomChange],
  );

  const animateViewTo = useCallback(
    (
      target: { x: number; y: number; zoom: number },
      options?: { durationMs?: number; startedAt?: number },
    ) => {
      cancelCameraAnim();
      const start = { ...transformRef.current };
      const prefersReduced =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const durationMs = options?.durationMs ?? 280;
      const dist = Math.hypot(target.x - start.x, target.y - start.y);
      const zoomDelta = Math.abs(target.zoom - start.zoom);

      if (prefersReduced || durationMs <= 0 || (dist < 0.75 && zoomDelta < 0.0015)) {
        commitView(target);
        return;
      }

      const startTime = options?.startedAt ?? performance.now();
      const step = (now: number) => {
        const rawT = Math.max(0, Math.min(1, (now - startTime) / durationMs));
        const eased = 1 - Math.pow(1 - rawT, 3); // easeOutCubic
        if (rawT >= 1) {
          cameraAnimRafRef.current = null;
          commitView(target);
          return;
        }
        commitView({
          x: start.x + (target.x - start.x) * eased,
          y: start.y + (target.y - start.y) * eased,
          zoom: start.zoom + (target.zoom - start.zoom) * eased,
        });
        cameraAnimRafRef.current = requestAnimationFrame(step);
      };
      cameraAnimRafRef.current = requestAnimationFrame(step);
    },
    [cancelCameraAnim, commitView],
  );

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number; midX: number; midY: number; panX: number; panY: number } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const dragMovedRef = useRef(false);
  const wasPinchRef = useRef(false);
  const onPanOrZoomRef = useRef(onPanOrZoom);
  onPanOrZoomRef.current = onPanOrZoom;

  const getEffectiveMinZoom = useCallback(() => {
    const el = containerRef.current;
    if (!el || bounds.width <= 0 || bounds.height <= 0) return minZoom;
    const rect = el.getBoundingClientRect();
    const availW = Math.max(160, (rect.width || 960) - 80);
    const availH = Math.max(160, (rect.height || 540) - 120);
    const fitScale = Math.min(availW / bounds.width, availH / bounds.height);
    return Math.min(minZoom, fitScale * 0.65);
  }, [bounds.width, bounds.height, minZoom]);

  const clampZoom = useCallback(
    (z: number) => Math.max(getEffectiveMinZoom(), Math.min(maxZoom, z)),
    [getEffectiveMinZoom, maxZoom],
  );

  const zoomAroundPoint = useCallback(
    (clientX: number, clientY: number, targetZoom: number) => {
      cancelCameraAnim();
      const el = containerRef.current;
      if (!el) return;
      onPanOrZoomRef.current?.();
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
    [cancelCameraAnim, clampZoom, commitView],
  );

  const hasLegend = Boolean(legend);

  const fitToView = useCallback(
    (animate = false) => {
      cancelCameraAnim();
      const el = containerRef.current;
      if (!el || bounds.width <= 0 || bounds.height <= 0) return;
      const rect = el.getBoundingClientRect();
      const viewW = rect.width || 960;
      const viewH = rect.height || 540;
      const next = fitContentToViewport(bounds, viewW, viewH, maxFitZoom, hasLegend);
      if (animate) {
        animateViewTo(next);
      } else {
        commitView(next);
      }
    },
    [bounds, hasLegend, maxFitZoom, cancelCameraAnim, animateViewTo, commitView],
  );

  const fitToViewRef = useRef(fitToView);
  fitToViewRef.current = fitToView;

  // Fit synchronously before paint when fitKey or fullscreen mode changes (not on every bounds change),
  // so expanding/collapsing individual nodes preserves pan & zoom and initial/re-fit has zero 1-frame flash.
  useLayoutEffect(() => {
    fitToViewRef.current();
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

  // Native non-passive wheel & Safari gesture listeners for rock-solid MacBook trackpad ergonomics!
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      const target = e.target as Element | null;
      if (target?.closest(".canvas-control-panel, .gw-popover, .canvas-toolbar, .canvas-bottom-left, .canvas-bottom-center")) {
        return;
      }
      e.preventDefault();
      cancelCameraAnim();
      markWheelInteraction();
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
      cancelCameraAnim();
      markWheelInteraction();
      gestureBaseZoom = transformRef.current.zoom;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      markWheelInteraction();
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
  }, [cancelCameraAnim, zoomAroundPoint, commitView, markWheelInteraction, isFullscreen]);

  // Pointer events: unified Mouse drag + Touch 1-finger pan + Touch 2-finger pinch!
  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-no-pan], .node-card, .canvas-toolbar, .canvas-bottom-left, .canvas-legend, .canvas-minimap, button, a, input, select")) {
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;

    cancelCameraAnim();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      setIsPanning(true);
      isPointerDraggingRef.current = true;
      setInteracting(true);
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
      onPanOrZoomRef.current?.();
      commitView({
        x: curMidX - (startMidX - start.panX) * ratio,
        y: curMidY - (startMidY - start.panY) * ratio,
        zoom: nextZoom,
      });
    } else if (pointersRef.current.size === 1 && dragStartRef.current) {
      const start = dragStartRef.current;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5;
      if (moved && !dragMovedRef.current) {
        dragMovedRef.current = true;
        onPanOrZoomRef.current?.();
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
      isPointerDraggingRef.current = false;
      if (wheelIdleTimerRef.current === null) setInteracting(false);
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
      onPanOrZoomRef.current?.();
      const cur = transformRef.current;
      commitView({ x: cur.x, y: cur.y, zoom: clampZoom(+(cur.zoom + delta).toFixed(2)) });
      return;
    }
    const rect = el.getBoundingClientRect();
    zoomAroundPoint(rect.left + rect.width / 2, rect.top + rect.height / 2, transformRef.current.zoom + delta);
  };

  // Track the last applied focusTarget.seq so dependency changes never re-apply a stale focusTarget and jump the camera
  const lastAppliedFocusSeqRef = useRef<number | null>(null);

  // Pan/zoom smoothly to an explicit focusTarget (e.g. anchored expand/collapse, Quick Filter jump, or keeping selected card visible when Inspector opens)
  useLayoutEffect(() => {
    if (!focusTarget) return;
    if (lastAppliedFocusSeqRef.current === focusTarget.seq) return;
    lastAppliedFocusSeqRef.current = focusTarget.seq;

    const applyFocus = () => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewW = rect.width || 960;
      const viewH = rect.height || 540;
      const cur = transformRef.current;
      const padX = 32;
      const padTop = 64;
      const padBottom = hasLegend ? 56 : 44;

      const applyView = (next: { x: number; y: number; zoom: number }) => {
        if (focusTarget.animate) {
          animateViewTo(next, {
            durationMs: focusTarget.durationMs,
            startedAt: focusTarget.startedAt,
          });
        } else {
          cancelCameraAnim();
          commitView(next);
        }
      };

      if (focusTarget.anchor) {
        const { oldX, oldY, newX, newY, ensureVisible } = focusTarget.anchor;
        const anchoredX = cur.x + (oldX - newX) * cur.zoom;
        const anchoredY = cur.y + (oldY - newY) * cur.zoom;
        let next = { x: anchoredX, y: anchoredY, zoom: cur.zoom };

        if (ensureVisible) {
          const w = focusTarget.width ?? 0;
          const h = focusTarget.height ?? 0;
          const availW = Math.max(160, viewW - padX * 2);
          const availH = Math.max(160, viewH - padTop - padBottom);
          if (w > 0 && h > 0 && (w * cur.zoom > availW || h * cur.zoom > availH)) {
            const fitZoom = clampZoom(Math.min(cur.zoom, availW / w, availH / h));
            next = {
              x: (viewW - w * fitZoom) / 2 - focusTarget.x * fitZoom,
              y: padTop + (availH - h * fitZoom) / 2 - focusTarget.y * fitZoom,
              zoom: fitZoom,
            };
          } else {
            const left = focusTarget.x * cur.zoom + anchoredX;
            const right = (focusTarget.x + w) * cur.zoom + anchoredX;
            const top = focusTarget.y * cur.zoom + anchoredY;
            const bottom = (focusTarget.y + h) * cur.zoom + anchoredY;
            let dx = 0;
            let dy = 0;
            if (right > viewW - padX) dx = viewW - padX - right;
            else if (left < padX) dx = padX - left;
            if (bottom > viewH - padBottom) dy = viewH - padBottom - bottom;
            else if (top < padTop) dy = padTop - top;
            next = { x: anchoredX + dx, y: anchoredY + dy, zoom: cur.zoom };
          }
        }
        applyView(next);
        return;
      }

      if (focusTarget.onlyIfOffscreen) {
        const w = focusTarget.width ?? 0;
        const h = focusTarget.height ?? 0;
        const left = focusTarget.x * cur.zoom + cur.x;
        const right = (focusTarget.x + w) * cur.zoom + cur.x;
        const top = focusTarget.y * cur.zoom + cur.y;
        const bottom = (focusTarget.y + h) * cur.zoom + cur.y;
        let dx = 0;
        let dy = 0;
        if (right > viewW - padX) dx = viewW - padX - right;
        else if (left < padX) dx = padX - left;
        if (bottom > viewH - padBottom) dy = viewH - padBottom - bottom;
        else if (top < padTop) dy = padTop - top;
        if (dx !== 0 || dy !== 0) {
          applyView({ x: Math.round(cur.x + dx), y: Math.round(cur.y + dy), zoom: cur.zoom });
        }
        return;
      }

      const w = focusTarget.width ?? 0;
      const h = focusTarget.height ?? 0;
      const availW = Math.max(160, viewW - padX * 2);
      const availH = Math.max(160, viewH - padTop - padBottom);
      const maxBoxZoom = w > 0 && h > 0 ? Math.min(availW / w, availH / h) : maxZoom;
      const desiredZoom = focusTarget.zoom ?? Math.max(cur.zoom, 0.88);
      const nextZoom = clampZoom(Math.min(desiredZoom, Math.max(minZoom, maxBoxZoom)));
      const cx = focusTarget.x + w / 2;
      const cy = focusTarget.y + h / 2;
      const nextX = Math.round(viewW / 2 - cx * nextZoom);
      const nextY = Math.round(padTop + availH / 2 - cy * nextZoom);
      applyView({ x: nextX, y: nextY, zoom: nextZoom });
    };

    applyFocus();
  }, [focusTarget, hasLegend, clampZoom, animateViewTo, cancelCameraAnim, commitView]);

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

  const minimapGeom = showMinimap
    ? (() => {
        const pad = 8;
        const scale = Math.min((minimapW - pad * 2) / bounds.width, (minimapH - pad * 2) / bounds.height);
        const offX = (minimapW - bounds.width * scale) / 2 - bounds.minX * scale;
        const offY = (minimapH - bounds.height * scale) / 2 - bounds.minY * scale;
        return { scale, offX, offY, minimapW, minimapH };
      })()
    : null;
  minimapGeomRef.current = minimapGeom;

  useLayoutEffect(() => {
    applyTransformToDom(transformRef.current);
  }, [applyTransformToDom, bounds.minX, bounds.minY, bounds.width, bounds.height, showMinimap, viewportWidth, isFullscreen]);

  const handleShellMouseOver = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isInteractingRef.current) return;
      onMouseOver?.(e);
    },
    [onMouseOver],
  );

  const panFromMinimapEvent = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      cancelCameraAnim();
      const el = containerRef.current;
      if (!el || bounds.width <= 0 || bounds.height <= 0) return;
      onPanOrZoomRef.current?.();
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
    [bounds.minX, bounds.minY, bounds.width, bounds.height, cancelCameraAnim, commitView],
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
      onMouseOver={onMouseOver ? handleShellMouseOver : undefined}
      onMouseLeave={onMouseLeave}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("[data-no-pan], .node-card, .canvas-toolbar, .canvas-legend, .canvas-bottom-center, .canvas-minimap, button, input, select")) return;
        fitToView(true);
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
        ref={stageRef}
        className="canvas-stage"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: Math.max(1, Math.ceil(bounds.minX + bounds.width + 200)),
          height: Math.max(1, Math.ceil(bounds.minY + bounds.height + 200)),
          transform: `translate3d(${transformRef.current.x}px, ${transformRef.current.y}px, 0) scale(${transformRef.current.zoom})`,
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
            {typeof children === "function" ? children(view) : children}
          </g>
        </svg>
        {htmlOverlay && (
          <div className="canvas-html-layer">
            {htmlOverlay}
          </div>
        )}
      </div>

      <div className="canvas-bottom-left" data-no-pan>
        <div className="pill-group canvas-dock">
          <button className="icon-btn" onClick={() => zoomByStep(-0.18)} title="Zoom out">
            <Minus size={13} />
          </button>
          <span ref={zoomReadoutRef} className="mono canvas-zoom-readout" title="Current zoom">
            {formatZoomReadout(transformRef.current.zoom)}
          </span>
          <button className="icon-btn" onClick={() => zoomByStep(0.18)} title="Zoom in">
            <Plus size={13} />
          </button>
          <span className="dock-sep" aria-hidden="true" />
          <button className="icon-btn" onClick={() => fitToView(true)} title="Fit diagram to screen (or double-click background)">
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
            <>
              <span className="dock-sep" aria-hidden="true" />
              <span className="icon-btn" style={{ cursor: "help", padding: "4px 5px" }} title={hint}>
                <HelpCircle size={13} />
              </span>
            </>
          )}
        </div>
        {legend && <div className="canvas-legend">{legend}</div>}
      </div>

      {bottomCenter && (
        <div className="canvas-bottom-center" data-no-pan>
          {bottomCenter}
        </div>
      )}

      {showMinimap && minimapGeom && (() => {
        const { scale, offX, offY } = minimapGeom;
        const cur = transformRef.current;
        const viewW = containerRef.current?.clientWidth || 960;
        const viewH = containerRef.current?.clientHeight || 540;
        const vx = (-cur.x / cur.zoom) * scale + offX;
        const vy = (-cur.y / cur.zoom) * scale + offY;
        const vw = (viewW / cur.zoom) * scale;
        const vh = (viewH / cur.zoom) * scale;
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
                ref={minimapViewportRef}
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

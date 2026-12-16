import { Expand, HelpCircle, Maximize2, Minimize2, Minus, Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { computeMapSpotlight, type MapSpotlight } from "../../utils/mapSpotlight";
import {
  hitTestWorldPoint,
  readMapThemeTokens,
  renderMinimap,
  renderSystemMapFrame,
  type MinimapGeometry,
} from "./canvasRenderer";
import type {
  ActionButtonKind,
  CameraFocusTarget,
  CameraState,
  ContentBounds,
  HitTarget,
  MapThemeTokens,
  PositionedEdge,
  PositionedNode,
  PreparedEdge,
} from "./types";

export interface MapViewportCanvasProps {
  readonly nodes: readonly PositionedNode[];
  readonly edges: readonly PreparedEdge[];
  readonly bounds: ContentBounds;
  readonly selectedId: string | null;
  readonly effectiveSelectedId: string | null;
  readonly focusedSystemId: string | null;
  readonly recentToggledId: string | null;
  readonly egoSet: ReadonlySet<string> | null;
  readonly fitKey: string | number;
  readonly focusTarget: CameraFocusTarget | null;
  readonly layoutAnchor?: { readonly id: string; readonly mode: "expand" | "collapse"; readonly seq: number } | null;
  readonly topOverlay?: ReactNode;
  readonly bottomCenter?: ReactNode;
  readonly fullscreenSide?: ReactNode;
  readonly fullscreenHeader?: ReactNode;
  readonly hint?: string;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onDoubleClickNode: (nodeId: string) => void;
  readonly onSelectDockedItem: (itemId: string) => void;
  readonly onDoubleClickDockedItem: (itemId: string) => void;
  readonly onSelectEdge: (edgeSelId: string) => void;
  readonly onDoubleClickEdge: (edge: PositionedEdge) => void;
  readonly onActionButton: (nodeId: string, action: ActionButtonKind) => void;
  readonly onBackgroundClick: () => void;
  readonly onPanOrZoom?: () => void;
}

const MIN_ZOOM = 0.04;
const MAX_ZOOM = 3.0;
const MAX_FIT_ZOOM = 1.04;
const CAMERA_ANIM_MS = 240;
const LAYOUT_MORPH_MS = 220;
const DIM_EASE_MS = 160;
const HOVER_ENTER_MS = 32;
const HOVER_SWITCH_MS = 18;
const HOVER_CLEAR_MS = 85;
const WHEEL_IDLE_MS = 110;
const MINIMAP_SHOW_WIDTH = 640;

interface MutableNodeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  meta: PositionedNode["meta"];
  isContainer?: boolean;
}

interface CameraAnimation {
  readonly start: CameraState;
  readonly target: CameraState;
  readonly startedAt: number;
  readonly durationMs: number;
}

interface LayoutMorphAnimation {
  readonly targets: readonly PositionedNode[];
  readonly prevById: ReadonlyMap<string, PositionedNode>;
  readonly anchorOrigin: { readonly x: number; readonly y: number } | null;
  readonly workingNodes: MutableNodeBox[];
  readonly startedAt: number;
  readonly durationMs: number;
}

const DEFAULT_THEME: MapThemeTokens = readMapThemeTokens(null);

function formatZoomReadout(zoom: number): string {
  return `${zoom >= 0.01 ? Math.round(zoom * 100) : (zoom * 100).toPrecision(2)}%`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function hitTargetsEqual(a: HitTarget | null, b: HitTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case "background":
      return true;
    case "action-btn":
      return b.kind === "action-btn" && a.nodeId === b.nodeId && a.action === b.action;
    case "dock-pill":
      return b.kind === "dock-pill" && a.nodeId === b.nodeId && a.itemId === b.itemId;
    case "container-header":
      return b.kind === "container-header" && a.nodeId === b.nodeId;
    case "node":
      return b.kind === "node" && a.nodeId === b.nodeId;
    case "edge":
      return b.kind === "edge" && a.edgeSelId === b.edgeSelId;
  }
}

function partitionNodes(nodes: readonly PositionedNode[]): {
  containers: PositionedNode[];
  leaves: PositionedNode[];
} {
  const containers: PositionedNode[] = [];
  const leaves: PositionedNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.isContainer) containers.push(n);
    else leaves.push(n);
  }
  return { containers, leaves };
}

export function MapViewportCanvas({
  nodes,
  edges,
  bounds,
  selectedId,
  effectiveSelectedId,
  focusedSystemId,
  recentToggledId,
  egoSet,
  fitKey,
  focusTarget,
  layoutAnchor,
  topOverlay,
  bottomCenter,
  fullscreenSide,
  fullscreenHeader,
  hint,
  onSelectNode,
  onDoubleClickNode,
  onSelectDockedItem,
  onDoubleClickDockedItem,
  onSelectEdge,
  onDoubleClickEdge,
  onActionButton,
  onBackgroundClick,
  onPanOrZoom,
}: MapViewportCanvasProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement | null>(null);

  // Live mutable viewport state (zero React re-renders on pan/zoom/hover/morph)
  const cameraRef = useRef<CameraState>({ x: 32, y: 32, zoom: 1 });
  const sizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 960,
    height: 540,
    dpr: 1,
  });
  const themeRef = useRef<MapThemeTokens>(DEFAULT_THEME);

  const hoverTargetRef = useRef<HitTarget | null>(null);
  const hoverNodeIdRef = useRef<string | null>(null);
  const hoverEdgeIdRef = useRef<string | null>(null);
  const pendingHoverTargetRef = useRef<{ nodeId: string | null; edgeId: string | null } | null>(null);
  const hoverEnterTimerRef = useRef<number | null>(null);
  const hoverClearTimerRef = useRef<number | null>(null);

  const dimLinearRef = useRef<number>(0);
  const dimStrengthRef = useRef<number>(0);
  const lastDimTimeRef = useRef<number>(0);

  const isInteractingRef = useRef(false);
  const isPointerDraggingRef = useRef(false);
  const wheelIdleTimerRef = useRef<number | null>(null);

  const displayNodesRef = useRef<readonly PositionedNode[]>([]);
  const containersRef = useRef<PositionedNode[]>([]);
  const leavesRef = useRef<PositionedNode[]>([]);
  const enteringIdsRef = useRef<ReadonlySet<string>>(new Set());
  const enteringOpacityRef = useRef<number>(1);
  const edgeOpacityRef = useRef<number>(1);

  const cameraAnimRef = useRef<CameraAnimation | null>(null);
  const layoutAnimRef = useRef<LayoutMorphAnimation | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const minimapGeomRef = useRef<MinimapGeometry | null>(null);
  const minimapDragRef = useRef(false);

  // Latest prop & callback refs for imperative RAF / event listeners
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const rawEdgesRef = useRef<readonly PositionedEdge[]>([]);
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const effectiveSelectedIdRef = useRef(effectiveSelectedId);
  effectiveSelectedIdRef.current = effectiveSelectedId;
  const focusedSystemIdRef = useRef(focusedSystemId);
  focusedSystemIdRef.current = focusedSystemId;
  const recentToggledIdRef = useRef(recentToggledId);
  recentToggledIdRef.current = recentToggledId;
  const egoSetRef = useRef(egoSet);
  egoSetRef.current = egoSet;
  const focusTargetRef = useRef(focusTarget);
  focusTargetRef.current = focusTarget;

  const callbacksRef = useRef({
    onSelectNode,
    onDoubleClickNode,
    onSelectDockedItem,
    onDoubleClickDockedItem,
    onSelectEdge,
    onDoubleClickEdge,
    onActionButton,
    onBackgroundClick,
    onPanOrZoom,
  });
  callbacksRef.current = {
    onSelectNode,
    onDoubleClickNode,
    onSelectDockedItem,
    onDoubleClickDockedItem,
    onSelectEdge,
    onDoubleClickEdge,
    onActionButton,
    onBackgroundClick,
    onPanOrZoom,
  };

  const spotlightRef = useRef<MapSpotlight>({
    focusNodeId: null,
    focusEdgeId: null,
    nodeSpotlightSet: null,
  });

  const recomputeSpotlight = useCallback(() => {
    spotlightRef.current = computeMapSpotlight(
      hoverNodeIdRef.current,
      hoverEdgeIdRef.current,
      effectiveSelectedIdRef.current,
      rawEdgesRef.current,
    );
  }, []);

  // Pointer tracking refs
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    midX: number;
    midY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null>(null);
  const dragMovedRef = useRef(false);
  const wasPinchRef = useRef(false);

  const updateZoomReadout = useCallback(() => {
    const readout = zoomReadoutRef.current;
    if (readout) {
      readout.textContent = formatZoomReadout(cameraRef.current.zoom);
    }
  }, []);

  const syncMinimapBackingSize = useCallback(() => {
    const mmCanvas = minimapCanvasRef.current;
    if (!mmCanvas) return null;
    const dpr = sizeRef.current.dpr;
    const w = mmCanvas.clientWidth || 166;
    const h = mmCanvas.clientHeight || 102;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (mmCanvas.width !== targetW || mmCanvas.height !== targetH) {
      mmCanvas.width = targetW;
      mmCanvas.height = targetH;
    }
    return { mmCanvas, w, h, dpr };
  }, []);

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { width, height, dpr } = sizeRef.current;
    if (width <= 0 || height <= 0) return;

    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    renderSystemMapFrame(ctx, width, height, dpr, {
      camera: cameraRef.current,
      theme: themeRef.current,
      containers: containersRef.current,
      leaves: leavesRef.current,
      edges: edgesRef.current,
      selectedId: selectedIdRef.current,
      effectiveSelectedId: effectiveSelectedIdRef.current,
      focusedSystemId: focusedSystemIdRef.current,
      recentToggledId: recentToggledIdRef.current,
      hoveredTarget: hoverTargetRef.current,
      hoveredNodeId: hoverNodeIdRef.current,
      hoveredEdgeId: hoverEdgeIdRef.current,
      spotlightNodeSet: spotlightRef.current.nodeSpotlightSet,
      spotlightEdgeId: spotlightRef.current.focusEdgeId,
      egoSet: egoSetRef.current,
      dimStrength: dimStrengthRef.current,
      edgeOpacity: edgeOpacityRef.current,
      labelsReady: layoutAnimRef.current === null,
      isInteracting: isInteractingRef.current,
      enteringNodeIds: enteringIdsRef.current,
      enteringOpacity: enteringOpacityRef.current,
    });

    updateZoomReadout();

    const mmInfo = syncMinimapBackingSize();
    if (mmInfo && nodesRef.current.length > 0 && boundsRef.current.width > 0 && boundsRef.current.height > 0) {
      const mmCtx = mmInfo.mmCanvas.getContext("2d");
      if (mmCtx) {
        minimapGeomRef.current = renderMinimap(mmCtx, mmInfo.w, mmInfo.h, mmInfo.dpr, {
          bounds: boundsRef.current,
          camera: cameraRef.current,
          viewportWidth: width,
          viewportHeight: height,
          theme: themeRef.current,
          containers: containersRef.current,
          leaves: leavesRef.current,
          selectedId: selectedIdRef.current,
        });
      }
    }
  }, [syncMinimapBackingSize, updateZoomReadout]);

  const scheduleDraw = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame((now) => {
      rafIdRef.current = null;
      let needsMore = false;

      // 1. Camera ease animation
      const camAnim = cameraAnimRef.current;
      if (camAnim) {
        const rawT = Math.max(0, Math.min(1, (now - camAnim.startedAt) / camAnim.durationMs));
        const e = 1 - Math.pow(1 - rawT, 3);
        if (rawT >= 1) {
          cameraRef.current = camAnim.target;
          cameraAnimRef.current = null;
        } else {
          cameraRef.current = {
            x: camAnim.start.x + (camAnim.target.x - camAnim.start.x) * e,
            y: camAnim.start.y + (camAnim.target.y - camAnim.start.y) * e,
            zoom: camAnim.start.zoom + (camAnim.target.zoom - camAnim.start.zoom) * e,
          };
          needsMore = true;
        }
      }

      // 2. Canvas-side layout morph animation
      const morph = layoutAnimRef.current;
      if (morph) {
        const rawT = Math.max(0, Math.min(1, (now - morph.startedAt) / morph.durationMs));
        if (rawT >= 1) {
          displayNodesRef.current = morph.targets;
          const parts = partitionNodes(morph.targets);
          containersRef.current = parts.containers;
          leavesRef.current = parts.leaves;
          enteringIdsRef.current = new Set();
          enteringOpacityRef.current = 1;
          edgeOpacityRef.current = 1;
          layoutAnimRef.current = null;
        } else {
          const e = 1 - Math.pow(1 - rawT, 3);
          const { targets, prevById, anchorOrigin, workingNodes } = morph;
          for (let i = 0; i < targets.length; i++) {
            const target = targets[i]!;
            const box = workingNodes[i]!;
            const prev = prevById.get(target.id);
            if (prev) {
              box.x = prev.x + (target.x - prev.x) * e;
              box.y = prev.y + (target.y - prev.y) * e;
              box.width = prev.width + (target.width - prev.width) * e;
              box.height = prev.height + (target.height - prev.height) * e;
            } else if (anchorOrigin) {
              const startX = target.x + (anchorOrigin.x - (target.x + target.width / 2)) * 0.22;
              const startY = target.y + (anchorOrigin.y - (target.y + target.height / 2)) * 0.22;
              box.x = startX + (target.x - startX) * e;
              box.y = startY + (target.y - startY) * e;
            }
          }
          enteringOpacityRef.current =
            enteringIdsRef.current.size > 0 ? Math.max(0, Math.min(1, (rawT - 0.15) / 0.85)) : 1;
          edgeOpacityRef.current =
            rawT < 0.45 ? 0.55 : 0.55 + 0.45 * ((rawT - 0.45) / 0.55);
          needsMore = true;
        }
      }

      // 3. Smooth hover/selection spotlight dimStrength ease (~160ms)
      const hasSpotlight =
        spotlightRef.current.nodeSpotlightSet !== null ||
        spotlightRef.current.focusEdgeId !== null ||
        egoSetRef.current !== null;
      const targetDim = hasSpotlight ? 1 : 0;

      if (prefersReducedMotion()) {
        dimLinearRef.current = targetDim;
        dimStrengthRef.current = targetDim;
        lastDimTimeRef.current = 0;
      } else if (dimLinearRef.current !== targetDim) {
        const dt = lastDimTimeRef.current > 0 ? Math.min(64, Math.max(1, now - lastDimTimeRef.current)) : 16.67;
        lastDimTimeRef.current = now;
        const step = dt / DIM_EASE_MS;
        const diff = targetDim - dimLinearRef.current;
        if (Math.abs(diff) <= step) {
          dimLinearRef.current = targetDim;
          lastDimTimeRef.current = 0;
        } else {
          dimLinearRef.current += Math.sign(diff) * step;
          needsMore = true;
        }
        const s = dimLinearRef.current;
        dimStrengthRef.current = s * s * (3 - 2 * s);
      } else {
        lastDimTimeRef.current = 0;
      }

      drawNow();
      if (needsMore) {
        scheduleDraw();
      }
    });
  }, [drawNow]);

  const cancelCameraAnim = useCallback(() => {
    cameraAnimRef.current = null;
  }, []);

  const getEffectiveMinZoom = useCallback(() => {
    const b = boundsRef.current;
    const { width, height } = sizeRef.current;
    if (b.width <= 0 || b.height <= 0) return MIN_ZOOM;
    const availW = Math.max(160, (width || 960) - 80);
    const availH = Math.max(160, (height || 540) - 132);
    const fitScale = Math.min(availW / b.width, availH / b.height);
    return Math.min(MIN_ZOOM, fitScale * 0.65);
  }, []);

  const clampZoom = useCallback(
    (z: number) => Math.max(getEffectiveMinZoom(), Math.min(MAX_ZOOM, z)),
    [getEffectiveMinZoom],
  );

  const animateCameraTo = useCallback(
    (
      target: CameraState,
      options?: { durationMs?: number; startedAt?: number },
    ) => {
      const start = { ...cameraRef.current };
      const durationMs = options?.durationMs ?? CAMERA_ANIM_MS;
      const dist = Math.hypot(target.x - start.x, target.y - start.y);
      const zoomDelta = Math.abs(target.zoom - start.zoom);

      if (prefersReducedMotion() || durationMs <= 0 || (dist < 0.75 && zoomDelta < 0.0015)) {
        cameraAnimRef.current = null;
        cameraRef.current = target;
        scheduleDraw();
        return;
      }

      cameraAnimRef.current = {
        start,
        target,
        startedAt: options?.startedAt ?? performance.now(),
        durationMs,
      };
      scheduleDraw();
    },
    [scheduleDraw],
  );

  const clearHoverTimers = useCallback(() => {
    if (hoverEnterTimerRef.current !== null) {
      window.clearTimeout(hoverEnterTimerRef.current);
      hoverEnterTimerRef.current = null;
    }
    if (hoverClearTimerRef.current !== null) {
      window.clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
    pendingHoverTargetRef.current = null;
  }, []);

  const clearHoverForInteraction = useCallback(() => {
    clearHoverTimers();
    let changed = false;
    if (hoverTargetRef.current !== null) {
      hoverTargetRef.current = null;
      changed = true;
    }
    if (hoverNodeIdRef.current !== null || hoverEdgeIdRef.current !== null) {
      hoverNodeIdRef.current = null;
      hoverEdgeIdRef.current = null;
      recomputeSpotlight();
      changed = true;
    }
    const canvas = canvasRef.current;
    if (canvas && canvas.title !== "") {
      canvas.title = "";
    }
    if (changed) scheduleDraw();
  }, [clearHoverTimers, recomputeSpotlight, scheduleDraw]);

  const markWheelInteraction = useCallback(() => {
    const wasInteracting = isInteractingRef.current;
    isInteractingRef.current = true;
    if (!wasInteracting) {
      clearHoverForInteraction();
      callbacksRef.current.onPanOrZoom?.();
    }
    if (wheelIdleTimerRef.current !== null) {
      window.clearTimeout(wheelIdleTimerRef.current);
    }
    wheelIdleTimerRef.current = window.setTimeout(() => {
      wheelIdleTimerRef.current = null;
      if (!isPointerDraggingRef.current) {
        isInteractingRef.current = false;
        scheduleDraw();
      }
    }, WHEEL_IDLE_MS);
  }, [clearHoverForInteraction, scheduleDraw]);

  const zoomAroundPoint = useCallback(
    (clientX: number, clientY: number, targetZoom: number) => {
      cancelCameraAnim();
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const cur = cameraRef.current;
      const nextZoom = clampZoom(targetZoom);
      const ratio = nextZoom / cur.zoom;
      cameraRef.current = {
        x: px - (px - cur.x) * ratio,
        y: py - (py - cur.y) * ratio,
        zoom: nextZoom,
      };
      scheduleDraw();
    },
    [cancelCameraAnim, clampZoom, scheduleDraw],
  );

  const zoomByStep = useCallback(
    (direction: number) => {
      cancelCameraAnim();
      callbacksRef.current.onPanOrZoom?.();
      const cur = cameraRef.current;
      const factor = direction >= 0 ? 1.28 : 1 / 1.28;
      const targetZoom = clampZoom(+(cur.zoom * factor).toFixed(4));
      const el = containerRef.current;
      if (!el) {
        cameraRef.current = { x: cur.x, y: cur.y, zoom: targetZoom };
        scheduleDraw();
        return;
      }
      const rect = el.getBoundingClientRect();
      zoomAroundPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        targetZoom,
      );
    },
    [cancelCameraAnim, clampZoom, scheduleDraw, zoomAroundPoint],
  );

  const fitToView = useCallback(
    (animate = false) => {
      cancelCameraAnim();
      const b = boundsRef.current;
      if (b.width <= 0 || b.height <= 0) return;
      const el = containerRef.current;
      const viewW = sizeRef.current.width || el?.clientWidth || 960;
      const viewH = sizeRef.current.height || el?.clientHeight || 540;
      const padTop = 68;
      const padBottom = 64;
      const padSide = 40;
      const availW = Math.max(160, viewW - padSide * 2);
      const availH = Math.max(160, viewH - padTop - padBottom);
      const zoom = clampZoom(Math.min(MAX_FIT_ZOOM, availW / b.width, availH / b.height));
      const next: CameraState = {
        x: Math.round((viewW - b.width * zoom) / 2 - b.minX * zoom),
        y: Math.round(padTop + (availH - b.height * zoom) / 2 - b.minY * zoom),
        zoom,
      };
      if (animate) {
        animateCameraTo(next);
      } else {
        cameraRef.current = next;
        drawNow();
      }
    },
    [animateCameraTo, cancelCameraAnim, clampZoom, drawNow],
  );

  const computeAnchoredCamera = useCallback(
    (
      oldNode: PositionedNode,
      newNode: PositionedNode,
      mode: "expand" | "collapse",
    ): CameraState => {
      const cur = cameraRef.current;
      const el = containerRef.current;
      const viewW = sizeRef.current.width || el?.clientWidth || 960;
      const viewH = sizeRef.current.height || el?.clientHeight || 540;
      const padX = 40;
      const padTop = 68;
      const padBottom = 64;

      const oldAnchorX = mode === "expand" ? oldNode.x + oldNode.width / 2 : oldNode.x;
      const oldAnchorY = mode === "expand" ? oldNode.y + oldNode.height / 2 : oldNode.y;
      const newAnchorX = mode === "expand" ? newNode.x + newNode.width / 2 : newNode.x;
      const newAnchorY = mode === "expand" ? newNode.y + newNode.height / 2 : newNode.y;

      const anchoredX = cur.x + (oldAnchorX - newAnchorX) * cur.zoom;
      const anchoredY = cur.y + (oldAnchorY - newAnchorY) * cur.zoom;
      const availW = Math.max(160, viewW - padX * 2);
      const availH = Math.max(160, viewH - padTop - padBottom);

      if (newNode.width > 0 && newNode.height > 0 && (newNode.width * cur.zoom > availW || newNode.height * cur.zoom > availH)) {
        const fitZoom = clampZoom(Math.min(cur.zoom, availW / newNode.width, availH / newNode.height));
        return {
          x: (viewW - newNode.width * fitZoom) / 2 - newNode.x * fitZoom,
          y: padTop + (availH - newNode.height * fitZoom) / 2 - newNode.y * fitZoom,
          zoom: fitZoom,
        };
      }

      const left = newNode.x * cur.zoom + anchoredX;
      const right = (newNode.x + newNode.width) * cur.zoom + anchoredX;
      const top = newNode.y * cur.zoom + anchoredY;
      const bottom = (newNode.y + newNode.height) * cur.zoom + anchoredY;
      let dx = 0;
      let dy = 0;
      if (right > viewW - padX) dx = viewW - padX - right;
      else if (left < padX) dx = padX - left;
      if (bottom > viewH - padBottom) dy = viewH - padBottom - bottom;
      else if (top < padTop) dy = padTop - top;
      return { x: anchoredX + dx, y: anchoredY + dy, zoom: cur.zoom };
    },
    [clampZoom],
  );

  // Clean up timers & RAF on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (wheelIdleTimerRef.current !== null) {
        window.clearTimeout(wheelIdleTimerRef.current);
        wheelIdleTimerRef.current = null;
      }
      clearHoverTimers();
    };
  }, [clearHoverTimers]);

  // Esc exits fullscreen when no selection
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const tag = document.activeElement?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (!selectedIdRef.current) {
        e.preventDefault();
        setIsFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen]);

  // ResizeObserver + synchronous resize redraw + theme observer
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measureAndSync = (redraw: boolean) => {
      const rect = el.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width) || el.clientWidth || 960);
      const height = Math.max(1, Math.round(rect.height) || el.clientHeight || 540);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      sizeRef.current = { width, height, dpr };
      themeRef.current = readMapThemeTokens(el);

      const shouldShowMinimap = width >= MINIMAP_SHOW_WIDTH;
      setShowMinimap((prev) => (prev === shouldShowMinimap ? prev : shouldShowMinimap));

      const canvas = canvasRef.current;
      if (canvas) {
        const targetW = Math.round(width * dpr);
        const targetH = Math.round(height * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
      }
      syncMinimapBackingSize();
      if (redraw) drawNow();
    };

    measureAndSync(false);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        measureAndSync(true);
      });
      ro.observe(el);
    }

    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            if (!containerRef.current) return;
            themeRef.current = readMapThemeTokens(containerRef.current);
            scheduleDraw();
          })
        : null;
    mo?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });

    return () => {
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [drawNow, isFullscreen, scheduleDraw, syncMinimapBackingSize]);

  // Redraw immediately when minimap canvas mounts
  useLayoutEffect(() => {
    if (showMinimap && nodes.length > 0 && bounds.width > 0 && bounds.height > 0) {
      syncMinimapBackingSize();
      drawNow();
    }
  }, [showMinimap, nodes.length, bounds.width, bounds.height, drawNow, syncMinimapBackingSize]);

  // Native non-passive wheel & Safari gesture listeners for 120Hz trackpad pan + pinch
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      const target = e.target as Element | null;
      if (
        target?.closest(
          ".canvas-control-panel, .gw-popover, .canvas-toolbar, .canvas-bottom-left, .canvas-bottom-center, .canvas-minimap",
        )
      ) {
        return;
      }
      e.preventDefault();
      cancelCameraAnim();
      markWheelInteraction();

      const viewH = sizeRef.current.height || el.clientHeight || 540;
      const modeScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewH : 1;

      if (e.ctrlKey || e.metaKey) {
        const normDeltaY = e.deltaY * modeScale;
        const factor = Math.exp(-normDeltaY * 0.0085);
        zoomAroundPoint(e.clientX, e.clientY, cameraRef.current.zoom * factor);
      } else {
        const cur = cameraRef.current;
        cameraRef.current = {
          x: cur.x - e.deltaX * modeScale,
          y: cur.y - e.deltaY * modeScale,
          zoom: cur.zoom,
        };
        scheduleDraw();
      }
    };

    let gestureBaseZoom = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      cancelCameraAnim();
      markWheelInteraction();
      gestureBaseZoom = cameraRef.current.zoom;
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
  }, [cancelCameraAnim, isFullscreen, markWheelInteraction, scheduleDraw, zoomAroundPoint]);

  // Track fitKey, focusTarget, and layoutAnchor synchronization
  const prevFitKeyRef = useRef<string | number | null>(null);
  const prevFullscreenRef = useRef<boolean>(isFullscreen);
  const lastAppliedFocusSeqRef = useRef<number | null>(null);
  const lastHandledAnchorSeqRef = useRef<number | null>(null);

  // Sync raw edges & spotlight whenever edges or effectiveSelectedId change
  useLayoutEffect(() => {
    rawEdgesRef.current = edges.map((pe) => pe.edge);
    recomputeSpotlight();
  }, [edges, effectiveSelectedId, recomputeSpotlight]);

  // Layout morph & fitKey auto-fit in useLayoutEffect (zero React state updates!)
  useLayoutEffect(() => {
    const isFitKeyChange = prevFitKeyRef.current !== fitKey;
    const isFullscreenChange = prevFullscreenRef.current !== isFullscreen;
    prevFitKeyRef.current = fitKey;
    prevFullscreenRef.current = isFullscreen;

    const prevNodes = displayNodesRef.current;
    const prevById = new Map<string, PositionedNode>();
    for (let i = 0; i < prevNodes.length; i++) {
      const n = prevNodes[i]!;
      prevById.set(n.id, n);
    }

    const anchorReq =
      layoutAnchor && layoutAnchor.seq !== lastHandledAnchorSeqRef.current
        ? layoutAnchor
        : null;
    if (anchorReq) {
      lastHandledAnchorSeqRef.current = anchorReq.seq;
    }

    const curFocusTarget = focusTargetRef.current;
    const hasIncomingFocusAnchor = Boolean(
      curFocusTarget &&
        curFocusTarget.seq !== lastAppliedFocusSeqRef.current &&
        curFocusTarget.anchor,
    );

    const anyGeometryChanged =
      nodes.length !== prevNodes.length ||
      nodes.some((n) => {
        const p = prevById.get(n.id);
        return !p || p.x !== n.x || p.y !== n.y || p.width !== n.width || p.height !== n.height;
      });

    const shouldMorph =
      !isFitKeyChange &&
      !isFullscreenChange &&
      nodes.length > 0 &&
      prevNodes.length > 0 &&
      anyGeometryChanged &&
      !prefersReducedMotion();

    if (!shouldMorph) {
      layoutAnimRef.current = null;
      displayNodesRef.current = nodes;
      const parts = partitionNodes(nodes);
      containersRef.current = parts.containers;
      leavesRef.current = parts.leaves;
      enteringIdsRef.current = new Set();
      enteringOpacityRef.current = 1;
      edgeOpacityRef.current = 1;

      if (isFitKeyChange || isFullscreenChange) {
        fitToView(false);
      } else {
        if (anchorReq && !hasIncomingFocusAnchor) {
          const oldNode = prevById.get(anchorReq.id);
          const newNode = nodes.find((n) => n.id === anchorReq.id);
          if (oldNode && newNode) {
            cameraRef.current = computeAnchoredCamera(oldNode, newNode, anchorReq.mode);
          }
        }
        drawNow();
      }
      return;
    }

    // Start smooth 220ms canvas-side layout morph
    const startedAt = performance.now();
    const newIds = new Set<string>();
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (!prevById.has(n.id)) newIds.add(n.id);
    }

    const anchorOldNode = anchorReq ? prevById.get(anchorReq.id) : undefined;
    const anchorOrigin = anchorOldNode
      ? { x: anchorOldNode.x + anchorOldNode.width / 2, y: anchorOldNode.y + anchorOldNode.height / 2 }
      : null;

    if (anchorReq && !hasIncomingFocusAnchor && anchorOldNode) {
      const newNode = nodes.find((n) => n.id === anchorReq.id);
      if (newNode) {
        const nextCam = computeAnchoredCamera(anchorOldNode, newNode, anchorReq.mode);
        animateCameraTo(nextCam, { startedAt, durationMs: LAYOUT_MORPH_MS });
      }
    }

    const workingNodes: MutableNodeBox[] = new Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      const target = nodes[i]!;
      const prev = prevById.get(target.id);
      if (prev) {
        workingNodes[i] = {
          id: target.id,
          x: prev.x,
          y: prev.y,
          width: prev.width,
          height: prev.height,
          meta: target.meta,
          isContainer: target.isContainer,
        };
      } else if (anchorOrigin) {
        workingNodes[i] = {
          id: target.id,
          x: target.x + (anchorOrigin.x - (target.x + target.width / 2)) * 0.22,
          y: target.y + (anchorOrigin.y - (target.y + target.height / 2)) * 0.22,
          width: target.width,
          height: target.height,
          meta: target.meta,
          isContainer: target.isContainer,
        };
      } else {
        workingNodes[i] = {
          id: target.id,
          x: target.x,
          y: target.y,
          width: target.width,
          height: target.height,
          meta: target.meta,
          isContainer: target.isContainer,
        };
      }
    }

    layoutAnimRef.current = {
      targets: nodes,
      prevById,
      anchorOrigin,
      workingNodes,
      startedAt,
      durationMs: LAYOUT_MORPH_MS,
    };

    displayNodesRef.current = workingNodes;
    const parts = partitionNodes(workingNodes);
    containersRef.current = parts.containers;
    leavesRef.current = parts.leaves;
    enteringIdsRef.current = newIds;
    enteringOpacityRef.current = newIds.size > 0 ? 0 : 1;
    edgeOpacityRef.current = 0.55;

    drawNow();
    scheduleDraw();
  }, [
    nodes,
    bounds,
    fitKey,
    isFullscreen,
    layoutAnchor,
    fitToView,
    computeAnchoredCamera,
    animateCameraTo,
    drawNow,
    scheduleDraw,
  ]);

  // Apply explicit focusTarget (anchor, onlyIfOffscreen, or box center)
  useLayoutEffect(() => {
    if (!focusTarget) return;
    if (lastAppliedFocusSeqRef.current === focusTarget.seq) return;
    lastAppliedFocusSeqRef.current = focusTarget.seq;

    const el = containerRef.current;
    const viewW = sizeRef.current.width || el?.clientWidth || 960;
    const viewH = sizeRef.current.height || el?.clientHeight || 540;
    const cur = cameraRef.current;
    const padX = 40;
    const padTop = 68;
    const padBottom = 64;

    const applyView = (next: CameraState) => {
      if (focusTarget.animate) {
        animateCameraTo(next, {
          durationMs: focusTarget.durationMs ?? CAMERA_ANIM_MS,
          startedAt: focusTarget.startedAt,
        });
      } else {
        cancelCameraAnim();
        cameraRef.current = next;
        drawNow();
      }
    };

    if (focusTarget.anchor) {
      const { oldX, oldY, newX, newY, ensureVisible } = focusTarget.anchor;
      const anchoredX = cur.x + (oldX - newX) * cur.zoom;
      const anchoredY = cur.y + (oldY - newY) * cur.zoom;
      let next: CameraState = { x: anchoredX, y: anchoredY, zoom: cur.zoom };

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
    const maxBoxZoom = w > 0 && h > 0 ? Math.min(availW / w, availH / h) : MAX_ZOOM;
    const desiredZoom = Math.max(cur.zoom, 0.88);
    const nextZoom = clampZoom(Math.min(desiredZoom, Math.max(MIN_ZOOM, maxBoxZoom)));
    const cx = focusTarget.x + w / 2;
    const cy = focusTarget.y + h / 2;
    const nextX = Math.round(viewW / 2 - cx * nextZoom);
    const nextY = Math.round(padTop + availH / 2 - cy * nextZoom);
    applyView({ x: nextX, y: nextY, zoom: nextZoom });
  }, [focusTarget, animateCameraTo, cancelCameraAnim, clampZoom, drawNow]);

  // Redraw when visual-only props change (selection, focus, toggle pulse, egoSet, edges)
  useLayoutEffect(() => {
    scheduleDraw();
  }, [
    edges,
    selectedId,
    effectiveSelectedId,
    focusedSystemId,
    recentToggledId,
    egoSet,
    scheduleDraw,
  ]);

  // Hit-test helper using current canvas & camera
  const hitTestClientPoint = useCallback((clientX: number, clientY: number): HitTarget => {
    const canvas = canvasRef.current;
    if (!canvas) return { kind: "background" };
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    const worldX = (clientX - rect.left - cam.x) / cam.zoom;
    const worldY = (clientY - rect.top - cam.y) / cam.zoom;
    return hitTestWorldPoint(worldX, worldY, {
      camera: cam,
      containers: containersRef.current,
      leaves: leavesRef.current,
      edges: edgesRef.current,
      focusedSystemId: focusedSystemIdRef.current,
      hoveredEdgeId: hoverEdgeIdRef.current,
      spotlightEdgeId: spotlightRef.current.focusEdgeId,
      selectedId: selectedIdRef.current,
      labelsReady: layoutAnimRef.current === null,
      viewportWidth: rect.width,
      viewportHeight: rect.height,
    });
  }, []);

  const updateHoverFromClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const hit = hitTestClientPoint(clientX, clientY);
      const nextCursor = hit.kind === "background" ? "grab" : "pointer";
      if (canvas.style.cursor !== nextCursor) {
        canvas.style.cursor = nextCursor;
      }

      const nextTitle = hit.kind === "background" ? "" : hit.tooltip;
      if (canvas.title !== nextTitle) {
        canvas.title = nextTitle;
      }

      if (!hitTargetsEqual(hoverTargetRef.current, hit)) {
        hoverTargetRef.current = hit;
        scheduleDraw();
      }

      let nextNodeId: string | null = null;
      let nextEdgeId: string | null = null;
      if (
        hit.kind === "action-btn" ||
        hit.kind === "dock-pill" ||
        hit.kind === "container-header" ||
        hit.kind === "node"
      ) {
        nextNodeId = hit.nodeId;
      } else if (hit.kind === "edge") {
        nextEdgeId = hit.edgeSelId;
      }

      if (nextNodeId === null && nextEdgeId === null) {
        if (hoverEnterTimerRef.current !== null) {
          window.clearTimeout(hoverEnterTimerRef.current);
          hoverEnterTimerRef.current = null;
        }
        pendingHoverTargetRef.current = null;

        if (
          (hoverNodeIdRef.current !== null || hoverEdgeIdRef.current !== null) &&
          hoverClearTimerRef.current === null
        ) {
          hoverClearTimerRef.current = window.setTimeout(() => {
            hoverClearTimerRef.current = null;
            hoverNodeIdRef.current = null;
            hoverEdgeIdRef.current = null;
            recomputeSpotlight();
            scheduleDraw();
          }, HOVER_CLEAR_MS);
        }
        return;
      }

      if (hoverClearTimerRef.current !== null) {
        window.clearTimeout(hoverClearTimerRef.current);
        hoverClearTimerRef.current = null;
      }

      if (nextNodeId === hoverNodeIdRef.current && nextEdgeId === hoverEdgeIdRef.current) {
        if (hoverEnterTimerRef.current !== null) {
          window.clearTimeout(hoverEnterTimerRef.current);
          hoverEnterTimerRef.current = null;
        }
        pendingHoverTargetRef.current = null;
        return;
      }

      const pending = pendingHoverTargetRef.current;
      if (pending && pending.nodeId === nextNodeId && pending.edgeId === nextEdgeId) {
        return;
      }

      if (hoverEnterTimerRef.current !== null) {
        window.clearTimeout(hoverEnterTimerRef.current);
      }
      pendingHoverTargetRef.current = { nodeId: nextNodeId, edgeId: nextEdgeId };
      const delay =
        hoverNodeIdRef.current !== null || hoverEdgeIdRef.current !== null
          ? HOVER_SWITCH_MS
          : HOVER_ENTER_MS;

      hoverEnterTimerRef.current = window.setTimeout(() => {
        hoverEnterTimerRef.current = null;
        pendingHoverTargetRef.current = null;
        hoverNodeIdRef.current = nextNodeId;
        hoverEdgeIdRef.current = nextEdgeId;
        recomputeSpotlight();
        scheduleDraw();
      }, delay);
    },
    [hitTestClientPoint, recomputeSpotlight, scheduleDraw],
  );

  // Canvas pointer & dblclick handlers
  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      cancelCameraAnim();
      e.currentTarget.setPointerCapture(e.pointerId);
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointersRef.current.size === 1) {
        dragMovedRef.current = false;
        wasPinchRef.current = false;
        dragStartRef.current = {
          x: e.clientX,
          y: e.clientY,
          panX: cameraRef.current.x,
          panY: cameraRef.current.y,
        };
        pinchStartRef.current = null;
      } else if (pointersRef.current.size === 2) {
        wasPinchRef.current = true;
        isPointerDraggingRef.current = true;
        isInteractingRef.current = true;
        clearHoverForInteraction();
        callbacksRef.current.onPanOrZoom?.();
        const [p1, p2] = [...pointersRef.current.values()];
        if (p1 && p2) {
          const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
          pinchStartRef.current = {
            dist,
            zoom: cameraRef.current.zoom,
            midX: (p1.x + p2.x) / 2,
            midY: (p1.y + p2.y) / 2,
            panX: cameraRef.current.x,
            panY: cameraRef.current.y,
          };
          dragStartRef.current = null;
        }
      }
    },
    [cancelCameraAnim, clearHoverForInteraction],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (!pointersRef.current.has(e.pointerId)) {
        if (!isInteractingRef.current && !isPointerDraggingRef.current && pointersRef.current.size === 0) {
          updateHoverFromClientPoint(e.clientX, e.clientY);
        }
        return;
      }

      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointersRef.current.size === 2 && pinchStartRef.current) {
        const [p1, p2] = [...pointersRef.current.values()];
        const el = containerRef.current;
        if (!p1 || !p2 || !el) return;
        const rect = el.getBoundingClientRect();
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
        const start = pinchStartRef.current;
        const nextZoom = clampZoom(start.zoom * (dist / start.dist));
        const curMidX = (p1.x + p2.x) / 2 - rect.left;
        const curMidY = (p1.y + p2.y) / 2 - rect.top;
        const startMidX = start.midX - rect.left;
        const startMidY = start.midY - rect.top;
        const ratio = nextZoom / start.zoom;
        cameraRef.current = {
          x: curMidX - (startMidX - start.panX) * ratio,
          y: curMidY - (startMidY - start.panY) * ratio,
          zoom: nextZoom,
        };
        scheduleDraw();
      } else if (pointersRef.current.size === 1 && dragStartRef.current) {
        const start = dragStartRef.current;
        const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5;
        if (!moved && !dragMovedRef.current) {
          return;
        }
        if (moved && !dragMovedRef.current) {
          dragMovedRef.current = true;
          isPointerDraggingRef.current = true;
          isInteractingRef.current = true;
          e.currentTarget.style.cursor = "grabbing";
          clearHoverForInteraction();
          callbacksRef.current.onPanOrZoom?.();
        }
        cameraRef.current = {
          x: start.panX + (e.clientX - start.x),
          y: start.panY + (e.clientY - start.y),
          zoom: cameraRef.current.zoom,
        };
        scheduleDraw();
      }
    },
    [clampZoom, clearHoverForInteraction, scheduleDraw, updateHoverFromClientPoint],
  );

  const lastCanvasClickRef = useRef<{ key: string; time: number } | null>(null);

  const handlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const start = dragStartRef.current;
      const isClick =
        e.type === "pointerup" &&
        pointersRef.current.size === 1 &&
        start !== null &&
        !dragMovedRef.current &&
        !wasPinchRef.current &&
        Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 5;

      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      pointersRef.current.delete(e.pointerId);
      if (pointersRef.current.size < 2) pinchStartRef.current = null;

      if (pointersRef.current.size === 0) {
        const wasDragging = isPointerDraggingRef.current;
        isPointerDraggingRef.current = false;
        if (wheelIdleTimerRef.current === null) {
          isInteractingRef.current = false;
        }
        dragStartRef.current = null;

        if (isClick) {
          const hit = hitTestClientPoint(e.clientX, e.clientY);
          const now = performance.now();
          const hitKey =
            hit.kind === "action-btn"
              ? `btn:${hit.nodeId}:${hit.action}`
              : hit.kind === "dock-pill"
                ? `pill:${hit.itemId}`
                : hit.kind === "container-header" || hit.kind === "node"
                  ? `node:${hit.nodeId}`
                  : hit.kind === "edge"
                    ? `edge:${hit.edgeSelId}`
                    : "bg";
          const prevClick = lastCanvasClickRef.current;
          const isSecondClickOfDbl =
            prevClick !== null && prevClick.key === hitKey && now - prevClick.time < 350;
          lastCanvasClickRef.current = isSecondClickOfDbl ? null : { key: hitKey, time: now };

          if (!isSecondClickOfDbl) {
            const cbs = callbacksRef.current;
            switch (hit.kind) {
              case "action-btn":
                cbs.onActionButton(hit.nodeId, hit.action);
                break;
              case "dock-pill":
                cbs.onSelectDockedItem(hit.itemId);
                break;
              case "container-header":
              case "node":
                cbs.onSelectNode(hit.nodeId);
                break;
              case "edge":
                cbs.onSelectEdge(hit.edgeSelId);
                break;
              case "background":
                cbs.onBackgroundClick();
                break;
            }
          }
        } else if (wasDragging) {
          if (e.pointerType === "mouse") {
            updateHoverFromClientPoint(e.clientX, e.clientY);
          } else {
            e.currentTarget.style.cursor = "grab";
          }
          scheduleDraw();
        }
      } else if (pointersRef.current.size === 1) {
        const [rem] = [...pointersRef.current.values()];
        if (rem) {
          dragStartRef.current = {
            x: rem.x,
            y: rem.y,
            panX: cameraRef.current.x,
            panY: cameraRef.current.y,
          };
        }
      }
    },
    [hitTestClientPoint, scheduleDraw, updateHoverFromClientPoint],
  );

  const handlePointerLeave = useCallback(() => {
    if (pointersRef.current.size > 0 || isPointerDraggingRef.current) return;
    if (hoverEnterTimerRef.current !== null) {
      window.clearTimeout(hoverEnterTimerRef.current);
      hoverEnterTimerRef.current = null;
    }
    pendingHoverTargetRef.current = null;

    if (hoverTargetRef.current !== null) {
      hoverTargetRef.current = null;
      scheduleDraw();
    }
    const canvas = canvasRef.current;
    if (canvas) {
      if (canvas.style.cursor !== "grab") canvas.style.cursor = "grab";
      if (canvas.title !== "") canvas.title = "";
    }

    if (
      (hoverNodeIdRef.current !== null || hoverEdgeIdRef.current !== null) &&
      hoverClearTimerRef.current === null
    ) {
      hoverClearTimerRef.current = window.setTimeout(() => {
        hoverClearTimerRef.current = null;
        hoverNodeIdRef.current = null;
        hoverEdgeIdRef.current = null;
        recomputeSpotlight();
        scheduleDraw();
      }, HOVER_CLEAR_MS);
    }
  }, [recomputeSpotlight, scheduleDraw]);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const hit = hitTestClientPoint(e.clientX, e.clientY);
      const cbs = callbacksRef.current;
      switch (hit.kind) {
        case "action-btn":
          return;
        case "dock-pill":
          cbs.onDoubleClickDockedItem(hit.itemId);
          break;
        case "container-header":
        case "node":
          cbs.onDoubleClickNode(hit.nodeId);
          break;
        case "edge":
          cbs.onDoubleClickEdge(hit.edge);
          break;
        case "background":
          fitToView(true);
          break;
      }
    },
    [fitToView, hitTestClientPoint],
  );

  const panFromMinimapEvent = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      cancelCameraAnim();
      const b = boundsRef.current;
      if (b.width <= 0 || b.height <= 0) return;
      const mmRect = e.currentTarget.getBoundingClientRect();
      if (mmRect.width <= 0 || mmRect.height <= 0) return;

      const pad = 8;
      const geom =
        minimapGeomRef.current ??
        (() => {
          const scale = Math.min((mmRect.width - pad * 2) / b.width, (mmRect.height - pad * 2) / b.height);
          const offX = (mmRect.width - b.width * scale) / 2 - b.minX * scale;
          const offY = (mmRect.height - b.height * scale) / 2 - b.minY * scale;
          return { scale, offX, offY };
        })();

      const worldX = (e.clientX - mmRect.left - geom.offX) / geom.scale;
      const worldY = (e.clientY - mmRect.top - geom.offY) / geom.scale;
      const el = containerRef.current;
      const viewW = sizeRef.current.width || el?.clientWidth || 960;
      const viewH = sizeRef.current.height || el?.clientHeight || 540;
      const cur = cameraRef.current;

      cameraRef.current = {
        x: Math.round(viewW / 2 - worldX * cur.zoom),
        y: Math.round(viewH / 2 - worldY * cur.zoom),
        zoom: cur.zoom,
      };
      scheduleDraw();
    },
    [cancelCameraAnim, scheduleDraw],
  );

  const viewportBody = (
    <div
      ref={containerRef}
      className="canvas-shell is-canvas-2d"
      style={{
        touchAction: "none",
        ...(!isFullscreen ? undefined : { flex: 1, borderRadius: 0, border: "none" }),
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          display: "block",
          cursor: "grab",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={handleDoubleClick}
      />

      {topOverlay}

      <div className="canvas-bottom-left" data-no-pan>
        <div className="pill-group canvas-dock">
          <button
            type="button"
            className="icon-btn"
            onClick={() => zoomByStep(-0.18)}
            title="Zoom out"
          >
            <Minus size={13} />
          </button>
          <span
            ref={zoomReadoutRef}
            className="mono canvas-zoom-readout"
            title="Current zoom"
          >
            {formatZoomReadout(cameraRef.current.zoom)}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => zoomByStep(0.18)}
            title="Zoom in"
          >
            <Plus size={13} />
          </button>
          <span className="dock-sep" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn"
            onClick={() => fitToView(true)}
            title="Fit diagram to screen (or double-click background)"
          >
            <Maximize2 size={12} /> Fit
          </button>
          <button
            type="button"
            className={`icon-btn ${isFullscreen ? "active" : ""}`}
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? "Exit Full Screen (Esc)" : "Explore Full Screen"}
          >
            {isFullscreen ? <Minimize2 size={12} /> : <Expand size={12} />}
          </button>
          {hint && (
            <>
              <span className="dock-sep" aria-hidden="true" />
              <span
                className="icon-btn"
                style={{ cursor: "help", padding: "4px 5px" }}
                title={hint}
              >
                <HelpCircle size={13} />
              </span>
            </>
          )}
        </div>
      </div>

      {bottomCenter && (
        <div className="canvas-bottom-center" data-no-pan>
          {bottomCenter}
        </div>
      )}

      {showMinimap && nodes.length > 0 && bounds.width > 0 && bounds.height > 0 && (
        <div className="canvas-minimap" data-no-pan title="Click or drag to pan viewport">
          <canvas
            ref={minimapCanvasRef}
            width={176}
            height={112}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              cursor: "crosshair",
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              minimapDragRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              callbacksRef.current.onPanOrZoom?.();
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
            onPointerCancel={(e) => {
              minimapDragRef.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
          />
        </div>
      )}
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
          <div
            style={{
              flexShrink: 0,
              background: "var(--surface)",
              borderBottom: "1px solid var(--border)",
              padding: "10px 18px",
            }}
          >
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

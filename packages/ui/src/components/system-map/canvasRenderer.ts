import { roundedCornerRadius } from "../../utils/mapEdgeLabels";
import { formatEdgeKindCount } from "../../utils/mapEdges";
import type { DockedInfraItem } from "../../utils/mapGrouping";
import type {
  ActionButtonKind,
  CameraState,
  ContentBounds,
  GraphNodeMeta,
  HitTarget,
  MapThemeTokens,
  NodeKind,
  Point2D,
  PositionedEdge,
  PositionedLabel,
  PositionedNode,
  PreparedEdge,
} from "./types";

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface Rect2D {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ActionButtonRect extends Rect2D {
  readonly action: ActionButtonKind;
  readonly label: string;
  readonly tooltip: string;
  readonly hasCrosshair?: boolean;
  readonly compactChevron?: boolean;
}

export interface DockPillRect extends Rect2D {
  readonly item: DockedInfraItem;
  readonly tooltip: string;
}

export interface HitLayoutCache {
  readonly actionButtons: readonly (ActionButtonRect & { readonly nodeId: string })[];
  readonly dockPills: readonly (DockPillRect & { readonly nodeId: string })[];
}

export interface RenderFrameState {
  readonly camera: CameraState;
  readonly theme: MapThemeTokens;
  readonly containers: readonly PositionedNode[];
  readonly leaves: readonly PositionedNode[];
  readonly edges: readonly PreparedEdge[];
  readonly selectedId: string | null;
  readonly effectiveSelectedId: string | null;
  readonly focusedSystemId: string | null;
  readonly recentToggledId: string | null;
  readonly hoveredTarget: HitTarget | null;
  readonly hoveredNodeId: string | null;
  readonly hoveredEdgeId: string | null;
  readonly spotlightNodeSet: ReadonlySet<string> | null;
  readonly spotlightEdgeId: string | null;
  readonly egoSet: ReadonlySet<string> | null;
  /** 0..1 smooth dim progress (animated in RAF for buttery hover transitions!) */
  readonly dimStrength: number;
  /** 0..1 edge transition opacity during layout morph */
  readonly edgeOpacity: number;
  readonly labelsReady: boolean;
  readonly isInteracting: boolean;
  readonly enteringNodeIds: ReadonlySet<string>;
  readonly enteringOpacity: number;
}

export interface HitTestInput {
  readonly camera: CameraState;
  readonly containers: readonly PositionedNode[];
  readonly leaves: readonly PositionedNode[];
  readonly edges: readonly PreparedEdge[];
  readonly focusedSystemId: string | null;
  readonly hoveredEdgeId: string | null;
  readonly spotlightEdgeId: string | null;
  readonly selectedId: string | null;
  readonly labelsReady: boolean;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
}

export interface MinimapRenderParams {
  readonly bounds: ContentBounds;
  readonly camera: CameraState;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly theme: MapThemeTokens;
  readonly containers: readonly PositionedNode[];
  readonly leaves: readonly PositionedNode[];
  readonly selectedId: string | null;
}

export interface MinimapGeometry {
  readonly scale: number;
  readonly offX: number;
  readonly offY: number;
}

// ---------------------------------------------------------------------------
// Theme Reader
// ---------------------------------------------------------------------------

const LIGHT_FALLBACK: Omit<MapThemeTokens, "isDark"> = {
  bg: "#fafafa",
  surface: "#ffffff",
  surfaceMuted: "#f4f4f5",
  text: "#09090b",
  textMuted: "#52525b",
  textFaint: "#71717a",
  border: "rgba(15, 23, 42, 0.085)",
  borderStrong: "rgba(15, 23, 42, 0.15)",
  accent: "#4f46e5",
  accentSoft: "rgba(79, 70, 229, 0.08)",
  canvasBg: "#fafafa",
  canvasDot: "rgba(15, 23, 42, 0.14)",
  canvasContainer: "rgba(255, 255, 255, 0.92)",
  canvasDomainBg: "rgba(79, 70, 229, 0.036)",
  canvasSubdomainBg: "rgba(13, 148, 136, 0.052)",
  canvasOtherOrgBg: "rgba(2, 132, 199, 0.038)",
  canvasOtherOrgSubdomainBg: "rgba(2, 132, 199, 0.068)",
  canvasSystemBg: "rgba(248, 250, 252, 0.96)",
  canvasSystemHeaderBg: "#eef2f7",
  canvasUnitBg: "rgba(226, 232, 240, 0.52)",
  cardElevatedBg: "#ffffff",
  cardExternalBg: "#fdf4ff",
  cardOtherOrgBg: "#f0f9ff",
  cardInternalEdgeBg: "#fff7ed",
  cardUnclassifiedBg: "#f1f5f9",
  cardStubBg: "#fffbeb",
  cardStoreBg: "#f0fdfa",
  cardTopicBg: "#f5f3ff",
  violet: "#7c3aed",
  violetBorder: "rgba(124, 58, 237, 0.28)",
  violetSoft: "rgba(124, 58, 237, 0.08)",
  plum: "#a21caf",
  plumBorder: "rgba(162, 28, 175, 0.28)",
  plumSoft: "rgba(162, 28, 175, 0.08)",
  amber: "#d97706",
  amberBorder: "rgba(217, 119, 6, 0.3)",
  amberSoft: "rgba(217, 119, 6, 0.09)",
  rose: "#e11d48",
  roseBorder: "rgba(225, 29, 72, 0.28)",
  roseSoft: "rgba(225, 29, 72, 0.08)",
  sky: "#0284c7",
  skyBorder: "rgba(2, 132, 199, 0.28)",
  skySoft: "rgba(2, 132, 199, 0.08)",
  orange: "#ea580c",
  orangeBorder: "rgba(234, 88, 12, 0.32)",
  orangeSoft: "rgba(234, 88, 12, 0.09)",
  slate: "#64748b",
  slateBorder: "rgba(100, 116, 139, 0.36)",
  slateSoft: "rgba(100, 116, 139, 0.1)",
  teal: "#0d9488",
  tealBorder: "rgba(13, 148, 136, 0.34)",
  tealSoft: "rgba(13, 148, 136, 0.10)",
  emerald: "#059669",
  emeraldSoft: "rgba(5, 150, 105, 0.09)",
  fontSans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
};

const DARK_FALLBACK: Omit<MapThemeTokens, "isDark"> = {
  bg: "#09090b",
  surface: "#121317",
  surfaceMuted: "#181a20",
  text: "#f4f4f5",
  textMuted: "#a1a1aa",
  textFaint: "#71717a",
  border: "rgba(255, 255, 255, 0.075)",
  borderStrong: "rgba(255, 255, 255, 0.14)",
  accent: "#818cf8",
  accentSoft: "rgba(129, 140, 248, 0.13)",
  canvasBg: "#09090b",
  canvasDot: "rgba(255, 255, 255, 0.085)",
  canvasContainer: "rgba(15, 18, 25, 0.94)",
  canvasDomainBg: "rgba(99, 102, 241, 0.048)",
  canvasSubdomainBg: "rgba(45, 212, 191, 0.058)",
  canvasOtherOrgBg: "rgba(56, 189, 248, 0.055)",
  canvasOtherOrgSubdomainBg: "rgba(56, 189, 248, 0.09)",
  canvasSystemBg: "rgba(15, 18, 26, 0.96)",
  canvasSystemHeaderBg: "#1b2030",
  canvasUnitBg: "rgba(8, 10, 15, 0.62)",
  cardElevatedBg: "#181c26",
  cardExternalBg: "#201326",
  cardOtherOrgBg: "#0c1b29",
  cardInternalEdgeBg: "#24160c",
  cardUnclassifiedBg: "#161922",
  cardStubBg: "#20190d",
  cardStoreBg: "#0c1f1e",
  cardTopicBg: "#171326",
  violet: "#a78bfa",
  violetBorder: "rgba(167, 139, 250, 0.34)",
  violetSoft: "rgba(167, 139, 250, 0.13)",
  plum: "#e879f9",
  plumBorder: "rgba(232, 121, 249, 0.34)",
  plumSoft: "rgba(232, 121, 249, 0.12)",
  amber: "#fbbf24",
  amberBorder: "rgba(251, 191, 36, 0.34)",
  amberSoft: "rgba(217, 119, 6, 0.12)",
  rose: "#fb7185",
  roseBorder: "rgba(251, 113, 133, 0.34)",
  roseSoft: "rgba(251, 113, 133, 0.13)",
  sky: "#38bdf8",
  skyBorder: "rgba(56, 189, 248, 0.34)",
  skySoft: "rgba(56, 189, 248, 0.12)",
  orange: "#fb923c",
  orangeBorder: "rgba(251, 146, 60, 0.36)",
  orangeSoft: "rgba(251, 146, 60, 0.13)",
  slate: "#94a3b8",
  slateBorder: "rgba(148, 163, 184, 0.34)",
  slateSoft: "rgba(148, 163, 184, 0.14)",
  teal: "#2dd4bf",
  tealBorder: "rgba(45, 212, 191, 0.38)",
  tealSoft: "rgba(45, 212, 191, 0.14)",
  emerald: "#34d399",
  emeraldSoft: "rgba(52, 211, 153, 0.12)",
  fontSans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
};

function parseColorLuminance(color: string): number | null {
  const c = color.trim();
  if (c.startsWith("#")) {
    const hex = c.slice(1);
    let r = 0;
    let g = 0;
    let b = 0;
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0]! + hex[0]!, 16);
      g = parseInt(hex[1]! + hex[1]!, 16);
      b = parseInt(hex[2]! + hex[2]!, 16);
    } else if (hex.length === 6 || hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    } else {
      return null;
    }
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  const m = c.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  return null;
}

export function readMapThemeTokens(el?: HTMLElement | null): MapThemeTokens {
  if (!el || typeof getComputedStyle === "undefined") {
    return { isDark: false, ...LIGHT_FALLBACK };
  }
  const style = getComputedStyle(el);
  const readVar = (name: string): string => style.getPropertyValue(name).trim();

  const docTheme =
    el.closest("[data-theme]")?.getAttribute("data-theme") ??
    (typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") : null);

  const rawCanvasBg = readVar("--canvas-bg") || readVar("--bg");
  let isDark = docTheme === "dark";
  if (docTheme !== "dark" && docTheme !== "light") {
    const lum = rawCanvasBg ? parseColorLuminance(rawCanvasBg) : null;
    if (lum !== null) isDark = lum < 0.4;
  }

  const fb = isDark ? DARK_FALLBACK : LIGHT_FALLBACK;
  const pick = (name: string, fallback: string): string => readVar(name) || fallback;

  return {
    isDark,
    bg: pick("--bg", fb.bg),
    surface: pick("--surface", fb.surface),
    surfaceMuted: pick("--surface-muted", fb.surfaceMuted),
    text: pick("--text", fb.text),
    textMuted: pick("--text-muted", fb.textMuted),
    textFaint: pick("--text-faint", fb.textFaint),
    border: pick("--border", fb.border),
    borderStrong: pick("--border-strong", fb.borderStrong),
    accent: pick("--accent", fb.accent),
    accentSoft: pick("--accent-soft", fb.accentSoft),
    canvasBg: pick("--canvas-bg", fb.canvasBg),
    canvasDot: pick("--canvas-dot", fb.canvasDot),
    canvasContainer: pick("--canvas-container", fb.canvasContainer),
    canvasDomainBg: pick("--canvas-domain-bg", fb.canvasDomainBg),
    canvasSubdomainBg: pick("--canvas-subdomain-bg", fb.canvasSubdomainBg),
    canvasOtherOrgBg: pick("--canvas-other-org-bg", fb.canvasOtherOrgBg),
    canvasOtherOrgSubdomainBg: pick("--canvas-other-org-subdomain-bg", fb.canvasOtherOrgSubdomainBg),
    canvasSystemBg: pick("--canvas-system-bg", fb.canvasSystemBg),
    canvasSystemHeaderBg: pick("--canvas-system-header-bg", fb.canvasSystemHeaderBg),
    canvasUnitBg: pick("--canvas-unit-bg", fb.canvasUnitBg),
    cardElevatedBg: pick("--card-elevated-bg", fb.cardElevatedBg),
    cardExternalBg: pick("--card-external-bg", fb.cardExternalBg),
    cardOtherOrgBg: pick("--card-other-org-bg", fb.cardOtherOrgBg),
    cardInternalEdgeBg: pick("--card-internal-edge-bg", fb.cardInternalEdgeBg),
    cardUnclassifiedBg: pick("--card-unclassified-bg", fb.cardUnclassifiedBg),
    cardStubBg: pick("--card-stub-bg", fb.cardStubBg),
    cardStoreBg: pick("--card-store-bg", fb.cardStoreBg),
    cardTopicBg: pick("--card-topic-bg", fb.cardTopicBg),
    violet: pick("--violet", fb.violet),
    violetBorder: pick("--violet-border", fb.violetBorder),
    violetSoft: pick("--violet-soft", fb.violetSoft),
    plum: pick("--plum", fb.plum),
    plumBorder: pick("--plum-border", fb.plumBorder),
    plumSoft: pick("--plum-soft", fb.plumSoft),
    amber: pick("--amber", fb.amber),
    amberBorder: pick("--amber-border", fb.amberBorder),
    amberSoft: pick("--amber-soft", fb.amberSoft),
    rose: pick("--rose", fb.rose),
    roseBorder: pick("--rose-border", fb.roseBorder),
    roseSoft: pick("--rose-soft", fb.roseSoft),
    sky: pick("--sky", fb.sky),
    skyBorder: pick("--sky-border", fb.skyBorder),
    skySoft: pick("--sky-soft", fb.skySoft),
    orange: pick("--orange", fb.orange),
    orangeBorder: pick("--orange-border", fb.orangeBorder),
    orangeSoft: pick("--orange-soft", fb.orangeSoft),
    slate: pick("--slate", fb.slate),
    slateBorder: pick("--slate-border", fb.slateBorder),
    slateSoft: pick("--slate-soft", fb.slateSoft),
    teal: pick("--teal", fb.teal),
    tealBorder: pick("--teal-border", fb.tealBorder),
    tealSoft: pick("--teal-soft", fb.tealSoft),
    emerald: pick("--emerald", fb.emerald),
    emeraldSoft: pick("--emerald-soft", fb.emeraldSoft),
    fontSans: readVar("--font-sans") || readVar("--sans") || fb.fontSans,
    fontMono: readVar("--font-mono") || readVar("--mono") || fb.fontMono,
  };
}

// ---------------------------------------------------------------------------
// Shared Pure Layout Helpers (1:1 between Render & Hit-Testing)
// ---------------------------------------------------------------------------

export function containerHeaderHeight(n: PositionedNode): number {
  if (n.meta.isDomain) return (n.meta.domainDepth ?? 0) > 0 ? 36 : 40;
  return n.meta.isUnit && n.meta.docked?.length ? 64 : 46;
}

export function getContainerHeaderButtons(
  node: PositionedNode,
  focusedSystemId: string | null,
): ActionButtonRect[] {
  const buttons: ActionButtonRect[] = [];
  const isDomain = Boolean(node.meta.isDomain);
  const isSubDomain = isDomain && (node.meta.domainDepth ?? 0) > 0;
  const isUnit = Boolean(node.meta.isUnit);
  const headerH = containerHeaderHeight(node);
  const padX = isDomain ? (isSubDomain ? 14 : 16) : 14;
  const btnH = 22;
  const gap = 6;
  const btnY = isDomain
    ? node.y + (headerH - btnH) / 2
    : isUnit && node.meta.docked?.length
      ? node.y + 8
      : node.y + (headerH - btnH) / 2;

  let cursorRight = node.x + node.width - padX;
  const minLeft = node.x + padX + 48;

  // Rightmost button: Exit Focus OR Collapse
  if (focusedSystemId === node.id) {
    const w = 72;
    if (cursorRight - w >= minLeft) {
      buttons.push({
        x: cursorRight - w,
        y: btnY,
        width: w,
        height: btnH,
        action: "exit-focus",
        label: "Exit Focus",
        tooltip: "Exit focus mode (Esc)",
      });
      cursorRight -= w + gap;
    }
  } else if (node.meta.expandable) {
    const w = 64;
    if (cursorRight - w >= minLeft) {
      buttons.push({
        x: cursorRight - w,
        y: btnY,
        width: w,
        height: btnH,
        action: "collapse",
        label: "Collapse",
        tooltip: isDomain ? (isSubDomain ? "Collapse sub-domain" : "Collapse domain") : "Collapse",
      });
      cursorRight -= w + gap;
    }
  }

  // Focus button to the left of Collapse
  if (focusedSystemId !== node.id && node.meta.focusable) {
    const w = 60;
    if (cursorRight - w >= minLeft) {
      buttons.push({
        x: cursorRight - w,
        y: btnY,
        width: w,
        height: btnH,
        action: "focus",
        label: "Focus",
        hasCrosshair: true,
        tooltip: isDomain
          ? isSubDomain
            ? "Focus only this sub-domain and its direct neighbors"
            : "Focus only this domain and its direct neighbors"
          : isUnit
            ? "Focus only this service group and its direct neighbors"
            : "Focus only this system and its direct neighbors",
      });
    }
  }

  // Return in left-to-right visual order
  buttons.reverse();
  return buttons;
}

export function getUnitHeaderDockedPillRects(node: PositionedNode): DockPillRect[] {
  if (!node.meta.isUnit || !node.meta.docked || node.meta.docked.length === 0) return [];
  const padX = 14;
  const maxRight = node.x + node.width - padX;
  const pillY = node.y + 34;
  const pillH = 21;
  const gap = 6;
  let cursorX = node.x + padX;
  const rects: DockPillRect[] = [];

  for (const item of node.meta.docked) {
    const avail = maxRight - cursorX;
    if (avail < 40) break;
    const estW = Math.round(22 + item.title.length * 6.3 + 8);
    const width = Math.min(avail, Math.max(54, Math.min(180, estW)));
    rects.push({
      x: cursorX,
      y: pillY,
      width,
      height: pillH,
      item,
      tooltip: `${item.title} (${item.subtitle}) — Click to inspect`,
    });
    cursorX += width + gap;
  }

  return rects;
}

export function getLeafDockedPillRects(node: PositionedNode): DockPillRect[] {
  if (node.isContainer || !node.meta.docked || node.meta.docked.length === 0) return [];
  const padX = 12;
  const pillW = Math.max(40, node.width - padX * 2);
  const pillH = 20;
  const gap = 4;
  const footerH = 21;
  const footerPadBottom = 10;
  const dockGapAboveFooter = 6;
  const dockBottom = node.y + node.height - footerPadBottom - footerH - dockGapAboveFooter;
  const count = node.meta.docked.length;
  const totalH = count * pillH + (count - 1) * gap;
  const startY = Math.max(node.y + 44, dockBottom - totalH);

  const rects: DockPillRect[] = [];
  for (let i = 0; i < count; i++) {
    const item = node.meta.docked[i]!;
    const y = startY + i * (pillH + gap);
    if (y + pillH > dockBottom + 2) break;
    rects.push({
      x: node.x + padX,
      y,
      width: pillW,
      height: pillH,
      item,
      tooltip: `${item.title} (${item.subtitle}) — Click to select · Double-click for full view`,
    });
  }
  return rects;
}

export function getLeafCardButtons(
  node: PositionedNode,
  focusedSystemId: string | null,
  compactLod: boolean,
): ActionButtonRect[] {
  if (node.isContainer) return [];
  const buttons: ActionButtonRect[] = [];

  if (compactLod) {
    if (node.meta.expandable) {
      buttons.push({
        x: node.x + node.width - 12 - 22,
        y: node.y + 8,
        width: 22,
        height: 20,
        action: "expand",
        label: "",
        compactChevron: true,
        tooltip: "Expand",
      });
    }
    return buttons;
  }

  const padX = 12;
  const btnH = 20;
  const gap = 4;
  const btnY = node.y + node.height - 10 - btnH;
  let cursorRight = node.x + node.width - padX;
  const minLeft = node.x + padX + 36;

  if (node.meta.expandable) {
    const w = 54;
    if (cursorRight - w >= minLeft) {
      buttons.push({
        x: cursorRight - w,
        y: btnY,
        width: w,
        height: btnH,
        action: "expand",
        label: "Expand",
        tooltip: "Expand",
      });
      cursorRight -= w + gap;
    }
  }

  if (node.meta.focusable && focusedSystemId !== node.id) {
    const w = 46;
    if (cursorRight - w >= minLeft) {
      buttons.push({
        x: cursorRight - w,
        y: btnY,
        width: w,
        height: btnH,
        action: "focus",
        label: "Focus",
        tooltip: node.meta.isDomain
          ? node.meta.domainDepth && node.meta.domainDepth > 0
            ? "Focus only this sub-domain and its direct neighbors"
            : "Focus only this domain and its direct neighbors"
          : node.meta.isUnit
            ? "Focus only this service group and its direct neighbors"
            : "Focus only this system and its direct neighbors",
      });
    }
  }

  buttons.reverse();
  return buttons;
}

// ---------------------------------------------------------------------------
// Text Measurement & Caching
// ---------------------------------------------------------------------------

const MAX_TEXT_CACHE_ENTRIES = 2000;
const truncateCache = new Map<string, string>();
const wrapCache = new Map<string, readonly string[]>();

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, font: string): string {
  if (!text || maxWidth <= 4) return "";
  const wKey = Math.round(maxWidth);
  const key = `${font}|${wKey}|${text}`;
  const cached = truncateCache.get(key);
  if (cached !== undefined) return cached;

  ctx.font = font;
  if (ctx.measureText(text).width <= maxWidth) {
    if (truncateCache.size >= MAX_TEXT_CACHE_ENTRIES) truncateCache.clear();
    truncateCache.set(key, text);
    return text;
  }

  const ellipsis = "…";
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) {
    if (truncateCache.size >= MAX_TEXT_CACHE_ENTRIES) truncateCache.clear();
    truncateCache.set(key, "");
    return "";
  }

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const result = lo > 0 ? text.slice(0, lo).trimEnd() + ellipsis : ellipsis;
  if (truncateCache.size >= MAX_TEXT_CACHE_ENTRIES) truncateCache.clear();
  truncateCache.set(key, result);
  return result;
}

function wrapTextTwoLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  font: string,
): readonly string[] {
  if (!text || maxWidth <= 8) return [];
  const wKey = Math.round(maxWidth);
  const key = `${font}|${wKey}|${text}`;
  const cached = wrapCache.get(key);
  if (cached !== undefined) return cached;

  ctx.font = font;
  if (ctx.measureText(text).width <= maxWidth) {
    const res = [text];
    if (wrapCache.size >= MAX_TEXT_CACHE_ENTRIES) wrapCache.clear();
    wrapCache.set(key, res);
    return res;
  }

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  let line1 = "";
  let nextIdx = 0;
  for (let i = 0; i < words.length; i++) {
    const candidate = line1 ? `${line1} ${words[i]}` : words[i]!;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line1 = candidate;
      nextIdx = i + 1;
    } else {
      if (!line1) {
        // Single long token on line 1
        line1 = truncateText(ctx, words[i]!, maxWidth, font);
        nextIdx = i + 1;
      }
      break;
    }
  }

  const lines: string[] = [line1];
  if (nextIdx < words.length) {
    const remaining = words.slice(nextIdx).join(" ");
    lines.push(truncateText(ctx, remaining, maxWidth, font));
  }

  if (wrapCache.size >= MAX_TEXT_CACHE_ENTRIES) wrapCache.clear();
  wrapCache.set(key, lines);
  return lines;
}

// ---------------------------------------------------------------------------
// Canvas Geometry & Icon Primitives
// ---------------------------------------------------------------------------

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function topRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Exact De Casteljau left-edge stripe path matching `roundRectPath(x, y, w, h, r)`
 * without invoking expensive `ctx.clip()` stencil masks.
 */
function leftRoundedStripePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  stripeW: number,
  h: number,
  r: number,
  squareBottom = false,
): void {
  const rad = Math.max(0, Math.min(r, squareBottom ? h : h / 2));
  ctx.beginPath();
  if (rad <= 0.25) {
    ctx.rect(x, y, stripeW, h);
    return;
  }
  if (stripeW >= rad) {
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + stripeW, y);
    ctx.lineTo(x + stripeW, y + h);
    if (squareBottom) {
      ctx.lineTo(x, y + h);
    } else {
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    }
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
    return;
  }

  // Exact De Casteljau subdivision of Q(t) = (x + rad*t^2, y + rad*(1-t)^2) at X = x + stripeW
  const t = Math.sqrt(stripeW / rad);
  const omt = 1 - t;
  const insetY = rad * omt * omt;
  const ctrlY = rad * omt;

  ctx.moveTo(x + stripeW, y + insetY);
  if (squareBottom) {
    ctx.lineTo(x + stripeW, y + h);
    ctx.lineTo(x, y + h);
  } else {
    ctx.lineTo(x + stripeW, y + h - insetY);
    ctx.quadraticCurveTo(x, y + h - ctrlY, x, y + h - rad);
  }
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y + ctrlY, x + stripeW, y + insetY);
  ctx.closePath();
}

function drawVectorIcon(
  ctx: CanvasRenderingContext2D,
  kind: NodeKind,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  const s = size / 12;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.25;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  switch (kind) {
    case "domain": {
      // LayoutGrid: 4 small squares
      roundRectPath(ctx, 1.5, 1.5, 3.6, 3.6, 0.7);
      ctx.stroke();
      roundRectPath(ctx, 6.9, 1.5, 3.6, 3.6, 0.7);
      ctx.stroke();
      roundRectPath(ctx, 1.5, 6.9, 3.6, 3.6, 0.7);
      ctx.stroke();
      roundRectPath(ctx, 6.9, 6.9, 3.6, 3.6, 0.7);
      ctx.stroke();
      break;
    }
    case "system": {
      // Layers: top diamond + two chevrons below
      ctx.beginPath();
      ctx.moveTo(6, 1.3);
      ctx.lineTo(10.8, 3.8);
      ctx.lineTo(6, 6.3);
      ctx.lineTo(1.2, 3.8);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(1.2, 6.2);
      ctx.lineTo(6, 8.7);
      ctx.lineTo(10.8, 6.2);
      ctx.moveTo(1.2, 8.5);
      ctx.lineTo(6, 11);
      ctx.lineTo(10.8, 8.5);
      ctx.stroke();
      break;
    }
    case "unit":
    case "module": {
      // Cube / Package
      ctx.beginPath();
      ctx.moveTo(6, 1.2);
      ctx.lineTo(10.4, 3.6);
      ctx.lineTo(10.4, 8.4);
      ctx.lineTo(6, 10.8);
      ctx.lineTo(1.6, 8.4);
      ctx.lineTo(1.6, 3.6);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(1.6, 3.6);
      ctx.lineTo(6, 6);
      ctx.lineTo(10.4, 3.6);
      ctx.moveTo(6, 6);
      ctx.lineTo(6, 10.8);
      ctx.stroke();
      break;
    }
    case "service": {
      // Server: two stacked bars
      roundRectPath(ctx, 1.5, 1.8, 9, 3.6, 1);
      ctx.stroke();
      roundRectPath(ctx, 1.5, 6.6, 9, 3.6, 1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(3.3, 3.6, 0.55, 0, Math.PI * 2);
      ctx.arc(3.3, 8.4, 0.55, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "app": {
      // Smartphone
      roundRectPath(ctx, 3, 1.2, 6, 9.6, 1.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(6, 9, 0.55, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "store":
    case "unassigned": {
      // Database cylinder
      ctx.beginPath();
      ctx.ellipse(6, 3.1, 4.2, 1.6, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(1.8, 3.1);
      ctx.lineTo(1.8, 8.9);
      ctx.ellipse(6, 8.9, 4.2, 1.6, 0, Math.PI, 0, true);
      ctx.lineTo(10.2, 3.1);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(6, 6, 4.2, 1.5, 0, 0, Math.PI);
      ctx.stroke();
      break;
    }
    case "topic": {
      // MessageSquare bubble
      ctx.beginPath();
      ctx.moveTo(2.4, 2);
      ctx.lineTo(9.6, 2);
      ctx.quadraticCurveTo(10.6, 2, 10.6, 3);
      ctx.lineTo(10.6, 7.6);
      ctx.quadraticCurveTo(10.6, 8.6, 9.6, 8.6);
      ctx.lineTo(4.6, 8.6);
      ctx.lineTo(2, 10.6);
      ctx.lineTo(2, 8.6);
      ctx.quadraticCurveTo(1.4, 8.6, 1.4, 7.6);
      ctx.lineTo(1.4, 3);
      ctx.quadraticCurveTo(1.4, 2, 2.4, 2);
      ctx.closePath();
      ctx.stroke();
      break;
    }
    case "external": {
      // Globe
      ctx.beginPath();
      ctx.arc(6, 6, 4.6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(1.4, 6);
      ctx.lineTo(10.6, 6);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(6, 6, 2.1, 4.6, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}

function drawCrosshairIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  const s = size / 12;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(6, 6, 3.8, 0, Math.PI * 2);
  ctx.moveTo(6, 1.2);
  ctx.lineTo(6, 3.2);
  ctx.moveTo(6, 8.8);
  ctx.lineTo(6, 10.8);
  ctx.moveTo(1.2, 6);
  ctx.lineTo(3.2, 6);
  ctx.moveTo(8.8, 6);
  ctx.lineTo(10.8, 6);
  ctx.stroke();
  ctx.restore();
}

function drawChevronRight(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  const r = size * 0.28;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.6, cy - r);
  ctx.lineTo(cx + r * 0.7, cy);
  ctx.lineTo(cx - r * 0.6, cy + r);
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Dot Grid Background
// ---------------------------------------------------------------------------

function drawDotGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: CameraState,
  theme: MapThemeTokens,
): void {
  // Match .canvas-shell 22px dot pitch smoothly across zoom levels without moire
  let spacing = 22 * camera.zoom;
  while (spacing < 14) spacing *= 2;
  while (spacing > 56) spacing *= 0.5;

  const alpha = Math.max(0.18, Math.min(1, (spacing - 8) / 14));
  const dotSize = Math.max(0.75, Math.min(1.25, camera.zoom * 1.1)) * 1.3;
  const startX = ((camera.x % spacing) + spacing) % spacing;
  const startY = ((camera.y % spacing) + spacing) % spacing;

  // Render each horizontal row as a single dashed stroke (~45 segments instead of ~6,600 rect subpaths)
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = theme.canvasDot;
  ctx.lineWidth = dotSize;
  ctx.lineCap = "butt";
  ctx.setLineDash([dotSize, Math.max(1, spacing - dotSize)]);
  ctx.beginPath();
  const x0 = startX - dotSize * 0.5;
  for (let y = startY + dotSize * 0.15; y < height + dotSize; y += spacing) {
    ctx.moveTo(x0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Edge Rendering Helpers (Precomputed Geometry + Batched Strokes)
// ---------------------------------------------------------------------------

interface CachedEdgeGeom {
  readonly startX: number;
  readonly startY: number;
  // Opcodes: 0 = lineTo(x, y), 1 = quadraticCurveTo(cx, cy, ex, ey)
  readonly ops: Uint8Array;
  readonly coords: Float32Array;
  readonly hasEndArrow: boolean;
  readonly endTipX: number;
  readonly endTipY: number;
  readonly endUx: number;
  readonly endUy: number;
  readonly hasStartArrow: boolean;
  readonly startTipX: number;
  readonly startTipY: number;
  readonly startUx: number;
  readonly startUy: number;
}

const edgeGeomCache = new WeakMap<PreparedEdge, CachedEdgeGeom>();

function getEdgeGeom(pe: PreparedEdge): CachedEdgeGeom {
  const existing = edgeGeomCache.get(pe);
  if (existing) return existing;

  const points = pe.edge.points;
  const n = points.length;
  const p0 = points[0] ?? { x: 0, y: 0 };
  const opsBuf: number[] = [];
  const coordsBuf: number[] = [];

  if (n === 2) {
    const p1 = points[1]!;
    opsBuf.push(0);
    coordsBuf.push(p1.x, p1.y);
  } else if (n > 2) {
    for (let i = 1; i < n - 1; i++) {
      const prev = points[i - 1]!;
      const curr = points[i]!;
      const next = points[i + 1]!;
      const dx1 = curr.x - prev.x;
      const dy1 = curr.y - prev.y;
      const dx2 = next.x - curr.x;
      const dy2 = next.y - curr.y;
      const len1 = Math.hypot(dx1, dy1);
      const len2 = Math.hypot(dx2, dy2);
      const r = roundedCornerRadius(len1, len2);

      if (r <= 0) {
        opsBuf.push(0);
        coordsBuf.push(curr.x, curr.y);
        continue;
      }

      const sx = curr.x - (dx1 / len1) * r;
      const sy = curr.y - (dy1 / len1) * r;
      const ex = curr.x + (dx2 / len2) * r;
      const ey = curr.y + (dy2 / len2) * r;
      opsBuf.push(0);
      coordsBuf.push(sx, sy);
      opsBuf.push(1);
      coordsBuf.push(curr.x, curr.y, ex, ey);
    }
    const last = points[n - 1]!;
    opsBuf.push(0);
    coordsBuf.push(last.x, last.y);
  }

  let hasEndArrow = false;
  let endTipX = 0;
  let endTipY = 0;
  let endUx = 0;
  let endUy = 0;
  const endFrom = findDirectionPoint(points, true);
  if (endFrom && n >= 2) {
    const tip = points[n - 1]!;
    const dx = tip.x - endFrom.x;
    const dy = tip.y - endFrom.y;
    const len = Math.hypot(dx, dy);
    if (len >= 0.5) {
      hasEndArrow = true;
      endTipX = tip.x;
      endTipY = tip.y;
      endUx = dx / len;
      endUy = dy / len;
    }
  }

  let hasStartArrow = false;
  let startTipX = 0;
  let startTipY = 0;
  let startUx = 0;
  let startUy = 0;
  if (pe.edge.bidirectional && n >= 2) {
    const startFrom = findDirectionPoint(points, false);
    if (startFrom) {
      const tip = points[0]!;
      const dx = tip.x - startFrom.x;
      const dy = tip.y - startFrom.y;
      const len = Math.hypot(dx, dy);
      if (len >= 0.5) {
        hasStartArrow = true;
        startTipX = tip.x;
        startTipY = tip.y;
        startUx = dx / len;
        startUy = dy / len;
      }
    }
  }

  const geom: CachedEdgeGeom = {
    startX: p0.x,
    startY: p0.y,
    ops: new Uint8Array(opsBuf),
    coords: new Float32Array(coordsBuf),
    hasEndArrow,
    endTipX,
    endTipY,
    endUx,
    endUy,
    hasStartArrow,
    startTipX,
    startTipY,
    startUx,
    startUy,
  };
  edgeGeomCache.set(pe, geom);
  return geom;
}

function appendEdgeSubpath(ctx: CanvasRenderingContext2D, geom: CachedEdgeGeom): void {
  const { ops, coords } = geom;
  if (ops.length === 0) return;
  ctx.moveTo(geom.startX, geom.startY);
  let c = 0;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i] === 0) {
      ctx.lineTo(coords[c]!, coords[c + 1]!);
      c += 2;
    } else {
      ctx.quadraticCurveTo(coords[c]!, coords[c + 1]!, coords[c + 2]!, coords[c + 3]!);
      c += 4;
    }
  }
}

function appendArrowSubpath(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  ux: number,
  uy: number,
  size: number,
): void {
  const px = -uy;
  const py = ux;
  const halfW = size * 0.5;
  const bx = tipX - ux * size;
  const by = tipY - uy * size;
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(bx + px * halfW, by + py * halfW);
  ctx.lineTo(bx - px * halfW, by - py * halfW);
  ctx.closePath();
}

function findDirectionPoint(points: readonly Point2D[], fromEnd: boolean): Point2D | null {
  if (points.length < 2) return null;
  if (fromEnd) {
    const tip = points[points.length - 1]!;
    for (let i = points.length - 2; i >= 0; i--) {
      const p = points[i]!;
      if (Math.hypot(tip.x - p.x, tip.y - p.y) > 0.5) return p;
    }
  } else {
    const tip = points[0]!;
    for (let i = 1; i < points.length; i++) {
      const p = points[i]!;
      if (Math.hypot(tip.x - p.x, tip.y - p.y) > 0.5) return p;
    }
  }
  return null;
}

function drawEdgePill(
  ctx: CanvasRenderingContext2D,
  label: PositionedLabel,
  fill: string,
  stroke: string,
  strokeWidth: number,
  textColor: string,
  fontSans: string,
  dotColors?: readonly string[],
): void {
  const { x, y, width, height, text } = label;
  const left = x - width / 2;
  const top = y - height / 2;
  const dots = dotColors && dotColors.length > 0 ? dotColors.slice(0, 4) : [];
  const dotsWidth = dots.length > 0 ? dots.length * 7 + 4 : 0;
  const textOffsetX = dots.length > 0 ? dotsWidth / 2 : 0;
  const dotsStartX = left + 8;

  roundRectPath(ctx, left, top, width, height, height / 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = strokeWidth;
  ctx.strokeStyle = stroke;
  ctx.setLineDash([]);
  ctx.stroke();

  for (let i = 0; i < dots.length; i++) {
    ctx.fillStyle = dots[i]!;
    ctx.beginPath();
    ctx.arc(dotsStartX + i * 7, y, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.font = `700 10px ${fontSans}`;
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + textOffsetX, y + 0.5);
}

// ---------------------------------------------------------------------------
// Container & Card Rendering
// ---------------------------------------------------------------------------

function drawActionButton(
  ctx: CanvasRenderingContext2D,
  btn: ActionButtonRect,
  isHovered: boolean,
  theme: MapThemeTokens,
  isLeafFocusBtn: boolean,
  parentActive = true,
): void {
  const rx = 5;
  ctx.save();
  if (!parentActive && !isHovered) {
    ctx.globalAlpha *= 0.58;
  }

  if (btn.compactChevron) {
    roundRectPath(ctx, btn.x, btn.y, btn.width, btn.height, rx);
    ctx.fillStyle = isHovered ? theme.surfaceMuted : theme.surface;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = isHovered ? theme.accent : parentActive ? theme.borderStrong : theme.border;
    ctx.stroke();
    drawChevronRight(
      ctx,
      btn.x + btn.width / 2,
      btn.y + btn.height / 2,
      10,
      isHovered ? theme.accent : theme.textMuted,
    );
    ctx.restore();
    return;
  }

  roundRectPath(ctx, btn.x, btn.y, btn.width, btn.height, rx);
  if (isLeafFocusBtn && btn.action === "focus") {
    ctx.fillStyle = isHovered ? theme.accent : parentActive ? theme.accentSoft : theme.surfaceMuted;
    ctx.fill();
    if (!isHovered && !parentActive) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.border;
      ctx.stroke();
    }
    ctx.font = `600 10.5px ${theme.fontSans}`;
    ctx.fillStyle = isHovered ? "#ffffff" : parentActive ? theme.accent : theme.textMuted;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(btn.label, btn.x + btn.width / 2, btn.y + btn.height / 2 + 0.5);
    ctx.restore();
    return;
  }

  ctx.fillStyle = isHovered ? theme.accentSoft : theme.surface;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = isHovered ? theme.accent : parentActive ? theme.borderStrong : theme.border;
  ctx.stroke();

  const textColor = isHovered ? theme.accent : parentActive ? theme.text : theme.textMuted;
  ctx.font = `600 10.5px ${theme.fontSans}`;
  ctx.fillStyle = textColor;
  ctx.textBaseline = "middle";

  if (btn.hasCrosshair) {
    drawCrosshairIcon(ctx, btn.x + 7, btn.y + (btn.height - 11) / 2, 11, textColor);
    ctx.textAlign = "left";
    ctx.fillText(btn.label, btn.x + 21, btn.y + btn.height / 2 + 0.5);
  } else {
    ctx.textAlign = "center";
    ctx.fillText(btn.label, btn.x + btn.width / 2, btn.y + btn.height / 2 + 0.5);
  }
  ctx.restore();
}

function drawDockPill(
  ctx: CanvasRenderingContext2D,
  pill: DockPillRect,
  isSelected: boolean,
  isHovered: boolean,
  theme: MapThemeTokens,
  compactInUnitHeader: boolean,
): void {
  const { item } = pill;
  let fill = theme.surfaceMuted;
  let border = theme.border;
  let iconColor = theme.slate;
  if (item.kind === "store") {
    fill = theme.cardStoreBg;
    border = theme.tealBorder;
    iconColor = theme.teal;
  } else if (item.kind === "topic") {
    fill = theme.cardTopicBg;
    border = theme.violetBorder;
    iconColor = theme.violet;
  } else if (item.kind === "module") {
    fill = theme.slateSoft;
    border = theme.slateBorder;
    iconColor = theme.slate;
  }

  if (isSelected || isHovered) {
    ctx.save();
    roundRectPath(ctx, pill.x - 1, pill.y - 1, pill.width + 2, pill.height + 2, 6);
    ctx.strokeStyle = theme.accentSoft;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    border = theme.accent;
  }

  roundRectPath(ctx, pill.x, pill.y, pill.width, pill.height, 5);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.save();
  if (!isSelected && !isHovered) ctx.globalAlpha *= 0.72;
  ctx.lineWidth = 1;
  ctx.strokeStyle = border;
  ctx.stroke();
  ctx.restore();

  const iconKind: NodeKind = item.kind === "store" ? "store" : item.kind === "topic" ? "topic" : "module";
  drawVectorIcon(ctx, iconKind, pill.x + 6, pill.y + (pill.height - 10) / 2, 10, iconColor);

  const badgeFont = `500 9.5px ${theme.fontSans}`;
  let badgeW = 0;
  let badgeText = "";
  if (!compactInUnitHeader && item.badge) {
    badgeText = truncateText(ctx, item.badge, 76, badgeFont);
    if (badgeText) {
      ctx.font = badgeFont;
      badgeW = ctx.measureText(badgeText).width + 6;
    }
  }

  const titleFont = `500 10.5px ${theme.fontSans}`;
  const titleX = pill.x + 21;
  const titleMaxW = Math.max(8, pill.width - 27 - badgeW);
  const titleText = truncateText(ctx, item.title, titleMaxW, titleFont);

  ctx.font = titleFont;
  ctx.fillStyle = theme.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(titleText, titleX, pill.y + pill.height / 2 + 0.5);

  if (badgeText) {
    ctx.font = badgeFont;
    ctx.fillStyle = theme.textFaint;
    ctx.textAlign = "right";
    ctx.fillText(badgeText, pill.x + pill.width - 6, pill.y + pill.height / 2 + 0.5);
  }
}

function formatShortEntitySlug(id: string): string {
  const colonIdx = id.indexOf(":");
  return colonIdx > 0 && colonIdx < id.length - 1 ? id.slice(colonIdx + 1) : id;
}

function drawTierBadgeChip(
  ctx: CanvasRenderingContext2D,
  x: number,
  centerY: number,
  label: string,
  fill: string,
  border: string,
  textColor: string,
  fontSans: string,
  compact = false,
): number {
  const fontSize = compact ? 8.5 : 9.5;
  const font = `700 ${fontSize}px ${fontSans}`;
  ctx.font = font;
  const padX = compact ? 5 : 6.5;
  const chipH = compact ? 14 : 16.5;
  const chipW = Math.ceil(ctx.measureText(label).width + padX * 2);

  roundRectPath(ctx, x, centerY - chipH / 2, chipW, chipH, 4);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.stroke();

  ctx.font = font;
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + chipW / 2, centerY + 0.5);
  return chipW;
}

function renderContainer(
  ctx: CanvasRenderingContext2D,
  n: PositionedNode,
  state: RenderFrameState,
  lod: "macro" | "compact" | "full",
  visLeftWorld: number,
): void {
  const {
    camera,
    theme,
    selectedId,
    effectiveSelectedId,
    recentToggledId,
    hoveredNodeId,
    hoveredTarget,
    focusedSystemId,
    enteringNodeIds,
    enteringOpacity,
  } = state;
  const isDomain = Boolean(n.meta.isDomain);
  const isOtherOrg = Boolean(n.meta.isOtherOrg);
  const domainDepth = n.meta.domainDepth ?? 0;
  const isSubDomain = isDomain && domainDepth > 0;
  const isUnit = Boolean(n.meta.isUnit);
  const isUnmappedSystem = !isDomain && !isUnit && n.meta.mapped === false;
  const isSelected = selectedId === n.id || effectiveSelectedId === n.id;
  const isRecentToggle = recentToggledId === n.id;
  const isHovered =
    hoveredNodeId === n.id ||
    (hoveredTarget?.kind === "container-header" && hoveredTarget.nodeId === n.id) ||
    (hoveredTarget?.kind === "action-btn" && hoveredTarget.nodeId === n.id) ||
    (hoveredTarget?.kind === "dock-pill" && hoveredTarget.nodeId === n.id);
  const isActive = isSelected || isRecentToggle || isHovered;

  const rx = isSubDomain ? 15 : isDomain ? 20 : isUnit ? 9 : 12;
  const nodeAlpha = enteringNodeIds.has(n.id) ? enteringOpacity : 1;
  const headerH = containerHeaderHeight(n);

  ctx.save();
  ctx.globalAlpha = nodeAlpha;

  // Subtle depth shadow on System boards so Systems physically lift off Domain/Sub-domain territories
  if (!isDomain && !isUnit && lod !== "macro") {
    roundRectPath(ctx, n.x, n.y + (theme.isDark ? 2.5 : 2), n.width, n.height, rx);
    ctx.fillStyle = theme.isDark ? "rgba(0, 0, 0, 0.34)" : "rgba(15, 23, 42, 0.055)";
    ctx.fill();
  }

  // 4-Tier Container Elevation Fill:
  // 1. Domain: Indigo territory wash
  // 2. Sub-domain: Teal nested zone wash (distinct hue from Domain!)
  // 3. System: Opaque elevated chassis board (masks dot grid so internal cards group unmistakably)
  // 4. Service Group (Unit): Recessed internal cluster well
  roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
  if (isOtherOrg) {
    ctx.fillStyle = isSubDomain ? theme.canvasOtherOrgSubdomainBg : theme.canvasOtherOrgBg;
    ctx.fill();
  } else if (isSubDomain) {
    ctx.fillStyle = theme.canvasSubdomainBg;
    ctx.fill();
  } else if (isDomain) {
    ctx.fillStyle = theme.canvasDomainBg;
    ctx.fill();
  } else if (isUnit) {
    ctx.fillStyle = theme.canvasUnitBg;
    ctx.fill();
  } else {
    ctx.fillStyle = theme.canvasSystemBg;
    ctx.fill();
  }

  // Header band + bottom divider (zero ctx.clip!)
  if (n.height > headerH + 16) {
    if (isDomain) {
      if (lod !== "macro") {
        ctx.globalAlpha = nodeAlpha * (theme.isDark ? 0.85 : 0.9);
        ctx.fillStyle = isOtherOrg
          ? theme.skySoft
          : isSubDomain
            ? theme.tealSoft
            : theme.accentSoft;
        topRoundedRectPath(ctx, n.x, n.y, n.width, headerH, rx);
        ctx.fill();
      }
    } else if (!isUnit) {
      // Solid elevated header bar on expanded System frames
      ctx.globalAlpha = nodeAlpha * (theme.isDark ? 0.92 : 0.95);
      ctx.fillStyle = theme.canvasSystemHeaderBg;
      topRoundedRectPath(ctx, n.x, n.y, n.width, headerH, rx);
      ctx.fill();

      // Left semantic accent stripe in System header bar
      ctx.globalAlpha = nodeAlpha * 0.95;
      ctx.fillStyle = isOtherOrg ? theme.sky : isUnmappedSystem ? theme.amber : theme.accent;
      leftRoundedStripePath(ctx, n.x, n.y, 4, headerH, rx, true);
      ctx.fill();
    } else if (lod !== "macro") {
      // Subtle recessed header band on expanded Service Groups
      ctx.globalAlpha = nodeAlpha * 0.55;
      ctx.fillStyle = theme.violetSoft;
      topRoundedRectPath(ctx, n.x, n.y, n.width, headerH, rx);
      ctx.fill();
    }

    // Crisp hairline divider beneath header (skipped at macro fit-all zoom to save GPU strokes)
    if (lod !== "macro") {
      ctx.globalAlpha = nodeAlpha * (isDomain ? 0.85 : 1);
      ctx.strokeStyle = isOtherOrg
        ? theme.skyBorder
        : isSubDomain
          ? theme.tealBorder
          : isDomain
            ? theme.accentSoft
            : isUnit
              ? theme.violetBorder
              : theme.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(n.x + 1, n.y + headerH + 0.5);
      ctx.lineTo(n.x + n.width - 1, n.y + headerH + 0.5);
      ctx.stroke();
    }
    ctx.globalAlpha = nodeAlpha;
  }

  // Selection / toggle outer halo (no shadowBlur!)
  if (isSelected || isRecentToggle) {
    ctx.save();
    ctx.globalAlpha = nodeAlpha * 0.26;
    ctx.strokeStyle = isSubDomain && !isOtherOrg ? theme.teal : theme.accent;
    ctx.lineWidth = isRecentToggle ? 6.5 : 5;
    ctx.setLineDash([]);
    roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
    ctx.stroke();
    ctx.restore();
  }

  // 4-Tier Container Border Grammar (Hue + Weight + Dash Pattern):
  // 1. Domain: Solid 2.1px Indigo architectural territory border
  // 2. Sub-domain: Long-dashed [10, 5] 1.8px Teal nested zone border
  // 3. System: Crisp solid 1.75px high-contrast chassis border ([6, 4] amber/sky when unscanned/other-org)
  // 4. Service Group (Unit): Short-dashed [4, 3] 1.4px Violet internal cluster border
  let strokeColor = theme.borderStrong;
  let strokeAlpha = 1;
  let strokeWidth = 1.75;
  let dash: number[] = [];

  if (isSelected || isRecentToggle) {
    strokeColor = isSubDomain && !isOtherOrg ? theme.teal : theme.accent;
    strokeAlpha = 0.98;
    strokeWidth = 2.4;
    dash = isOtherOrg || isUnmappedSystem ? [6, 4] : isSubDomain ? [10, 5] : isUnit ? [4, 3] : [];
  } else if (isHovered) {
    strokeColor = isSubDomain && !isOtherOrg ? theme.teal : isUnit ? theme.violet : theme.accent;
    strokeAlpha = 0.9;
    strokeWidth = 2.1;
    dash = isOtherOrg || isUnmappedSystem ? [6, 4] : isSubDomain ? [10, 5] : isUnit ? [4, 3] : [];
  } else if (isOtherOrg) {
    strokeColor = theme.sky;
    strokeAlpha = 0.68;
    strokeWidth = isDomain ? 1.8 : 1.6;
    dash = isSubDomain ? [10, 5] : [6, 4];
  } else if (isSubDomain) {
    strokeColor = theme.teal;
    strokeAlpha = theme.isDark ? 0.62 : 0.56;
    strokeWidth = 1.8;
    dash = [10, 5];
  } else if (isDomain) {
    strokeColor = theme.accent;
    strokeAlpha = theme.isDark ? 0.54 : 0.46;
    strokeWidth = 2.1;
    dash = [];
  } else if (isUnit) {
    strokeColor = theme.violet;
    strokeAlpha = theme.isDark ? 0.55 : 0.48;
    strokeWidth = 1.4;
    dash = [4, 3];
  } else if (isUnmappedSystem) {
    strokeColor = theme.amberBorder;
    strokeAlpha = 0.95;
    strokeWidth = 1.65;
    dash = [6, 4];
  } else {
    strokeColor = theme.isDark ? "rgba(226, 232, 240, 0.28)" : "rgba(15, 23, 42, 0.24)";
    strokeAlpha = 1;
    strokeWidth = 1.75;
    dash = [];
  }

  ctx.save();
  ctx.globalAlpha = nodeAlpha * strokeAlpha;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = strokeWidth;
  ctx.setLineDash(dash);
  roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
  ctx.stroke();
  ctx.restore();
  ctx.setLineDash([]);

  // Below zoom 0.38, multi-tier screen-space headers render crisp 10.5–11.5px titles on every
  // Domain, Sub-domain, System, and Service Group; cross-fade smoothly into world-space headers over 0.38..0.44.
  if (camera.zoom < 0.38) {
    ctx.restore();
    return;
  }

  const worldHeaderAlpha =
    camera.zoom >= 0.44 ? 1 : Math.max(0, Math.min(1, (camera.zoom - 0.38) / 0.06));
  ctx.globalAlpha = nodeAlpha * worldHeaderAlpha;

  // Compact & Full LOD world-space container headers (with horizontal viewport sticky clamping!)
  const buttons = lod === "full" ? getContainerHeaderButtons(n, focusedSystemId) : [];
  const basePadX = isDomain ? (isSubDomain ? 14 : 16) : 14;
  const buttonsLeftEdge =
    buttons.length > 0 ? buttons[0]!.x - 10 : n.x + n.width - basePadX;

  const stickyStartX = Math.max(
    n.x + basePadX,
    Math.min(Math.max(n.x + basePadX, buttonsLeftEdge - 160), visLeftWorld + 14),
  );

  if (isDomain) {
    const centerY = n.y + headerH / 2;
    let cursorX = stickyStartX;

    const tierLabel = isOtherOrg
      ? isSubDomain
        ? "OTHER ORG · SUB-DOMAIN"
        : "OTHER ORG · DOMAIN"
      : isSubDomain
        ? "SUB-DOMAIN"
        : "DOMAIN";
    const chipFill = isOtherOrg ? theme.skySoft : isSubDomain ? theme.tealSoft : theme.accentSoft;
    const chipBorder = isOtherOrg ? theme.skyBorder : isSubDomain ? theme.tealBorder : theme.borderStrong;
    const chipText = isOtherOrg ? theme.sky : isSubDomain ? theme.teal : theme.accent;

    if (buttonsLeftEdge - cursorX >= 150) {
      const chipW = drawTierBadgeChip(
        ctx,
        cursorX,
        centerY,
        tierLabel,
        chipFill,
        chipBorder,
        chipText,
        theme.fontSans,
      );
      cursorX += chipW + 9;
    } else {
      drawVectorIcon(ctx, "domain", cursorX, centerY - 6, 12, chipText);
      cursorX += 18;
    }

    const titleFont = `700 ${isSubDomain ? 12 : 12.5}px ${theme.fontSans}`;
    const titleUpper = n.meta.title.toUpperCase();
    const availForTitle = Math.max(24, buttonsLeftEdge - cursorX);
    const titleText = truncateText(ctx, titleUpper, availForTitle, titleFont);

    ctx.font = titleFont;
    ctx.fillStyle = theme.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(titleText, cursorX, centerY + 0.5);
    cursorX += ctx.measureText(titleText).width + 10;

    const metaParts: string[] = [];
    if (n.meta.subtitle) metaParts.push(n.meta.subtitle);
    if (isSubDomain && n.meta.parentTitle && n.width >= 520) {
      metaParts.push(`in ${n.meta.parentTitle}`);
    }
    const metaSummary = metaParts.join("  ·  ");
    if (metaSummary && cursorX + 36 <= buttonsLeftEdge) {
      const subFont = `500 11px ${theme.fontSans}`;
      const subText = truncateText(ctx, metaSummary, buttonsLeftEdge - cursorX, subFont);
      ctx.font = subFont;
      ctx.fillStyle = theme.textMuted;
      ctx.textAlign = "left";
      ctx.fillText(subText, cursorX, centerY + 0.5);
    }
  } else {
    // Expanded System or Service Group header
    const topCenterY = isUnit && n.meta.docked?.length ? n.y + 19 : n.y + headerH / 2;
    let cursorX = isUnit ? n.x + basePadX : stickyStartX;

    const tierLabel = isUnit
      ? "GROUP"
      : isOtherOrg
        ? "OTHER ORG · SYSTEM"
        : isUnmappedSystem
          ? "UNSCANNED · SYSTEM"
          : "SYSTEM";
    const chipFill = isUnit
      ? theme.violetSoft
      : isOtherOrg
        ? theme.skySoft
        : isUnmappedSystem
          ? theme.amberSoft
          : theme.accentSoft;
    const chipBorder = isUnit
      ? theme.violetBorder
      : isOtherOrg
        ? theme.skyBorder
        : isUnmappedSystem
          ? theme.amberBorder
          : theme.borderStrong;
    const chipText = isUnit
      ? theme.violet
      : isOtherOrg
        ? theme.sky
        : isUnmappedSystem
          ? theme.amber
          : theme.accent;

    if (buttonsLeftEdge - cursorX >= 145) {
      const chipW = drawTierBadgeChip(
        ctx,
        cursorX,
        topCenterY,
        tierLabel,
        chipFill,
        chipBorder,
        chipText,
        theme.fontSans,
        isUnit,
      );
      cursorX += chipW + 8;
    } else {
      const iconSize = isUnit ? 13 : 14;
      drawVectorIcon(
        ctx,
        isUnit ? "unit" : "system",
        cursorX,
        topCenterY - iconSize / 2,
        iconSize,
        chipText,
      );
      cursorX += iconSize + 7;
    }

    const titleFont = `700 ${isUnit ? 13 : 14}px ${theme.fontSans}`;
    const maxTitleW = Math.max(28, buttonsLeftEdge - cursorX);
    const titleText = truncateText(ctx, n.meta.title, maxTitleW, titleFont);

    ctx.font = titleFont;
    ctx.fillStyle = theme.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(titleText, cursorX, topCenterY + 0.5);
    cursorX += ctx.measureText(titleText).width + 10;

    // Show component/data count + parent Sub-domain/Domain context right in the System header!
    const detailParts: string[] = [];
    if (isUnit && n.meta.badge) {
      detailParts.push(n.meta.badge);
    } else if (!isUnit && n.meta.countText) {
      detailParts.push(n.meta.countText);
    }
    if (!isUnit && n.meta.parentTitle && n.width >= 540) {
      detailParts.push(`in ${n.meta.parentTitle}`);
    }
    const detailStr = detailParts.join("  ·  ");
    if (detailStr && cursorX + 36 <= buttonsLeftEdge) {
      const metaFont = `500 11px ${theme.fontSans}`;
      const metaText = truncateText(ctx, detailStr, buttonsLeftEdge - cursorX, metaFont);
      ctx.font = metaFont;
      ctx.fillStyle = theme.textMuted;
      ctx.textAlign = "left";
      ctx.fillText(metaText, cursorX, topCenterY + 0.5);
    }

    if (isUnit && n.meta.docked?.length) {
      const pills = getUnitHeaderDockedPillRects(n);
      for (const pill of pills) {
        const pillSelected = selectedId === pill.item.id;
        const pillHovered =
          hoveredTarget?.kind === "dock-pill" &&
          hoveredTarget.nodeId === n.id &&
          hoveredTarget.itemId === pill.item.id;
        drawDockPill(ctx, pill, pillSelected, pillHovered, theme, true);
      }
    }
  }

  for (const btn of buttons) {
    const btnHovered =
      hoveredTarget?.kind === "action-btn" &&
      hoveredTarget.nodeId === n.id &&
      hoveredTarget.action === btn.action;
    drawActionButton(ctx, btn, btnHovered, theme, false, isActive);
  }

  ctx.restore();
}

export interface NodeVisualStyle {
  readonly fill: string;
  readonly borderColor: string;
  readonly dash: readonly number[];
  readonly kindColor: string;
  readonly accentColor: string;
  readonly badgeFill: string;
  readonly badgeText: string;
}

export function resolveNodeVisualStyle(
  meta: GraphNodeMeta,
  theme: MapThemeTokens,
): NodeVisualStyle {
  let fill = theme.cardElevatedBg;
  let borderColor = theme.borderStrong;
  let dash: readonly number[] = [];
  let kindColor = theme.textMuted;
  let accentColor = theme.accent;
  let badgeFill = theme.surfaceMuted;
  let badgeText = theme.textMuted;

  if (meta.kind === "domain") {
    const isSubDomain = (meta.domainDepth ?? 0) > 0;
    if (meta.isOtherOrg) {
      fill = theme.cardOtherOrgBg;
      borderColor = theme.skyBorder;
      dash = isSubDomain ? [8, 4] : [6, 4];
      kindColor = theme.sky;
      accentColor = theme.sky;
      badgeFill = theme.skySoft;
      badgeText = theme.sky;
    } else if (isSubDomain) {
      fill = theme.canvasSubdomainBg;
      borderColor = theme.teal;
      dash = [8, 4];
      kindColor = theme.teal;
      accentColor = theme.teal;
      badgeFill = theme.tealSoft;
      badgeText = theme.teal;
    } else {
      fill = theme.canvasDomainBg;
      borderColor = theme.accent;
      kindColor = theme.accent;
      accentColor = theme.accent;
      badgeFill = theme.accentSoft;
      badgeText = theme.accent;
    }
  } else if (meta.kind === "external") {
    if (meta.externalBoundary === "third_party") {
      fill = theme.cardExternalBg;
      borderColor = theme.plumBorder;
      dash = [5, 4];
      kindColor = theme.plum;
      accentColor = theme.plum;
      badgeFill = theme.plumSoft;
      badgeText = theme.plum;
    } else if (meta.externalBoundary === "internal_unmapped") {
      fill = theme.cardInternalEdgeBg;
      borderColor = theme.orangeBorder;
      dash = [5, 4];
      kindColor = theme.orange;
      accentColor = theme.orange;
      badgeFill = theme.orangeSoft;
      badgeText = theme.orange;
    } else {
      fill = theme.cardUnclassifiedBg;
      borderColor = theme.slateBorder;
      dash = [3, 3];
      kindColor = theme.slate;
      accentColor = theme.slate;
      badgeFill = theme.slateSoft;
      badgeText = theme.slate;
    }
  } else if (meta.kind === "unit") {
    fill = theme.cardElevatedBg;
    borderColor = theme.violetBorder;
    dash = [4, 3];
    kindColor = theme.violet;
    accentColor = theme.violet;
    badgeFill = theme.violetSoft;
    badgeText = theme.violet;
  } else if (meta.kind === "system") {
    if (meta.isOtherOrg) {
      fill = theme.cardOtherOrgBg;
      borderColor = theme.skyBorder;
      dash = meta.mapped === false ? [5, 4] : [];
      kindColor = theme.sky;
      accentColor = theme.sky;
      badgeFill = theme.skySoft;
      badgeText = theme.sky;
    } else if (meta.mapped === false) {
      fill = theme.cardStubBg;
      borderColor = theme.amberBorder;
      dash = [5, 4];
      kindColor = theme.amber;
      accentColor = theme.amber;
      badgeFill = theme.amberSoft;
      badgeText = theme.amber;
    } else {
      kindColor = theme.accent;
      accentColor = theme.accent;
    }
  } else if (meta.kind === "app") {
    kindColor = theme.sky;
    accentColor = theme.sky;
    badgeFill = theme.skySoft;
    badgeText = theme.sky;
  } else if (meta.kind === "service") {
    kindColor = theme.accent;
    accentColor = theme.accent;
  } else if (meta.kind === "module") {
    kindColor = theme.slate;
    accentColor = theme.slate;
  } else if (meta.kind === "store") {
    fill = theme.cardStoreBg;
    borderColor = theme.tealBorder;
    kindColor = theme.teal;
    accentColor = theme.teal;
  } else if (meta.kind === "unassigned") {
    fill = theme.cardStoreBg;
    borderColor = theme.tealBorder;
    dash = [5, 4];
    kindColor = theme.teal;
    accentColor = theme.teal;
    badgeFill = theme.amberSoft;
    badgeText = theme.amber;
  } else if (meta.kind === "topic") {
    fill = theme.cardTopicBg;
    borderColor = theme.violetBorder;
    kindColor = theme.violet;
    accentColor = theme.violet;
  }

  if (meta.diffKind === "added") {
    fill = theme.emeraldSoft;
    borderColor = theme.emerald;
    accentColor = theme.emerald;
  } else if (meta.diffKind === "modified") {
    fill = theme.amberSoft;
    borderColor = theme.amber;
    accentColor = theme.amber;
  }

  return { fill, borderColor, dash, kindColor, accentColor, badgeFill, badgeText };
}

export function kindLabelText(meta: PositionedNode["meta"]): string {
  if (meta.kind === "unit") return "SERVICE GROUP";
  if (meta.kind === "domain") {
    const isSub = (meta.domainDepth ?? 0) > 0;
    if (meta.isOtherOrg) return isSub ? "OTHER ORG SUB-DOMAIN" : "OTHER ORG DOMAIN";
    return isSub ? "SUB-DOMAIN" : "DOMAIN";
  }
  if (meta.kind === "system") {
    if (meta.isOtherOrg) return "OTHER ORG SYSTEM";
    if (meta.mapped === false) return "UNSCANNED SYSTEM";
    return "SYSTEM";
  }
  if (meta.kind === "external") {
    if (meta.externalBoundary === "third_party") return "3RD PARTY";
    if (meta.externalBoundary === "internal_unmapped") return "INTERNAL EDGE";
    return "UNCLASSIFIED";
  }
  return meta.kind.toUpperCase();
}

function renderLeafCard(
  ctx: CanvasRenderingContext2D,
  n: PositionedNode,
  state: RenderFrameState,
  lod: "macro" | "compact" | "full",
): void {
  const {
    theme,
    selectedId,
    effectiveSelectedId,
    focusedSystemId,
    recentToggledId,
    hoveredNodeId,
    hoveredTarget,
    spotlightNodeSet,
    egoSet,
    dimStrength,
    enteringNodeIds,
    enteringOpacity,
  } = state;

  const isEgoDimmed = egoSet !== null && !egoSet.has(n.id);
  const isSpotlightDimmed = spotlightNodeSet !== null && !spotlightNodeSet.has(n.id);
  const dimAlpha = Math.min(
    isEgoDimmed ? 0.22 : 1,
    isSpotlightDimmed ? lerp(1, 0.22, dimStrength) : 1,
  );
  const enterAlpha = enteringNodeIds.has(n.id) ? enteringOpacity : 1;
  const totalAlpha = dimAlpha * enterAlpha;

  const hasSelectedDocked = Boolean(n.meta.docked?.some((d) => d.id === selectedId));
  const isSelected = selectedId === n.id || effectiveSelectedId === n.id || hasSelectedDocked;
  const isRecentToggle = recentToggledId === n.id;
  const isHovered =
    hoveredNodeId === n.id ||
    (hoveredTarget?.kind === "node" && hoveredTarget.nodeId === n.id) ||
    (hoveredTarget?.kind === "dock-pill" && hoveredTarget.nodeId === n.id) ||
    (hoveredTarget?.kind === "action-btn" && hoveredTarget.nodeId === n.id);

  const isActive = isSelected || isRecentToggle || isHovered;

  // Determine card fill & border style
  const visual = resolveNodeVisualStyle(n.meta, theme);
  const fill = visual.fill;
  const dash = visual.dash;
  let borderColor = visual.borderColor;

  if (isActive) {
    borderColor = theme.accent;
  }

  ctx.save();
  ctx.globalAlpha = totalAlpha;

  const rx = 10;

  // Macro LOD: high-signal color-coded architectural block (zero ctx.clip!)
  if (lod === "macro") {
    const screenW = n.width * state.camera.zoom;
    const screenH = n.height * state.camera.zoom;

    if (screenH < 14) {
      // Ultra-zoomed-out fast rect path (avoids bezier tessellation across 1,000+ sub-14px cards)
      ctx.fillStyle = fill;
      ctx.fillRect(n.x, n.y, n.width, n.height);

      ctx.fillStyle = visual.accentColor;
      ctx.globalAlpha = totalAlpha * 0.88;
      ctx.fillRect(n.x, n.y, 5, n.height);
      ctx.globalAlpha = totalAlpha;

      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      ctx.strokeStyle = borderColor;
      if (dash.length > 0) ctx.setLineDash([...dash]);
      ctx.strokeRect(n.x, n.y, n.width, n.height);
      if (dash.length > 0) ctx.setLineDash([]);
    } else {
      roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
      ctx.fillStyle = fill;
      ctx.fill();

      // Left semantic role bar without ctx.clip()
      ctx.fillStyle = visual.accentColor;
      ctx.globalAlpha = totalAlpha * 0.88;
      leftRoundedStripePath(ctx, n.x, n.y, 5, n.height, rx);
      ctx.fill();
      ctx.globalAlpha = totalAlpha;

      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      ctx.strokeStyle = borderColor;
      if (dash.length > 0) ctx.setLineDash([...dash]);
      roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
      ctx.stroke();
      if (dash.length > 0) ctx.setLineDash([]);
    }

    if (screenW >= 40) {
      // Quantize macro font size to 4 discrete integers so glyph rasterization & wrapCache stay 100% hot during zoom
      const z = state.camera.zoom;
      const macroFontSize = z < 0.13 ? 24 : z < 0.16 ? 20 : z < 0.19 ? 17 : 15;
      const macroFont = `700 ${macroFontSize}px ${theme.fontSans}`;
      const lines = wrapTextTwoLines(ctx, n.meta.title, n.width - 24, macroFont);
      ctx.font = macroFont;
      ctx.fillStyle = theme.text;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (lines.length === 1) {
        ctx.fillText(lines[0]!, n.x + n.width / 2 + 2, n.y + n.height / 2);
      } else if (lines.length >= 2) {
        const lh = macroFontSize * 1.15;
        ctx.fillText(lines[0]!, n.x + n.width / 2 + 2, n.y + n.height / 2 - lh * 0.48);
        ctx.fillText(lines[1]!, n.x + n.width / 2 + 2, n.y + n.height / 2 + lh * 0.52);
      }
    }
    ctx.restore();
    return;
  }

  // Subtle selection / hover ring (zero shadowBlur!)
  if (isActive) {
    roundRectPath(ctx, n.x - 1.5, n.y - 1.5, n.width + 3, n.height + 3, rx + 1.5);
    ctx.strokeStyle = isRecentToggle
      ? "rgba(99, 102, 241, 0.30)"
      : isSelected
        ? "rgba(99, 102, 241, 0.28)"
        : "rgba(99, 102, 241, 0.18)";
    ctx.lineWidth = isRecentToggle ? 4.5 : isSelected ? 3.5 : 2.5;
    ctx.setLineDash([]);
    ctx.stroke();
  } else if (!theme.isDark) {
    // Crisp 1px subtle bottom depth edge in light mode matching --shadow-sm
    roundRectPath(ctx, n.x, n.y + 1.25, n.width, n.height, rx);
    ctx.fillStyle = "rgba(9, 9, 11, 0.045)";
    ctx.fill();
  }

  // Card surface + left semantic accent stripe + crisp border (zero ctx.clip!)
  roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
  ctx.fillStyle = fill;
  ctx.fill();

  ctx.fillStyle = visual.accentColor;
  ctx.globalAlpha = totalAlpha * (isActive ? 1 : 0.82);
  leftRoundedStripePath(ctx, n.x, n.y, 3.5, n.height, rx);
  ctx.fill();
  ctx.globalAlpha = totalAlpha;

  roundRectPath(ctx, n.x, n.y, n.width, n.height, rx);
  ctx.lineWidth = isActive ? 1.75 : 1.35;
  ctx.strokeStyle = borderColor;
  if (dash.length > 0) ctx.setLineDash([...dash]);
  ctx.stroke();
  ctx.setLineDash([]);

  const padLeft = 14;
  const padRight = 12;
  const contentW = n.width - padLeft - padRight;
  const compactLod = lod === "compact";

  // Header row (kind icon + label, optional badge + compact chevron)
  const headerY = compactLod ? n.y + 9 : n.y + 10;
  const headerCenterY = headerY + 9;
  const buttons = getLeafCardButtons(n, focusedSystemId, compactLod);

  let rightEdge = n.x + n.width - padRight;
  if (compactLod && buttons.length > 0) {
    const chevBtn = buttons[0]!;
    const btnHovered =
      hoveredTarget?.kind === "action-btn" &&
      hoveredTarget.nodeId === n.id &&
      hoveredTarget.action === chevBtn.action;
    drawActionButton(ctx, chevBtn, btnHovered, theme, false, isActive);
    rightEdge = chevBtn.x - 5;
  }

  const kindHeaderLabel = kindLabelText(n.meta);
  const badgeRedundantWithKind = Boolean(
    n.meta.badge && kindHeaderLabel.toLowerCase().includes(n.meta.badge.trim().toLowerCase()),
  );

  if (!compactLod && n.meta.badge && !badgeRedundantWithKind) {
    const badgeFont = `500 10px ${theme.fontSans}`;
    const maxBadgeW = Math.min(126, contentW * 0.52);
    const badgeText = truncateText(ctx, n.meta.badge, maxBadgeW - 14, badgeFont);
    if (badgeText) {
      ctx.font = badgeFont;
      const badgeW = ctx.measureText(badgeText).width + 14;
      const badgeH = 17;
      const badgeX = rightEdge - badgeW;
      const badgeY = headerCenterY - badgeH / 2;

      roundRectPath(ctx, badgeX, badgeY, badgeW, badgeH, 8.5);
      ctx.fillStyle = visual.badgeFill;
      ctx.fill();
      ctx.save();
      ctx.globalAlpha = totalAlpha * 0.7;
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.border;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = visual.badgeText;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, badgeX + badgeW / 2, headerCenterY + 0.5);
      rightEdge = badgeX - 6;
    }
  }

  // Kind icon + kind text
  drawVectorIcon(ctx, n.meta.kind, n.x + padLeft, headerCenterY - 5.5, 11.5, visual.kindColor);
  const kindFont = `700 9.5px ${theme.fontSans}`;
  const kindAvailW = Math.max(16, rightEdge - (n.x + padLeft + 15.5));
  const kindLabel = truncateText(ctx, kindLabelText(n.meta), kindAvailW, kindFont);
  ctx.font = kindFont;
  ctx.fillStyle = visual.kindColor;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(kindLabel, n.x + padLeft + 15.5, headerCenterY + 0.5);

  if (compactLod) {
    // Compact LOD: 2-line wrapped bold title so medium-zoom exploration is effortlessly legible
    const titleFont = `700 14.5px ${theme.fontSans}`;
    const lines = wrapTextTwoLines(ctx, n.meta.title, contentW, titleFont);
    ctx.font = titleFont;
    ctx.fillStyle = theme.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const startTitleY = headerY + 25;
    for (let i = 0; i < lines.length; i++) {
      const ly = startTitleY + i * 17.5;
      if (ly + 14 > n.y + n.height - 8) break;
      ctx.fillText(lines[i]!, n.x + padLeft, ly);
    }
    if (n.meta.countText && startTitleY + lines.length * 17.5 + 14 <= n.y + n.height - 8) {
      const countFont = `500 10.5px ${theme.fontSans}`;
      const countTxt = truncateText(ctx, n.meta.countText, contentW, countFont);
      ctx.font = countFont;
      ctx.fillStyle = theme.textFaint;
      ctx.fillText(countTxt, n.x + padLeft, n.y + n.height - 20);
    }
    ctx.restore();
    return;
  }

  // Full LOD: Docked pills & footer boundary
  const dockPills = getLeafDockedPillRects(n);
  const footerTop = n.y + n.height - 10 - 20;
  const contentBottom = dockPills.length > 0 ? dockPills[0]!.y - 8 : footerTop - 4;

  // Full LOD: Primary Title (supports up to 2 lines cleanly if title exceeds 1 line and space permits)
  const titleTop = headerY + 22;
  const titleFont = `650 13px ${theme.fontSans}`;
  const canWrapTitle = contentBottom - titleTop >= 32;
  const titleLines = canWrapTitle
    ? wrapTextTwoLines(ctx, n.meta.title, contentW, titleFont)
    : [truncateText(ctx, n.meta.title, contentW, titleFont)].filter(Boolean);

  ctx.font = titleFont;
  ctx.fillStyle = theme.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  let renderedTitleLines = 0;
  for (let i = 0; i < titleLines.length; i++) {
    const ly = titleTop + i * 15.5;
    if (ly + 13 > contentBottom + 2) break;
    ctx.fillText(titleLines[i]!, n.x + padLeft, ly);
    renderedTitleLines++;
  }

  // Full LOD: Subtitle (gracefully adapts below 1-line or 2-line title)
  if (n.meta.subtitle) {
    const subTop = titleTop + Math.max(1, renderedTitleLines) * 15.5 + 3.5;
    const lineHeight = 14.5;
    if (subTop + 11 <= contentBottom + 1) {
      const subFont = `400 11px ${theme.fontSans}`;
      const maxSubLines = renderedTitleLines >= 2 ? 1 : 2;
      const lines =
        maxSubLines === 1
          ? [truncateText(ctx, n.meta.subtitle, contentW, subFont)].filter(Boolean)
          : wrapTextTwoLines(ctx, n.meta.subtitle, contentW, subFont);
      ctx.font = subFont;
      ctx.fillStyle = theme.textMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      for (let i = 0; i < lines.length; i++) {
        const ly = subTop + i * lineHeight;
        if (ly + 11 > contentBottom + 2) break;
        ctx.fillText(lines[i]!, n.x + padLeft, ly);
      }
    }
  }

  if (dockPills.length > 0) {
    const sepY = dockPills[0]!.y - 5.5;
    ctx.save();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(n.x + padLeft, sepY);
    ctx.lineTo(n.x + n.width - padRight, sepY);
    ctx.stroke();
    ctx.restore();

    for (const pill of dockPills) {
      const pillSelected = selectedId === pill.item.id;
      const pillHovered =
        hoveredTarget?.kind === "dock-pill" &&
        hoveredTarget.nodeId === n.id &&
        hoveredTarget.itemId === pill.item.id;
      drawDockPill(ctx, pill, pillSelected, pillHovered, theme, false);
    }
  }

  // Full LOD: Footer (countText / clean slug + progressive Focus / Expand buttons)
  const footerCenterY = n.y + n.height - 10 - 10;
  let footerRightEdge = n.x + n.width - padRight;
  for (const btn of buttons) {
    const btnHovered =
      hoveredTarget?.kind === "action-btn" &&
      hoveredTarget.nodeId === n.id &&
      hoveredTarget.action === btn.action;
    drawActionButton(ctx, btn, btnHovered, theme, true, isActive);
    if (btn.x - 6 < footerRightEdge) footerRightEdge = btn.x - 6;
  }

  const hasCountText = Boolean(n.meta.countText);
  const footerLabelRaw = n.meta.countText ?? formatShortEntitySlug(n.id);
  const footerAvailW = Math.max(12, footerRightEdge - (n.x + padLeft));
  const footerFont = hasCountText
    ? `500 10.5px ${theme.fontSans}`
    : `400 10px ${theme.fontMono}`;
  const footerLabel = truncateText(ctx, footerLabelRaw, footerAvailW, footerFont);
  if (footerLabel) {
    ctx.font = footerFont;
    ctx.fillStyle = hasCountText ? theme.textMuted : theme.textFaint;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(footerLabel, n.x + padLeft, footerCenterY + 0.5);
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Main Frame Renderer
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Screen-Space Hierarchy Navigation (Sticky Breadcrumb + Multi-Tier Headers)
// ---------------------------------------------------------------------------

export type ContainerHierarchyTier = "domain" | "sub-domain" | "system" | "unit";

export interface StickyCrumbRect extends Rect2D {
  readonly nodeId: string;
  readonly node: PositionedNode;
  readonly tier: ContainerHierarchyTier;
  readonly tierTag: string;
  readonly title: string;
  readonly tooltip: string;
}

export interface ScreenHeaderPillRect extends Rect2D {
  readonly nodeId: string;
  readonly node: PositionedNode;
  readonly tier: ContainerHierarchyTier;
  readonly tierTag: string;
  readonly title: string;
  readonly metaSuffix: string;
  readonly alpha: number;
  readonly tooltip: string;
}

export interface ScreenNavigationLayout {
  readonly stickyBarRect: Rect2D | null;
  readonly stickyCrumbs: readonly StickyCrumbRect[];
  readonly headerPills: readonly ScreenHeaderPillRect[];
  readonly headerFadeAlpha: number;
}

function estimateSansTextWidth(text: string, fontSize: number, uppercase: boolean): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 32 || ch === 46 || ch === 58 || ch === 183) {
      units += 0.34;
    } else if (ch === 73 || ch === 105 || ch === 108 || ch === 49 || ch === 45) {
      units += 0.42;
    } else if (ch === 77 || ch === 87 || ch === 109 || ch === 119 || ch === 38) {
      units += 0.96;
    } else if (uppercase || (ch >= 65 && ch <= 90)) {
      units += 0.74;
    } else {
      units += 0.64;
    }
  }
  return Math.ceil(units * fontSize + 6);
}

function classifyContainerTier(n: PositionedNode): ContainerHierarchyTier {
  if (n.meta.isDomain) {
    return (n.meta.domainDepth ?? 0) > 0 ? "sub-domain" : "domain";
  }
  if (n.meta.isUnit) return "unit";
  return "system";
}

function compactDomainMetric(subtitle: string): string {
  if (!subtitle) return "";
  const sysMatch = /(\d+)\s+systems?/i.exec(subtitle);
  const subMatch = /(\d+)\s+sub-domains?/i.exec(subtitle);
  if (subMatch && sysMatch) return `${subMatch[1]} sub · ${sysMatch[1]} sys`;
  if (sysMatch) return `${sysMatch[1]} sys`;
  return "";
}

export function computeScreenNavigationLayout(
  viewportWidth: number,
  viewportHeight: number,
  camera: CameraState,
  containers: readonly PositionedNode[],
  selectedId: string | null,
  effectiveSelectedId: string | null,
  hoveredNodeId: string | null,
): ScreenNavigationLayout {
  if (viewportWidth < 180 || viewportHeight < 120 || containers.length === 0 || camera.zoom <= 0) {
    return { stickyBarRect: null, stickyCrumbs: [], headerPills: [], headerFadeAlpha: 0 };
  }

  const zoom = camera.zoom;
  const stickyTopY = 52;
  const stickyH = 26;
  const focalX = viewportWidth * 0.38;
  const focalY = Math.max(96, Math.min(viewportHeight * 0.4, 260));
  const minBottomY = Math.min(118, viewportHeight * 0.55);

  // 1. Identify strictly nested enclosing containers whose own top header has scrolled above MapTopBar
  const rawEnclosing: PositionedNode[] = [];
  for (let i = 0; i < containers.length; i++) {
    const n = containers[i]!;
    const sx = n.x * zoom + camera.x;
    const sy = n.y * zoom + camera.y;
    const sw = n.width * zoom;
    const sh = n.height * zoom;

    if (sy >= stickyTopY - 4 || sy + sh < minBottomY) continue;
    const coversFocalX = sx <= focalX && sx + sw >= focalX;
    const coversWideSpan =
      sw >= viewportWidth * 0.52 && sx < viewportWidth * 0.62 && sx + sw > viewportWidth * 0.22;
    if (!coversFocalX && !coversWideSpan) continue;
    if (sy > focalY) continue;

    rawEnclosing.push(n);
  }

  // Filter to a strict outer->inner spatial containment chain
  const chain: PositionedNode[] = [];
  for (let i = 0; i < rawEnclosing.length; i++) {
    const cand = rawEnclosing[i]!;
    if (chain.length === 0) {
      chain.push(cand);
      continue;
    }
    const prev = chain[chain.length - 1]!;
    const insidePrev =
      cand.x >= prev.x - 2 &&
      cand.y >= prev.y - 2 &&
      cand.x + cand.width <= prev.x + prev.width + 2 &&
      cand.y + cand.height <= prev.y + prev.height + 2;
    if (insidePrev) {
      chain.push(cand);
    } else if (
      cand.x * zoom + camera.x <= focalX &&
      (cand.x + cand.width) * zoom + camera.x >= focalX &&
      cand.width * cand.height < prev.width * prev.height
    ) {
      chain[chain.length - 1] = cand;
    }
  }

  const stickyCrumbs: StickyCrumbRect[] = [];
  const stickySet = new Set<string>();
  let stickyBarRect: Rect2D | null = null;

  if (chain.length > 0) {
    const maxBarW = Math.max(160, viewportWidth - 24);
    const perCrumbBudget = Math.max(96, Math.floor((maxBarW - 18 - (chain.length - 1) * 18) / chain.length));
    let curX = 18;

    for (let i = 0; i < chain.length; i++) {
      const n = chain[i]!;
      stickySet.add(n.id);
      const tier = classifyContainerTier(n);
      const tierTag =
        tier === "domain"
          ? n.meta.isOtherOrg
            ? "OTHER ORG"
            : "DOMAIN"
          : tier === "sub-domain"
            ? perCrumbBudget < 145
              ? "SUB"
              : "SUB-DOMAIN"
            : tier === "unit"
              ? "GROUP"
              : "SYSTEM";
      const displayTitle =
        tier === "domain" || tier === "sub-domain" ? n.meta.title.toUpperCase() : n.meta.title;
      const tagW = estimateSansTextWidth(tierTag, 8.5, true) + 8;
      const maxTitleW = Math.max(48, perCrumbBudget - tagW - 12);
      const estTitleW = Math.min(maxTitleW, estimateSansTextWidth(displayTitle, 11, tier !== "system" && tier !== "unit") + 6);
      const segW = tagW + 6 + estTitleW + 8;
      if (curX + segW > 12 + maxBarW && stickyCrumbs.length > 0) break;

      stickyCrumbs.push({
        nodeId: n.id,
        node: n,
        tier,
        tierTag,
        title: displayTitle,
        x: curX - 3,
        y: stickyTopY,
        width: segW,
        height: stickyH,
        tooltip: containerHeaderTooltip(n),
      });
      curX += segW + 16;
    }

    if (stickyCrumbs.length > 0) {
      const last = stickyCrumbs[stickyCrumbs.length - 1]!;
      stickyBarRect = {
        x: 12,
        y: stickyTopY,
        width: Math.min(maxBarW, last.x + last.width - 12 + 8),
        height: stickyH,
      };
    }
  }

  // 2. Multi-tier on-box screen-space headers (all containers for zoom < 0.44, plus off-top neighbors at zoom >= 0.44)
  const baseHeaderFadeAlpha =
    zoom <= 0.38 ? 1 : zoom >= 0.44 ? 0 : Math.max(0, Math.min(1, (0.44 - zoom) / 0.06));

  const placed: Rect2D[] = stickyBarRect ? [stickyBarRect] : [];
  const overlapsPlaced = (r: Rect2D): Rect2D | null => {
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!;
      if (
        r.x < p.x + p.width + 3 &&
        r.x + r.width + 3 > p.x &&
        r.y < p.y + p.height + 2 &&
        r.y + r.height + 2 > p.y
      ) {
        return p;
      }
    }
    return null;
  };

  // Prioritize active containers first, then outer->inner hierarchy tiers (domain -> sub-domain -> system -> unit)
  const indices: number[] = [];
  for (let i = 0; i < containers.length; i++) {
    if (!stickySet.has(containers[i]!.id)) indices.push(i);
  }
  const tierRank = (n: PositionedNode): number => {
    if (selectedId === n.id || effectiveSelectedId === n.id || hoveredNodeId === n.id) return 0;
    const t = classifyContainerTier(n);
    return t === "domain" ? 1 : t === "sub-domain" ? 2 : t === "system" ? 3 : 4;
  };
  indices.sort((a, b) => tierRank(containers[a]!) - tierRank(containers[b]!) || a - b);

  const headerPills: ScreenHeaderPillRect[] = [];

  for (let idx = 0; idx < indices.length; idx++) {
    const n = containers[indices[idx]!]!;
    const tier = classifyContainerTier(n);
    const isPriority =
      selectedId === n.id || effectiveSelectedId === n.id || hoveredNodeId === n.id;

    const sx = n.x * zoom + camera.x;
    const sy = n.y * zoom + camera.y;
    const sw = n.width * zoom;
    const sh = n.height * zoom;

    if (sx + sw < 14 || sx > viewportWidth - 14 || sy + sh < 18 || sy > viewportHeight - 14) {
      continue;
    }

    // At zoom >= 0.44, world-space headers are crisp when visible on-screen; only emit pinned pills for neighbors whose top edge scrolled above the top bar
    let pillAlpha = baseHeaderFadeAlpha;
    if (zoom >= 0.38 && sy < 46 && sy + sh >= 112 && sw >= 140) {
      const offTopAlpha = sy <= 34 ? 1 : (46 - sy) / 12;
      if (offTopAlpha > pillAlpha) pillAlpha = offTopAlpha;
    }
    if (pillAlpha <= 0.02) continue;

    // Progressive footprint thresholds per hierarchy tier
    if (!isPriority) {
      if (tier === "domain") {
        if (sw < 84 || sh < 32) continue;
      } else if (tier === "sub-domain") {
        if (sw < 84 || sh < 34) continue;
      } else if (tier === "system") {
        if (zoom < 0.085 || sw < 72 || sh < 34) continue;
      } else {
        if (zoom < 0.16 || sw < 96 || sh < 40) continue;
      }
    } else if (sw < 48 || sh < 24) {
      continue;
    }

    const clampedLeft = Math.max(sx + 5, 10);
    // Domain and Sub-domain banners can extend slightly past narrow 2-system columns (collision-checked below); Systems & Units stay strictly inside their box
    const naturalRight =
      tier === "domain"
        ? Math.max(sx + sw - 5, clampedLeft + 196)
        : tier === "sub-domain"
          ? Math.max(sx + sw - 5, clampedLeft + 168)
          : sx + sw - 5;
    const maxRight = Math.min(naturalRight, viewportWidth - 10);
    const availW = maxRight - clampedLeft;
    if (availW < 52) continue;

    let tierTag = "";
    if (tier === "domain") {
      tierTag = n.meta.isOtherOrg
        ? availW >= 150 ? "OTHER ORG" : "ORG"
        : availW >= 136 ? "DOMAIN" : availW >= 98 ? "DOM" : "";
    } else if (tier === "sub-domain") {
      tierTag = n.meta.isOtherOrg
        ? availW >= 150 ? "OTHER ORG" : "SUB"
        : availW >= 158 ? "SUB-DOMAIN" : availW >= 102 ? "SUB" : "";
    } else if (tier === "system") {
      tierTag =
        n.meta.mapped === false && !n.meta.isOtherOrg
          ? availW >= 156 ? "UNSCANNED" : availW >= 104 ? "STUB" : ""
          : availW >= 138 ? "SYSTEM" : availW >= 96 ? "SYS" : "";
    } else {
      tierTag = availW >= 128 ? "GROUP" : availW >= 92 ? "GRP" : "";
    }

    const displayTitle =
      tier === "domain" || tier === "sub-domain" ? n.meta.title.toUpperCase() : n.meta.title;
    const fontSize = tier === "domain" ? 11 : tier === "sub-domain" || tier === "system" ? 10.5 : 10;
    const pillH = tier === "domain" ? 21 : tier === "sub-domain" ? 20 : tier === "system" ? 19 : 18;

    const metaSuffix =
      (tier === "domain" || tier === "sub-domain") && availW >= 260
        ? compactDomainMetric(n.meta.subtitle)
        : "";

    const tagW = tierTag ? estimateSansTextWidth(tierTag, 8, true) + 8 : 8;
    const titleW = estimateSansTextWidth(displayTitle, fontSize, tier === "domain" || tier === "sub-domain");
    const suffixW = metaSuffix ? estimateSansTextWidth(` · ${metaSuffix}`, 9.5, false) : 0;
    const showSuffix = Boolean(metaSuffix) && availW >= tagW + 7 + titleW + suffixW + 12;
    const desiredW = tagW + 7 + titleW + (showSuffix ? suffixW : 0) + 10;
    const pillW = Math.max(52, Math.min(availW, desiredW));

    const rimOffset =
      tier === "domain" ? 11 : tier === "sub-domain" ? 10 : tier === "system" ? 5 : 4;
    const minSafeTop = stickyBarRect && clampedLeft < stickyBarRect.x + stickyBarRect.width + 8
      ? stickyBarRect.y + stickyBarRect.height + 5
      : 50;
    const idealTop = Math.round(sy - rimOffset);
    let topY = Math.max(idealTop, Math.min(sy + sh - pillH - 4, minSafeTop));
    if (topY + pillH > sy + sh - 2 || topY + pillH > viewportHeight - 8) continue;

    let rect: Rect2D = { x: clampedLeft, y: topY, width: pillW, height: pillH };
    const blocker = overlapsPlaced(rect);
    if (blocker) {
      // Allow a gentle downward nudge inside the container's top padding so top-left child headers clear parent headers
      const nudgedY = blocker.y + blocker.height + 3;
      const maxAllowedNudgeY = Math.min(sy + Math.max(8, sh * 0.18), sy + sh - pillH - 3, viewportHeight - pillH - 8);
      if (nudgedY <= maxAllowedNudgeY) {
        const nudgedRect: Rect2D = { x: clampedLeft, y: nudgedY, width: pillW, height: pillH };
        if (!overlapsPlaced(nudgedRect)) {
          rect = nudgedRect;
        } else {
          continue;
        }
      } else {
        continue;
      }
    }

    placed.push(rect);
    headerPills.push({
      nodeId: n.id,
      node: n,
      tier,
      tierTag,
      title: displayTitle,
      metaSuffix: showSuffix ? metaSuffix : "",
      alpha: pillAlpha,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      tooltip: containerHeaderTooltip(n),
    });
  }

  return { stickyBarRect, stickyCrumbs, headerPills, headerFadeAlpha: baseHeaderFadeAlpha };
}

function tierVisualPalette(
  n: PositionedNode,
  tier: ContainerHierarchyTier,
  theme: MapThemeTokens,
): {
  pillBg: string;
  pillBorder: string;
  tagBg: string;
  tagText: string;
  accentBar: string;
  titleColor: string;
} {
  if (n.meta.isOtherOrg) {
    return {
      pillBg: theme.isDark ? "#0d1f30" : "#f0f9ff",
      pillBorder: theme.skyBorder,
      tagBg: theme.skySoft,
      tagText: theme.sky,
      accentBar: theme.sky,
      titleColor: theme.text,
    };
  }
  if (tier === "domain") {
    return {
      pillBg: theme.isDark ? "#16192c" : "#eef2ff",
      pillBorder: theme.accent,
      tagBg: theme.accentSoft,
      tagText: theme.accent,
      accentBar: theme.accent,
      titleColor: theme.text,
    };
  }
  if (tier === "sub-domain") {
    return {
      pillBg: theme.isDark ? "#0f2224" : "#f0fdfa",
      pillBorder: theme.teal,
      tagBg: theme.tealSoft,
      tagText: theme.teal,
      accentBar: theme.teal,
      titleColor: theme.isDark ? "#ccfbf1" : "#0f766e",
    };
  }
  if (tier === "unit") {
    return {
      pillBg: theme.isDark ? "#191528" : "#f5f3ff",
      pillBorder: theme.violetBorder,
      tagBg: theme.violetSoft,
      tagText: theme.violet,
      accentBar: theme.violet,
      titleColor: theme.text,
    };
  }
  if (n.meta.mapped === false) {
    return {
      pillBg: theme.isDark ? "#221a0d" : "#fffbeb",
      pillBorder: theme.amberBorder,
      tagBg: theme.amberSoft,
      tagText: theme.amber,
      accentBar: theme.amber,
      titleColor: theme.text,
    };
  }
  return {
    pillBg: theme.canvasSystemHeaderBg,
    pillBorder: theme.isDark ? "rgba(226, 232, 240, 0.34)" : "rgba(15, 23, 42, 0.24)",
    tagBg: theme.accentSoft,
    tagText: theme.accent,
    accentBar: theme.accent,
    titleColor: theme.text,
  };
}

function renderLandmarkOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: RenderFrameState,
): void {
  const {
    camera,
    theme,
    containers,
    selectedId,
    effectiveSelectedId,
    hoveredNodeId,
    hoveredTarget,
    enteringNodeIds,
    enteringOpacity,
  } = state;

  const nav = computeScreenNavigationLayout(
    width,
    height,
    camera,
    containers,
    selectedId,
    effectiveSelectedId,
    hoveredNodeId,
  );

  // 1. Multi-tier on-box screen-space headers (Domain / Sub-domain / System / Service Group)
  if (nav.headerPills.length > 0) {
    for (let i = 0; i < nav.headerPills.length; i++) {
      const p = nav.headerPills[i]!;
      if (p.alpha <= 0.02) continue;
      const n = p.node;
      const isSelected =
        selectedId === n.id ||
        effectiveSelectedId === n.id ||
        hoveredNodeId === n.id ||
        (hoveredTarget?.kind === "container-header" && hoveredTarget.nodeId === n.id);
      const pal = tierVisualPalette(n, p.tier, theme);
      const enterAlpha = enteringNodeIds.has(n.id) ? enteringOpacity : 1;
      const rx = p.tier === "domain" || p.tier === "sub-domain" ? 6 : 5;

      ctx.save();
      ctx.globalAlpha = p.alpha * enterAlpha * 0.96;

      roundRectPath(ctx, p.x, p.y, p.width, p.height, rx);
      ctx.fillStyle = pal.pillBg;
      ctx.fill();

      ctx.lineWidth = isSelected ? 1.8 : p.tier === "domain" || p.tier === "sub-domain" ? 1.35 : 1.15;
      ctx.strokeStyle = isSelected ? pal.accentBar : pal.pillBorder;
      ctx.setLineDash(p.tier === "sub-domain" && !isSelected ? [6, 3] : []);
      ctx.stroke();
      ctx.setLineDash([]);

      const midY = p.y + p.height / 2;
      let cursorX = p.x + 6;

      if (p.tierTag) {
        const tagFont = `700 8px ${theme.fontSans}`;
        ctx.font = tagFont;
        const tagW = Math.ceil(ctx.measureText(p.tierTag).width + 8);
        const tagH = p.height - 6;
        if (cursorX + tagW + 24 <= p.x + p.width) {
          roundRectPath(ctx, cursorX, midY - tagH / 2, tagW, tagH, 3.5);
          ctx.fillStyle = pal.tagBg;
          ctx.fill();

          ctx.font = tagFont;
          ctx.fillStyle = pal.tagText;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(p.tierTag, cursorX + tagW / 2, midY + 0.5);
          cursorX += tagW + 6;
        }
      } else {
        ctx.fillStyle = pal.accentBar;
        ctx.beginPath();
        ctx.arc(cursorX + 2.5, midY, 2.5, 0, Math.PI * 2);
        ctx.fill();
        cursorX += 8;
      }

      const fontSize = p.tier === "domain" ? 11 : p.tier === "sub-domain" || p.tier === "system" ? 10.5 : 10;
      const titleFont = `700 ${fontSize}px ${theme.fontSans}`;
      const rightLimit = p.x + p.width - 6;
      const availForText = Math.max(16, rightLimit - cursorX);
      const titleStr = truncateText(ctx, p.title, availForText, titleFont);
      if (titleStr) {
        ctx.font = titleFont;
        ctx.fillStyle = pal.titleColor;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(titleStr, cursorX, midY + 0.5);
        cursorX += ctx.measureText(titleStr).width;

        if (p.metaSuffix && titleStr === p.title) {
          const sufFont = `500 9.5px ${theme.fontSans}`;
          const fullSuf = ` · ${p.metaSuffix}`;
          ctx.font = sufFont;
          if (ctx.measureText(fullSuf).width <= rightLimit - cursorX) {
            ctx.fillStyle = theme.textMuted;
            ctx.fillText(fullSuf, cursorX, midY + 0.5);
          }
        }
      }

      ctx.restore();
    }
  }

  // 2. All-zoom Sticky Viewport Hierarchy Breadcrumb Bar (when zoomed inside Domain / Sub-domain / System)
  if (nav.stickyBarRect && nav.stickyCrumbs.length > 0) {
    const bar = nav.stickyBarRect;
    ctx.save();
    ctx.globalAlpha = 0.97;

    roundRectPath(ctx, bar.x, bar.y, bar.width, bar.height, 7);
    ctx.fillStyle = theme.surface;
    ctx.fill();
    ctx.strokeStyle = theme.borderStrong;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([]);
    ctx.stroke();

    const midY = bar.y + bar.height / 2;

    for (let i = 0; i < nav.stickyCrumbs.length; i++) {
      const c = nav.stickyCrumbs[i]!;
      const pal = tierVisualPalette(c.node, c.tier, theme);
      const isHovered =
        hoveredNodeId === c.nodeId ||
        (hoveredTarget?.kind === "container-header" && hoveredTarget.nodeId === c.nodeId);
      const isSelected = selectedId === c.nodeId || effectiveSelectedId === c.nodeId;
      const isLast = i === nav.stickyCrumbs.length - 1;

      if (isHovered || isSelected) {
        roundRectPath(ctx, c.x + 1, c.y + 2, c.width - 2, c.height - 4, 5);
        ctx.fillStyle = pal.tagBg;
        ctx.fill();
      }

      let cx = c.x + 5;
      const tagFont = `700 8.5px ${theme.fontSans}`;
      ctx.font = tagFont;
      const tagW = Math.ceil(ctx.measureText(c.tierTag).width + 8);
      const tagH = 15;
      roundRectPath(ctx, cx, midY - tagH / 2, tagW, tagH, 3.5);
      ctx.fillStyle = pal.tagBg;
      ctx.fill();

      ctx.font = tagFont;
      ctx.fillStyle = pal.tagText;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(c.tierTag, cx + tagW / 2, midY + 0.5);
      cx += tagW + 6;

      const titleFont = `${isLast || isHovered || isSelected ? 700 : 600} 11px ${theme.fontSans}`;
      const maxTitleW = Math.max(20, c.x + c.width - 4 - cx);
      const titleStr = truncateText(ctx, c.title, maxTitleW, titleFont);
      ctx.font = titleFont;
      ctx.fillStyle = isHovered || isSelected ? pal.accentBar : isLast ? theme.text : theme.textMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(titleStr, cx, midY + 0.5);

      if (!isLast) {
        const sepX = c.x + c.width + 5;
        ctx.strokeStyle = theme.textFaint;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(sepX - 2, midY - 4);
        ctx.lineTo(sepX + 2, midY);
        ctx.lineTo(sepX - 2, midY + 4);
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

export function renderSystemMapFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  state: RenderFrameState,
): void {
  if (width <= 0 || height <= 0 || dpr <= 0 || state.camera.zoom <= 0) return;

  const {
    camera,
    theme,
    containers,
    leaves,
    edges,
    selectedId,
    effectiveSelectedId,
    hoveredNodeId,
    hoveredEdgeId,
    spotlightNodeSet,
    spotlightEdgeId,
    egoSet,
    dimStrength,
    edgeOpacity,
    labelsReady,
  } = state;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Background fill + screen-space dot grid
  ctx.fillStyle = theme.canvasBg;
  ctx.fillRect(0, 0, width, height);
  drawDotGrid(ctx, width, height, camera, theme);

  const visLeftWorld = -camera.x / camera.zoom;
  const margin = Math.max(60, 60 / camera.zoom);
  const visMinX = visLeftWorld - margin;
  const visMinY = -camera.y / camera.zoom - margin;
  const visMaxX = (width - camera.x) / camera.zoom + margin;
  const visMaxY = (height - camera.y) / camera.zoom + margin;

  const lod: "macro" | "compact" | "full" =
    camera.zoom < 0.22 ? "macro" : camera.zoom < 0.44 ? "compact" : "full";
  const isCompactLod = lod !== "full";

  const focusNodeId =
    hoveredNodeId ??
    (spotlightEdgeId
      ? null
      : effectiveSelectedId && !effectiveSelectedId.startsWith("edge:")
        ? effectiveSelectedId
        : null);

  ctx.save();
  ctx.translate(camera.x, camera.y);
  ctx.scale(camera.zoom, camera.zoom);

  // 1. Containers (back-to-front: outer domains before inner systems/units)
  for (let i = 0; i < containers.length; i++) {
    const n = containers[i]!;
    if (
      n.x + n.width < visMinX ||
      n.x > visMaxX ||
      n.y + n.height < visMinY ||
      n.y > visMaxY
    ) {
      continue;
    }
    renderContainer(ctx, n, state, lod, visLeftWorld);
  }

  // 2. Edges (batched base pass + active overlay pass)
  interface OverlayEdgeEntry {
    readonly pe: PreparedEdge;
    readonly geom: CachedEdgeGeom;
    readonly isEdgeSelected: boolean;
    readonly isEdgeHovered: boolean;
    readonly visibleCountLabel?: PositionedLabel;
    readonly inspectLabel?: PositionedLabel;
  }
  interface EdgeStrokeBatch {
    readonly stroke: string;
    readonly dash: readonly number[] | undefined;
    readonly lineWidth: number;
    readonly alpha: number;
    readonly geoms: CachedEdgeGeom[];
  }
  interface EdgeArrowBatch {
    readonly color: string;
    readonly alpha: number;
    // Flat 5-tuples: [tipX, tipY, ux, uy, size, ...]
    readonly data: number[];
  }
  interface EdgePillEntry {
    readonly label: PositionedLabel;
    readonly stroke: string;
    readonly dotColors?: readonly string[];
  }

  const overlayEdges: OverlayEdgeEntry[] = [];
  const showPassiveArrowheads = camera.zoom >= 0.15;
  const baseArrowSize = Math.min(10.5, Math.max(6.5, 4.5 / Math.max(0.35, camera.zoom)));

  if (edgeOpacity > 0.01) {
    const strokeBatches = new Map<string, EdgeStrokeBatch>();
    const arrowBatches = new Map<string, EdgeArrowBatch>();
    const pillEntries: EdgePillEntry[] = [];

    const macroEdgeScale =
      camera.zoom >= 0.32
        ? 1
        : Math.max(0.52, 0.52 + (Math.max(0, camera.zoom - 0.1) / 0.22) * 0.48);

    for (let i = 0; i < edges.length; i++) {
      const pe = edges[i]!;
      const { edge, edgeSelId, style, dotColors, countLabel, inspectLabel } = pe;
      if (edge.points.length < 2) continue;
      if (
        pe.maxX < visMinX ||
        pe.minX > visMaxX ||
        pe.maxY < visMinY ||
        pe.minY > visMaxY
      ) {
        continue;
      }

      const geom = getEdgeGeom(pe);
      const isEdgeSelected = selectedId === edgeSelId;
      const isEdgeHovered = hoveredEdgeId === edgeSelId;
      const isSpotlightEdge = spotlightEdgeId === edgeSelId;
      const isIncident =
        isSpotlightEdge ||
        isEdgeSelected ||
        isEdgeHovered ||
        Boolean(focusNodeId && (edge.from === focusNodeId || edge.to === focusNodeId));

      const passiveDimmed = Boolean((spotlightNodeSet !== null || spotlightEdgeId !== null) && !isIncident);
      const egoDimmed = egoSet !== null && !(egoSet.has(edge.from) && egoSet.has(edge.to));
      const dimmed = egoDimmed || passiveDimmed;
      const isActiveEdge = (isSpotlightEdge || isEdgeSelected || isEdgeHovered) && !dimmed;
      const visibleCountLabel =
        lod !== "macro" && labelsReady && (!isCompactLod || isIncident) ? countLabel : undefined;

      if (isActiveEdge) {
        overlayEdges.push({
          pe,
          geom,
          isEdgeSelected,
          isEdgeHovered,
          visibleCountLabel,
          inspectLabel: lod !== "macro" && labelsReady && isEdgeHovered ? inspectLabel : undefined,
        });
        continue;
      }

      const baseAlpha = isIncident
        ? 1
        : (edge.isBundle ? 0.62 : 0.48) * macroEdgeScale;
      let alpha = baseAlpha;
      if (egoDimmed) {
        alpha = 0.08;
      } else if (passiveDimmed) {
        alpha = lerp(baseAlpha, 0.08, dimStrength);
      }
      alpha *= edgeOpacity;
      if (alpha <= 0.01) continue;

      const qAlpha = Math.round(alpha * 50) / 50;
      const lineWidth = isIncident ? 2.4 : edge.isBundle ? 1.9 : 1.55;
      const strokeKey = `${style.stroke}|${style.dash ? style.dash[0] : 0}|${lineWidth}|${qAlpha}`;
      let sBatch = strokeBatches.get(strokeKey);
      if (!sBatch) {
        sBatch = { stroke: style.stroke, dash: style.dash, lineWidth, alpha: qAlpha, geoms: [geom] };
        strokeBatches.set(strokeKey, sBatch);
      } else {
        sBatch.geoms.push(geom);
      }

      if ((isIncident || showPassiveArrowheads) && (geom.hasEndArrow || geom.hasStartArrow)) {
        const arrowSz = isIncident ? baseArrowSize + 1 : baseArrowSize;
        const arrowKey = `${style.stroke}|${qAlpha}`;
        let aBatch = arrowBatches.get(arrowKey);
        if (!aBatch) {
          aBatch = { color: style.stroke, alpha: qAlpha, data: [] };
          arrowBatches.set(arrowKey, aBatch);
        }
        if (geom.hasEndArrow) {
          aBatch.data.push(geom.endTipX, geom.endTipY, geom.endUx, geom.endUy, arrowSz);
        }
        if (geom.hasStartArrow) {
          aBatch.data.push(geom.startTipX, geom.startTipY, geom.startUx, geom.startUy, arrowSz);
        }
      }

      if (visibleCountLabel && !dimmed) {
        pillEntries.push({ label: visibleCountLabel, stroke: style.stroke, dotColors });
      }
    }

    // Flush batched passive/incident strokes (~6-10 GPU draw calls total instead of 2,000+)
    if (strokeBatches.size > 0) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      let hadDash = false;
      for (const batch of strokeBatches.values()) {
        ctx.globalAlpha = batch.alpha;
        ctx.strokeStyle = batch.stroke;
        ctx.lineWidth = batch.lineWidth;
        if (batch.dash) {
          ctx.setLineDash([...batch.dash]);
          hadDash = true;
        } else if (hadDash) {
          ctx.setLineDash([]);
          hadDash = false;
        }
        ctx.beginPath();
        for (let i = 0; i < batch.geoms.length; i++) {
          appendEdgeSubpath(ctx, batch.geoms[i]!);
        }
        ctx.stroke();
      }
      if (hadDash) ctx.setLineDash([]);
      ctx.restore();
    }

    // Flush batched arrowheads (~5 GPU fill calls total)
    if (arrowBatches.size > 0) {
      ctx.save();
      for (const batch of arrowBatches.values()) {
        ctx.globalAlpha = batch.alpha;
        ctx.fillStyle = batch.color;
        ctx.beginPath();
        const d = batch.data;
        for (let i = 0; i < d.length; i += 5) {
          appendArrowSubpath(ctx, d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!, d[i + 4]!);
        }
        ctx.fill();
      }
      ctx.restore();
    }

    // Flush visible count pills
    if (pillEntries.length > 0) {
      ctx.save();
      ctx.globalAlpha = edgeOpacity;
      for (let i = 0; i < pillEntries.length; i++) {
        const p = pillEntries[i]!;
        drawEdgePill(
          ctx,
          p.label,
          theme.surface,
          p.stroke,
          1.25,
          p.stroke,
          theme.fontSans,
          p.dotColors,
        );
      }
      ctx.restore();
    }

    // Active / Hovered / Selected edge foreground overlay
    for (let i = 0; i < overlayEdges.length; i++) {
      const { pe, geom, isEdgeSelected, isEdgeHovered, visibleCountLabel, inspectLabel } = overlayEdges[i]!;
      const { style, dotColors } = pe;

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Soft halo (no shadowBlur!)
      ctx.globalAlpha = (isEdgeSelected ? 0.24 : 0.18) * edgeOpacity;
      ctx.strokeStyle = style.hoverStroke;
      ctx.lineWidth = isEdgeSelected ? 9 : 8;
      ctx.setLineDash([]);
      ctx.beginPath();
      appendEdgeSubpath(ctx, geom);
      ctx.stroke();

      // Crisp foreground path
      ctx.globalAlpha = edgeOpacity;
      ctx.strokeStyle = style.hoverStroke;
      ctx.lineWidth = isEdgeSelected ? 3.4 : isEdgeHovered ? 3 : 2.4;
      ctx.setLineDash(style.dash ? [...style.dash] : []);
      ctx.beginPath();
      appendEdgeSubpath(ctx, geom);
      ctx.stroke();
      ctx.setLineDash([]);

      if (geom.hasEndArrow || geom.hasStartArrow) {
        const activeArrowSz = Math.max(8, baseArrowSize + 1.5);
        ctx.fillStyle = style.hoverStroke;
        ctx.beginPath();
        if (geom.hasEndArrow) {
          appendArrowSubpath(ctx, geom.endTipX, geom.endTipY, geom.endUx, geom.endUy, activeArrowSz);
        }
        if (geom.hasStartArrow) {
          appendArrowSubpath(ctx, geom.startTipX, geom.startTipY, geom.startUx, geom.startUy, activeArrowSz);
        }
        ctx.fill();
      }

      if (inspectLabel) {
        drawEdgePill(
          ctx,
          inspectLabel,
          style.hoverStroke,
          theme.surface,
          1.5,
          "#ffffff",
          theme.fontSans,
        );
      } else if (visibleCountLabel) {
        drawEdgePill(
          ctx,
          visibleCountLabel,
          isEdgeSelected ? style.hoverStroke : theme.surface,
          style.hoverStroke,
          isEdgeSelected ? 2 : 1.25,
          isEdgeSelected ? "#ffffff" : style.hoverStroke,
          theme.fontSans,
          isEdgeSelected ? undefined : dotColors,
        );
      }

      ctx.restore();
    }
  }

  // 3. Leaf Node Cards
  for (let i = 0; i < leaves.length; i++) {
    const n = leaves[i]!;
    if (
      n.x + n.width < visMinX ||
      n.x > visMaxX ||
      n.y + n.height < visMinY ||
      n.y > visMaxY
    ) {
      continue;
    }
    renderLeafCard(ctx, n, state, lod);
  }

  ctx.restore();

  // 4. Cartographic Landmark Overlay (screen-space crisp region/system labels at macro/overview zoom)
  renderLandmarkOverlays(ctx, width, height, state);
}

// ---------------------------------------------------------------------------
// Spatial Hit-Tester
// ---------------------------------------------------------------------------

function pointInRect(px: number, py: number, rect: Rect2D): boolean {
  return (
    px >= rect.x &&
    px <= rect.x + rect.width &&
    py >= rect.y &&
    py <= rect.y + rect.height
  );
}

function pointInCenteredPill(px: number, py: number, label: PositionedLabel): boolean {
  const halfW = label.width / 2 + 2;
  const halfH = label.height / 2 + 2;
  return (
    px >= label.x - halfW &&
    px <= label.x + halfW &&
    py >= label.y - halfH &&
    py <= label.y + halfH
  );
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function leafNodeTooltip(n: PositionedNode): string {
  if (n.meta.isDomain) {
    return "Click to select & highlight relationships · Double-click to expand domain";
  }
  if (n.meta.isUnit) {
    return "Click to select & highlight relationships · Double-click to expand service group";
  }
  if (n.meta.kind === "system" && n.meta.expandable) {
    return "Click to select & highlight relationships · Double-click to expand system";
  }
  return "Click to select & highlight relationships · Double-click for full view";
}

function containerHeaderTooltip(n: PositionedNode): string {
  const lineagePrefix =
    n.meta.lineage && n.meta.lineage.length > 0
      ? `${n.meta.lineage.map((c) => c.title).join(" › ")} › `
      : "";
  if (n.meta.isDomain) {
    const tierName = (n.meta.domainDepth ?? 0) > 0 ? "Sub-domain" : "Domain";
    return `${tierName}: ${lineagePrefix}${n.meta.title} — Click to select & highlight relationships${n.meta.expandable ? " · Double-click to collapse" : ""}`;
  }
  if (n.meta.isUnit) {
    return `Service group: ${lineagePrefix}${n.meta.title} — Click to select · Double-click to collapse`;
  }
  return `System: ${lineagePrefix}${n.meta.title} (${n.id}) — Click to select · Double-click for full view`;
}

function edgeTooltip(edge: PositionedEdge): string {
  const arrowSym = edge.bidirectional ? "↔" : "→";
  if (edge.isBundle) {
    const breakdown = edge.kindCounts && edge.kindCounts.length > 0
      ? edge.kindCounts.map((kc) => formatEdgeKindCount(kc.kind, kc.count)).join(", ")
      : edge.kinds.join(", ");
    return `${edge.count ?? 1} connections (${breakdown}): ${edge.from} ${arrowSym} ${edge.to} — Click to inspect · Double-click to expand`;
  }
  return `${formatEdgeKindCount(edge.kind, edge.count ?? 1)}: ${edge.from} → ${edge.to} — Click to inspect${edge.canCollapse ? " · Double-click to group" : ""}`;
}

export function hitTestWorldPoint(
  worldX: number,
  worldY: number,
  state: HitTestInput,
): HitTarget {
  const zoom = Math.max(0.05, state.camera.zoom);
  const isMacroLod = zoom < 0.22;
  const isCompactLod = zoom < 0.44;
  const screenX = worldX * state.camera.zoom + state.camera.x;
  const screenY = worldY * state.camera.zoom + state.camera.y;

  const nav =
    state.viewportWidth && state.viewportHeight
      ? computeScreenNavigationLayout(
          state.viewportWidth,
          state.viewportHeight,
          state.camera,
          state.containers,
          state.selectedId,
          state.selectedId,
          null,
        )
      : null;

  // 0. Top-left Sticky Viewport Hierarchy Breadcrumb Bar (floats above canvas in HUD layer)
  if (nav && nav.stickyCrumbs.length > 0) {
    for (let i = nav.stickyCrumbs.length - 1; i >= 0; i--) {
      const crumb = nav.stickyCrumbs[i]!;
      if (pointInRect(screenX, screenY, crumb)) {
        return { kind: "container-header", nodeId: crumb.nodeId, tooltip: crumb.tooltip };
      }
    }
  }

  // 1. Leaf cards (front-to-back = reverse draw order)
  for (let i = state.leaves.length - 1; i >= 0; i--) {
    const node = state.leaves[i]!;
    if (!pointInRect(worldX, worldY, node)) continue;

    if (!isMacroLod) {
      const buttons = getLeafCardButtons(node, state.focusedSystemId, isCompactLod);
      for (let b = 0; b < buttons.length; b++) {
        const btn = buttons[b]!;
        if (pointInRect(worldX, worldY, btn)) {
          return { kind: "action-btn", nodeId: node.id, action: btn.action, tooltip: btn.tooltip };
        }
      }

      if (!isCompactLod) {
        const pills = getLeafDockedPillRects(node);
        for (let p = 0; p < pills.length; p++) {
          const pill = pills[p]!;
          if (pointInRect(worldX, worldY, pill)) {
            return { kind: "dock-pill", nodeId: node.id, itemId: pill.item.id, tooltip: pill.tooltip };
          }
        }
      }
    }

    return { kind: "node", nodeId: node.id, tooltip: leafNodeTooltip(node) };
  }

  // 1.5. Multi-tier screen-space container header pills (straddle top rims at zoom < 0.44)
  if (nav && nav.headerPills.length > 0) {
    for (let i = nav.headerPills.length - 1; i >= 0; i--) {
      const pill = nav.headerPills[i]!;
      if (pointInRect(screenX, screenY, pill)) {
        return { kind: "container-header", nodeId: pill.nodeId, tooltip: pill.tooltip };
      }
    }
  }

  // 2. Container headers (inner containers before outer domains = reverse draw order)
  for (let i = state.containers.length - 1; i >= 0; i--) {
    const node = state.containers[i]!;
    const headerH = containerHeaderHeight(node);
    if (
      worldX < node.x ||
      worldX > node.x + node.width ||
      worldY < node.y ||
      worldY > node.y + headerH
    ) {
      continue;
    }

    if (!isCompactLod) {
      const buttons = getContainerHeaderButtons(node, state.focusedSystemId);
      for (let b = 0; b < buttons.length; b++) {
        const btn = buttons[b]!;
        if (pointInRect(worldX, worldY, btn)) {
          return { kind: "action-btn", nodeId: node.id, action: btn.action, tooltip: btn.tooltip };
        }
      }
    }

    if (!isMacroLod) {
      const unitPills = getUnitHeaderDockedPillRects(node);
      for (let p = 0; p < unitPills.length; p++) {
        const pill = unitPills[p]!;
        if (pointInRect(worldX, worldY, pill)) {
          return { kind: "dock-pill", nodeId: node.id, itemId: pill.item.id, tooltip: pill.tooltip };
        }
      }
    }

    return { kind: "container-header", nodeId: node.id, tooltip: containerHeaderTooltip(node) };
  }

  // 3. Edges (overlay/active edges first, then base edges)
  const tol = Math.max(8, 10 / zoom);
  const tolSq = tol * tol;

  const isOverlayEdge = (pe: PreparedEdge): boolean =>
    pe.edgeSelId === state.spotlightEdgeId ||
    pe.edgeSelId === state.hoveredEdgeId ||
    pe.edgeSelId === state.selectedId;

  const testEdge = (pe: PreparedEdge): HitTarget | null => {
    const { edge, edgeSelId, countLabel, inspectLabel } = pe;
    if (edge.points.length < 2) return null;

    const isHovered = edgeSelId === state.hoveredEdgeId;
    if (!isMacroLod && state.labelsReady) {
      if (isHovered && inspectLabel && pointInCenteredPill(worldX, worldY, inspectLabel)) {
        return { kind: "edge", edgeSelId, edge, tooltip: edgeTooltip(edge) };
      }
      if (countLabel && pointInCenteredPill(worldX, worldY, countLabel)) {
        return { kind: "edge", edgeSelId, edge, tooltip: edgeTooltip(edge) };
      }
    }

    if (
      worldX < pe.minX - tol ||
      worldX > pe.maxX + tol ||
      worldY < pe.minY - tol ||
      worldY > pe.maxY + tol
    ) {
      return null;
    }

    for (let s = 0; s < edge.points.length - 1; s++) {
      const a = edge.points[s]!;
      const b = edge.points[s + 1]!;
      if (pointToSegmentDistSq(worldX, worldY, a.x, a.y, b.x, b.y) <= tolSq) {
        return { kind: "edge", edgeSelId, edge, tooltip: edgeTooltip(edge) };
      }
    }
    return null;
  };

  for (let i = state.edges.length - 1; i >= 0; i--) {
    const pe = state.edges[i]!;
    if (!isOverlayEdge(pe)) continue;
    const hit = testEdge(pe);
    if (hit) return hit;
  }

  for (let i = state.edges.length - 1; i >= 0; i--) {
    const pe = state.edges[i]!;
    if (isOverlayEdge(pe)) continue;
    const hit = testEdge(pe);
    if (hit) return hit;
  }

  return { kind: "background" };
}

// ---------------------------------------------------------------------------
// Canvas 2D Minimap Renderer
// ---------------------------------------------------------------------------

export function minimapNodeColor(n: PositionedNode, theme?: MapThemeTokens): string {
  if (n.meta.isDomain) {
    if (n.meta.isOtherOrg) return "rgba(2, 132, 199, 0.30)";
    if ((n.meta.domainDepth ?? 0) > 0) return "rgba(45, 212, 191, 0.24)";
    return "rgba(99, 102, 241, 0.20)";
  }
  if (n.isContainer) {
    if (n.meta.isOtherOrg) return "rgba(2, 132, 199, 0.26)";
    if (n.meta.isUnit) return "rgba(167, 139, 250, 0.22)";
    return "rgba(148, 163, 184, 0.28)";
  }
  switch (n.meta.kind) {
    case "app":
      return theme?.sky ?? "#0284c7";
    case "service":
      return theme?.accent ?? "#4f46e5";
    case "unit":
      return theme?.violet ?? "#7c3aed";
    case "domain":
      if (n.meta.isOtherOrg) return theme?.sky ?? "#0284c7";
      if ((n.meta.domainDepth ?? 0) > 0) return theme?.teal ?? "#0d9488";
      return theme?.accent ?? "#4f46e5";
    case "store":
    case "unassigned":
      return theme?.teal ?? "#0d9488";
    case "topic":
      return theme?.violet ?? "#7c3aed";
    case "external":
      if (n.meta.externalBoundary === "third_party") return theme?.plum ?? "#a21caf";
      if (n.meta.externalBoundary === "internal_unmapped") return theme?.orange ?? "#ea580c";
      return theme?.slate ?? "#64748b";
    case "system":
      if (n.meta.isOtherOrg) return theme?.sky ?? "#0284c7";
      if (n.meta.mapped === false) return theme?.amber ?? "#d97706";
      return theme?.accent ?? "#4f46e5";
    default:
      return theme?.slate ?? "#64748b";
  }
}

interface MinimapStaticLayer {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  dpr: number;
  boundsMinX: number;
  boundsMinY: number;
  boundsW: number;
  boundsH: number;
  containers: readonly PositionedNode[];
  leaves: readonly PositionedNode[];
  selectedId: string | null;
  isDark: boolean;
  accent: string;
}

let cachedMinimapLayer: MinimapStaticLayer | null = null;

function drawMinimapStaticNodes(
  targetCtx: CanvasRenderingContext2D,
  scale: number,
  offX: number,
  offY: number,
  containers: readonly PositionedNode[],
  leaves: readonly PositionedNode[],
  selectedId: string | null,
  theme: MapThemeTokens,
): void {
  // Containers
  for (let i = 0; i < containers.length; i++) {
    const n = containers[i]!;
    const x = n.x * scale + offX;
    const y = n.y * scale + offY;
    const w = Math.max(2, n.width * scale);
    const h = Math.max(2, n.height * scale);
    targetCtx.fillStyle = minimapNodeColor(n, theme);
    targetCtx.fillRect(x, y, w, h);
    if (selectedId === n.id) {
      targetCtx.strokeStyle = theme.accent;
      targetCtx.lineWidth = 1;
      targetCtx.strokeRect(x, y, w, h);
    }
  }

  // Leaf nodes
  for (let i = 0; i < leaves.length; i++) {
    const n = leaves[i]!;
    const x = n.x * scale + offX;
    const y = n.y * scale + offY;
    const w = Math.max(2.5, n.width * scale);
    const h = Math.max(2, n.height * scale);
    const isSel = selectedId === n.id || Boolean(n.meta.docked?.some((d) => d.id === selectedId));
    targetCtx.fillStyle = isSel ? theme.accent : minimapNodeColor(n, theme);
    targetCtx.fillRect(x, y, w, h);
  }
}

export function renderMinimap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  params: MinimapRenderParams,
): MinimapGeometry | null {
  const { bounds, camera, viewportWidth, viewportHeight, theme, containers, leaves, selectedId } = params;
  const pad = 8;
  if (
    width <= pad * 2 ||
    height <= pad * 2 ||
    dpr <= 0 ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    camera.zoom <= 0
  ) {
    return null;
  }

  const scale = Math.min((width - pad * 2) / bounds.width, (height - pad * 2) / bounds.height);
  const offX = (width - bounds.width * scale) / 2 - bounds.minX * scale;
  const offY = (height - bounds.height * scale) / 2 - bounds.minY * scale;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (typeof document !== "undefined" && typeof ctx.drawImage === "function") {
    const hit =
      cachedMinimapLayer !== null &&
      cachedMinimapLayer.width === width &&
      cachedMinimapLayer.height === height &&
      cachedMinimapLayer.dpr === dpr &&
      cachedMinimapLayer.boundsMinX === bounds.minX &&
      cachedMinimapLayer.boundsMinY === bounds.minY &&
      cachedMinimapLayer.boundsW === bounds.width &&
      cachedMinimapLayer.boundsH === bounds.height &&
      cachedMinimapLayer.containers === containers &&
      cachedMinimapLayer.leaves === leaves &&
      cachedMinimapLayer.selectedId === selectedId &&
      cachedMinimapLayer.isDark === theme.isDark &&
      cachedMinimapLayer.accent === theme.accent;

    if (!hit) {
      const layerCanvas = cachedMinimapLayer?.canvas ?? document.createElement("canvas");
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (layerCanvas.width !== targetW || layerCanvas.height !== targetH) {
        layerCanvas.width = targetW;
        layerCanvas.height = targetH;
      }
      const layerCtx = layerCanvas.getContext("2d");
      if (layerCtx) {
        layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        layerCtx.clearRect(0, 0, width, height);
        drawMinimapStaticNodes(layerCtx, scale, offX, offY, containers, leaves, selectedId, theme);
        cachedMinimapLayer = {
          canvas: layerCanvas,
          width,
          height,
          dpr,
          boundsMinX: bounds.minX,
          boundsMinY: bounds.minY,
          boundsW: bounds.width,
          boundsH: bounds.height,
          containers,
          leaves,
          selectedId,
          isDark: theme.isDark,
          accent: theme.accent,
        };
      }
    }

    if (cachedMinimapLayer) {
      ctx.drawImage(cachedMinimapLayer.canvas, 0, 0, width, height);
    } else {
      drawMinimapStaticNodes(ctx, scale, offX, offY, containers, leaves, selectedId, theme);
    }
  } else {
    drawMinimapStaticNodes(ctx, scale, offX, offY, containers, leaves, selectedId, theme);
  }

  // Live camera viewport rectangle
  const vx = (-camera.x / camera.zoom) * scale + offX;
  const vy = (-camera.y / camera.zoom) * scale + offY;
  const vw = (viewportWidth / camera.zoom) * scale;
  const vh = (viewportHeight / camera.zoom) * scale;

  const rx = Math.max(1, Math.min(width - 8, vx));
  const ry = Math.max(1, Math.min(height - 8, vy));
  const rw = Math.max(10, Math.min(width - 2, vw));
  const rh = Math.max(10, Math.min(height - 2, vh));

  roundRectPath(ctx, rx, ry, rw, rh, 2.5);
  ctx.fillStyle = theme.accentSoft;
  ctx.fill();
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  return { scale, offX, offY };
}

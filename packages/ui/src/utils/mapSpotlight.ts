export interface SpotlightEdgeRef {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
}

export interface MapSpotlight {
  /** Node whose incident edges are spotlighted (null when an edge is the active focus or nothing is focused) */
  readonly focusNodeId: string | null;
  /** Edge ID (`edge:from|to|kind`) that is the active focus (null when a node is focused or nothing is focused) */
  readonly focusEdgeId: string | null;
  /** Set of node IDs that remain un-dimmed under hover/edge spotlight; null means no spotlight dimming on nodes */
  readonly nodeSpotlightSet: ReadonlySet<string> | null;
}

export function edgeSelectionId(edge: SpotlightEdgeRef): string {
  return `edge:${edge.from}|${edge.to}|${edge.kind}`;
}

export function computeMapSpotlight(
  hoveredId: string | null,
  hoveredEdgeId: string | null,
  selectedId: string | null,
  routedEdges: readonly SpotlightEdgeRef[],
): MapSpotlight {
  if (hoveredId) {
    const set = new Set<string>([hoveredId]);
    for (const e of routedEdges) {
      if (e.from === hoveredId || e.to === hoveredId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    return { focusNodeId: hoveredId, focusEdgeId: null, nodeSpotlightSet: set };
  }

  if (hoveredEdgeId) {
    const set = new Set<string>();
    for (const e of routedEdges) {
      if (edgeSelectionId(e) === hoveredEdgeId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    if (set.size > 0) {
      return { focusNodeId: null, focusEdgeId: hoveredEdgeId, nodeSpotlightSet: set };
    }
  }

  if (selectedId?.startsWith("edge:")) {
    const set = new Set<string>();
    for (const e of routedEdges) {
      if (edgeSelectionId(e) === selectedId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    return {
      focusNodeId: null,
      focusEdgeId: selectedId,
      nodeSpotlightSet: set.size > 0 ? set : null,
    };
  }

  if (selectedId) {
    const set = new Set<string>([selectedId]);
    for (const e of routedEdges) {
      if (e.from === selectedId || e.to === selectedId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    return { focusNodeId: selectedId, focusEdgeId: null, nodeSpotlightSet: set };
  }

  return { focusNodeId: null, focusEdgeId: null, nodeSpotlightSet: null };
}

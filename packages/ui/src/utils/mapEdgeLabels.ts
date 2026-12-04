interface Point {
  readonly x: number;
  readonly y: number;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

/** Bounds measured from the top-left corner. */
export type LabelObstacle = Point & Size;

export function roundedCornerRadius(before: number, after: number): number {
  return Math.min(before, after) < 0.5 ? 0 : Math.min(12, before / 2, after / 2);
}

/** Place the label on the longest clear straight run of an orthogonal edge. */
export function placeEdgeLabel(
  points: readonly Point[],
  { width, height }: Size,
  obstacles: readonly LabelObstacle[],
): Point | undefined {
  // Include space for the label's stroke and a gap to the card or adjacent label.
  const padX = width / 2 + 4;
  const padY = height / 2 + 4;
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  let best: Point | undefined;
  let bestRun = 0;

  for (let i = 0; i < lengths.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const horizontal = a.y === b.y;
    const length = lengths[i]!;
    if (length < 0.5 || (!horizontal && a.x !== b.x)) continue;

    // Measure along the segment in increasing coordinate order regardless of edge direction.
    const [from, to, fixed] = horizontal ? [a.x, b.x, a.y] : [a.y, b.y, a.x];
    const trimFrom = roundedCornerRadius(lengths[i - 1] ?? 0, length);
    const trimTo = roundedCornerRadius(length, lengths[i + 1] ?? 0);
    let start = from < to ? from + trimFrom : to + trimTo;
    const end = from < to ? to - trimTo : from - trimFrom;
    if (end - start <= bestRun) continue;

    // Project any overlapping obstacle onto the segment after inflating it by the label footprint.
    const blocked: Array<[number, number]> = [];
    for (const obstacle of obstacles) {
      const cross = horizontal ? obstacle.y : obstacle.x;
      const crossSize = horizontal ? obstacle.height : obstacle.width;
      const crossPad = horizontal ? padY : padX;
      if (fixed < cross - crossPad || fixed > cross + crossSize + crossPad) continue;

      const along = horizontal ? obstacle.x : obstacle.y;
      const alongSize = horizontal ? obstacle.width : obstacle.height;
      const alongPad = horizontal ? padX : padY;
      const lo = along - alongPad;
      const hi = along + alongSize + alongPad;
      if (hi > start && lo < end) blocked.push([lo, hi]);
    }

    const consider = (lo: number, hi: number) => {
      if (hi - lo <= bestRun) return;
      bestRun = hi - lo;
      const mid = (lo + hi) / 2;
      best = horizontal ? { x: mid, y: fixed } : { x: fixed, y: mid };
    };

    blocked.sort((a, b) => a[0] - b[0]);
    for (const [lo, hi] of blocked) {
      consider(start, lo);
      start = Math.max(start, hi);
    }
    consider(start, end);
  }

  return best;
}

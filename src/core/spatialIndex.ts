import { LocalProjection, type LatLon } from "./geo";

/**
 * A uniform grid bucket index over points, in a local metric projection.
 * Supports nearest-neighbour and radius queries. Good enough for tens of
 * thousands of points, which covers stops and places in a city or region.
 */
export class PointIndex<T extends LatLon> {
  readonly proj: LocalProjection;
  private readonly cell: number;
  private readonly buckets = new Map<string, number[]>();
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private minCx = Infinity;
  private maxCx = -Infinity;
  private minCy = Infinity;
  private maxCy = -Infinity;

  constructor(
    readonly items: readonly T[],
    cellSizeM = 1000,
    proj?: LocalProjection,
  ) {
    this.cell = cellSizeM;
    const refLat = items.length
      ? items.reduce((s, p) => s + p.lat, 0) / items.length
      : 0;
    this.proj = proj ?? new LocalProjection(refLat);
    this.xs = new Float64Array(items.length);
    this.ys = new Float64Array(items.length);
    items.forEach((p, i) => {
      const x = this.proj.x(p.lon);
      const y = this.proj.y(p.lat);
      this.xs[i] = x;
      this.ys[i] = y;
      const cx = Math.floor(x / this.cell);
      const cy = Math.floor(y / this.cell);
      this.minCx = Math.min(this.minCx, cx);
      this.maxCx = Math.max(this.maxCx, cx);
      this.minCy = Math.min(this.minCy, cy);
      this.maxCy = Math.max(this.maxCy, cy);
      const key = `${cx},${cy}`;
      let b = this.buckets.get(key);
      if (!b) this.buckets.set(key, (b = []));
      b.push(i);
    });
  }

  get size(): number {
    return this.items.length;
  }

  /** Indices of items within radiusM of the point. */
  within(p: LatLon, radiusM: number): number[] {
    const x = this.proj.x(p.lon);
    const y = this.proj.y(p.lat);
    const r2 = radiusM * radiusM;
    const out: number[] = [];
    const c0x = Math.floor((x - radiusM) / this.cell);
    const c1x = Math.floor((x + radiusM) / this.cell);
    const c0y = Math.floor((y - radiusM) / this.cell);
    const c1y = Math.floor((y + radiusM) / this.cell);
    for (let cx = Math.max(c0x, this.minCx); cx <= Math.min(c1x, this.maxCx); cx++) {
      for (let cy = Math.max(c0y, this.minCy); cy <= Math.min(c1y, this.maxCy); cy++) {
        const b = this.buckets.get(`${cx},${cy}`);
        if (!b) continue;
        for (const i of b) {
          const dx = this.xs[i] - x;
          const dy = this.ys[i] - y;
          if (dx * dx + dy * dy <= r2) out.push(i);
        }
      }
    }
    return out;
  }

  /**
   * Nearest item to the point, optionally restricted by a filter.
   * Returns index -1 and Infinity distance when there is none.
   */
  nearest(p: LatLon, filter?: (i: number) => boolean): { index: number; dist: number } {
    if (this.items.length === 0) return { index: -1, dist: Infinity };
    const x = this.proj.x(p.lon);
    const y = this.proj.y(p.lat);
    const pcx = Math.floor(x / this.cell);
    const pcy = Math.floor(y / this.cell);
    let best = -1;
    let bestD2 = Infinity;
    const maxRing = Math.max(
      Math.abs(pcx - this.minCx),
      Math.abs(pcx - this.maxCx),
      Math.abs(pcy - this.minCy),
      Math.abs(pcy - this.maxCy),
    );
    for (let ring = 0; ring <= maxRing; ring++) {
      // Once the best found is closer than anything in this ring could be, stop.
      if (best >= 0) {
        const ringMin = (ring - 1) * this.cell;
        if (ringMin > 0 && ringMin * ringMin > bestD2) break;
      }
      for (let cx = pcx - ring; cx <= pcx + ring; cx++) {
        for (let cy = pcy - ring; cy <= pcy + ring; cy++) {
          if (Math.max(Math.abs(cx - pcx), Math.abs(cy - pcy)) !== ring) continue;
          const b = this.buckets.get(`${cx},${cy}`);
          if (!b) continue;
          for (const i of b) {
            if (filter && !filter(i)) continue;
            const dx = this.xs[i] - x;
            const dy = this.ys[i] - y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = i;
            }
          }
        }
      }
    }
    return { index: best, dist: Math.sqrt(bestD2) };
  }
}

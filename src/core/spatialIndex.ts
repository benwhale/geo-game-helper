import { EARTH_RADIUS_M, type LatLon } from "./geo";

const DEG = Math.PI / 180;
const KY = DEG * EARTH_RADIUS_M; // metres per degree of latitude
const KEY = 1 << 20;
/** Sets this small are searched by brute force, which is fastest. */
const BRUTE_FORCE_MAX = 256;

/**
 * A uniform grid index over points, bucketed in degrees.
 *
 * Distances are measured with an equirectangular approximation centred on
 * each query point (east-west scale = cos of the query latitude), which is
 * accurate to well under 0.5% up to a few hundred kilometres anywhere in
 * Great Britain, unlike a single projection for the whole country.
 */
export class PointIndex<T extends LatLon> {
  private readonly cellLat: number;
  private readonly cellLon: number;
  private readonly buckets = new Map<number, number[]>();
  private readonly lats: Float64Array;
  private readonly lons: Float64Array;
  private readonly maxAbsLat: number;
  private minCx = Infinity;
  private maxCx = -Infinity;
  private minCy = Infinity;
  private maxCy = -Infinity;

  constructor(
    readonly items: readonly T[],
    cellSizeM = 1000,
  ) {
    const n = items.length;
    this.lats = new Float64Array(n);
    this.lons = new Float64Array(n);
    let maxAbsLat = 0;
    let sumLat = 0;
    items.forEach((p, i) => {
      this.lats[i] = p.lat;
      this.lons[i] = p.lon;
      maxAbsLat = Math.max(maxAbsLat, Math.abs(p.lat));
      sumLat += p.lat;
    });
    this.maxAbsLat = Math.min(maxAbsLat, 89);
    const meanLat = n ? sumLat / n : 0;
    this.cellLat = cellSizeM / KY;
    this.cellLon = cellSizeM / (KY * Math.max(0.05, Math.cos(meanLat * DEG)));
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(this.lons[i] / this.cellLon);
      const cy = Math.floor(this.lats[i] / this.cellLat);
      this.minCx = Math.min(this.minCx, cx);
      this.maxCx = Math.max(this.maxCx, cx);
      this.minCy = Math.min(this.minCy, cy);
      this.maxCy = Math.max(this.maxCy, cy);
      const key = cx * KEY + cy;
      let b = this.buckets.get(key);
      if (!b) this.buckets.set(key, (b = []));
      b.push(i);
    }
  }

  get size(): number {
    return this.items.length;
  }

  /** Squared distance in m² from (lat, lon) to item i, scaled at kx. */
  private d2(i: number, lat: number, lon: number, kx: number): number {
    const dx = (this.lons[i] - lon) * kx;
    const dy = (this.lats[i] - lat) * KY;
    return dx * dx + dy * dy;
  }

  /** Indices of items within radiusM of the point. */
  within(p: LatLon, radiusM: number): number[] {
    const kx = KY * Math.cos(p.lat * DEG);
    const r2 = radiusM * radiusM;
    const out: number[] = [];
    if (this.items.length <= BRUTE_FORCE_MAX) {
      for (let i = 0; i < this.items.length; i++) if (this.d2(i, p.lat, p.lon, kx) <= r2) out.push(i);
      return out;
    }
    const dLat = radiusM / KY;
    // Use the smallest east-west scale in the search band, so nothing is missed.
    const bandLat = Math.min(89, Math.max(Math.abs(p.lat - dLat), Math.abs(p.lat + dLat)));
    const dLon = radiusM / (KY * Math.max(0.01, Math.cos(bandLat * DEG)));
    const c0x = Math.max(this.minCx, Math.floor((p.lon - dLon) / this.cellLon));
    const c1x = Math.min(this.maxCx, Math.floor((p.lon + dLon) / this.cellLon));
    const c0y = Math.max(this.minCy, Math.floor((p.lat - dLat) / this.cellLat));
    const c1y = Math.min(this.maxCy, Math.floor((p.lat + dLat) / this.cellLat));
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cy = c0y; cy <= c1y; cy++) {
        const b = this.buckets.get(cx * KEY + cy);
        if (!b) continue;
        for (const i of b) if (this.d2(i, p.lat, p.lon, kx) <= r2) out.push(i);
      }
    }
    return out;
  }

  /**
   * Nearest item to the point, optionally restricted by a filter.
   * Returns index -1 and Infinity distance when there is none.
   */
  nearest(p: LatLon, filter?: (i: number) => boolean): { index: number; dist: number } {
    const n = this.items.length;
    if (n === 0) return { index: -1, dist: Infinity };
    const kx = KY * Math.cos(p.lat * DEG);
    let best = -1;
    let bestD2 = Infinity;
    const consider = (i: number) => {
      if (filter && !filter(i)) return;
      const d2 = this.d2(i, p.lat, p.lon, kx);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    };
    if (n <= BRUTE_FORCE_MAX) {
      for (let i = 0; i < n; i++) consider(i);
      return { index: best, dist: Math.sqrt(bestD2) };
    }

    const pcx = Math.floor(p.lon / this.cellLon);
    const pcy = Math.floor(p.lat / this.cellLat);
    // Conservative metres per cell step, for the stopping rule.
    const kxMin = KY * Math.max(0.01, Math.cos(Math.max(this.maxAbsLat, Math.abs(p.lat)) * DEG));
    const stepM = Math.min(this.cellLat * KY, this.cellLon * kxMin);
    const maxRing = Math.max(pcx - this.minCx, this.maxCx - pcx, pcy - this.minCy, this.maxCy - pcy, 0);
    const visit = (cx: number, cy: number) => {
      if (cx < this.minCx || cx > this.maxCx || cy < this.minCy || cy > this.maxCy) return;
      const b = this.buckets.get(cx * KEY + cy);
      if (b) for (const i of b) consider(i);
    };
    for (let ring = 0; ring <= maxRing; ring++) {
      if (best >= 0) {
        const ringMin = (ring - 1) * stepM;
        if (ringMin > 0 && ringMin * ringMin > bestD2) break;
      }
      if (ring === 0) {
        visit(pcx, pcy);
        continue;
      }
      // Only the perimeter of the ring.
      for (let cx = pcx - ring; cx <= pcx + ring; cx++) {
        visit(cx, pcy - ring);
        visit(cx, pcy + ring);
      }
      for (let cy = pcy - ring + 1; cy <= pcy + ring - 1; cy++) {
        visit(pcx - ring, cy);
        visit(pcx + ring, cy);
      }
    }
    return { index: best, dist: Math.sqrt(bestD2) };
  }

  /** Nearest among a given list of item indices (brute force). */
  nearestAmong(p: LatLon, indices: readonly number[]): { index: number; dist: number } {
    const kx = KY * Math.cos(p.lat * DEG);
    let best = -1;
    let bestD2 = Infinity;
    for (const i of indices) {
      const d2 = this.d2(i, p.lat, p.lon, kx);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    }
    return { index: best, dist: Math.sqrt(bestD2) };
  }
}

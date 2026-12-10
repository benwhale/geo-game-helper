import { LocalProjection, type LatLon } from "./geo";
import { compileQuestion, compileZoneQuestion, isZoneQuestion, type Predicate, type Question } from "./questions";
import type { FeatureSet } from "./features";

export interface Zone extends LatLon {
  /** Station index in the GTFS feed. */
  station: number;
  name: string;
  radiusM: number;
  /** When the hider can be there, seconds after midnight. */
  arrival: number;
}

/**
 * The area where the hider could be, as a grid of small cells covering
 * the union of all hiding zones. Each cell knows which zones cover it.
 */
export class CandidateGrid {
  readonly cellM: number;
  readonly lat: Float64Array;
  readonly lon: Float64Array;
  /** 1 while the cell is still possible. */
  readonly alive: Uint8Array;
  /** Cell indices per zone. */
  readonly zoneCells: Int32Array[];
  /** 1 while the zone has not been ruled out by a zone-level question. */
  readonly zoneAlive: Uint8Array;

  constructor(
    readonly zones: Zone[],
    opts: { cellM?: number; maxCells?: number } = {},
  ) {
    const maxCells = opts.maxCells ?? 400_000;
    let cellM = opts.cellM ?? 75;
    // Coarsen the grid when the area is huge so it stays responsive.
    const roughArea = zones.reduce((s, z) => s + Math.PI * z.radiusM * z.radiusM, 0);
    while (roughArea / (cellM * cellM) > maxCells * 2) cellM *= 1.5;
    this.cellM = cellM;

    const refLat = zones.length ? zones.reduce((s, z) => s + z.lat, 0) / zones.length : 0;
    const proj = new LocalProjection(refLat);
    const cellIdx = new Map<number, number>();
    const lats: number[] = [];
    const lons: number[] = [];
    const KEY = 1 << 22;
    this.zoneCells = zones.map((z) => {
      const zx = proj.x(z.lon);
      const zy = proj.y(z.lat);
      const r = z.radiusM;
      // Grid columns are fixed in longitude, so away from refLat a zone's
      // circle spans a different number of them: measure at the zone itself.
      const kxZone = proj.ky * Math.cos((z.lat * Math.PI) / 180);
      const rx = (r * proj.kx) / kxZone;
      const cells: number[] = [];
      const x0 = Math.floor((zx - rx) / cellM);
      const x1 = Math.floor((zx + rx) / cellM);
      const y0 = Math.floor((zy - r) / cellM);
      const y1 = Math.floor((zy + r) / cellM);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const cx = (gx + 0.5) * cellM;
          const cy = (gy + 0.5) * cellM;
          const dE = ((cx - zx) / proj.kx) * kxZone;
          if (dE * dE + (cy - zy) ** 2 > r * r) continue;
          const key = gx * KEY + gy;
          let i = cellIdx.get(key);
          if (i === undefined) {
            i = lats.length;
            cellIdx.set(key, i);
            lats.push(cy / proj.ky);
            lons.push(cx / proj.kx);
          }
          cells.push(i);
        }
      }
      // Tiny zones that fall between cell centres still get their centre cell.
      if (cells.length === 0) {
        const gx = Math.floor(zx / cellM);
        const gy = Math.floor(zy / cellM);
        const key = gx * KEY + gy;
        let i = cellIdx.get(key);
        if (i === undefined) {
          i = lats.length;
          cellIdx.set(key, i);
          lats.push(z.lat);
          lons.push(z.lon);
        }
        cells.push(i);
      }
      return Int32Array.from(cells);
    });
    this.lat = Float64Array.from(lats);
    this.lon = Float64Array.from(lons);
    this.alive = new Uint8Array(lats.length).fill(1);
    this.zoneAlive = new Uint8Array(zones.length).fill(1);
  }

  get size(): number {
    return this.lat.length;
  }

  reset(): void {
    this.alive.fill(1);
    this.zoneAlive.fill(1);
  }

  /**
   * Rule out whole zones that fail a zone predicate, then kill cells no
   * longer covered by any live zone. Returns zones removed.
   */
  applyZones(pred: (zone: Zone) => boolean): number {
    let removed = 0;
    this.zones.forEach((z, i) => {
      if (this.zoneAlive[i] && !pred(z)) {
        this.zoneAlive[i] = 0;
        removed++;
      }
    });
    if (removed) {
      const covered = new Uint8Array(this.size);
      this.zoneCells.forEach((cells, i) => {
        if (this.zoneAlive[i]) for (const c of cells) covered[c] = 1;
      });
      for (let i = 0; i < this.size; i++) if (!covered[i]) this.alive[i] = 0;
    }
    return removed;
  }

  /** Kill every cell that fails the predicate. Returns cells removed. */
  apply(pred: Predicate): number {
    let removed = 0;
    const p = { lat: 0, lon: 0 };
    for (let i = 0; i < this.lat.length; i++) {
      if (!this.alive[i]) continue;
      p.lat = this.lat[i];
      p.lon = this.lon[i];
      if (!pred(p)) {
        this.alive[i] = 0;
        removed++;
      }
    }
    return removed;
  }

  aliveCount(): number {
    let n = 0;
    for (let i = 0; i < this.alive.length; i++) n += this.alive[i];
    return n;
  }

  /** Fraction of each zone's cells still alive. */
  zoneAliveFraction(): Float64Array {
    return Float64Array.from(this.zoneCells, (cells, i) => {
      if (!this.zoneAlive[i]) return 0;
      let a = 0;
      for (const c of cells) a += this.alive[c];
      return cells.length ? a / cells.length : 0;
    });
  }

  /** Approximate surviving area in km². */
  aliveAreaKm2(): number {
    return (this.aliveCount() * this.cellM * this.cellM) / 1e6;
  }
}

/** Apply one answered question to a grid, at zone or cell level as the rules require. */
export function applyQuestion(grid: CandidateGrid, q: Question, sets: Map<string, FeatureSet>): void {
  if (isZoneQuestion(q)) {
    const pred = compileZoneQuestion(q, sets);
    grid.applyZones((z) => pred(z.station));
  } else {
    grid.apply(compileQuestion(q, sets));
  }
}

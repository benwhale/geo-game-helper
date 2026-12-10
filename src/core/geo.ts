/** Basic geodesy helpers. Distances are in metres, coordinates in degrees. */

export interface LatLon {
  lat: number;
  lon: number;
}

export const EARTH_RADIUS_M = 6_371_008.8;
export const MILE_M = 1609.344;

const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * A fast local projection to metres around a reference latitude. Accurate to
 * well under 1% within a few hundred kilometres, which is plenty for
 * comparisons between nearby points.
 */
export class LocalProjection {
  readonly kx: number;
  readonly ky: number;
  constructor(readonly refLat: number) {
    this.ky = toRad(1) * EARTH_RADIUS_M;
    this.kx = this.ky * Math.cos(toRad(refLat));
  }
  x(lon: number): number {
    return lon * this.kx;
  }
  y(lat: number): number {
    return lat * this.ky;
  }
  /** Squared planar distance in m². */
  dist2(aLat: number, aLon: number, bLat: number, bLon: number): number {
    const dx = (aLon - bLon) * this.kx;
    const dy = (aLat - bLat) * this.ky;
    return dx * dx + dy * dy;
  }
  dist(aLat: number, aLon: number, bLat: number, bLon: number): number {
    return Math.sqrt(this.dist2(aLat, aLon, bLat, bLon));
  }
}

/** Move a point by metres east and north. */
export function offset(p: LatLon, eastM: number, northM: number): LatLon {
  const lat = p.lat + (northM / EARTH_RADIUS_M) * (180 / Math.PI);
  const lon =
    p.lon + (eastM / (EARTH_RADIUS_M * Math.cos(toRad(p.lat)))) * (180 / Math.PI);
  return { lat, lon };
}

export interface BBox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export function bboxOf(points: Iterable<LatLon>, padM = 0): BBox {
  let minLat = Infinity,
    minLon = Infinity,
    maxLat = -Infinity,
    maxLon = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  if (padM > 0 && Number.isFinite(minLat)) {
    const sw = offset({ lat: minLat, lon: minLon }, -padM, -padM);
    const ne = offset({ lat: maxLat, lon: maxLon }, padM, padM);
    return { minLat: sw.lat, minLon: sw.lon, maxLat: ne.lat, maxLon: ne.lon };
  }
  return { minLat, minLon, maxLat, maxLon };
}

/** Round a box outward to a 0.05° grid, so nearby games share a cache entry. */
export function snapBox(b: BBox): BBox {
  const step = 0.05;
  const down = (v: number) => Math.floor(v / step + 1e-9) * step;
  const up = (v: number) => Math.ceil(v / step - 1e-9) * step;
  const r = (v: number) => Math.round(v * 100) / 100;
  return { minLat: r(down(b.minLat)), minLon: r(down(b.minLon)), maxLat: r(up(b.maxLat)), maxLon: r(up(b.maxLon)) };
}


import { haversine, type LatLon } from "./geo";
import type { Timetable } from "./gtfs";
import { PointIndex } from "./spatialIndex";

export interface WalkOptions {
  /** Walking speed in metres per second. Default 1.34 (about 4.8 km/h). */
  speed: number;
  /** Multiplier on straight-line distance for real streets. Default 1.3. */
  detour: number;
  /** Furthest straight-line walk from the start to a first stop. */
  maxAccessM: number;
  /** Furthest straight-line walk between stops when changing. */
  maxTransferM: number;
  /** Time needed to change between vehicles, in seconds. */
  transferSlack: number;
}

export const DEFAULT_WALK: WalkOptions = {
  speed: 1.34,
  detour: 1.3,
  maxAccessM: 2000,
  maxTransferM: 400,
  transferSlack: 60,
};

export function walkSeconds(distM: number, w: WalkOptions): number {
  return (distM * w.detour) / w.speed;
}

/** How a stop was first reached. */
export type Leg =
  | { kind: "origin-walk"; dist: number }
  | { kind: "ride"; board: number; alight: number }
  | { kind: "transfer"; from: number; depart: number; dist: number };

export interface ReachResult {
  timetable: Timetable;
  origin: LatLon;
  startTime: number;
  endTime: number;
  walk: WalkOptions;
  /** Earliest arrival per stop, seconds after midnight; Infinity if not reached. */
  stopArrival: Float64Array;
  stopLeg: (Leg | null)[];
  /** Earliest arrival per station and the stop that achieves it. */
  stationArrival: Float64Array;
  stationBestStop: Int32Array;
}

const footpathCache = new WeakMap<Timetable, Map<string, Int32Array[]>>();

/** Footpaths between stops within maxTransferM, as flat [stop, distM*10] pairs. */
function footpaths(tt: Timetable, maxM: number): Int32Array[] {
  let byOpt = footpathCache.get(tt);
  if (!byOpt) footpathCache.set(tt, (byOpt = new Map()));
  const key = String(maxM);
  const cached = byOpt.get(key);
  if (cached) return cached;
  const stops = tt.feed.stops;
  const idx = new PointIndex(stops, Math.max(200, maxM));
  const out: Int32Array[] = stops.map((s, i) => {
    const near = idx.within(s, maxM).filter((j) => j !== i);
    const arr = new Int32Array(near.length * 2);
    near.forEach((j, k) => {
      arr[2 * k] = j;
      arr[2 * k + 1] = Math.round(haversine(s, stops[j]) * 10);
    });
    return arr;
  });
  byOpt.set(key, out);
  return out;
}

const stopIndexCache = new WeakMap<Timetable, PointIndex<Timetable["feed"]["stops"][number]>>();
export function stopIndex(tt: Timetable) {
  let idx = stopIndexCache.get(tt);
  if (!idx) stopIndexCache.set(tt, (idx = new PointIndex(tt.feed.stops, 1000)));
  return idx;
}

/**
 * Earliest arrival at every stop from an origin and start time, using the
 * Connection Scan Algorithm with walking access and transfers. Stops are
 * only considered reached when the arrival is at or before endTime.
 */
export function reach(
  tt: Timetable,
  origin: LatLon,
  startTime: number,
  endTime: number,
  walk: WalkOptions = DEFAULT_WALK,
): ReachResult {
  const nStops = tt.feed.stops.length;
  const arrival = new Float64Array(nStops).fill(Infinity);
  // Time a passenger is ready to board at a stop (arrival plus change time).
  const ready = new Float64Array(nStops).fill(Infinity);
  const legs: (Leg | null)[] = new Array(nStops).fill(null);
  const boarded = new Int32Array(tt.tripRoute.length).fill(-1);
  const paths = footpaths(tt, walk.maxTransferM);
  const minTransfer = tt.feed.minTransfer;

  for (const s of stopIndex(tt).within(origin, walk.maxAccessM)) {
    const d = haversine(origin, tt.feed.stops[s]);
    const t = startTime + walkSeconds(d, walk);
    if (t <= endTime && t < arrival[s]) {
      arrival[s] = t;
      ready[s] = t;
      legs[s] = { kind: "origin-walk", dist: d };
    }
  }

  // Binary search for the first connection departing at or after startTime.
  let lo = 0,
    hi = tt.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tt.depTime[mid] < startTime) lo = mid + 1;
    else hi = mid;
  }

  for (let c = lo; c < tt.length; c++) {
    const dep = tt.depTime[c];
    if (dep > endTime) break;
    const trip = tt.trip[c];
    const from = tt.depStop[c];
    if (boarded[trip] < 0) {
      if (ready[from] > dep) continue;
      boarded[trip] = c;
    }
    const to = tt.arrStop[c];
    const arr = tt.arrTime[c];
    if (arr > endTime || arr >= arrival[to]) continue;
    arrival[to] = arr;
    ready[to] = Math.min(ready[to], arr + Math.max(walk.transferSlack, minTransfer.get(to) ?? 0));
    legs[to] = { kind: "ride", board: boarded[trip], alight: c };
    const fp = paths[to];
    for (let k = 0; k < fp.length; k += 2) {
      const q = fp[k];
      const dist = fp[k + 1] / 10;
      const t = arr + Math.max(walk.transferSlack, walkSeconds(dist, walk));
      if (t < arrival[q] && t <= endTime) {
        arrival[q] = t;
        ready[q] = Math.min(ready[q], t);
        legs[q] = { kind: "transfer", from: to, depart: arr, dist };
      }
    }
  }

  const stations = tt.feed.stations;
  const stationArrival = new Float64Array(stations.length).fill(Infinity);
  const stationBestStop = new Int32Array(stations.length).fill(-1);
  tt.feed.stops.forEach((s, i) => {
    if (arrival[i] < stationArrival[s.station]) {
      stationArrival[s.station] = arrival[i];
      stationBestStop[s.station] = i;
    }
  });

  return {
    timetable: tt,
    origin,
    startTime,
    endTime,
    walk,
    stopArrival: arrival,
    stopLeg: legs,
    stationArrival,
    stationBestStop,
  };
}

export type JourneyLeg =
  | { mode: "walk"; from: string; to: string; depart: number; arrive: number; distM: number }
  | {
      mode: "ride";
      route: string;
      routeType: number;
      color?: string;
      from: string;
      to: string;
      depart: number;
      arrive: number;
      stops: number;
    };

/** Rebuild the journey to a stop as a list of legs, first leg first. */
export function journeyTo(r: ReachResult, stop: number): JourneyLeg[] {
  const tt = r.timetable;
  const stops = tt.feed.stops;
  const legs: JourneyLeg[] = [];
  let s = stop;
  for (let guard = 0; guard < 1000 && s >= 0; guard++) {
    const leg = r.stopLeg[s];
    if (!leg) break;
    if (leg.kind === "origin-walk") {
      legs.push({
        mode: "walk",
        from: "Start",
        to: stops[s].name,
        depart: r.startTime,
        arrive: r.stopArrival[s],
        distM: leg.dist,
      });
      break;
    }
    if (leg.kind === "transfer") {
      legs.push({
        mode: "walk",
        from: stops[leg.from].name,
        to: stops[s].name,
        depart: leg.depart,
        arrive: r.stopArrival[s],
        distM: leg.dist,
      });
      s = leg.from;
      continue;
    }
    const route = tt.feed.routes[tt.tripRoute[tt.trip[leg.board]]];
    legs.push({
      mode: "ride",
      route: route.shortName || route.longName || route.id,
      routeType: route.type,
      color: route.color,
      from: stops[tt.depStop[leg.board]].name,
      to: stops[s].name,
      depart: tt.depTime[leg.board],
      arrive: tt.arrTime[leg.alight],
      stops: leg.alight - leg.board >= 0 ? countTripStops(tt, leg.board, leg.alight) : 0,
    });
    s = tt.depStop[leg.board];
  }
  return legs.reverse();
}

function countTripStops(tt: Timetable, board: number, alight: number): number {
  const trip = tt.trip[board];
  let n = 0;
  for (let c = board; c <= alight; c++) if (tt.trip[c] === trip) n++;
  return n;
}

/** Stations reached by the deadline, with their arrival time. */
export function reachableStations(r: ReachResult): { station: number; arrival: number }[] {
  const out: { station: number; arrival: number }[] = [];
  r.stationArrival.forEach((t, i) => {
    if (t <= r.endTime) out.push({ station: i, arrival: t });
  });
  return out.sort((a, b) => a.arrival - b.arrival);
}

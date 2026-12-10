import { haversine, type LatLon } from "../geo";
import type { Timetable } from "../gtfs";
import { reach, stopIndex, walkSeconds, type WalkOptions } from "../router";

/** A point along a journey at a game time (seconds after midnight). */
export interface PathPoint extends LatLon {
  t: number;
}

export interface TripLeg {
  mode: "walk" | "ride";
  /** Route label for rides, e.g. "Northern" or "73". */
  label: string;
  /** Route index in the feed, for transit line questions. */
  route?: number;
  from: string;
  to: string;
  path: PathPoint[];
}

/**
 * A journey stored with all its coordinates and times, so a position can
 * be worked out at any time without the timetable. Kept as plain JSON.
 */
export interface Trip {
  legs: TripLeg[];
  depart: number;
  arrive: number;
}

const lerp = (a: PathPoint, b: PathPoint, t: number): LatLon => {
  const f = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 1;
  return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
};

/** Where a traveller is at time t, and the leg they are on (null when not moving). */
export function tripPosition(trip: Trip, t: number): { pos: LatLon; leg: TripLeg | null } {
  const first = trip.legs[0]?.path[0];
  if (!first) return { pos: { lat: 0, lon: 0 }, leg: null };
  if (t <= first.t) return { pos: { lat: first.lat, lon: first.lon }, leg: null };
  for (const leg of trip.legs) {
    const p = leg.path;
    if (t > p[p.length - 1].t) continue;
    for (let i = 1; i < p.length; i++) {
      if (t <= p[i].t) {
        if (t < p[0].t) return { pos: { lat: p[0].lat, lon: p[0].lon }, leg: null }; // waiting
        return { pos: lerp(p[i - 1], p[i], t), leg };
      }
    }
  }
  const lastLeg = trip.legs[trip.legs.length - 1];
  const last = lastLeg.path[lastLeg.path.length - 1];
  return { pos: { lat: last.lat, lon: last.lon }, leg: null };
}

export function walkTrip(from: LatLon, to: LatLon, depart: number, walk: WalkOptions, label = "Walk"): Trip {
  const arrive = depart + walkSeconds(haversine(from, to), walk);
  return {
    depart,
    arrive,
    legs: [
      {
        mode: "walk",
        label,
        from: "",
        to: "",
        path: [
          { ...from, t: depart },
          { ...to, t: arrive },
        ],
      },
    ],
  };
}

/**
 * The fastest way from one point to another, leaving at `depart`, on the
 * timetable plus walking. Ends with a walk from the best stop near the
 * destination (or is a straight walk when that is quicker).
 */
export function planTrip(
  tt: Timetable,
  from: LatLon,
  to: LatLon,
  depart: number,
  walk: WalkOptions,
  opts: { horizonS?: number; finalWalkM?: number; toName?: string } = {},
): Trip {
  const horizon = opts.horizonS ?? 6 * 3600;
  const finalWalkM = opts.finalWalkM ?? Math.max(walk.maxAccessM, 1000);
  const direct = walkTrip(from, to, depart, walk);
  const r = reach(tt, from, depart, depart + horizon, walk);
  const stops = tt.feed.stops;
  let best = -1;
  let bestT = direct.arrive;
  for (const s of stopIndex(tt).within(to, finalWalkM)) {
    if (!Number.isFinite(r.stopArrival[s])) continue;
    const t = r.stopArrival[s] + walkSeconds(haversine(stops[s], to), walk);
    if (t < bestT - 1) {
      bestT = t;
      best = s;
    }
  }
  if (best < 0) return { ...direct, legs: direct.legs.map((l) => ({ ...l, to: opts.toName ?? "" })) };

  const legs: TripLeg[] = [];
  let s = best;
  for (let guard = 0; guard < 1000 && s >= 0; guard++) {
    const leg = r.stopLeg[s];
    if (!leg) break;
    if (leg.kind === "origin-walk") {
      legs.push({
        mode: "walk",
        label: "Walk",
        from: "",
        to: stops[s].name,
        path: [
          { ...from, t: depart },
          { lat: stops[s].lat, lon: stops[s].lon, t: r.stopArrival[s] },
        ],
      });
      break;
    }
    if (leg.kind === "transfer") {
      const f = stops[leg.from];
      legs.push({
        mode: "walk",
        label: "Walk",
        from: f.name,
        to: stops[s].name,
        path: [
          { lat: f.lat, lon: f.lon, t: leg.depart },
          { lat: stops[s].lat, lon: stops[s].lon, t: r.stopArrival[s] },
        ],
      });
      s = leg.from;
      continue;
    }
    const trip = tt.trip[leg.board];
    const routeIdx = tt.tripRoute[trip];
    const route = tt.feed.routes[routeIdx];
    const path: PathPoint[] = [];
    const b = stops[tt.depStop[leg.board]];
    path.push({ lat: b.lat, lon: b.lon, t: tt.depTime[leg.board] });
    for (let c = leg.board; c <= leg.alight; c++) {
      if (tt.trip[c] !== trip) continue;
      const a = stops[tt.arrStop[c]];
      path.push({ lat: a.lat, lon: a.lon, t: tt.arrTime[c] });
    }
    legs.push({
      mode: "ride",
      label: route.shortName || route.longName || route.id,
      route: routeIdx,
      from: b.name,
      to: stops[s].name,
      path,
    });
    s = tt.depStop[leg.board];
  }
  legs.reverse();
  // Waiting at the first stop is implied by the gap between legs.
  const last = stops[best];
  const tLast = r.stopArrival[best];
  if (haversine(last, to) > 5) {
    legs.push({
      mode: "walk",
      label: "Walk",
      from: last.name,
      to: opts.toName ?? "",
      path: [
        { lat: last.lat, lon: last.lon, t: tLast },
        { ...to, t: bestT },
      ],
    });
  }
  return { legs, depart, arrive: bestT };
}

/** Human-readable steps of a trip. */
export function describeTrip(trip: Trip, fmt: (t: number) => string): string[] {
  return trip.legs.map((l) => {
    const a = l.path[0];
    const b = l.path[l.path.length - 1];
    const dist = Math.round(haversine(a, b));
    return l.mode === "walk"
      ? `${fmt(a.t)} walk ${dist} m${l.to ? ` to ${l.to}` : ""}, arrive ${fmt(b.t)}`
      : `${fmt(a.t)} ${l.label} from ${l.from} to ${l.to}, arrive ${fmt(b.t)}`;
  });
}

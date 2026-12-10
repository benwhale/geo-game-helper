import { unzipSync } from "fflate";
import { parseCsv } from "./csv";
import { haversine, type LatLon } from "./geo";

/** Same-named stops without a parent station within this distance form one station. */
export const STOP_CLUSTER_M = 150;

/** Stop name without stop letters, bay numbers or bracketed indicators. */
export function cleanStopName(name: string): string {
  return name
    // "(Stop A)", "(Stand 3)", "(Bay 12)", or a bare one or two character
    // indicator like "(A)" or "(N1)". Not "(DLR)" or "(St P)".
    .replace(/\s*\((?:(?:stop|stand|bay|platform|stance)\s*[a-z0-9]{1,4}|[a-z0-9]{1,2})\)\s*$/i, "")
    .replace(/\s+(?:stop|stand|bay|stance)\s+[a-z0-9]{1,4}$/i, "")
    .trim();
}

function stopGroupName(name: string): string {
  return cleanStopName(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** A boarding point (platform or stop) from stops.txt. */
export interface Stop extends LatLon {
  id: string;
  name: string;
  /** Index into GtfsFeed.stations. */
  station: number;
}

/**
 * A station groups the stops that share a parent_station. Hiding zones are
 * centred on stations, so a big interchange counts once.
 */
export interface Station extends LatLon {
  id: string;
  name: string;
  stops: number[];
  /** Indices into GtfsFeed.routes of routes that call here. */
  routes: number[];
}

export interface Route {
  id: string;
  shortName: string;
  longName: string;
  /** GTFS route_type (0 tram, 1 metro, 2 rail, 3 bus, 4 ferry, ...). */
  type: number;
  color?: string;
}

interface TripRaw {
  id: string;
  route: number;
  service: string;
  /** Pairs of [stop index, arrival s, departure s], ordered by stop_sequence. */
  stopTimes: { seq: number; stop: number; arr: number; dep: number }[];
}

interface Frequency {
  start: number;
  end: number;
  headway: number;
}

interface Calendar {
  days: boolean[]; // index 0 = Monday
  start: string;
  end: string;
}

export interface GtfsFeed {
  stops: Stop[];
  stations: Station[];
  routes: Route[];
  trips: TripRaw[];
  calendars: Map<string, Calendar>;
  /** service_id -> date (YYYYMMDD) -> 1 added, 2 removed */
  exceptions: Map<string, Map<string, number>>;
  frequencies: Map<number, Frequency[]>;
  /** Earliest and latest service dates found, YYYYMMDD. */
  dateRange: [string, string] | null;
  /** Minimum change time at a stop (transfers.txt, same stop, type 2), seconds. */
  minTransfer: Map<number, number>;
}

/** Parse "HH:MM:SS" (hours may exceed 24) to seconds. NaN when empty. */
export function parseGtfsTime(t: string): number {
  if (!t) return NaN;
  const parts = t.split(":");
  if (parts.length < 2) return NaN;
  return +parts[0] * 3600 + +parts[1] * 60 + (parts[2] ? +parts[2] : 0);
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "--:--";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}${h >= 24 ? "+1" : ""}`;
}

export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** Unzip a GTFS archive (files may sit in a subfolder) and parse it. */
export function loadGtfsZip(zip: Uint8Array): GtfsFeed {
  const files = unzipSync(zip, {
    filter: (f) => f.name.toLowerCase().endsWith(".txt"),
  });
  const texts = new Map<string, string>();
  const dec = new TextDecoder("utf-8");
  for (const [name, data] of Object.entries(files)) {
    const base = name.split("/").pop()!.toLowerCase();
    texts.set(base, dec.decode(data));
  }
  return parseGtfs(texts);
}

/** Parse GTFS from a map of file name (e.g. "stops.txt") to contents. */
export function parseGtfs(files: Map<string, string>): GtfsFeed {
  const get = (n: string) => files.get(n) ?? "";
  if (!files.has("stops.txt") || !files.has("stop_times.txt") || !files.has("trips.txt")) {
    throw new Error("Not a GTFS feed: stops.txt, trips.txt and stop_times.txt are required");
  }

  // Stops and stations.
  const rawStops: Record<string, string>[] = [];
  parseCsv(get("stops.txt"), (r) => rawStops.push(r));
  const parents = new Map<string, Record<string, string>>();
  for (const r of rawStops) if (r.location_type === "1") parents.set(r.stop_id, r);

  const stations: Station[] = [];
  const stationIdx = new Map<string, number>();
  const stops: Stop[] = [];
  const stopIdx = new Map<string, number>();
  const stationFor = (key: string, src: Record<string, string>): number => {
    let i = stationIdx.get(key);
    if (i === undefined) {
      i = stations.length;
      stationIdx.set(key, i);
      stations.push({
        id: key,
        name: src.stop_name,
        lat: +src.stop_lat,
        lon: +src.stop_lon,
        stops: [],
        routes: [],
      });
    }
    return i;
  };
  // Stops without a parent station (all UK bus stops in NaPTAN-based feeds)
  // are grouped with same-named stops close by, so the two sides of a road
  // become one station and one hiding zone.
  const clusters = new Map<string, number[]>();
  const clusterFor = (r: Record<string, string>, lat: number, lon: number): number => {
    const key = stopGroupName(r.stop_name);
    if (key) {
      for (const st of clusters.get(key) ?? []) {
        const c = stations[st];
        if (haversine(c, { lat, lon }) <= STOP_CLUSTER_M) return st;
      }
    }
    const st = stationFor(`stop:${r.stop_id}`, r);
    stations[st].name = cleanStopName(r.stop_name);
    if (key) {
      let list = clusters.get(key);
      if (!list) clusters.set(key, (list = []));
      list.push(st);
    }
    return st;
  };
  for (const r of rawStops) {
    const lt = r.location_type || "0";
    if (lt !== "0") continue;
    const lat = +r.stop_lat;
    const lon = +r.stop_lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    const parent = r.parent_station ? parents.get(r.parent_station) : undefined;
    const st = parent ? stationFor(parent.stop_id, parent) : clusterFor(r, lat, lon);
    const i = stops.length;
    stopIdx.set(r.stop_id, i);
    stops.push({ id: r.stop_id, name: r.stop_name, lat, lon, station: st });
    stations[st].stops.push(i);
  }
  // Grouped stops sit at the centre of their group.
  for (const s of stations) {
    if (!s.id.startsWith("stop:") || s.stops.length < 2) continue;
    s.lat = s.stops.reduce((a, i) => a + stops[i].lat, 0) / s.stops.length;
    s.lon = s.stops.reduce((a, i) => a + stops[i].lon, 0) / s.stops.length;
  }
  // Fix up stations whose parent had no usable coordinates.
  for (const s of stations) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon) || (s.lat === 0 && s.lon === 0)) {
      const first = stops[s.stops[0]];
      s.lat = first.lat;
      s.lon = first.lon;
    }
  }

  // Routes.
  const routes: Route[] = [];
  const routeIdx = new Map<string, number>();
  parseCsv(get("routes.txt"), (r) => {
    routeIdx.set(r.route_id, routes.length);
    routes.push({
      id: r.route_id,
      shortName: r.route_short_name,
      longName: r.route_long_name,
      type: Number.isFinite(parseInt(r.route_type, 10)) ? parseInt(r.route_type, 10) : 3,
      color: r.route_color ? `#${r.route_color}` : undefined,
    });
  });

  // Trips.
  const trips: TripRaw[] = [];
  const tripIdx = new Map<string, number>();
  parseCsv(get("trips.txt"), (r) => {
    let route = routeIdx.get(r.route_id);
    if (route === undefined) {
      route = routes.length;
      routeIdx.set(r.route_id, route);
      routes.push({ id: r.route_id, shortName: r.route_id, longName: "", type: 3 });
    }
    tripIdx.set(r.trip_id, trips.length);
    trips.push({ id: r.trip_id, route, service: r.service_id, stopTimes: [] });
  });

  // Stop times.
  parseCsv(get("stop_times.txt"), (r) => {
    const t = tripIdx.get(r.trip_id);
    const s = stopIdx.get(r.stop_id);
    if (t === undefined || s === undefined) return;
    let arr = parseGtfsTime(r.arrival_time);
    let dep = parseGtfsTime(r.departure_time);
    if (Number.isNaN(arr)) arr = dep;
    if (Number.isNaN(dep)) dep = arr;
    if (Number.isNaN(arr)) return; // untimed stop, skipped
    trips[t].stopTimes.push({ seq: +r.stop_sequence, stop: s, arr, dep });
  });
  for (const t of trips) {
    t.stopTimes.sort((a, b) => a.seq - b.seq);
    const seen = new Set<number>();
    for (const st of t.stopTimes) {
      const station = stops[st.stop].station;
      if (!seen.has(station)) {
        seen.add(station);
        const rs = stations[station].routes;
        if (!rs.includes(t.route)) rs.push(t.route);
      }
    }
  }

  // Calendars.
  const calendars = new Map<string, Calendar>();
  let minDate = "99999999";
  let maxDate = "00000000";
  const dayKeys = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  parseCsv(get("calendar.txt"), (r) => {
    calendars.set(r.service_id, {
      days: dayKeys.map((k) => r[k] === "1"),
      start: r.start_date,
      end: r.end_date,
    });
    if (r.start_date < minDate) minDate = r.start_date;
    if (r.end_date > maxDate) maxDate = r.end_date;
  });
  const exceptions = new Map<string, Map<string, number>>();
  parseCsv(get("calendar_dates.txt"), (r) => {
    let m = exceptions.get(r.service_id);
    if (!m) exceptions.set(r.service_id, (m = new Map()));
    m.set(r.date, +r.exception_type);
    if (r.exception_type === "1") {
      if (r.date < minDate) minDate = r.date;
      if (r.date > maxDate) maxDate = r.date;
    }
  });

  // Frequencies.
  const frequencies = new Map<number, Frequency[]>();
  parseCsv(get("frequencies.txt"), (r) => {
    const t = tripIdx.get(r.trip_id);
    if (t === undefined) return;
    let f = frequencies.get(t);
    if (!f) frequencies.set(t, (f = []));
    f.push({
      start: parseGtfsTime(r.start_time),
      end: parseGtfsTime(r.end_time),
      headway: +r.headway_secs,
    });
  });

  // Interchange times. UK rail feeds converted from CIF set these at big
  // stations (often 5 to 15 minutes).
  const minTransfer = new Map<number, number>();
  parseCsv(get("transfers.txt"), (r) => {
    if (r.transfer_type !== "2" || r.from_stop_id !== r.to_stop_id) return;
    const st = stopIdx.get(r.from_stop_id);
    const secs = +r.min_transfer_time;
    if (st !== undefined && Number.isFinite(secs)) minTransfer.set(st, secs);
  });
  // A minimum change time set on a parent station applies to its platforms.
  parseCsv(get("transfers.txt"), (r) => {
    if (r.transfer_type !== "2" || r.from_stop_id !== r.to_stop_id) return;
    const st = stationIdx.get(r.from_stop_id);
    const secs = +r.min_transfer_time;
    if (st === undefined || !Number.isFinite(secs)) return;
    for (const stop of stations[st].stops) if (!minTransfer.has(stop)) minTransfer.set(stop, secs);
  });

  return {
    stops,
    stations,
    routes,
    trips,
    calendars,
    exceptions,
    frequencies,
    dateRange: minDate <= maxDate ? [minDate, maxDate] : null,
    minTransfer,
  };
}

/** Weekday index for a YYYYMMDD date, 0 = Monday. */
function weekday(date: string): number {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)));
  return (d.getUTCDay() + 6) % 7;
}

export function addDays(date: string, n: number): string {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

export function activeServices(feed: GtfsFeed, date: string): Set<string> {
  const active = new Set<string>();
  const wd = weekday(date);
  for (const [id, c] of feed.calendars) {
    if (c.days[wd] && c.start <= date && date <= c.end) active.add(id);
  }
  for (const [id, ex] of feed.exceptions) {
    const e = ex.get(date);
    if (e === 1) active.add(id);
    else if (e === 2) active.delete(id);
  }
  return active;
}

/**
 * Elementary connections for one service day, sorted by departure.
 * Times are seconds after midnight of the chosen date; trips from the
 * previous service day that run past midnight are included with negative
 * offsets removed.
 */
export interface Timetable {
  feed: GtfsFeed;
  date: string;
  depStop: Int32Array;
  arrStop: Int32Array;
  depTime: Int32Array;
  arrTime: Int32Array;
  /** Trip instance id (unique per frequency-expanded run). */
  trip: Int32Array;
  /** Route index per trip instance. */
  tripRoute: Int32Array;
  length: number;
}

export function buildTimetable(feed: GtfsFeed, date: string): Timetable {
  const days: [Set<string>, number][] = [
    [activeServices(feed, addDays(date, -1)), -86400],
    [activeServices(feed, date), 0],
  ];
  const conns: [number, number, number, number, number][] = [];
  const tripRoute: number[] = [];

  const emit = (
    t: TripRaw,
    shift: number,
  ) => {
    const sts = t.stopTimes;
    if (sts.length < 2) return;
    const last = sts[sts.length - 1].arr + shift;
    if (last < 0) return; // finished before this day began
    const inst = tripRoute.length;
    tripRoute.push(t.route);
    for (let k = 0; k + 1 < sts.length; k++) {
      const a = sts[k];
      const b = sts[k + 1];
      const dep = a.dep + shift;
      const arr = b.arr + shift;
      if (dep < 0) continue;
      conns.push([a.stop, b.stop, dep, Math.max(arr, dep), inst]);
    }
  };

  feed.trips.forEach((t, ti) => {
    for (const [services, dayShift] of days) {
      if (!services.has(t.service)) continue;
      const freqs = feed.frequencies.get(ti);
      if (!freqs || t.stopTimes.length === 0) {
        emit(t, dayShift);
        continue;
      }
      const base = t.stopTimes[0].dep;
      for (const f of freqs) {
        if (!(f.headway > 0)) continue;
        for (let start = f.start; start < f.end; start += f.headway) {
          emit(t, dayShift + start - base);
        }
      }
    }
  });

  conns.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  const n = conns.length;
  const tt: Timetable = {
    feed,
    date,
    depStop: new Int32Array(n),
    arrStop: new Int32Array(n),
    depTime: new Int32Array(n),
    arrTime: new Int32Array(n),
    trip: new Int32Array(n),
    tripRoute: Int32Array.from(tripRoute),
    length: n,
  };
  for (let i = 0; i < n; i++) {
    const c = conns[i];
    tt.depStop[i] = c[0];
    tt.arrStop[i] = c[1];
    tt.depTime[i] = c[2];
    tt.arrTime[i] = c[3];
    tt.trip[i] = c[4];
  }
  return tt;
}

/**
 * Combine several feeds (for example a regional bus feed and a national
 * rail feed) into one. Ids are prefixed per feed so they cannot clash.
 * Stops from different feeds are not merged: walking transfers between
 * nearby stops connect them.
 */
export function mergeFeeds(feeds: GtfsFeed[]): GtfsFeed {
  if (feeds.length === 1) return feeds[0];
  const out: GtfsFeed = {
    stops: [],
    stations: [],
    routes: [],
    trips: [],
    calendars: new Map(),
    exceptions: new Map(),
    frequencies: new Map(),
    dateRange: null,
    minTransfer: new Map(),
  };
  feeds.forEach((f, k) => {
    const p = `${k}:`;
    const stopOff = out.stops.length;
    const stationOff = out.stations.length;
    const routeOff = out.routes.length;
    const tripOff = out.trips.length;
    for (const s of f.stops) out.stops.push({ ...s, id: p + s.id, station: s.station + stationOff });
    for (const s of f.stations)
      out.stations.push({
        ...s,
        id: p + s.id,
        stops: s.stops.map((i) => i + stopOff),
        routes: s.routes.map((i) => i + routeOff),
      });
    for (const r of f.routes) out.routes.push({ ...r, id: p + r.id });
    for (const t of f.trips)
      out.trips.push({
        id: p + t.id,
        route: t.route + routeOff,
        service: p + t.service,
        stopTimes: t.stopTimes.map((st) => ({ ...st, stop: st.stop + stopOff })),
      });
    for (const [id, c] of f.calendars) out.calendars.set(p + id, c);
    for (const [id, e] of f.exceptions) out.exceptions.set(p + id, e);
    for (const [t, fr] of f.frequencies) out.frequencies.set(t + tripOff, fr);
    for (const [st, secs] of f.minTransfer) out.minTransfer.set(st + stopOff, secs);
    if (f.dateRange) {
      const [a, b] = f.dateRange;
      out.dateRange = out.dateRange
        ? [a < out.dateRange[0] ? a : out.dateRange[0], b > out.dateRange[1] ? b : out.dateRange[1]]
        : [a, b];
    }
  });
  return joinStationsAcrossFeeds(out);
}

/** Words that say what kind of stop it is rather than where it is. */
const GENERIC = new Set(
  "station stn rail railway train tram tramstop metro metrolink underground tube dlr overground bus stop stops interchange the and platform platforms".split(
    " ",
  ),
);

function placeWords(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w && !GENERIC.has(w)),
  );
}

/** Same place if one name's place words are all in the other's. */
export function similarStationNames(a: string, b: string): boolean {
  const wa = placeWords(a);
  const wb = placeWords(b);
  if (!wa.size || !wb.size) return false;
  const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  for (const w of small) if (!big.has(w)) return false;
  return true;
}

/** Stations in different feeds this close, with similar names, are one station. */
export const CROSS_FEED_JOIN_M = 250;

/**
 * How much a station should anchor a join: rail beats metro and tram, which
 * beat ferry, which beats bus. A real parent station beats a stop group.
 */
function stationStrength(feed: GtfsFeed, st: Station): number {
  let best = 0;
  for (const r of st.routes) {
    const t = feed.routes[r].type;
    const rank =
      t === 2 || (t >= 100 && t < 200)
        ? 4
        : t === 0 || t === 1 || t === 5 || t === 7 || t === 12 || (t >= 400 && t < 500) || (t >= 900 && t < 1000)
          ? 3
          : t === 4 || (t >= 1000 && t < 1100)
            ? 2
            : 1;
    best = Math.max(best, rank);
  }
  return best * 2 + (st.id.includes(":stop:") ? 0 : 1);
}

/**
 * Join stations from different feeds that are the same interchange, such as
 * Manchester Piccadilly in a rail feed and Piccadilly in a tram feed, so the
 * zone has one station served by both sets of routes.
 *
 * The strongest station (see stationStrength) keeps its name and position
 * whatever order the feeds were loaded in, and every matching station from
 * other feeds joins it. Names match when one name's place words are all in
 * the other's, so a one-word name like "Victoria" matches "Victoria Coach
 * Station"; the distance limit is what keeps "Piccadilly Gardens" apart from
 * "Piccadilly". For transit line answers that is acceptable: buses stopping
 * right outside an interchange do serve it.
 */
export function joinStationsAcrossFeeds(feed: GtfsFeed): GtfsFeed {
  const feedOf = (st: Station) => st.id.slice(0, st.id.indexOf(":"));
  const n = feed.stations.length;
  const strength = feed.stations.map((st) => stationStrength(feed, st));
  const order = [...Array(n).keys()].sort((a, b) => strength[b] - strength[a] || a - b);
  const target = new Int32Array(n).fill(-1);
  const idx = new Map<string, number[]>(); // coarse grid of anchors
  const cellKey = (p: LatLon, dx = 0, dy = 0) =>
    `${Math.floor(p.lat / 0.005) + dy},${Math.floor(p.lon / 0.008) + dx}`;
  for (const i of order) {
    const st = feed.stations[i];
    search: for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const k of idx.get(cellKey(st, dx, dy)) ?? []) {
          const anchor = feed.stations[k];
          if (feedOf(anchor) === feedOf(st)) continue;
          if (haversine(anchor, st) > CROSS_FEED_JOIN_M) continue;
          if (!similarStationNames(anchor.name, st.name)) continue;
          target[i] = k;
          break search;
        }
      }
    }
    if (target[i] >= 0) continue;
    target[i] = i;
    const key = cellKey(st);
    let b = idx.get(key);
    if (!b) idx.set(key, (b = []));
    b.push(i);
  }
  const keep = [...Array(n).keys()].filter((i) => target[i] === i);
  if (keep.length === n) return feed;
  const newIndex = new Map(keep.map((old, j) => [old, j]));
  const stations: Station[] = keep.map((old) => ({ ...feed.stations[old], stops: [], routes: [] }));
  feed.stations.forEach((st, i) => {
    const dest = stations[newIndex.get(target[i])!];
    dest.stops.push(...st.stops);
    for (const r of st.routes) if (!dest.routes.includes(r)) dest.routes.push(r);
  });
  const stops = feed.stops.map((s) => ({ ...s, station: newIndex.get(target[s.station])! }));
  return { ...feed, stops, stations };
}

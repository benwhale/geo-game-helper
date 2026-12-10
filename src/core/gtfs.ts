import { CsvStream } from "./csv";
import { listZip, streamZipEntry, type ZipEntry } from "./zip";
import { haversine, type LatLon } from "./geo";

/** Same-named stops without a parent station within this distance form one station. */
export const STOP_CLUSTER_M = 150;

/** A parent station further than this from the middle of its platforms is misplaced. */
export const PARENT_MAX_OFFSET_M = 1000;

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
  /** This trip's stop times are rows first .. first + count - 1 of GtfsFeed.stopTimes. */
  first: number;
  count: number;
}

/**
 * All stop times, grouped by trip and ordered by stop_sequence. Flat typed
 * arrays, because a big city has tens of millions of them.
 */
export interface StopTimes {
  stop: Int32Array;
  arr: Int32Array;
  dep: Int32Array;
}

export interface LoadOptions {
  /**
   * Keep only trips that run on one of these dates (YYYYMMDD). Regional
   * feeds hold months of timetables; a game needs one or two days.
   */
  dates?: string[];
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
  stopTimes: StopTimes;
  calendars: Map<string, Calendar>;
  /** service_id -> date (YYYYMMDD) -> 1 added, 2 removed */
  exceptions: Map<string, Map<string, number>>;
  frequencies: Map<number, Frequency[]>;
  /** Earliest and latest service dates found, YYYYMMDD. */
  dateRange: [string, string] | null;
  /** Minimum change time at a stop (transfers.txt, same stop, type 2), seconds. */
  minTransfer: Map<number, number>;
  /** When the feed was loaded for some dates only, those dates (YYYYMMDD). */
  loadedDates?: string[];
}

/** Parse "HH:MM:SS" (hours may exceed 24) to seconds. NaN when empty. */
export function parseGtfsTime(t: string): number {
  if (!t) return NaN;
  // Fast path for the usual "HH:MM:SS".
  if (t.length === 8 && t.charCodeAt(2) === 58 && t.charCodeAt(5) === 58) {
    const d = (k: number) => t.charCodeAt(k) - 48;
    const v = (d(0) * 10 + d(1)) * 3600 + (d(3) * 10 + d(4)) * 60 + d(6) * 10 + d(7);
    if (v >= 0) return v;
  }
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

/** Reads GTFS tables row by row, whatever they are stored in. */
interface TableSource {
  has(file: string): boolean;
  /** Calls makeRow with the header, then the returned function per row. */
  read(file: string, makeRow: (header: string[]) => (fields: string[]) => void): void;
}

/** Rows as objects keyed by header, for the small tables. */
function readRows(src: TableSource, file: string, onRow: (r: Record<string, string>) => void): void {
  src.read(file, (header) => (f) => {
    const r: Record<string, string> = {};
    for (let k = 0; k < header.length; k++) r[header[k]] = (f[k] ?? "").trim();
    onRow(r);
  });
}

/**
 * Unzip a GTFS archive (files may sit in a subfolder) and parse it. Each
 * file is decompressed and parsed in chunks, so a regional feed whose
 * stop_times.txt is far bigger than the largest possible string (about
 * 512 MB) still loads. shapes.txt is never read.
 */
export function loadGtfsZip(
  zip: Uint8Array,
  opts: LoadOptions & { onProgress?: (file: string, fraction: number) => void } = {},
): GtfsFeed {
  const entries = new Map<string, ZipEntry>();
  for (const e of listZip(zip)) {
    const base = e.name.split("/").pop()!.toLowerCase();
    if (base.endsWith(".txt")) entries.set(base, e);
  }
  return parseSource(
    {
      has: (f) => entries.has(f),
      read(file, makeRow) {
        const e = entries.get(file);
        if (!e) return;
        const dec = new TextDecoder("utf-8");
        let onRow: ((f: string[]) => void) | null = null;
        const csv = new CsvStream(
          (h) => (onRow = makeRow(h)),
          (f) => onRow!(f),
        );
        let done = 0;
        streamZipEntry(zip, e, (bytes, final) => {
          csv.push(dec.decode(bytes, { stream: !final }));
          done += bytes.length;
          opts.onProgress?.(file, e.size ? done / e.size : 1);
        });
        csv.end();
      },
    },
    opts,
  );
}

/** Parse GTFS from a map of file name (e.g. "stops.txt") to contents. */
export function parseGtfs(files: Map<string, string>, opts: LoadOptions = {}): GtfsFeed {
  return parseSource(
    {
      has: (f) => files.has(f),
      read(file, makeRow) {
        const text = files.get(file);
        if (text === undefined) return;
        let onRow: ((f: string[]) => void) | null = null;
        const csv = new CsvStream(
          (h) => (onRow = makeRow(h)),
          (f) => onRow!(f),
        );
        csv.push(text);
        csv.end();
      },
    },
    opts,
  );
}

/** Growable Int32Array. */
class IntBuf {
  a = new Int32Array(1 << 16);
  n = 0;
  push(v: number) {
    if (this.n === this.a.length) {
      const b = new Int32Array(Math.ceil(this.a.length * 1.5));
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
}

/** Parse GTFS from a map of file name (e.g. "stops.txt") to contents. */
function parseSource(src: TableSource, opts: LoadOptions): GtfsFeed {
  if (!src.has("stops.txt") || !src.has("stop_times.txt") || !src.has("trips.txt")) {
    throw new Error("Not a GTFS feed: stops.txt, trips.txt and stop_times.txt are required");
  }

  // Stops and stations.
  const rawStops: Record<string, string>[] = [];
  readRows(src, "stops.txt", (r) => rawStops.push(r));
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
  // Fix up stations whose parent has no usable coordinates, or sits far
  // from its own platforms: NaPTAN puts Belsize Park tube station's parent
  // in the Irish Sea. Those move to the middle of their platforms.
  for (const s of stations) {
    const lat = s.stops.reduce((a, i) => a + stops[i].lat, 0) / s.stops.length;
    const lon = s.stops.reduce((a, i) => a + stops[i].lon, 0) / s.stops.length;
    const bad = !Number.isFinite(s.lat) || !Number.isFinite(s.lon) || (s.lat === 0 && s.lon === 0);
    if (bad || haversine(s, { lat, lon }) > PARENT_MAX_OFFSET_M) {
      s.lat = lat;
      s.lon = lon;
    }
  }

  // Routes.
  const routes: Route[] = [];
  const routeIdx = new Map<string, number>();
  readRows(src, "routes.txt", (r) => {
    routeIdx.set(r.route_id, routes.length);
    routes.push({
      id: r.route_id,
      shortName: r.route_short_name,
      longName: r.route_long_name,
      type: Number.isFinite(parseInt(r.route_type, 10)) ? parseInt(r.route_type, 10) : 3,
      color: r.route_color ? `#${r.route_color}` : undefined,
    });
  });

  // Calendars.
  const calendars = new Map<string, Calendar>();
  let minDate = "99999999";
  let maxDate = "00000000";
  const dayKeys = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  readRows(src, "calendar.txt", (r) => {
    calendars.set(r.service_id, {
      days: dayKeys.map((k) => r[k] === "1"),
      start: r.start_date,
      end: r.end_date,
    });
    if (r.start_date < minDate) minDate = r.start_date;
    if (r.end_date > maxDate) maxDate = r.end_date;
  });
  const exceptions = new Map<string, Map<string, number>>();
  readRows(src, "calendar_dates.txt", (r) => {
    let m = exceptions.get(r.service_id);
    if (!m) exceptions.set(r.service_id, (m = new Map()));
    m.set(r.date, +r.exception_type);
    if (r.exception_type === "1") {
      if (r.date < minDate) minDate = r.date;
      if (r.date > maxDate) maxDate = r.date;
    }
  });

  let keepService: ((id: string) => boolean) | null = null;
  if (opts.dates?.length) {
    const keep = new Set<string>();
    for (const d of opts.dates) for (const id of activeServices({ calendars, exceptions }, d)) keep.add(id);
    keepService = (id) => keep.has(id);
  }

  // Trips.
  const trips: TripRaw[] = [];
  const tripIdx = new Map<string, number>();
  readRows(src, "trips.txt", (r) => {
    if (keepService && !keepService(r.service_id)) return;
    let route = routeIdx.get(r.route_id);
    if (route === undefined) {
      route = routes.length;
      routeIdx.set(r.route_id, route);
      routes.push({ id: r.route_id, shortName: r.route_id, longName: "", type: 3 });
    }
    tripIdx.set(r.trip_id, trips.length);
    trips.push({ id: r.trip_id, route, service: r.service_id, first: 0, count: 0 });
  });

  // Stop times, read by column index into flat typed arrays.
  const rTrip = new IntBuf();
  const rSeq = new IntBuf();
  const rStop = new IntBuf();
  const rArr = new IntBuf();
  const rDep = new IntBuf();
  src.read("stop_times.txt", (header) => {
    const col = (n: string) => header.indexOf(n);
    const [tid, at, dt, sid, seq] = ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"].map(col);
    const get = (f: string[], i: number) => (i < 0 ? "" : (f[i] ?? "").trim());
    let lastId: string | undefined;
    let lastTrip: number | undefined;
    return (f) => {
      const id = get(f, tid);
      if (id !== lastId) {
        lastId = id;
        lastTrip = tripIdx.get(id);
      }
      if (lastTrip === undefined) return;
      const s = stopIdx.get(get(f, sid));
      if (s === undefined) return;
      let arr = parseGtfsTime(get(f, at));
      let dep = parseGtfsTime(get(f, dt));
      if (Number.isNaN(arr)) arr = dep;
      if (Number.isNaN(dep)) dep = arr;
      if (Number.isNaN(arr)) return; // untimed stop, skipped
      rTrip.push(lastTrip);
      rSeq.push(+get(f, seq));
      rStop.push(s);
      rArr.push(arr);
      rDep.push(dep);
    };
  });
  const stopTimes = groupStopTimes(trips, rTrip, rSeq, rStop, rArr, rDep);
  for (const t of trips) {
    const seen = new Set<number>();
    for (let k = t.first; k < t.first + t.count; k++) {
      const station = stops[stopTimes.stop[k]].station;
      if (!seen.has(station)) {
        seen.add(station);
        const rs = stations[station].routes;
        if (!rs.includes(t.route)) rs.push(t.route);
      }
    }
  }

  // Frequencies.
  const frequencies = new Map<number, Frequency[]>();
  readRows(src, "frequencies.txt", (r) => {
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
  readRows(src, "transfers.txt", (r) => {
    if (r.transfer_type !== "2" || r.from_stop_id !== r.to_stop_id) return;
    const st = stopIdx.get(r.from_stop_id);
    const secs = +r.min_transfer_time;
    if (st !== undefined && Number.isFinite(secs)) minTransfer.set(st, secs);
  });
  // A minimum change time set on a parent station applies to its platforms.
  readRows(src, "transfers.txt", (r) => {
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
    stopTimes,
    calendars,
    exceptions,
    frequencies,
    dateRange: minDate <= maxDate ? [minDate, maxDate] : null,
    minTransfer,
    loadedDates: opts.dates?.length ? [...opts.dates] : undefined,
  };
}

/** Order rows by trip then stop_sequence and record each trip's range. */
function groupStopTimes(
  trips: TripRaw[],
  rTrip: IntBuf,
  rSeq: IntBuf,
  rStop: IntBuf,
  rArr: IntBuf,
  rDep: IntBuf,
): StopTimes {
  const n = rTrip.n;
  const tr = rTrip.a;
  for (let i = 0; i < n; i++) trips[tr[i]].count++;
  let o = 0;
  for (const t of trips) (t.first = o), (o += t.count);
  // Counting sort by trip (stable, so file order is kept within a trip).
  const fill = new Int32Array(trips.length);
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const t = tr[i];
    order[trips[t].first + fill[t]++] = i;
  }
  const seq = rSeq.a;
  for (const t of trips) {
    for (let k = t.first + 1; k < t.first + t.count; k++) {
      if (seq[order[k]] < seq[order[k - 1]]) {
        const part = Array.from(order.subarray(t.first, t.first + t.count)).sort((a, b) => seq[a] - seq[b]);
        order.set(part, t.first);
        break;
      }
    }
  }
  const pick = (src: Int32Array) => {
    const out = new Int32Array(n);
    for (let k = 0; k < n; k++) out[k] = src[order[k]];
    return out;
  };
  return { stop: pick(rStop.a), arr: pick(rArr.a), dep: pick(rDep.a) };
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

/**
 * Whether a feed loaded with LoadOptions.dates can run a game on this day.
 * The day before must be loaded too, for trips that run past midnight.
 */
export function feedCoversDay(feed: Pick<GtfsFeed, "loadedDates">, day: string): boolean {
  const loaded = feed.loadedDates;
  return !loaded || (loaded.includes(day) && loaded.includes(addDays(day, -1)));
}

export function activeServices(feed: Pick<GtfsFeed, "calendars" | "exceptions">, date: string): Set<string> {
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
  const st = feed.stopTimes;
  const tripRoute: number[] = [];
  // Connections are written straight into growable typed arrays: a big
  // city has millions per day, too many for one JS array each.
  let cap = 1 << 16;
  let n = 0;
  let depStop = new Int32Array(cap);
  let arrStop = new Int32Array(cap);
  let depTime = new Int32Array(cap);
  let arrTime = new Int32Array(cap);
  let trip = new Int32Array(cap);
  const grow = () => {
    cap = Math.ceil(cap * 1.5);
    const g = (a: Int32Array) => {
      const b = new Int32Array(cap);
      b.set(a);
      return b;
    };
    depStop = g(depStop);
    arrStop = g(arrStop);
    depTime = g(depTime);
    arrTime = g(arrTime);
    trip = g(trip);
  };

  const emit = (t: TripRaw, shift: number) => {
    if (t.count < 2) return;
    const end = t.first + t.count;
    if (st.arr[end - 1] + shift < 0) return; // finished before this day began
    const inst = tripRoute.length;
    tripRoute.push(t.route);
    for (let k = t.first; k + 1 < end; k++) {
      const dep = st.dep[k] + shift;
      if (dep < 0) continue;
      const arr = st.arr[k + 1] + shift;
      if (n === cap) grow();
      depStop[n] = st.stop[k];
      arrStop[n] = st.stop[k + 1];
      depTime[n] = dep;
      arrTime[n] = Math.max(arr, dep);
      trip[n] = inst;
      n++;
    }
  };

  feed.trips.forEach((t, ti) => {
    for (const [services, dayShift] of days) {
      if (!services.has(t.service)) continue;
      const freqs = feed.frequencies.get(ti);
      if (!freqs || t.count === 0) {
        emit(t, dayShift);
        continue;
      }
      const base = st.dep[t.first];
      for (const f of freqs) {
        if (!(f.headway > 0)) continue;
        for (let start = f.start; start < f.end; start += f.headway) {
          emit(t, dayShift + start - base);
        }
      }
    }
  });

  // Sort by departure, then arrival: two stable counting-sort passes
  // (least significant key first), linear in the number of connections.
  let order: Int32Array = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order = countingSort(order, arrTime);
  order = countingSort(order, depTime);
  const pick = (src: Int32Array) => {
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) out[i] = src[order[i]];
    return out;
  };
  return {
    feed,
    date,
    depStop: pick(depStop),
    arrStop: pick(arrStop),
    depTime: pick(depTime),
    arrTime: pick(arrTime),
    trip: pick(trip),
    tripRoute: Int32Array.from(tripRoute),
    length: n,
  };
}

/** Stable sort of the indices in order by key[index] (non-negative ints). */
function countingSort(order: Int32Array, key: Int32Array): Int32Array {
  let max = 0;
  for (let i = 0; i < order.length; i++) if (key[order[i]] > max) max = key[order[i]];
  const count = new Int32Array(max + 2);
  for (let i = 0; i < order.length; i++) count[key[order[i]] + 1]++;
  for (let k = 1; k < count.length; k++) count[k] += count[k - 1];
  const out = new Int32Array(order.length);
  for (let i = 0; i < order.length; i++) out[count[key[order[i]]]++] = order[i];
  return out;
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
    stopTimes: {
      stop: new Int32Array(feeds.reduce((a, f) => a + f.stopTimes.stop.length, 0)),
      arr: new Int32Array(feeds.reduce((a, f) => a + f.stopTimes.arr.length, 0)),
      dep: new Int32Array(feeds.reduce((a, f) => a + f.stopTimes.dep.length, 0)),
    },
    calendars: new Map(),
    exceptions: new Map(),
    frequencies: new Map(),
    dateRange: null,
    minTransfer: new Map(),
    loadedDates: feeds[0].loadedDates,
  };
  feeds.forEach((f, k) => {
    const p = `${k}:`;
    const stopOff = out.stops.length;
    const stationOff = out.stations.length;
    const routeOff = out.routes.length;
    const tripOff = out.trips.length;
    const stOff = feeds.slice(0, k).reduce((a, g) => a + g.stopTimes.stop.length, 0);
    const st = f.stopTimes;
    for (let i = 0; i < st.stop.length; i++) out.stopTimes.stop[stOff + i] = st.stop[i] + stopOff;
    out.stopTimes.arr.set(st.arr, stOff);
    out.stopTimes.dep.set(st.dep, stOff);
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
        first: t.first + stOff,
        count: t.count,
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

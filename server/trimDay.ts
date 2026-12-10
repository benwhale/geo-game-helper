/**
 * Cut a GTFS zip down to a few service days (and optionally an area),
 * writing a new zip as a stream. Used by the timetable server so a phone
 * downloads tens of megabytes for one game day instead of a whole regional
 * feed. Nothing here builds a string bigger than one row, so a 1.6 GB
 * stop_times.txt is fine.
 */
import { Zip, ZipDeflate, strToU8 } from "fflate";
import { CsvStream } from "../src/core/csv";
import type { BBox } from "../src/core/geo";
import { activeServices, addDays, parseGtfsTime } from "../src/core/gtfs";
import { listZip, streamZipEntry, type ZipEntry } from "../src/core/zip";

/** Decompresses one zip entry, passing chunks on. May be async. */
export type EntryStreamer = (
  zip: Uint8Array,
  entry: ZipEntry,
  onChunk: (bytes: Uint8Array, final: boolean) => void,
) => void | Promise<void>;

export interface TrimDayOptions {
  /**
   * The game day (YYYYMMDD). Trips running that day are kept whole; trips
   * that only run the day before keep just their stops after midnight,
   * which is all the router uses from them.
   */
  date: string;
  /** Unzip with something faster than fflate, such as Node's zlib. */
  stream?: EntryStreamer;
  /** Keep only stops inside this box. */
  bbox?: BBox;
}

export interface TrimDayStats {
  stops: number;
  routes: number;
  trips: number;
  stopTimes: number;
}

/** Columns kept per file; the rest are not used by the app. */
const KEEP: Record<string, string[]> = {
  "stops.txt": ["stop_id", "stop_name", "stop_lat", "stop_lon", "location_type", "parent_station"],
  "routes.txt": ["route_id", "agency_id", "route_short_name", "route_long_name", "route_type", "route_color"],
  "trips.txt": ["route_id", "service_id", "trip_id"],
  "stop_times.txt": ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
  "calendar.txt": [
    "service_id",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "start_date",
    "end_date",
  ],
  "calendar_dates.txt": ["service_id", "date", "exception_type"],
  "frequencies.txt": ["trip_id", "start_time", "end_time", "headway_secs"],
  "transfers.txt": ["from_stop_id", "to_stop_id", "transfer_type", "min_transfer_time"],
  "agency.txt": ["agency_id", "agency_name", "agency_url", "agency_timezone"],
};

const csvField = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

type Row = (col: string) => string;

/** Read a table from the zip; onRow gets a column getter. */
async function readTable(
  zip: Uint8Array,
  entries: Map<string, ZipEntry>,
  file: string,
  onRow: (get: Row) => void,
  stream: EntryStreamer,
): Promise<boolean> {
  const e = entries.get(file);
  if (!e) return false;
  const dec = new TextDecoder("utf-8");
  let cols = new Map<string, number>();
  let fields: string[] = [];
  const get: Row = (c) => {
    const i = cols.get(c);
    return i === undefined ? "" : (fields[i] ?? "").trim();
  };
  const csv = new CsvStream(
    (h) => (cols = new Map(h.map((name, i) => [name, i]))),
    (f) => {
      fields = f;
      onRow(get);
    },
  );
  await stream(zip, e, (bytes, final) => csv.push(dec.decode(bytes, { stream: !final })));
  csv.end();
  return true;
}

/**
 * Trim a GTFS zip. Output chunks are passed to onData; the last call has
 * final set. Returns counts of what was kept.
 */
export async function trimDays(
  zip: Uint8Array,
  opts: TrimDayOptions,
  onData: (chunk: Uint8Array, final: boolean) => void,
): Promise<TrimDayStats> {
  const stream = opts.stream ?? streamZipEntry;
  const read = (file: string, onRow: (get: Row) => void) => readTable(zip, entries, file, onRow, stream);
  const entries = new Map<string, ZipEntry>();
  for (const e of listZip(zip)) entries.set(e.name.split("/").pop()!.toLowerCase(), e);
  if (!entries.has("stops.txt") || !entries.has("trips.txt") || !entries.has("stop_times.txt")) {
    throw new Error("Not a GTFS feed: stops.txt, trips.txt and stop_times.txt are required");
  }

  const out = new Zip((err, chunk, final) => {
    if (err) throw err;
    onData(chunk, final);
  });
  /** Write a whole file from rows of values in KEEP order. */
  const openFile = (file: string) => {
    // Level 1: several times faster than 6 and only a little bigger.
    const f = file === "stop_times.txt" ? new ZipDeflate(file, { level: 1 }) : new ZipDeflate(file, { level: 6 });
    out.add(f);
    const cols = KEEP[file];
    let buf = cols.join(",") + "\n";
    return {
      row(get: Row) {
        buf += cols.map((c) => csvField(get(c))).join(",") + "\n";
        if (buf.length > 1 << 20) {
          f.push(strToU8(buf));
          buf = "";
        }
      },
      end() {
        f.push(strToU8(buf), true);
      },
    };
  };
  /** Rows are copied as getters over a frozen copy of their fields. */
  const snapshot = (get: Row): Row => {
    const m = new Map<string, string>();
    for (const c of Object.values(KEEP).flat()) {
      const v = get(c);
      if (v) m.set(c, v);
    }
    return (c) => m.get(c) ?? "";
  };

  // Services running on the dates.
  const calendars = new Map<string, { days: boolean[]; start: string; end: string }>();
  const calRows = new Map<string, Row>();
  const dayKeys = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  await read("calendar.txt", (get) => {
    calendars.set(get("service_id"), {
      days: dayKeys.map((d) => get(d) === "1"),
      start: get("start_date"),
      end: get("end_date"),
    });
    calRows.set(get("service_id"), snapshot(get));
  });
  const exceptions = new Map<string, Map<string, number>>();
  const cdRows: Row[] = [];
  const day = opts.date;
  const prev = addDays(day, -1);
  const dateSet = new Set([prev, day]);
  await read("calendar_dates.txt", (get) => {
    const d = get("date");
    if (!dateSet.has(d)) return;
    let m = exceptions.get(get("service_id"));
    if (!m) exceptions.set(get("service_id"), (m = new Map()));
    m.set(d, +get("exception_type"));
    cdRows.push(snapshot(get));
  });
  const today = activeServices({ calendars, exceptions }, day);
  const yesterday = activeServices({ calendars, exceptions }, prev);
  const services = new Set([...today, ...yesterday]);

  // Stops in the area, and parent stations.
  const stopRows = new Map<string, { row: Row; parent: string; keep: boolean }>();
  const bb = opts.bbox;
  await read("stops.txt", (get) => {
    const lt = get("location_type") || "0";
    const lat = +get("stop_lat");
    const lon = +get("stop_lon");
    const inBox = !bb || (lat >= bb.minLat && lat <= bb.maxLat && lon >= bb.minLon && lon <= bb.maxLon);
    if (lt === "1" || (lt === "0" && inBox)) {
      stopRows.set(get("stop_id"), { row: snapshot(get), parent: get("parent_station"), keep: lt === "0" });
    }
  });

  // Trips on those services.
  const trips = new Map<string, Row>();
  /** Trips that only run the day before: keep their after-midnight part. */
  const lateOnly = new Set<string>();
  await read("trips.txt", (get) => {
    const sid = get("service_id");
    if (!services.has(sid)) return;
    trips.set(get("trip_id"), snapshot(get));
    if (!today.has(sid)) lateOnly.add(get("trip_id"));
  });

  // Stop times, streamed straight into the output.
  const usedTrips = new Set<string>();
  const usedStops = new Set<string>();
  let stopTimes = 0;
  const st = openFile("stop_times.txt");
  await read("stop_times.txt", (get) => {
    const trip = get("trip_id");
    if (!trips.has(trip)) return;
    const stop = get("stop_id");
    if (!stopRows.get(stop)?.keep) return;
    if (lateOnly.has(trip) && !(parseGtfsTime(get("departure_time") || get("arrival_time")) >= 86400)) return;
    usedTrips.add(trip);
    usedStops.add(stop);
    stopTimes++;
    st.row(get);
  });
  st.end();

  const write = (file: string, rows: Iterable<Row>) => {
    const f = openFile(file);
    for (const r of rows) f.row(r);
    f.end();
  };
  const tripRows = [...usedTrips].map((t) => trips.get(t)!);
  write("trips.txt", tripRows);
  const keptStops = new Set(usedStops);
  for (const s of usedStops) {
    const p = stopRows.get(s)!.parent;
    if (p && stopRows.has(p)) keptStops.add(p);
  }
  write(
    "stops.txt",
    [...keptStops].map((s) => stopRows.get(s)!.row),
  );
  const usedRoutes = new Set(tripRows.map((r) => r("route_id")));
  const routeRows: Row[] = [];
  await read("routes.txt", (get) => {
    if (usedRoutes.has(get("route_id"))) routeRows.push(snapshot(get));
  });
  write("routes.txt", routeRows);
  const usedServices = new Set(tripRows.map((r) => r("service_id")));
  write(
    "calendar.txt",
    [...calRows].filter(([id]) => usedServices.has(id)).map(([, r]) => r),
  );
  write(
    "calendar_dates.txt",
    cdRows.filter((r) => usedServices.has(r("service_id"))),
  );
  for (const [file, keep] of [
    ["frequencies.txt", (g: Row) => usedTrips.has(g("trip_id"))],
    ["transfers.txt", (g: Row) => keptStops.has(g("from_stop_id")) && keptStops.has(g("to_stop_id"))],
    ["agency.txt", () => true],
  ] as const) {
    if (!entries.has(file)) continue;
    const rows: Row[] = [];
    await read(file, (g) => {
      if (keep(g)) rows.push(snapshot(g));
    });
    write(file, rows);
  }
  out.end();
  return { stops: usedStops.size, routes: usedRoutes.size, trips: usedTrips.size, stopTimes };
}

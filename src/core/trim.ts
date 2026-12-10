import type { BBox } from "./geo";
import { addDays } from "./gtfs";

/**
 * Cut a GTFS feed down to a game area and a few days, so that a national
 * feed (like all of England's buses) becomes small enough for a browser.
 *
 * Works line by line so that multi-gigabyte stop_times.txt files never sit
 * in memory whole. Quoted fields are handled, but not quoted line breaks
 * (GTFS feeds do not use them in practice).
 */

export type LineSource = (file: string, onLine: (line: string) => void) => Promise<boolean>;

export interface TrimOptions {
  bbox: BBox;
  /** First and last service dates to keep, YYYYMMDD. */
  from: string;
  to: string;
}

export interface TrimStats {
  stops: number;
  trips: number;
  stopTimes: number;
  routes: number;
}

export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  const out: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

/** Read a CSV file as header + rows of raw lines with parsed fields. */
async function readTable(
  src: LineSource,
  file: string,
  onRow: (get: (col: string) => string, raw: string) => void,
): Promise<string | null> {
  let header: string | null = null;
  let cols = new Map<string, number>();
  const found = await src(file, (line) => {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (header === null) {
      header = line.replace(/^﻿/, "");
      cols = new Map(splitCsvLine(header).map((h, i) => [h.trim(), i]));
      return;
    }
    if (!line) return;
    const f = splitCsvLine(line);
    onRow((c) => (f[cols.get(c) ?? -1] ?? "").trim(), line);
  });
  return found ? header : null;
}

function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

function weekday(date: string): number {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)));
  return (d.getUTCDay() + 6) % 7;
}

export async function trimGtfs(
  src: LineSource,
  opts: TrimOptions,
): Promise<{ files: Map<string, string>; stats: TrimStats }> {
  const { bbox } = opts;
  const out = new Map<string, string>();
  const put = (file: string, header: string | null, rows: string[]) => {
    if (header !== null) out.set(file, [header, ...rows].join("\n") + "\n");
  };

  // Stops in the box, plus their parent stations.
  const stopRows = new Map<string, { raw: string; parent: string; inBox: boolean; lt: string }>();
  const stopsHeader = await readTable(src, "stops.txt", (get, raw) => {
    const lat = +get("stop_lat");
    const lon = +get("stop_lon");
    const inBox = lat >= bbox.minLat && lat <= bbox.maxLat && lon >= bbox.minLon && lon <= bbox.maxLon;
    const lt = get("location_type") || "0";
    if (inBox || lt === "1") stopRows.set(get("stop_id"), { raw, parent: get("parent_station"), inBox, lt });
  });
  if (stopsHeader === null) throw new Error("stops.txt missing");
  const keptStops = new Set<string>();
  for (const [id, s] of stopRows) if (s.inBox && s.lt === "0") keptStops.add(id);

  // Services running in the date window.
  // Start a day early: trips from the evening before run past midnight.
  const from = addDays(opts.from, -1);
  const window = datesBetween(from, opts.to);
  const services = new Set<string>();
  const calRows: string[] = [];
  const calHeader = await readTable(src, "calendar.txt", (get, raw) => {
    const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map(
      (d) => get(d) === "1",
    );
    const start = get("start_date");
    const end = get("end_date");
    if (window.some((d) => d >= start && d <= end && days[weekday(d)])) {
      services.add(get("service_id"));
      calRows.push(raw);
    }
  });
  const cdRows: { service: string; raw: string }[] = [];
  const cdHeader = await readTable(src, "calendar_dates.txt", (get, raw) => {
    const d = get("date");
    if (d < from || d > opts.to) return;
    cdRows.push({ service: get("service_id"), raw });
    if (get("exception_type") === "1") services.add(get("service_id"));
  });
  put("calendar.txt", calHeader, calRows);
  put(
    "calendar_dates.txt",
    cdHeader,
    cdRows.filter((r) => services.has(r.service)).map((r) => r.raw),
  );

  // Trips on those services.
  const tripRoute = new Map<string, string>();
  const tripRaw = new Map<string, string>();
  const tripsHeader = await readTable(src, "trips.txt", (get, raw) => {
    if (!services.has(get("service_id"))) return;
    tripRoute.set(get("trip_id"), get("route_id"));
    tripRaw.set(get("trip_id"), raw);
  });

  // Stop times at kept stops on kept trips.
  const byTrip = new Map<string, string[]>();
  const stHeader = await readTable(src, "stop_times.txt", (get, raw) => {
    const trip = get("trip_id");
    if (!tripRoute.has(trip) || !keptStops.has(get("stop_id"))) return;
    let a = byTrip.get(trip);
    if (!a) byTrip.set(trip, (a = []));
    a.push(raw);
  });
  const finalTrips = new Set<string>();
  const stRows: string[] = [];
  for (const [trip, rows] of byTrip) {
    if (rows.length < 2) continue;
    finalTrips.add(trip);
    for (const r of rows) stRows.push(r);
  }
  put("stop_times.txt", stHeader, stRows);
  put(
    "trips.txt",
    tripsHeader,
    [...finalTrips].map((t) => tripRaw.get(t)!),
  );

  // Stops actually used, and their parents.
  const usedStops = new Set<string>();
  const stCols = splitCsvLine(stHeader ?? "").map((h) => h.trim());
  const stopCol = stCols.indexOf("stop_id");
  for (const raw of stRows) usedStops.add(splitCsvLine(raw)[stopCol]);
  const parents = new Set<string>();
  for (const id of usedStops) {
    const p = stopRows.get(id)?.parent;
    if (p) parents.add(p);
  }
  put(
    "stops.txt",
    stopsHeader,
    [...stopRows].filter(([id]) => usedStops.has(id) || parents.has(id)).map(([, s]) => s.raw),
  );

  const usedRoutes = new Set([...finalTrips].map((t) => tripRoute.get(t)!));
  const routeRows: string[] = [];
  const routesHeader = await readTable(src, "routes.txt", (get, raw) => {
    if (usedRoutes.has(get("route_id"))) routeRows.push(raw);
  });
  put("routes.txt", routesHeader, routeRows);

  const freqRows: string[] = [];
  const freqHeader = await readTable(src, "frequencies.txt", (get, raw) => {
    if (finalTrips.has(get("trip_id"))) freqRows.push(raw);
  });
  put("frequencies.txt", freqHeader, freqRows);

  // Interchange times (rail feeds converted from CIF rely on these).
  const keptIds = new Set([...stopRows].filter(([id]) => usedStops.has(id) || parents.has(id)).map(([id]) => id));
  const transferRows: string[] = [];
  const transfersHeader = await readTable(src, "transfers.txt", (get, raw) => {
    if (keptIds.has(get("from_stop_id")) && keptIds.has(get("to_stop_id"))) transferRows.push(raw);
  });
  put("transfers.txt", transfersHeader, transferRows);

  const agencyRows: string[] = [];
  put("agency.txt", await readTable(src, "agency.txt", (_g, raw) => agencyRows.push(raw)), agencyRows);

  return {
    files: out,
    stats: { stops: usedStops.size, trips: finalTrips.size, stopTimes: stRows.length, routes: usedRoutes.size },
  };
}

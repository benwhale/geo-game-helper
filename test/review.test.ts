import { describe, expect, it } from "vitest";
import { buildTimetable, cleanStopName, parseGtfs } from "../src/core/gtfs";
import { journeyTo, reach } from "../src/core/router";
import { gtfsFeatureSets, isNonBusStation, isRailRouteType, makeFeatureSet } from "../src/core/features";
import { haversine, offset } from "../src/core/geo";
import { PointIndex } from "../src/core/spatialIndex";
import { applyQuestion, CandidateGrid, type Zone } from "../src/core/candidates";
import { answerFor, compileQuestion } from "../src/core/questions";
import { effectivePreset } from "../src/core/game";
import { scoreZones } from "../src/core/difficulty";
import { DATE, ORIGIN, toyFeed } from "./fixture";
import { MILE_M } from "../src/core/geo";

const CAL = "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,1,1,20260101,20271231";
const at = (e: number, n = 0) => offset(ORIGIN, e, n);
const stopsCsv = (rows: [string, string, number, number][]) =>
  "stop_id,stop_name,stop_lat,stop_lon\n" + rows.map(([id, name, e, n]) => `${id},${name},${at(e, n).lat},${at(e, n).lon}`).join("\n");

function feed(files: Record<string, string>) {
  return parseGtfs(new Map(Object.entries({ "calendar.txt": CAL, ...files })));
}

describe("route types", () => {
  it("keeps tram as type 0 and recognises extended types", () => {
    const f = feed({
      "stops.txt": stopsCsv([["A", "A", 0, 0], ["B", "B", 1000, 0]]),
      "routes.txt": "route_id,route_short_name,route_long_name,route_type\nT,Tram,,0\nC,Coach,,202\nR,Rail,,100",
      "trips.txt": "route_id,service_id,trip_id\nT,WK,t1",
      "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt1,08:00:00,08:00:00,A,1\nt1,08:05:00,08:05:00,B,2",
    });
    expect(f.routes.map((r) => r.type)).toEqual([0, 202, 100]);
    expect(isRailRouteType(0)).toBe(true);
    expect(isRailRouteType(202)).toBe(false);
    expect(isNonBusStation(f, 0)).toBe(true);
    expect(gtfsFeatureSets(f).find((s) => s.key === "rail-station")!.features).toHaveLength(2);
  });
});

describe("calendars and overnight trips", () => {
  const files = {
    "stops.txt": stopsCsv([["A", "A", 0, 0], ["B", "B", 5000, 0], ["C", "C", 10000, 0]]),
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\nN,N1,,3",
    "trips.txt": "route_id,service_id,trip_id\nN,WK,late\nN,WK,day",
    "stop_times.txt": [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
      "late,23:50:00,23:50:00,A,1",
      "late,24:10:00,24:10:00,B,2",
      "late,24:30:00,24:30:00,C,3",
      "day,09:00:00,09:00:00,A,1",
      "day,09:10:00,09:10:00,B,2",
    ].join("\n"),
  };

  it("includes the previous day's trips that run past midnight", () => {
    const tt = buildTimetable(feed(files), DATE);
    const r = reach(tt, at(5000), 0, 3600);
    // Boards "late" (yesterday) at B 00:10, reaches C at 00:30.
    expect(r.stationArrival[2]).toBe(30 * 60);
  });

  it("applies calendar_dates removals", () => {
    const f = feed({ ...files, "calendar_dates.txt": `service_id,date,exception_type\nWK,${DATE},2` });
    const tt = buildTimetable(f, DATE);
    // Only yesterday's late trip remains, from midnight on.
    expect(tt.length).toBe(1);
  });
});

describe("routing details", () => {
  it("prefers a later express that overtakes a stopping train", () => {
    const f = feed({
      "stops.txt": stopsCsv([["A", "A", 0, 0], ["M", "M", 20000, 0], ["Z", "Z", 40000, 0]]),
      "routes.txt": "route_id,route_short_name,route_long_name,route_type\nS,Stopper,,2\nE,Express,,2",
      "trips.txt": "route_id,service_id,trip_id\nS,WK,s\nE,WK,e",
      "stop_times.txt": [
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
        "s,08:00:00,08:00:00,A,1",
        "s,08:30:00,08:31:00,M,2",
        "s,09:00:00,09:00:00,Z,3",
        "e,08:10:00,08:10:00,A,1",
        "e,08:40:00,08:40:00,Z,2",
      ].join("\n"),
    });
    const r = reach(buildTimetable(f, DATE), ORIGIN, 7 * 3600 + 3000, 10 * 3600);
    expect(r.stationArrival[2]).toBe(8 * 3600 + 40 * 60);
    const legs = journeyTo(r, r.stationBestStop[2]);
    expect(legs.filter((l) => l.mode === "ride").map((l) => (l.mode === "ride" ? l.route : ""))).toEqual(["Express"]);
  });

  it("uses minimum interchange times from transfers.txt", () => {
    const files = {
      "stops.txt": stopsCsv([["A", "A", 0, 0], ["B", "B", 5000, 0], ["C", "C", 10000, 0]]),
      "routes.txt": "route_id,route_short_name,route_long_name,route_type\nR,R,,2\nQ,Q,,2",
      "trips.txt": "route_id,service_id,trip_id\nR,WK,r\nQ,WK,q1\nQ,WK,q2",
      "stop_times.txt": [
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
        "r,08:00:00,08:00:00,A,1",
        "r,08:10:00,08:10:00,B,2",
        "q1,08:13:00,08:13:00,B,1",
        "q1,08:20:00,08:20:00,C,2",
        "q2,08:30:00,08:30:00,B,1",
        "q2,08:37:00,08:37:00,C,2",
      ].join("\n"),
    };
    const quick = reach(buildTimetable(feed(files), DATE), ORIGIN, 7 * 3600 + 3500, 9 * 3600);
    expect(quick.stationArrival[2]).toBe(8 * 3600 + 20 * 60);
    const slow = feed({ ...files, "transfers.txt": "from_stop_id,to_stop_id,transfer_type,min_transfer_time\nB,B,2,600" });
    const r = reach(buildTimetable(slow, DATE), ORIGIN, 7 * 3600 + 3500, 9 * 3600);
    expect(r.stationArrival[2]).toBe(8 * 3600 + 37 * 60);
  });
});

describe("stop grouping", () => {
  it("groups same-named stops without a parent station", () => {
    const f = feed({
      "stops.txt": stopsCsv([
        ["n", "High Street (Stop A)", 0, 0],
        ["s", "High Street (Stop B)", 40, 30],
        ["far", "High Street", 3000, 0],
        ["o", "Market Place", 60, 0],
      ]),
      "routes.txt": "route_id,route_short_name,route_long_name,route_type\nB,1,,3",
      "trips.txt": "route_id,service_id,trip_id",
      "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
    });
    expect(f.stations.map((s) => [s.name, s.stops.length])).toEqual([
      ["High Street", 2],
      ["High Street", 1],
      ["Market Place", 1],
    ]);
    expect(cleanStopName("Piccadilly Gardens Stop D")).toBe("Piccadilly Gardens");
  });
});

describe("PointIndex", () => {
  const rand = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const r = rand(42);
  // Spread over Great Britain.
  const pts = Array.from({ length: 3000 }, (_, i) => ({ id: i, lat: 50 + r() * 8.6, lon: -5.5 + r() * 7.3 }));
  const idx = new PointIndex(pts, 5000);

  it("nearest and within match brute force", () => {
    for (let k = 0; k < 200; k++) {
      const q = { lat: 49.5 + r() * 9.5, lon: -6 + r() * 8 };
      const brute = pts.reduce((b, p, i) => (haversine(q, p) < haversine(q, pts[b]) ? i : b), 0);
      const got = idx.nearest(q);
      expect(Math.abs(haversine(q, pts[got.index]) - haversine(q, pts[brute]))).toBeLessThan(5);
      const even = idx.nearest(q, (i) => i % 2 === 0);
      expect(even.index % 2).toBe(0);
      const within = new Set(idx.within(q, 20000));
      for (let i = 0; i < pts.length; i++) {
        const d = haversine(q, pts[i]);
        if (d < 19900) expect(within.has(i)).toBe(true);
        if (d > 20100) expect(within.has(i)).toBe(false);
      }
    }
  });

  it("is fast for sparse sets across the country", () => {
    const sparse = new PointIndex(
      [
        { lat: 50.4, lon: -4.1 },
        { lat: 52.4, lon: -1.9 },
        { lat: 55.9, lon: -3.2 },
      ],
      1500,
    );
    const t = performance.now();
    for (let k = 0; k < 100_000; k++) sparse.nearest({ lat: 57.5, lon: -4.2 });
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe("zone-level questions", () => {
  const f = toyFeed();
  const sets = new Map(gtfsFeatureSets(f).map((s) => [s.key, s]));
  const zones: Zone[] = f.stations.map((s, i) => ({ station: i, name: s.name, lat: s.lat, lon: s.lon, radiusM: 1200, arrival: 0 }));
  const idx = (n: string) => f.stations.findIndex((s) => s.name === n);

  it("transit line keeps whole zones by their own station", () => {
    const g = new CandidateGrid(zones, { cellM: 50 });
    const bus = f.routes.findIndex((r) => r.id === "B1");
    applyQuestion(g, { type: "transit-line", route: bus, routeName: "B1", answer: "yes" }, sets);
    const frac = g.zoneAliveFraction();
    // Big zones overlap neighbours, but only stations on B1 survive, in full.
    expect(frac[idx("Charlie")]).toBe(1);
    expect(frac[idx("Echo")]).toBe(1);
    expect(frac[idx("Bravo")]).toBe(0);
    expect(frac[idx("Delta")]).toBe(0);
  });

  it("answerFor uses the hider's own station when given", () => {
    const bus = f.routes.findIndex((r) => r.id === "B1");
    // Standing closer to Delta, but hiding in Charlie's zone.
    const p = at(5100);
    const q = { type: "transit-line", route: bus, routeName: "B1", answer: "no" } as const;
    expect(answerFor(q, p, sets)).toBe("no");
    expect(answerFor(q, p, sets, idx("Charlie"))).toBe("yes");
  });

  it("tentacles with nothing in reach keeps everything", () => {
    const museums = makeFeatureSet("museum", "Museum", [{ id: "m", name: "M", ...at(50000) }]);
    const s2 = new Map(sets).set("museum", museums);
    const pred = compileQuestion({ type: "tentacles", seeker: ORIGIN, subject: "museum", radiusM: MILE_M, answer: null }, s2);
    expect(pred(ORIGIN)).toBe(true);
  });
});

describe("expert mode", () => {
  it("uses the season 20 question menu", () => {
    const p = effectivePreset("large", "expert");
    expect(p.radarM.map((m) => +(m / MILE_M).toFixed(2))).toEqual([0.25, 5, 10, 25, 50]);
    expect(p.thermometerM.map((m) => Math.round(m / MILE_M))).toEqual([25, 50]);
    expect(p.types).not.toContain("measuring");
    expect(p.types).not.toContain("tentacles");
    expect(p.tentacles).toHaveLength(0);
  });

  it("difficulty never uses measuring or tentacles in expert mode", () => {
    const f = toyFeed();
    const sets = new Map(gtfsFeatureSets(f).map((s) => [s.key, s]));
    const zones: Zone[] = f.stations.map((s, i) => ({ station: i, name: s.name, lat: s.lat, lon: s.lon, radiusM: 800, arrival: 0 }));
    const scores = scoreZones(zones, ORIGIN, effectivePreset("large", "expert"), sets);
    for (const s of scores) for (const q of s.path) expect(q).not.toMatch(/Measuring|Tentacles/);
  });
});

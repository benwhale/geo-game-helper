import { describe, expect, it } from "vitest";
import { buildTimetable, mergeFeeds, parseGtfs } from "../src/core/gtfs";
import { reach } from "../src/core/router";
import { isNonBusStation } from "../src/core/features";
import { offset } from "../src/core/geo";
import { splitCsvLine, trimGtfs, type LineSource } from "../src/core/trim";
import { DATE, ORIGIN, toyFiles } from "./fixture";

const memSource = (files: Map<string, string>): LineSource => async (name, onLine) => {
  const text = files.get(name);
  if (text === undefined) return false;
  for (const l of text.split("\n")) onLine(l);
  return true;
};

describe("trimGtfs", () => {
  it("keeps only stops in the box and trips that still have two stops", async () => {
    const sw = offset(ORIGIN, -500, -500);
    const ne = offset(ORIGIN, 4500, 2000); // A, B, C, E but not D or F
    const { files, stats } = await trimGtfs(memSource(toyFiles()), {
      bbox: { minLat: sw.lat, minLon: sw.lon, maxLat: ne.lat, maxLon: ne.lon },
      from: DATE,
      to: DATE,
    });
    const feed = parseGtfs(files);
    expect(feed.stations.map((s) => s.name).sort()).toEqual(["Alpha", "Bravo", "Charlie", "Echo"]);
    expect(stats.routes).toBe(2);
    const tt = buildTimetable(feed, DATE);
    // Rail: A-B, B-C per trip (13 trips); bus: C-E per run (9 runs).
    expect(tt.length).toBe(13 * 2 + 9);
  });

  it("drops services that do not run in the window", async () => {
    const { stats } = await trimGtfs(memSource(toyFiles()), {
      bbox: { minLat: -90, minLon: -180, maxLat: 90, maxLon: 180 },
      from: "20261212", // Saturday
      to: "20261213",
    });
    // Friday is included as the evening before, so weekday trips stay.
    expect(stats.trips).toBeGreaterThan(0);
    const { stats: none } = await trimGtfs(memSource(toyFiles()), {
      bbox: { minLat: -90, minLon: -180, maxLat: 90, maxLon: 180 },
      from: "20261213", // Sunday, after Saturday
      to: "20261213",
    });
    expect(none.trips).toBe(0);
  });

  it("splits quoted CSV", () => {
    expect(splitCsvLine('a,"b, c",d')).toEqual(["a", "b, c", "d"]);
  });
});

describe("mergeFeeds", () => {
  it("routes across feeds via walking transfers", () => {
    const rail = parseGtfs(toyFiles());
    // A second feed: a shuttle from a stop 100 m from Delta to a new stop further east.
    const d = rail.stations.find((s) => s.name === "Delta")!;
    const p1 = offset(d, 100, 0);
    const p2 = offset(d, 3000, 0);
    const bus = parseGtfs(
      new Map([
        ["stops.txt", `stop_id,stop_name,stop_lat,stop_lon\nX,Delta Road,${p1.lat},${p1.lon}\nY,Yankee,${p2.lat},${p2.lon}`],
        ["routes.txt", "route_id,route_short_name,route_long_name,route_type\nS,S1,Shuttle,3"],
        ["trips.txt", "route_id,service_id,trip_id\nS,WK,s1"],
        ["stop_times.txt", "trip_id,arrival_time,departure_time,stop_id,stop_sequence\ns1,08:20:00,08:20:00,X,1\ns1,08:30:00,08:30:00,Y,2"],
        ["calendar.txt", "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260101,20271231"],
      ]),
    );
    const feed = mergeFeeds([rail, bus]);
    expect(feed.stations).toHaveLength(rail.stations.length + 2);
    const tt = buildTimetable(feed, DATE);
    const r = reach(tt, ORIGIN, 8 * 3600, 9 * 3600);
    const y = feed.stations.findIndex((s) => s.name === "Yankee");
    expect(r.stationArrival[y]).toBe(8 * 3600 + 30 * 60);
    expect(isNonBusStation(feed, y)).toBe(false);
    expect(isNonBusStation(feed, feed.stations.findIndex((s) => s.name === "Delta"))).toBe(true);
  });
});

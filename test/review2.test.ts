import { describe, expect, it } from "vitest";
import { cleanStopName, mergeFeeds, parseGtfs, similarStationNames } from "../src/core/gtfs";
import { gtfsFeatureSets, makeFeatureSet } from "../src/core/features";
import { offset } from "../src/core/geo";
import { compileQuestion, compileZoneQuestion } from "../src/core/questions";
import { trimGtfs, type LineSource } from "../src/core/trim";
import { effectivePreset } from "../src/core/game";
import { scoreZones } from "../src/core/difficulty";
import { fetchWeather, thinPoints, WEATHER_METRICS } from "../src/core/weather";
import type { Zone } from "../src/core/candidates";
import { ORIGIN } from "./fixture";

const CAL = "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,1,1,20260101,20271231";
const at = (e: number, n = 0) => offset(ORIGIN, e, n);
const feed = (stops: [string, string, number, number][], route: [string, number], extra: Record<string, string> = {}) =>
  parseGtfs(
    new Map(
      Object.entries({
        "stops.txt":
          "stop_id,stop_name,stop_lat,stop_lon\n" +
          stops.map(([id, n, e, no]) => `${id},${n},${at(e, no).lat},${at(e, no).lon}`).join("\n"),
        "routes.txt": `route_id,route_short_name,route_long_name,route_type\n${route[0]},${route[0]},,${route[1]}`,
        "trips.txt": `route_id,service_id,trip_id\n${route[0]},WK,t`,
        "stop_times.txt":
          "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
          stops.map(([id], k) => `t,08:0${k}:00,08:0${k}:00,${id},${k}`).join("\n"),
        "calendar.txt": CAL,
        ...extra,
      }),
    ),
  );

describe("joining stations across feeds", () => {
  const rail = feed([["MAN", "Manchester Piccadilly", 0, 0], ["SPT", "Stockport", 9000, -5000]], ["Rail", 2]);
  const tram = feed(
    [["PIC", "Piccadilly", 120, 60], ["PGD", "Piccadilly Gardens", 700, 300], ["ALT", "Altrincham", -9000, -9000]],
    ["Metrolink", 0],
  );
  const merged = mergeFeeds([rail, tram]);

  it("joins the same interchange but not a different stop nearby", () => {
    expect(merged.stations.map((s) => s.name)).toEqual([
      "Manchester Piccadilly",
      "Stockport",
      "Piccadilly Gardens",
      "Altrincham",
    ]);
    expect(merged.stations[0].stops).toHaveLength(2);
    expect(merged.stops.every((s) => merged.stations[s.station].stops.includes(merged.stops.indexOf(s)))).toBe(true);
  });

  it("answers transit line yes for a tram at the rail station's zone", () => {
    const sets = new Map(gtfsFeatureSets(merged).map((s) => [s.key, s]));
    const metrolink = merged.routes.findIndex((r) => r.shortName === "Metrolink");
    const pred = compileZoneQuestion({ type: "transit-line", route: metrolink, routeName: "M", answer: "yes" }, sets);
    expect(pred(0)).toBe(true);
    expect(pred(1)).toBe(false);
  });

  it("keeps the rail station whichever feed loads first", () => {
    const bus = feed([["b1", "Piccadilly Station", 80, -40], ["b2", "Piccadilly Station", 150, 20]], ["86", 3]);
    for (const order of [[rail, tram, bus], [bus, tram, rail], [tram, bus, rail]]) {
      const m = mergeFeeds(order);
      const pic = m.stations.find((s) => s.stops.length === 4)!;
      expect(pic.name).toBe("Manchester Piccadilly");
      expect(pic.lat).toBeCloseTo(at(0).lat, 6);
      expect(pic.routes.map((r) => m.routes[r].shortName).sort()).toEqual(["86", "Metrolink", "Rail"]);
    }
  });

  it("compares names by place words", () => {
    expect(similarStationNames("Manchester Piccadilly", "Piccadilly (Manchester Metrolink)")).toBe(true);
    expect(similarStationNames("Piccadilly", "Piccadilly Gardens")).toBe(true);
    expect(similarStationNames("Bank", "Monument")).toBe(false);
    expect(similarStationNames("Rail Station", "Bus Station")).toBe(false);
  });
});

describe("stop names", () => {
  it("only strips stop indicators", () => {
    expect(cleanStopName("Bank (DLR)")).toBe("Bank (DLR)");
    expect(cleanStopName("Kings Cross (St P)")).toBe("Kings Cross (St P)");
    expect(cleanStopName("Market St (Stop C)")).toBe("Market St");
    expect(cleanStopName("Market St (N1)")).toBe("Market St");
  });

  it("puts grouped stops at their centre", () => {
    const f = feed([["a", "Elm Road (A)", 0, 0], ["b", "Elm Road (B)", 100, 0]], ["1", 3]);
    expect(f.stations).toHaveLength(1);
    expect(f.stations[0].lon).toBeCloseTo(at(50).lon, 6);
  });
});

describe("trim keeps interchange times", () => {
  it("passes transfers.txt through for kept stops", async () => {
    const files = new Map([
      ["stops.txt", `stop_id,stop_name,stop_lat,stop_lon\nA,A,${at(0).lat},${at(0).lon}\nB,B,${at(1000).lat},${at(1000).lon}\nZ,Z,10,10`],
      ["routes.txt", "route_id,route_short_name,route_long_name,route_type\nR,R,,2"],
      ["trips.txt", "route_id,service_id,trip_id\nR,WK,t"],
      ["stop_times.txt", "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt,08:00:00,08:00:00,A,1\nt,08:05:00,08:05:00,B,2"],
      ["calendar.txt", CAL],
      ["transfers.txt", "from_stop_id,to_stop_id,transfer_type,min_transfer_time\nA,A,2,300\nZ,Z,2,600"],
    ]);
    const src: LineSource = async (name, onLine) => {
      const t = files.get(name);
      if (t === undefined) return false;
      t.split("\n").forEach(onLine);
      return true;
    };
    const sw = at(-500, -500);
    const ne = at(1500, 500);
    const { files: out } = await trimGtfs(src, {
      bbox: { minLat: sw.lat, minLon: sw.lon, maxLat: ne.lat, maxLon: ne.lon },
      from: "20261210",
      to: "20261210",
    });
    expect(out.get("transfers.txt")).toBe("from_stop_id,to_stop_id,transfer_type,min_transfer_time\nA,A,2,300\n");
    expect(parseGtfs(out).minTransfer.get(0)).toBe(300);
  });
});

describe("rail-only name length", () => {
  it("takes the seekers' station from eligible stations", () => {
    const f = mergeFeeds([
      feed([["S", "Ab", 0, 0], ["T", "Abcdefgh", 5000, 0]], ["Rail", 2]),
      feed([["b1", "Abcd", 2000, 0], ["b2", "Elsewhere", 6000, 0]], ["Bus", 3]),
    ]);
    const sets = new Map(gtfsFeatureSets(f).map((s) => [s.key, s]));
    const seeker = at(2100); // nearest stop is the bus stop "Abcd" (4)
    const q = { type: "matching", seeker, subject: "station", compare: "name-length", answer: "yes" } as const;
    const ab = f.stations.findIndex((s) => s.name === "Ab");
    expect(compileZoneQuestion(q, sets)(ab)).toBe(false);
    expect(compileZoneQuestion({ ...q, stationSet: "nonbus-station" }, sets)(ab)).toBe(true);
  });
});

describe("expert matching subjects", () => {
  it("does not offer matching on subjects missing from the menu", () => {
    const f = feed([["A", "A", 0, 0], ["B", "B", 3000, 0], ["C", "C", 6000, 2000]], ["R", 2]);
    const sets = new Map(gtfsFeatureSets(f).map((s) => [s.key, s]));
    sets.set("aquarium", makeFeatureSet("aquarium", "Aquarium", [{ id: "q", name: "Q", ...at(500) }, { id: "w", name: "W", ...at(6000) }]));
    const zones: Zone[] = f.stations.map((s, i) => ({ station: i, name: s.name, lat: s.lat, lon: s.lon, radiusM: 400, arrival: 0 }));
    const paths = scoreZones(zones, ORIGIN, effectivePreset("medium", "expert"), sets).flatMap((s) => s.path);
    expect(paths.some((p) => p.includes("Aquarium"))).toBe(false);
  });
});

describe("weather", () => {
  const wind = WEATHER_METRICS.find((m) => m.key === "wind")!;

  it("fetches readings for many points from Open-Meteo", async () => {
    const pts = Array.from({ length: 150 }, (_, i) => at(i * 3000));
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      const n = new URL(url).searchParams.get("latitude")!.split(",").length;
      return new Response(JSON.stringify(Array.from({ length: n }, (_, k) => ({ current: { wind_speed_10m: k } }))));
    }) as unknown as typeof fetch;
    const v = await fetchWeather(pts, wind, fake);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("current=wind_speed_10m");
    expect(v).toHaveLength(150);
    expect(v[101]).toBe(1);
  });

  it("keeps places whose reading is on the hider's side", () => {
    const pred = compileQuestion(
      {
        type: "weather",
        seeker: ORIGIN,
        metric: "wind",
        seekerValue: 10,
        samples: [
          { ...at(0), v: 5 },
          { ...at(20000), v: 15 },
        ],
        answer: "higher",
      },
      new Map(),
    );
    expect(pred(at(1000))).toBe(false);
    expect(pred(at(19000))).toBe(true);
  });

  it("keeps readings within the tolerance on either answer", () => {
    const q = {
      type: "weather" as const,
      seeker: ORIGIN,
      metric: "temperature",
      seekerValue: 8,
      samples: [
        { ...at(0), v: 7.9 },
        { ...at(20000), v: 6 },
        { ...at(40000), v: 10 },
      ],
    };
    const higher = compileQuestion({ ...q, answer: "higher" }, new Map());
    expect(higher(at(0))).toBe(true); // 7.9 vs 8.0: too close to call
    expect(higher(at(20000))).toBe(false);
    const lower = compileQuestion({ ...q, answer: "lower" }, new Map());
    expect(lower(at(0))).toBe(true);
    expect(lower(at(40000))).toBe(false);
  });

  it("thins points to about one per 2 km", () => {
    const pts = Array.from({ length: 100 }, (_, i) => at(i * 100));
    expect(thinPoints(pts).length).toBeLessThanOrEqual(7);
  });
});

import { photoTarget, rollPhoto, FOOT_M } from "../src/core/photo";
import { haversine } from "../src/core/geo";
describe("random photo location", () => {
  it("places the spot by direction and distance from the station", () => {
    const { stand, ahead } = photoTarget(ORIGIN, { direction: "SE", distanceFt: 200, facing: "SW" });
    expect(haversine(ORIGIN, stand)).toBeCloseTo(200 * FOOT_M, 0);
    expect(stand.lat).toBeLessThan(ORIGIN.lat);
    expect(stand.lon).toBeGreaterThan(ORIGIN.lon);
    expect(ahead.lat).toBeLessThan(stand.lat);
    expect(ahead.lon).toBeLessThan(stand.lon);
  });
  it("rolls inside the zone", () => {
    for (let i = 0; i < 50; i++) expect(rollPhoto(400).distanceFt * FOOT_M).toBeLessThanOrEqual(400);
  });
});

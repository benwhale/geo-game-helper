import { describe, expect, it } from "vitest";
import { buildTimetable, formatTime, parseGtfsTime } from "../src/core/gtfs";
import { DEFAULT_WALK, journeyTo, reach, reachableStations } from "../src/core/router";
import { CandidateGrid, type Zone } from "../src/core/candidates";
import { answerFor, compileQuestion } from "../src/core/questions";
import { gtfsFeatureSets, makeFeatureSet } from "../src/core/features";
import { scoreZones } from "../src/core/difficulty";
import { PRESETS } from "../src/core/game";
import { haversine, offset } from "../src/core/geo";
import { featureSetsFromOverpass, overpassQuery, POI_CATEGORIES } from "../src/core/poi";
import { parseCsvAll } from "../src/core/csv";
import { DATE, ORIGIN, toyFeed } from "./fixture";

const station = (feed: ReturnType<typeof toyFeed>, name: string) =>
  feed.stations.findIndex((s) => s.name === name);

describe("csv", () => {
  it("handles quotes, CRLF and BOM", () => {
    const rows = parseCsvAll('﻿a,b\r\n"x, y","say ""hi"""\r\n');
    expect(rows).toEqual([{ a: "x, y", b: 'say "hi"' }]);
  });
});

describe("gtfs", () => {
  it("parses times past midnight", () => {
    expect(parseGtfsTime("25:10:00")).toBe(25 * 3600 + 600);
    expect(formatTime(25 * 3600 + 600)).toBe("01:10+1");
  });

  it("groups platforms into stations and links routes", () => {
    const feed = toyFeed();
    expect(feed.stations.map((s) => s.name)).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot Road"]);
    const c = feed.stations[station(feed, "Charlie")];
    expect(c.stops).toHaveLength(2);
    expect(c.routes.map((r) => feed.routes[r].id).sort()).toEqual(["B1", "R1"]);
  });

  it("only runs services on active days and expands frequencies", () => {
    const feed = toyFeed();
    const weekday = buildTimetable(feed, DATE);
    const saturday = buildTimetable(feed, "20261212");
    expect(saturday.length).toBe(0);
    // 13 rail trips x 3 hops + 9 bus runs x 2 hops
    expect(weekday.length).toBe(13 * 3 + 9 * 2);
  });
});

describe("router", () => {
  const feed = toyFeed();
  const tt = buildTimetable(feed, DATE);

  it("finds earliest arrivals with walking and a transfer", () => {
    const r = reach(tt, ORIGIN, 8 * 3600 - 300, 8 * 3600 + 3600, DEFAULT_WALK);
    const arr = (n: string) => r.stationArrival[station(feed, n)];
    // Walk 0 m to A, catch 08:00, reach D at 08:09.
    expect(arr("Alpha")).toBe(8 * 3600 - 300);
    expect(arr("Delta")).toBe(8 * 3600 + 540);
    // Arrive C 08:06, change to bus. Bus runs 08:00, 08:20: board 08:20, E at 08:24.
    expect(arr("Echo")).toBe(8 * 3600 + 20 * 60 + 240);
    const j = journeyTo(r, r.stationBestStop[station(feed, "Echo")]);
    expect(j.map((l) => l.mode)).toEqual(["walk", "ride", "walk", "ride"]);
    expect(j[1]).toMatchObject({ mode: "ride", route: "R1", from: "Alpha", to: "Charlie Rail" });
    expect(j[3]).toMatchObject({ mode: "ride", route: "B1", from: "Charlie Bus", to: "Echo" });
  });

  it("respects the deadline", () => {
    const r = reach(tt, ORIGIN, 8 * 3600, 8 * 3600 + 15 * 60);
    const names = reachableStations(r).map((s) => feed.stations[s.station].name);
    expect(names).toContain("Delta");
    expect(names).not.toContain("Echo");
  });

  it("walks to nearby stops without transit", () => {
    const start = offset(ORIGIN, 1000, 0); // halfway A-B
    const r = reach(tt, start, 7 * 3600, 7 * 3600 + 1800);
    const walkTime = (1000 * DEFAULT_WALK.detour) / DEFAULT_WALK.speed;
    expect(r.stationArrival[station(feed, "Bravo")]).toBeCloseTo(7 * 3600 + walkTime, 0);
  });
});

describe("questions and candidate grid", () => {
  const feed = toyFeed();
  const sets = new Map(gtfsFeatureSets(feed).map((s) => [s.key, s]));
  const zones: Zone[] = feed.stations.map((s, i) => ({
    station: i,
    name: s.name,
    lat: s.lat,
    lon: s.lon,
    radiusM: 400,
    arrival: 0,
  }));

  it("radar keeps only zones inside the circle", () => {
    const g = new CandidateGrid(zones, { cellM: 50 });
    g.apply(compileQuestion({ type: "radar", seeker: ORIGIN, radiusM: 2500, answer: "yes" }, sets));
    const frac = g.zoneAliveFraction();
    expect(frac[station(feed, "Alpha")]).toBe(1);
    expect(frac[station(feed, "Bravo")]).toBeGreaterThan(0.5);
    expect(frac[station(feed, "Delta")]).toBe(0);
  });

  it("thermometer splits by the bisector", () => {
    const g = new CandidateGrid(zones, { cellM: 50 });
    const to = offset(ORIGIN, 0, 1000); // seeker moved north
    g.apply(compileQuestion({ type: "thermometer", from: ORIGIN, to, answer: "hotter" }, sets));
    const frac = g.zoneAliveFraction();
    expect(frac[station(feed, "Foxtrot Road")]).toBe(1);
    expect(frac[station(feed, "Alpha")]).toBeLessThan(0.6);
  });

  it("matching station name length and transit line", () => {
    const g = new CandidateGrid(zones, { cellM: 50 });
    // Seeker at Delta (5 chars). Alpha, Bravo and Delta have 5 letters.
    const seeker = feed.stations[station(feed, "Delta")];
    g.apply(
      compileQuestion({ type: "matching", seeker, subject: "station", compare: "name-length", answer: "yes" }, sets),
    );
    const frac = g.zoneAliveFraction();
    expect(frac[station(feed, "Echo")]).toBe(0);
    expect(frac[station(feed, "Alpha")]).toBe(1);

    const bus = feed.routes.findIndex((r) => r.id === "B1");
    const g2 = new CandidateGrid(zones, { cellM: 50 });
    g2.apply(compileQuestion({ type: "transit-line", route: bus, routeName: "B1", answer: "yes" }, sets));
    const f2 = g2.zoneAliveFraction();
    expect(f2[station(feed, "Echo")]).toBe(1);
    expect(f2[station(feed, "Alpha")]).toBe(0);
  });

  it("measuring and tentacles use places", () => {
    const museums = makeFeatureSet("museum", "Museum", [
      { id: "m1", name: "West Museum", ...offset(ORIGIN, 0, 300) },
      { id: "m2", name: "East Museum", ...offset(ORIGIN, 6000, 300) },
    ]);
    const s2 = new Map(sets).set("museum", museums);
    const g = new CandidateGrid(zones, { cellM: 50 });
    // Seeker at Charlie is 2.0 km from the nearest museum; hider says closer.
    const seeker = feed.stations[station(feed, "Charlie")];
    g.apply(compileQuestion({ type: "measuring", seeker, subject: "museum", answer: "closer" }, s2));
    const frac = g.zoneAliveFraction();
    expect(frac[station(feed, "Alpha")]).toBe(1);
    expect(frac[station(feed, "Delta")]).toBe(1);
    // Only the eastern half of Charlie's zone is nearer a museum than the seeker.
    expect(frac[station(feed, "Charlie")]).toBeGreaterThan(0.3);
    expect(frac[station(feed, "Charlie")]).toBeLessThan(0.7);
    expect(frac[station(feed, "Foxtrot Road")]).toBe(0);

    const g2 = new CandidateGrid(zones, { cellM: 50 });
    const t = compileQuestion(
      { type: "tentacles", seeker: ORIGIN, subject: "museum", radiusM: 2500, answer: "m1" },
      s2,
    );
    g2.apply(t);
    const f2 = g2.zoneAliveFraction();
    expect(f2[station(feed, "Alpha")]).toBe(1);
    expect(f2[station(feed, "Delta")]).toBe(0);
  });
});

describe("answerFor", () => {
  it("gives the hider's honest answer", () => {
    const feed = toyFeed();
    const sets = new Map(gtfsFeatureSets(feed).map((s) => [s.key, s]));
    const hider = feed.stations[station(feed, "Echo")];
    expect(answerFor({ type: "radar", seeker: ORIGIN, radiusM: 1000, answer: "yes" }, hider, sets)).toBe("no");
    expect(answerFor({ type: "radar", seeker: ORIGIN, radiusM: 6000, answer: "no" }, hider, sets)).toBe("yes");
    const to = offset(ORIGIN, 1000, 0);
    expect(answerFor({ type: "thermometer", from: ORIGIN, to, answer: "colder" }, hider, sets)).toBe("hotter");
    const bus = feed.routes.findIndex((r) => r.id === "B1");
    expect(answerFor({ type: "transit-line", route: bus, routeName: "B1", answer: "no" }, hider, sets)).toBe("yes");
    const museums = makeFeatureSet("museum", "Museum", [
      { id: "m1", name: "West", ...offset(ORIGIN, 0, 300) },
      { id: "m2", name: "East", ...offset(ORIGIN, 4000, 1800) },
    ]);
    const s2 = new Map(sets).set("museum", museums);
    const t = { type: "tentacles", seeker: offset(ORIGIN, 3000, 0), subject: "museum", radiusM: 5000, answer: null } as const;
    expect(answerFor(t, hider, s2)).toBe("m2");
    expect(answerFor({ ...t, radiusM: 500 }, hider, s2)).toBe(null);
  });
});

describe("difficulty", () => {
  it("scores every zone and isolates distinct ones", () => {
    const feed = toyFeed();
    const sets = new Map(gtfsFeatureSets(feed).map((s) => [s.key, s]));
    const zones: Zone[] = feed.stations.map((s, i) => ({
      station: i,
      name: s.name,
      lat: s.lat,
      lon: s.lon,
      radiusM: 400,
      arrival: 0,
    }));
    const scores = scoreZones(zones, ORIGIN, PRESETS.medium, sets);
    expect(scores).toHaveLength(zones.length);
    for (const s of scores) {
      expect(s.tiedWith).toBe(1);
      expect(s.questions).toBeGreaterThan(0);
      expect(s.questions).toBeLessThanOrEqual(6);
    }
  });
});

describe("poi", () => {
  it("builds an Overpass query and sorts elements", () => {
    const q = overpassQuery(POI_CATEGORIES.slice(0, 2), { minLat: 1, minLon: 2, maxLat: 3, maxLon: 4 });
    expect(q).toContain('nwr["leisure"="park"]["name"](1,2,3,4);');
    const sets = featureSetsFromOverpass([
      { type: "node", id: 1, lat: 1, lon: 2, tags: { tourism: "museum", name: "M" } },
      { type: "way", id: 2, center: { lat: 1, lon: 2 }, tags: { leisure: "park", name: "P" } },
      { type: "way", id: 3, center: { lat: 1, lon: 2 }, tags: { leisure: "park" } },
    ]);
    const by = new Map(sets.map((s) => [s.key, s]));
    expect(by.get("museum")!.features.map((f) => f.name)).toEqual(["M"]);
    expect(by.get("park")!.features.map((f) => f.id)).toEqual(["way/2"]);
  });

  it("haversine sanity", () => {
    expect(haversine(ORIGIN, offset(ORIGIN, 3000, 4000))).toBeCloseTo(5000, -1);
  });
});

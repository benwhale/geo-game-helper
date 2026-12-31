import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { CsvStream } from "../src/core/csv";
import { buildTimetable, feedCoversDay, loadGtfsZip, parseGtfs } from "../src/core/gtfs";
import { listZip, streamZipEntry } from "../src/core/zip";
import { DATE, ORIGIN, toyFiles } from "./fixture";

function zipOf(files: Map<string, string>, level: 0 | 6 = 6): Uint8Array {
  const obj: Record<string, Uint8Array> = {};
  for (const [k, v] of files) obj[`feed/${k}`] = strToU8(v);
  return zipSync(obj, { level });
}

describe("zip", () => {
  it("lists and streams stored and deflated entries", () => {
    const text = "x".repeat(3_000_000) + "end";
    for (const level of [0, 6] as const) {
      const zip = zipSync({ "a/big.txt": strToU8(text), "small.txt": strToU8("hi") }, { level });
      const entries = listZip(zip);
      expect(entries.map((e) => e.name).sort()).toEqual(["a/big.txt", "small.txt"]);
      const big = entries.find((e) => e.name === "a/big.txt")!;
      expect(big.size).toBe(text.length);
      let n = 0;
      let finals = 0;
      streamZipEntry(zip, big, (b, final) => {
        n += b.length;
        if (final) finals++;
      }, 1 << 16);
      expect(n).toBe(text.length);
      expect(finals).toBe(1);
    }
  });
});

describe("csv stream", () => {
  it("handles rows, quotes and newlines split across chunks", () => {
    const text = '﻿a,b,c\r\n1,"x, ""y""",3\n4,"multi\nline",6\n7,8,9';
    for (const size of [1, 2, 3, 7, 1000]) {
      let header: string[] = [];
      const rows: string[][] = [];
      const csv = new CsvStream((h) => (header = h), (r) => rows.push(r));
      for (let i = 0; i < text.length; i += size) csv.push(text.slice(i, i + size));
      csv.end();
      expect(header).toEqual(["a", "b", "c"]);
      expect(rows).toEqual([
        ["1", 'x, "y"', "3"],
        ["4", "multi\nline", "6"],
        ["7", "8", "9"],
      ]);
    }
  });
});

describe("loading real-world feeds", () => {
  it("loads the same feed from a zip as from text", () => {
    const fromText = parseGtfs(toyFiles());
    const fromZip = loadGtfsZip(zipOf(toyFiles()));
    expect(fromZip.stations.map((s) => s.name)).toEqual(fromText.stations.map((s) => s.name));
    expect(buildTimetable(fromZip, DATE).length).toBe(buildTimetable(fromText, DATE).length);
  });

  it("keeps only trips running on the requested dates", () => {
    const files = toyFiles();
    const all = parseGtfs(files);
    const saturday = parseGtfs(files, { dates: ["20261212"] });
    expect(all.trips.length).toBeGreaterThan(0);
    expect(saturday.trips.length).toBe(0);
    expect(saturday.loadedDates).toEqual(["20261212"]);
  });

  it("reloads when the game day's previous night was not loaded", () => {
    const feed = { loadedDates: ["20261213", "20261214"] };
    expect(feedCoversDay(feed, "20261214")).toBe(true);
    // Moving the game back a day needs the 12th for trips past midnight.
    expect(feedCoversDay(feed, "20261213")).toBe(false);
    expect(feedCoversDay(feed, "20261215")).toBe(false);
    expect(feedCoversDay({}, "20261215")).toBe(true);
  });

  it("moves a parent station that is far from its own platforms", () => {
    const files = toyFiles();
    // Put station Charlie's parent 300 km away, as NaPTAN does for Belsize Park.
    const lines = files.get("stops.txt")!.split("\n");
    const i = lines.findIndex((l) => l.startsWith("Cst,"));
    lines[i] = "Cst,Charlie,53.389,-5.233,1,";
    files.set("stops.txt", lines.join("\n"));
    const feed = parseGtfs(files);
    const c = feed.stations.find((s) => s.name === "Charlie")!;
    expect(Math.abs(c.lat - ORIGIN.lat)).toBeLessThan(0.01);
  });
});

describe("overpass", () => {
  it("falls back to the next server when one fails", async () => {
    const { fetchPois, POI_CATEGORIES } = await import("../src/core/poi");
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      if (url.includes("bad")) throw new Error("connection reset");
      const el = { type: "node", id: 1, lat: 51.5, lon: -0.1, tags: { tourism: "museum", name: "M" } };
      return new Response(JSON.stringify({ elements: [el] }));
    }) as unknown as typeof fetch;
    const museum = POI_CATEGORIES.filter((c) => c.key === "museum" || c.key === "zoo");
    const out = await fetchPois(
      [{ lat: 51.5, lon: -0.1 }],
      { padM: 1000, sparsePadM: 1000, urls: ["https://bad.example/api", "https://good.example/api"] },
      museum,
      fake,
    );
    expect(out.failed).toEqual([]);
    expect(out.sets.find((s) => s.key === "museum")!.features).toHaveLength(1);
    // The working server is tried first for the second category.
    expect(calls).toEqual(["https://bad.example/api", "https://good.example/api", "https://good.example/api"]);
  });

  it("treats a server that ran out of time as a failure, not as no places", async () => {
    const { fetchPois, POI_CATEGORIES } = await import("../src/core/poi");
    const fake = (async (url: string) => {
      const body = url.includes("slow") ? { elements: [], remark: "runtime error: Query timed out" } : { elements: [{ type: "node", id: 1, lat: 51.5, lon: -0.1, tags: { tourism: "zoo", name: "Z" } }] };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const zoo = POI_CATEGORIES.filter((c) => c.key === "zoo");
    const run = (urls: string[], onSets?: (s: unknown[]) => void) => fetchPois([{ lat: 51.5, lon: -0.1 }], { padM: 1000, sparsePadM: 1000, urls, onSets }, zoo, fake);
    expect((await run(["https://slow.example"])).failed.map((f) => f.key)).toEqual(["zoo"]);
    const got: unknown[] = [];
    expect((await run(["https://slow.example", "https://ok.example"], (s) => got.push(...s))).failed).toEqual([]);
    expect(got).toHaveLength(1);
  });
});

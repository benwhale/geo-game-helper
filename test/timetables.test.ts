import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { regionsFor } from "../server/timetables";
import { snapBox } from "../src/core/geo";
import { trimDays } from "../server/trimDay";
import { loadGtfsZip, parseGtfs } from "../src/core/gtfs";
import { DATE, toyFiles } from "./fixture";

const zipOf = (files: Map<string, string>) => {
  const obj: Record<string, Uint8Array> = {};
  for (const [k, v] of files) obj[k] = strToU8(v);
  return zipSync(obj);
};

async function trim(files: Map<string, string>, date: string, bbox?: Parameters<typeof trimDays>[1]["bbox"]) {
  const chunks: Uint8Array[] = [];
  const stats = await trimDays(zipOf(files), { date, bbox }, (c) => chunks.push(c));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let o = 0;
  for (const c of chunks) (out.set(c, o), (o += c.length));
  return { stats, feed: loadGtfsZip(out) };
}

describe("server timetables", () => {
  it("keeps a game day's trips and stations", async () => {
    const full = parseGtfs(toyFiles());
    const { feed, stats } = await trim(toyFiles(), DATE);
    expect(stats.trips).toBe(full.trips.length);
    expect(feed.stations.map((s) => s.name)).toEqual(full.stations.map((s) => s.name));
    expect(feed.frequencies.size).toBe(1);
  });

  it("drops days with no service", async () => {
    const { stats } = await trim(toyFiles(), "20261212"); // Saturday
    expect(stats.trips).toBe(0);
  });

  it("keeps only the after-midnight part of the night before", async () => {
    const files = toyFiles();
    // A Wednesday-only late trip that runs from 23:50 to 00:10 into Thursday.
    files.set("calendar.txt", files.get("calendar.txt")! + "\nWED,0,0,1,0,0,0,0,20260101,20271231");
    files.set("trips.txt", files.get("trips.txt")! + "\nR1,WED,late");
    files.set(
      "stop_times.txt",
      files.get("stop_times.txt")! +
        "\nlate,23:50:00,23:50:00,A,1\nlate,24:00:00,24:00:00,B,2\nlate,24:10:00,24:10:00,C1,3",
    );
    const { feed } = await trim(files, DATE); // DATE is a Thursday
    const late = feed.trips.find((t) => t.id === "late")!;
    expect(late.count).toBe(2);
  });

  it("cuts to an area", async () => {
    const full = parseGtfs(toyFiles());
    const a = full.stops.find((s) => s.id === "A")!;
    const { feed } = await trim(toyFiles(), DATE, {
      minLat: a.lat - 0.001,
      maxLat: a.lat + 0.001,
      minLon: a.lon - 0.001,
      maxLon: a.lon + 0.03,
    });
    expect(feed.stops.map((s) => s.id).sort()).toEqual(["A", "B"]);
  });

  it("picks BODS regions for a game area", () => {
    const around = (lat: number, lon: number, d: number) => ({
      minLat: lat - d,
      maxLat: lat + d,
      minLon: lon - d,
      maxLon: lon + d,
    });
    expect(regionsFor(around(51.508, -0.128, 0.1)).map((r) => r.id)).toEqual(["london"]);
    expect(regionsFor(around(53.48, -2.24, 0.1)).map((r) => r.id)).toContain("north_west");
    expect(regionsFor(around(55.95, -3.19, 0.1))).toEqual([]); // Edinburgh: not in BODS
  });

  it("rounds areas outward so nearby games share a download", () => {
    expect(snapBox({ minLat: 51.31, minLon: -0.43, maxLat: 51.69, maxLon: 0.17 })).toEqual({
      minLat: 51.3,
      minLon: -0.45,
      maxLat: 51.7,
      maxLon: 0.2,
    });
  });
});

describe("timetable service", () => {
  it("keeps the old copy when a download is not a zip, and cuts one day at a time", async () => {
    const { mkdtemp, writeFile, utimes } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TimetableService } = await import("../server/timetables");
    const dir = await mkdtemp(join(tmpdir(), "tt-"));
    let html = false;
    const svc = new TimetableService({
      cacheDir: dir,
      log: () => {},
      download: async (_region, dest) => {
        await writeFile(dest, html ? "<html>Down for maintenance</html>" : zipOf(toyFiles()));
      },
    });
    const london = { minLat: 51.3, minLon: -0.4, maxLat: 51.7, maxLon: 0.2 };
    const a = await svc.day("london", DATE, london);
    // Make the copy stale, then serve an HTML page as the "download".
    const old = new Date(Date.now() - 2 * 86400_000);
    await utimes(join(dir, "regions", "london.zip"), old, old);
    html = true;
    const [b, c] = await Promise.all([svc.day("london", "20261211", london), svc.day("london", "20261214", london)]);
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(loadGtfsZip(new Uint8Array((await import("node:fs")).readFileSync(c))).stops.length).toBeGreaterThan(0);
  });
});

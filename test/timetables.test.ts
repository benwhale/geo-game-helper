import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { regionsNear } from "../server/timetables";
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

  it("picks timetables for a start point", () => {
    const ids = (lat: number, lon: number, km: number) => regionsNear(lat, lon, km).map((r) => r.id);
    // Central London and central Manchester need only their own buses.
    expect(ids(51.508, -0.128, 8)).toEqual(["london", "national_rail"]);
    expect(ids(53.478, -2.243, 8)).toEqual(["north_west", "national_rail"]);
    // Glossop is in the East Midlands but 4 km from the North West: home first.
    expect(ids(53.443, -1.949, 8)).toEqual(["east_midlands", "north_west", "national_rail"]);
    expect(ids(53.443, -1.949, 2)).toEqual(["east_midlands", "national_rail"]);
    // Scotland and Wales: no BODS, but trains.
    expect(ids(55.95, -3.19, 8)).toEqual(["national_rail"]);
    expect(ids(51.48, -3.18, 8)).toEqual(["national_rail"]);
    expect(ids(48.85, 2.35, 8)).toEqual([]); // Paris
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
      retryWaitMs: [0, 0],
      download: async (_region, dest) => {
        await writeFile(dest, html ? "<html>Down for maintenance</html>" : zipOf(toyFiles()));
      },
    });
    const london = { minLat: 51.3, minLon: -0.4, maxLat: 51.7, maxLon: 0.2 };
    const a = await svc.day("london", DATE, london);
    // Make the copy too old to use as it is, then serve an HTML page as the "download".
    const old = new Date(Date.now() - 8 * 86400_000);
    await utimes(join(dir, "regions", "london.zip"), old, old);
    html = true;
    const [b, c] = await Promise.all([svc.day("london", "20261211", london), svc.day("london", "20261214", london)]);
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(loadGtfsZip(new Uint8Array((await import("node:fs")).readFileSync(c))).stops.length).toBeGreaterThan(0);
  });

  it("tries again when a download is cut short", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TimetableService } = await import("../server/timetables");
    const full = zipOf(toyFiles());
    let n = 0;
    const svc = new TimetableService({
      cacheDir: await mkdtemp(join(tmpdir(), "tt-")),
      log: () => {},
      retryWaitMs: [0, 0],
      download: async (_region, dest) => writeFile(dest, n++ ? full : full.slice(0, full.length / 2)),
    });
    await svc.day("london", DATE, { minLat: 51.3, minLon: -0.4, maxLat: 51.7, maxLon: 0.2 });
    expect(n).toBe(2);
  });

  it("leaves a source that is down alone for a while, and keeps other regions' days", async () => {
    const { mkdtemp, writeFile, utimes } = await import("node:fs/promises");
    const { existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TimetableService } = await import("../server/timetables");
    const dir = await mkdtemp(join(tmpdir(), "tt-"));
    let down = false;
    let n = 0;
    const svc = new TimetableService({
      cacheDir: dir,
      log: () => {},
      retryWaitMs: [0, 0],
      download: async (region, dest) => {
        if (region === "london") n++;
        if (down && region === "london") throw new Error("down");
        await writeFile(dest, zipOf(toyFiles()));
      },
    });
    const box = { minLat: 51.3, minLon: -0.4, maxLat: 51.7, maxLon: 0.2 };
    await svc.day("london", DATE, box);
    const old = new Date(Date.now() - 3 * 86400_000);
    await utimes(join(dir, "regions", "london.zip"), old, old);
    down = true;
    n = 0;
    const day = await svc.day("london", DATE, box);
    await expect.poll(() => n).toBe(3);
    await new Promise((r) => setTimeout(r, 50));
    await svc.day("london", DATE, box);
    await svc.day("national_rail", DATE, box);
    await new Promise((r) => setTimeout(r, 50));
    expect(n).toBe(3);
    // Cutting today's rail copy leaves the day cut from London's older one.
    expect(existsSync(day)).toBe(true);
  });

  it("plays with yesterday's copy at once, and fetches the new one meanwhile", async () => {
    const { mkdtemp, writeFile, utimes, stat } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TimetableService } = await import("../server/timetables");
    const dir = await mkdtemp(join(tmpdir(), "tt-"));
    let arrive = () => {};
    let n = 0;
    const svc = new TimetableService({
      cacheDir: dir,
      log: () => {},
      retryWaitMs: [0, 0],
      download: async (_region, dest) => {
        if (n++) await new Promise<void>((r) => (arrive = r));
        await writeFile(dest, zipOf(toyFiles()));
      },
    });
    const london = { minLat: 51.3, minLon: -0.4, maxLat: 51.7, maxLon: 0.2 };
    await svc.day("london", DATE, london);
    const zip = join(dir, "regions", "london.zip");
    const old = new Date(Date.now() - 2 * 86400_000);
    await utimes(zip, old, old);
    // Resolves although the second download is still held up.
    await svc.day("london", DATE, london);
    expect(n).toBe(2);
    arrive();
    await expect.poll(async () => Date.now() - (await stat(zip)).mtimeMs).toBeLessThan(86400_000);
  });

  it("serves National Rail like a region", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TimetableService } = await import("../server/timetables");
    const dir = await mkdtemp(join(tmpdir(), "tt-"));
    const asked: string[] = [];
    const svc = new TimetableService({
      cacheDir: dir,
      log: () => {},
      retryWaitMs: [0, 0],
      download: async (region, dest) => {
        asked.push(region);
        await writeFile(dest, zipOf(toyFiles()));
      },
    });
    const london = { minLat: 51.3, minLon: -0.4, maxLat: 51.7, maxLon: 0.2 };
    const path = await svc.day("national_rail", DATE, london);
    expect(asked).toEqual(["national_rail"]);
    expect(path).toContain("national_rail-");
    await expect(svc.day("nowhere", DATE, london)).rejects.toThrow(/Unknown region/);
  });
});

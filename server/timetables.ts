/**
 * Timetables on demand. Browsers cannot download the Bus Open Data Service
 * (BODS) feeds themselves (no CORS headers, and the files are huge), so the
 * app's own server does it: it downloads a region's GTFS once a day, cuts
 * it down to the game day and the game area, caches the result and serves
 * it. The app asks for the area around the hider's start point.
 *
 *   GET api/timetables                       -> { regions: [{ id, label }] }
 *   GET api/timetables/regions?<box>         -> { regions: [id] } covering the box
 *   GET api/timetables/<region>.zip?date=YYYYMMDD&<box>
 *                                            -> GTFS zip for that day and area
 *
 * where <box> is minLat, minLon, maxLat and maxLon.
 *
 * It runs inside Vite (dev and preview), so `npm run dev`, `npm run phone`
 * and anything else that serves the app with Vite get it for free. The
 * static GitHub Pages build has no server; there the app falls back to
 * picking a zip by hand.
 */
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import type { Plugin } from "vite";
import { snapBox, type BBox } from "../src/core/geo";
import { listZip, type ZipEntry } from "../src/core/zip";
import { trimDays, type EntryStreamer } from "./trimDay";

export interface Region {
  /** BODS region slug. */
  id: string;
  label: string;
  /** Rough bounding box, generous at the edges. */
  bbox: BBox;
}

const box = (minLat: number, minLon: number, maxLat: number, maxLon: number): BBox => ({
  minLat,
  minLon,
  maxLat,
  maxLon,
});

/**
 * The BODS regions of England. BODS covers buses, trams, the Tube and some
 * light rail in England; National Rail, Scotland and Wales are not in it.
 */
export const REGIONS: Region[] = [
  { id: "london", label: "London", bbox: box(51.28, -0.52, 51.7, 0.34) },
  { id: "south_east", label: "South East", bbox: box(50.57, -1.96, 52.2, 1.46) },
  { id: "east_anglia", label: "East of England", bbox: box(51.45, -0.75, 53.0, 1.77) },
  { id: "south_west", label: "South West", bbox: box(49.86, -6.42, 52.12, -1.48) },
  { id: "west_midlands", label: "West Midlands", bbox: box(51.83, -3.24, 53.23, -1.17) },
  { id: "east_midlands", label: "East Midlands", bbox: box(51.97, -2.04, 53.63, 0.36) },
  { id: "yorkshire", label: "Yorkshire", bbox: box(53.3, -2.57, 54.57, 0.15) },
  { id: "north_west", label: "North West", bbox: box(52.95, -3.65, 55.19, -1.9) },
  { id: "north_east", label: "North East", bbox: box(54.45, -2.7, 55.82, -1.13) },
];

const intersects = (a: BBox, b: BBox) =>
  a.minLat <= b.maxLat && b.minLat <= a.maxLat && a.minLon <= b.maxLon && b.minLon <= a.maxLon;
const inside = (a: BBox, b: BBox) =>
  a.minLat >= b.minLat && a.maxLat <= b.maxLat && a.minLon >= b.minLon && a.maxLon <= b.maxLon;

/**
 * Regions whose timetables cover a game area. A game entirely inside
 * London only needs the London feed: buses that cross the boundary are
 * in it too.
 */
export function regionsFor(area: BBox): Region[] {
  const london = REGIONS[0];
  if (inside(area, london.bbox)) return [london];
  return REGIONS.filter((r) => intersects(area, r.bbox));
}

function parseBox(q: URLSearchParams): BBox {
  const b = {
    minLat: Number(q.get("minLat")),
    minLon: Number(q.get("minLon")),
    maxLat: Number(q.get("maxLat")),
    maxLon: Number(q.get("maxLon")),
  };
  const ok =
    Object.values(b).every((v) => Number.isFinite(v)) &&
    b.minLat < b.maxLat &&
    b.minLon < b.maxLon &&
    b.maxLat - b.minLat <= 3 &&
    b.maxLon - b.minLon <= 5;
  if (!ok) throw new HttpError(400, "Give minLat, minLon, maxLat and maxLon for an area up to about 300 km across");
  return b;
}

export const BODS_URL = (region: string) =>
  `https://data.bus-data.dft.gov.uk/timetable/download/gtfs-file/${region}/`;

export interface TimetableOptions {
  /** Where downloads and trimmed days are kept. */
  cacheDir: string;
  /** Re-download a region after this many hours (BODS updates daily). */
  maxAgeHours?: number;
  /** Disk budget for cut-down days, in MB (default 2000). */
  daysBudgetMB?: number;
  /** For tests: where to get a region's zip from. */
  download?: (region: string, dest: string) => Promise<void>;
  log?: (msg: string) => void;
}

/** Inflate a zip entry with Node's zlib, which is much faster than fflate. */
export const zlibStreamer: EntryStreamer = async (zip, entry: ZipEntry, onChunk) => {
  const h = entry.headerOffset;
  const start = h + 30 + (zip[h + 26] | (zip[h + 27] << 8)) + (zip[h + 28] | (zip[h + 29] << 8));
  const data = zip.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) {
    onChunk(data, true);
    return;
  }
  const inflate = createInflateRaw({ chunkSize: 1 << 20 });
  const done = new Promise<void>((resolve, reject) => {
    inflate.on("data", (b: Buffer) => onChunk(b, false));
    inflate.on("end", () => {
      onChunk(new Uint8Array(0), true);
      resolve();
    });
    inflate.on("error", reject);
  });
  for (let o = 0; o < data.length; o += 1 << 22) {
    if (!inflate.write(data.subarray(o, o + (1 << 22)))) {
      await new Promise((r) => inflate.once("drain", r));
    }
  }
  inflate.end();
  await done;
};

async function downloadBods(region: string, dest: string): Promise<void> {
  const res = await fetch(BODS_URL(region));
  if (!res.ok || !res.body) throw new Error(`BODS returned ${res.status} for ${region}`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(dest));
}

const ymd = /^\d{8}$/;

/** A Uint8Array over a Buffer's memory, without copying it. */
const viewOf = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

export class TimetableService {
  private readonly inFlight = new Map<string, Promise<string>>();
  constructor(private readonly opts: TimetableOptions) {}

  private log(msg: string) {
    (this.opts.log ?? console.log)(`[timetables] ${msg}`);
  }

  /** Path of a fresh copy of the region's full zip, downloading if needed. */
  private region(region: string): Promise<string> {
    const path = join(this.opts.cacheDir, "regions", `${region}.zip`);
    return this.once(`region:${region}`, async () => {
      const maxAge = (this.opts.maxAgeHours ?? 24) * 3600_000;
      const st = await stat(path).catch(() => null);
      if (st && Date.now() - st.mtimeMs < maxAge) return path;
      await mkdir(join(this.opts.cacheDir, "regions"), { recursive: true });
      const tmp = `${path}.part`;
      this.log(`downloading ${region} from BODS...`);
      const t = Date.now();
      try {
        await (this.opts.download ?? downloadBods)(region, tmp);
        // A maintenance page served with status 200 must not replace a good copy.
        try {
          const entries = listZip(viewOf(await readFile(tmp)));
          if (!entries.some((e) => e.name.toLowerCase().endsWith("stop_times.txt"))) throw new Error();
        } catch {
          throw new Error("the download is not a GTFS zip");
        }
        await rename(tmp, path);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        // A stale copy beats no timetable at all.
        if (st) {
          this.log(`download failed (${(e as Error).message}), using the copy from ${st.mtime.toISOString()}`);
          return path;
        }
        throw e;
      }
      this.log(`downloaded ${region} in ${((Date.now() - t) / 1000).toFixed(0)} s`);
      return path;
    });
  }

  /** Path of a region's timetable for a game day and area, building it if needed. */
  async day(regionId: string, date: string, area: BBox): Promise<string> {
    const region = REGIONS.find((r) => r.id === regionId);
    if (!region) throw new HttpError(404, `Unknown region ${regionId}`);
    if (!ymd.test(date)) throw new HttpError(400, "date must be YYYYMMDD");
    const bbox = snapBox(area);
    const src = await this.region(region.id);
    const srcTime = Math.round((await stat(src)).mtimeMs);
    const dir = join(this.opts.cacheDir, "days");
    const boxKey = [bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon].join("_");
    const path = join(dir, `${region.id}-${date}-${boxKey}-${srcTime}.zip`);
    return this.once(`day:${path}`, () =>
      // One cut at a time: each holds a whole region zip in memory (up to
      // ~420 MB) and is CPU-bound, so running them together gains nothing.
      this.serial(async () => {
        if (existsSync(path)) return path;
        await mkdir(dir, { recursive: true });
        await this.cleanDays(dir, srcTime);
        this.log(`cutting ${region.id} down to ${date} in ${boxKey}...`);
        const t = Date.now();
        const zip = viewOf(await readFile(src));
        const tmp = `${path}.part`;
        const out = createWriteStream(tmp);
        let bytes = 0;
        const stats = await trimDays(zip, { date, bbox, stream: zlibStreamer }, (c) => {
          bytes += c.length;
          out.write(c);
        });
        await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
        await rename(tmp, path);
        const mb = bytes / 1e6;
        this.log(
          `${region.id} ${date}: ${stats.stops} stops, ${stats.trips} trips, ${mb.toFixed(0)} MB in ${((Date.now() - t) / 1000).toFixed(0)} s`,
        );
        return path;
      }),
    );
  }

  private queue: Promise<unknown> = Promise.resolve();
  /** Run jobs one after another. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Remove days built from an older download or more than a week old, then
   * the oldest days until the rest fit in the disk budget.
   */
  private async cleanDays(dir: string, srcTime: number) {
    const weekAgo = Date.now() - 7 * 86400_000;
    const kept: { path: string; size: number; mtime: number }[] = [];
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const path = join(dir, f);
      const m = f.match(/-(\d+)\.zip$/);
      const st = await stat(path).catch(() => null);
      if (!st) continue;
      if ((m && +m[1] < srcTime - 86400_000) || st.mtimeMs < weekAgo || f.endsWith(".part")) {
        await unlink(path).catch(() => {});
      } else kept.push({ path, size: st.size, mtime: st.mtimeMs });
    }
    const budget = (this.opts.daysBudgetMB ?? 2000) * 1e6;
    let total = kept.reduce((a, k) => a + k.size, 0);
    for (const k of kept.sort((a, b) => a.mtime - b.mtime)) {
      if (total <= budget) break;
      await unlink(k.path).catch(() => {});
      total -= k.size;
    }
  }

  private once(key: string, fn: () => Promise<string>): Promise<string> {
    let p = this.inFlight.get(key);
    if (!p) {
      p = fn().finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, p);
    }
    return p;
  }

  /** Connect-style middleware for the two endpoints. */
  middleware() {
    return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
      const url = new URL(req.url ?? "/", "http://x");
      const m = url.pathname.match(/\/api\/timetables(?:\/(regions|[a-z_]+\.zip))?\/?$/);
      if (!m || req.method !== "GET") return next();
      // Only the app itself (or curl) may start downloads: a page on another
      // site open on the same device could otherwise send these GETs.
      const site = req.headers["sec-fetch-site"];
      if (site && site !== "same-origin" && site !== "none") {
        res.statusCode = 403;
        res.end("Cross-site requests are not allowed");
        return;
      }
      try {
        const json = (v: unknown) => {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(v));
        };
        if (!m[1]) return json({ regions: REGIONS.map(({ id, label }) => ({ id, label })) });
        const area = parseBox(url.searchParams);
        if (m[1] === "regions") {
          const regions = regionsFor(area);
          // Start the downloads now, in parallel; the app then asks for each
          // region's day in turn.
          for (const r of regions) this.region(r.id).catch(() => {});
          return json({ regions: regions.map((r) => r.id) });
        }
        const path = await this.day(m[1].slice(0, -4), url.searchParams.get("date") ?? "", area);
        const size = (await stat(path)).size;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Length", String(size));
        res.setHeader("Cache-Control", "no-store");
        await pipeline(createReadStream(path), res);
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 502;
        this.log(`error: ${(e as Error).message}`);
        if (!res.headersSent) {
          res.statusCode = status;
          res.setHeader("Content-Type", "text/plain");
          res.end((e as Error).message);
        } else res.destroy();
      }
    };
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Vite plugin that serves api/timetables from the dev and preview servers. */
export function timetablesPlugin(opts: Partial<TimetableOptions> = {}): Plugin {
  const service = new TimetableService({
    cacheDir: opts.cacheDir ?? process.env.TIMETABLE_CACHE ?? join(process.cwd(), ".cache", "timetables"),
    ...opts,
  });
  return {
    name: "timetables",
    configureServer(server) {
      server.middlewares.use(service.middleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(service.middleware());
    },
  };
}

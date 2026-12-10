/**
 * Timetables on demand. Browsers cannot download the Bus Open Data Service
 * (BODS) feeds themselves (no CORS headers, and the files are huge), so the
 * app's own server does it: it downloads a source's GTFS once a day, cuts
 * it down to the game day and the game area, caches the result and serves
 * it. The app asks for the area around the hider's start point.
 *
 * Sources are the nine BODS regions of England (buses, trams, the Tube) and
 * National Rail for all of Great Britain, from Planar Network's daily GTFS
 * build of the Rail Delivery Group timetable (no account needed).
 *
 *   GET api/timetables                       -> { regions: [{ id, label }] }
 *   GET api/timetables/regions?lat=&lon=&km= -> { regions: [id] } for a start point,
 *                                               home region first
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
import { REGION_SHAPES } from "./regionShapes";
import { listZip, type ZipEntry } from "../src/core/zip";
import { trimDays, type EntryStreamer } from "./trimDay";

export interface Region {
  /** BODS region slug, or "national_rail". */
  id: string;
  label: string;
}

/**
 * The BODS regions of England. BODS covers buses, trams, the Tube and some
 * light rail in England; National Rail, Scotland and Wales are not in it.
 */
export const REGIONS: Region[] = [
  { id: "london", label: "London" },
  { id: "south_east", label: "South East" },
  { id: "east_anglia", label: "East of England" },
  { id: "south_west", label: "South West" },
  { id: "west_midlands", label: "West Midlands" },
  { id: "east_midlands", label: "East Midlands" },
  { id: "yorkshire", label: "Yorkshire" },
  { id: "north_west", label: "North West" },
  { id: "north_east", label: "North East" },
];

/** National Rail, all of Great Britain. */
export const RAIL: Region = { id: "national_rail", label: "National Rail" };
export const SOURCES: Region[] = [...REGIONS, RAIL];

/**
 * Planar Network's GTFS of the Rail Delivery Group timetable, rebuilt
 * every day (https://planarnetwork.github.io/gb-transit/). Contains data
 * from the Rail Delivery Group under the Rail Settlement Plan data licence,
 * DfT under OGL v3.0 and National Rail Enquiries under the Knowledgebase
 * licence. RAIL_GTFS_URL overrides it, for example with your own build.
 */
export const RAIL_GTFS_URL =
  "https://github.com/planarnetwork/gb-transit/releases/latest/download/gtfs-national-rail-only.zip";

/** Rough box around Great Britain, for deciding whether rail applies. */
const GB: BBox = { minLat: 49.8, minLon: -8.7, maxLat: 60.9, maxLon: 1.9 };

const KM_PER_DEG = 111.32;

/** Distance in km from a point to a ring (0 inside it), flat-earth near the point. */
function ringDistanceKm(lat: number, lon: number, ring: number[]): { inside: boolean; km: number } {
  const kx = KM_PER_DEG * Math.cos((lat * Math.PI) / 180);
  const ky = KM_PER_DEG;
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = (ring[j] - lon) * kx, ay = (ring[j + 1] - lat) * ky;
    const bx = (ring[i] - lon) * kx, by = (ring[i + 1] - lat) * ky;
    if (ay > 0 !== by > 0 && 0 < ax + ((0 - ay) * (bx - ax)) / (by - ay)) inside = !inside;
    const dx = bx - ax, dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return { inside, km: best };
}

/** Distance in km from a point to a region (0 when inside it). */
export function regionDistanceKm(regionId: string, lat: number, lon: number): number {
  let best = Infinity;
  for (const ring of REGION_SHAPES[regionId] ?? []) {
    const d = ringDistanceKm(lat, lon, ring);
    if (d.inside) return 0;
    best = Math.min(best, d.km);
  }
  return best;
}

/**
 * Timetables for a game starting at a point: the BODS region it is in,
 * plus any other region within `km` of it, nearest first, and National
 * Rail anywhere in Great Britain. Each BODS region's feed includes the
 * buses that cross into its neighbours, so a start well inside a region
 * needs only that region; a start near a boundary also gets the other side.
 */
export function regionsNear(lat: number, lon: number, km: number): Region[] {
  const near = REGIONS.map((r) => ({ r, d: regionDistanceKm(r.id, lat, lon) }))
    .filter((x) => x.d <= km)
    .sort((a, b) => a.d - b.d)
    .map((x) => x.r);
  const inGB = lat >= GB.minLat && lat <= GB.maxLat && lon >= GB.minLon && lon <= GB.maxLon;
  return inGB ? [...near, RAIL] : near;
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
  /** National Rail GTFS to download (default RAIL_GTFS_URL). */
  railUrl?: string;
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

async function downloadTo(url: string, dest: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${new URL(url).host} returned ${res.status}`);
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
      const url = region === RAIL.id ? (this.opts.railUrl ?? RAIL_GTFS_URL) : BODS_URL(region);
      this.log(`downloading ${region} from ${new URL(url).host}...`);
      const t = Date.now();
      try {
        await (this.opts.download ?? ((_, dest) => downloadTo(url, dest)))(region, tmp);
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
    const region = SOURCES.find((r) => r.id === regionId);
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
        if (!m[1]) return json({ regions: SOURCES.map(({ id, label }) => ({ id, label })) });
        if (m[1] === "regions") {
          const q = url.searchParams;
          const lat = Number(q.get("lat")), lon = Number(q.get("lon")), km = Number(q.get("km") ?? 0);
          if (![lat, lon, km].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || km < 0 || km > 150) {
            throw new HttpError(400, "Give lat, lon and km (0 to 150)");
          }
          const regions = regionsNear(lat, lon, km);
          // Start the downloads now, in parallel; the app then asks for each
          // region's day in turn.
          for (const r of regions) this.region(r.id).catch(() => {});
          return json({ regions: regions.map((r) => r.id) });
        }
        const area = parseBox(url.searchParams);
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
    railUrl: process.env.RAIL_GTFS_URL || undefined,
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

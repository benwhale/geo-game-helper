/**
 * Trim a (possibly huge) GTFS zip to a game area and dates.
 *
 *   npm run trim -- in.zip out.zip --around 51.5074,-0.1278,25 --from 2026-12-12 --to 2026-12-13
 *   npm run trim -- in.zip out.zip --bbox -0.6,51.2,0.4,51.8 --from 2026-12-12
 *
 * --around lat,lon,km   keep stops within a square of that half-width
 * --bbox minLon,minLat,maxLon,maxLat
 * --from, --to          service dates (YYYY-MM-DD); --to defaults to --from
 *
 * Runs with tsx (installed as a dev dependency).
 */
import { createReadStream, writeFileSync } from "node:fs";
import { Unzip, UnzipInflate, zipSync, strToU8 } from "fflate";
import { offset } from "../src/core/geo";
import { trimGtfs, type LineSource } from "../src/core/trim";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** Stream one file out of a zip, line by line. Resolves false if absent. */
function zipLines(zipPath: string): LineSource {
  return (file, onLine) =>
    new Promise((resolve, reject) => {
      let found = false;
      let rest = "";
      const dec = new TextDecoder("utf-8");
      const unzip = new Unzip((entry) => {
        const base = entry.name.split("/").pop()!.toLowerCase();
        if (base !== file || found) return;
        found = true;
        entry.ondata = (err, chunk, final) => {
          if (err) return reject(err);
          rest += dec.decode(chunk, { stream: !final });
          const lines = rest.split("\n");
          rest = lines.pop()!;
          for (const l of lines) onLine(l);
          if (final && rest) {
            onLine(rest);
            rest = "";
          }
        };
        entry.start();
      });
      unzip.register(UnzipInflate);
      createReadStream(zipPath, { highWaterMark: 1 << 20 })
        .on("data", (b) => unzip.push(b as Uint8Array))
        .on("end", () => {
          unzip.push(new Uint8Array(0), true);
          resolve(found);
        })
        .on("error", reject);
    });
}

async function main() {
  const positional: string[] = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) i++;
    else positional.push(argv[i]);
  }
  const [input, output] = positional;
  const fromArg = arg("from");
  if (!input || !output || !fromArg) {
    console.error("Usage: npm run trim -- in.zip out.zip (--around lat,lon,km | --bbox w,s,e,n) --from YYYY-MM-DD [--to YYYY-MM-DD]");
    process.exit(1);
  }
  let bbox;
  const around = arg("around");
  const bb = arg("bbox");
  if (around) {
    const [lat, lon, km] = around.split(",").map(Number);
    const sw = offset({ lat, lon }, -km * 1000, -km * 1000);
    const ne = offset({ lat, lon }, km * 1000, km * 1000);
    bbox = { minLat: sw.lat, minLon: sw.lon, maxLat: ne.lat, maxLon: ne.lon };
  } else if (bb) {
    const [minLon, minLat, maxLon, maxLat] = bb.split(",").map(Number);
    bbox = { minLat, minLon, maxLat, maxLon };
  } else {
    console.error("Give --around or --bbox");
    process.exit(1);
  }
  const ymd = (s: string) => s.replace(/-/g, "");
  const t0 = Date.now();
  const { files, stats } = await trimGtfs(zipLines(input), {
    bbox,
    from: ymd(fromArg),
    to: ymd(arg("to") ?? fromArg),
  });
  const zip: Record<string, Uint8Array> = {};
  for (const [name, text] of files) zip[name] = strToU8(text);
  writeFileSync(output, zipSync(zip, { level: 6 }));
  console.log(
    `Wrote ${output}: ${stats.stops} stops, ${stats.routes} routes, ${stats.trips} trips, ${stats.stopTimes} stop times in ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

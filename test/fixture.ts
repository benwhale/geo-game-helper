import { parseGtfs } from "../src/core/gtfs";
import { offset } from "../src/core/geo";

export const ORIGIN = { lat: 51.5, lon: -0.1 };

/**
 * A toy network:
 *  - Rail line R1: A - B - C - D heading east, 2 km apart, every 10 min
 *    from 08:00 to 10:00, 3 min between stations.
 *  - Bus line B1: C - E - F heading north from C, 1.5 km apart, every 20
 *    min (frequencies.txt), 4 min between stops.
 *  - Station C has two platforms grouped under a parent station.
 */
export function toyFiles(): Map<string, string> {
  const at = (e: number, n: number) => offset(ORIGIN, e, n);
  const pts: Record<string, { lat: number; lon: number }> = {
    A: at(0, 0),
    B: at(2000, 0),
    C: at(4000, 0),
    D: at(6000, 0),
    E: at(4000, 1500),
    F: at(4000, 3000),
  };
  const stopRow = (id: string, name: string, p: { lat: number; lon: number }, lt = "0", parent = "") =>
    `${id},${name},${p.lat.toFixed(6)},${p.lon.toFixed(6)},${lt},${parent}`;
  const stops = [
    "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station",
    stopRow("A", "Alpha", pts.A),
    stopRow("B", "Bravo", pts.B),
    stopRow("Cst", "Charlie", pts.C, "1"),
    stopRow("C1", "Charlie Rail", pts.C, "0", "Cst"),
    stopRow("C2", "Charlie Bus", offset(pts.C, 30, 30), "0", "Cst"),
    stopRow("D", "Delta", pts.D),
    stopRow("E", "Echo", pts.E),
    stopRow("F", "Foxtrot Road", pts.F),
  ].join("\n");
  const routes = [
    "route_id,route_short_name,route_long_name,route_type",
    "R1,R1,Rail line,2",
    "B1,B1,Bus line,3",
  ].join("\n");
  const trips = ["route_id,service_id,trip_id"];
  const st = ["trip_id,arrival_time,departure_time,stop_id,stop_sequence"];
  const hms = (s: number) =>
    `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:00`;
  let n = 0;
  for (let t = 8 * 3600; t <= 10 * 3600; t += 600) {
    const id = `r${n++}`;
    trips.push(`R1,WK,${id}`);
    ["A", "B", "C1", "D"].forEach((s, k) => st.push(`${id},${hms(t + k * 180)},${hms(t + k * 180)},${s},${k + 1}`));
  }
  trips.push("B1,WK,bus");
  ["C2", "E", "F"].forEach((s, k) => st.push(`bus,${hms(8 * 3600 + k * 240)},${hms(8 * 3600 + k * 240)},${s},${k + 1}`));
  const freq = ["trip_id,start_time,end_time,headway_secs", "bus,08:00:00,11:00:00,1200"].join("\n");
  const cal = [
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
    "WK,1,1,1,1,1,0,0,20260101,20271231",
  ].join("\n");
  return new Map([
    ["stops.txt", stops],
    ["routes.txt", routes],
    ["trips.txt", trips.join("\n")],
    ["stop_times.txt", st.join("\n")],
    ["frequencies.txt", freq],
    ["calendar.txt", cal],
  ]);
}

export const toyFeed = () => parseGtfs(toyFiles());
/** A Thursday. */
export const DATE = "20261210";

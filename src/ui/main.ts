import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./style.css";

import { applyQuestion, CandidateGrid, type Zone } from "../core/candidates";
import { scoreZones, type ZoneDifficulty } from "../core/difficulty";
import { gtfsFeatureSets, isNonBusStation, makeFeatureSet, type FeatureSet } from "../core/features";
import { effectivePreset, formatDistance, PRESETS, RULESETS, type GameSize, type Ruleset } from "../core/game";
import { bboxOf, haversine, MILE_M, offset, snapBox, type BBox, type LatLon } from "../core/geo";
import {
  addDays,
  buildTimetable,
  feedCoversDay,
  formatDuration,
  formatTime,
  loadGtfsZip,
  mergeFeeds,
  type GtfsFeed,
  type Timetable,
} from "../core/gtfs";
import { featureSetsFromGeoJson, fetchPois, POI_CATEGORIES } from "../core/poi";
import {
  describeQuestion,
  MissingFeaturesError,
  type Question,
} from "../core/questions";
import { DEFAULT_WALK, journeyTo, reach, reachableStations, type ReachResult } from "../core/router";
import { COMPASS, photoTarget, rollPhoto, type Compass, type PhotoRoll } from "../core/photo";
import { CellLayer } from "./cellLayer";
import { el, field, filePicker, options } from "./dom";
import { questionForm } from "./questionForm";
import { loadFile, loadJson, loadValue, saveFile, saveJson, saveValue } from "./store";
import { createSim } from "./sim";
import { categoryStyle, COLORS, difficultyColor, icon, ICONS, LOGO } from "./theme";

// ---------------------------------------------------------------- state

interface Settings {
  size: GameSize;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  hidingMin: number;
  zoneRadiusM: number;
  origin: LatLon | null;
  walkKmh: number;
  maxAccessM: number;
  transferSlackS: number;
  /** How long after the hiding period to compute seeker travel times. */
  seekerHorizonMin: number;
  /** Which stations can be the centre of a hiding zone. */
  zoneStations: "all" | "non-bus";
  ruleset: Ruleset;
}

const today = new Date();
const pad = (n: number) => String(n).padStart(2, "0");
const defaults: Settings = {
  size: "medium",
  date: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`,
  time: `${pad(today.getHours())}:${pad(Math.floor(today.getMinutes() / 5) * 5)}`,
  hidingMin: PRESETS.medium.hidingPeriodMin,
  zoneRadiusM: PRESETS.medium.zoneRadiusM,
  origin: null,
  walkKmh: 4.8,
  maxAccessM: DEFAULT_WALK.maxAccessM,
  transferSlackS: DEFAULT_WALK.transferSlack,
  seekerHorizonMin: 240,
  zoneStations: "all",
  ruleset: "standard",
};

export interface AppState {
  settings: Settings;
  tab: "hider" | "seeker" | "play";
  feed: GtfsFeed | null;
  feedName: string;
  /** The zips the feed came from, kept to reload it for another date. */
  feedFiles: { name: string; data: Uint8Array }[] | null;
  /** Set when the timetable was fetched for an area by the app's server. */
  feedArea: FeedArea | null;
  /** The app's server can fetch timetables (not on the static build). */
  serverTimetables: boolean;
  /** Names of the server's timetable sources, by id. */
  sourceLabels: Record<string, string>;
  /** Game area the OpenStreetMap places were last fetched for. */
  placesArea: string;
  tt: Timetable | null;
  sets: Map<string, FeatureSet>;
  /** Places are being fetched. */
  placesLoading: boolean;
  result: ReachResult | null;
  zones: Zone[];
  grid: CandidateGrid | null;
  difficulty: ZoneDifficulty[] | null;
  seekerEta: Float64Array | null;
  questions: Question[];
  questionErrors: Map<number, string>;
  selected: number | null;
  hiderSort: "arrival" | "difficulty" | "eta";
  status: string;
  error: boolean;
  lastPoint: LatLon | null;
  photoRoll: PhotoRoll;
}

const state: AppState = {
  settings: { ...defaults, ...loadJson<Partial<Settings>>("settings") },
  tab: loadJson<AppState["tab"]>("tab") ?? "hider",
  feed: null,
  feedName: "",
  feedFiles: null,
  feedArea: loadJson<FeedArea>("feedArea") ?? null,
  serverTimetables: false,
  sourceLabels: {},
  placesArea: "",
  tt: null,
  sets: new Map(),
  placesLoading: false,
  result: null,
  zones: [],
  grid: null,
  difficulty: null,
  seekerEta: null,
  questions: loadJson<Question[]>("questions") ?? [],
  questionErrors: new Map(),
  selected: null,
  hiderSort: "difficulty",
  status: "",
  error: false,
  lastPoint: null,
  photoRoll: { direction: "N", distanceFt: 200, facing: "N" },
};

const persist = () => {
  saveJson("settings", state.settings);
  saveJson("questions", state.questions);
  saveJson("tab", state.tab);
};

function setStatus(msg: string, error = false) {
  state.status = msg;
  state.error = error;
  const s = document.getElementById("status");
  if (s) {
    s.textContent = msg;
    s.className = error ? "status error" : "status";
  }
  // While playing, the same line is a message over the map that goes away.
  for (const x of document.querySelectorAll(".js-status")) {
    x.textContent = msg;
    x.classList.toggle("error", error);
  }
  clearTimeout(statusTimer);
  if (msg && playing() && !pickCallback) statusTimer = window.setTimeout(() => state.status === msg && setStatus(""), 6000);
}
let statusTimer = 0;
/** The map fills the screen with the game's cards over it. */
const playing = () => state.tab === "play" && sim.hasGame();

const nextFrame = () => new Promise((r) => setTimeout(r, 20));

// ---------------------------------------------------------------- map

/** Phone layout: the panel is a bottom sheet over a full-screen map. */
const narrow = window.matchMedia("(max-width: 760px)");
const map = L.map("map", { preferCanvas: true, attributionControl: false, zoomSnap: 0.5 }).setView([48.5, 7], 5);
const attribution = L.control.attribution({ position: narrow.matches ? "topright" : "bottomright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  className: "basemap",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const renderer = L.canvas({ padding: 0.3 });
const zoneLayer = L.layerGroup().addTo(map);
const cellLayer = new CellLayer(COLORS.possible).addTo(map);
const questionLayer = L.layerGroup().addTo(map);
const markerLayer = L.layerGroup().addTo(map);

/** Keep fitted bounds clear of the bottom sheet on a phone. */
function fitTo(b: L.LatLngBoundsExpression) {
  const covered = (narrow.matches || playing()) && !sim.isStarting();
  const top = playing() ? hudBox.getBoundingClientRect().height : 0;
  const sheet = covered ? Math.min(panel.getBoundingClientRect().height, map.getSize().y - top - 120) : 0;
  map.fitBounds(b, { paddingTopLeft: [8, 8 + top], paddingBottomRight: [8, 8 + sheet] });
}

let pickCallback: ((p: LatLon) => void) | null = null;
let pickPrompt = "";

/** Sheet height to go back to once a pick ends, if it was lowered for the pick. */
let sheetBeforePick: (typeof SHEETS)[number] | null = null;

function pickOnMap(prompt: string, cb: (p: LatLon) => void) {
  pickCallback = cb;
  document.body.classList.add("picking");
  // On a phone, lower the sheet so there is map to tap.
  if (narrow.matches && !playing() && sheet !== "sheet-peek") {
    sheetBeforePick ??= sheet;
    setSheet("sheet-peek");
  }
  pickPrompt = prompt;
  setStatus(playing() ? "" : prompt);
  if (playing()) render();
}

/** Leave picking mode, raising the sheet back up if it was lowered. */
function endPick() {
  pickCallback = null;
  document.body.classList.remove("picking");
  if (sheetBeforePick) setSheet(sheetBeforePick);
  sheetBeforePick = null;
}

function cancelPick() {
  if (!pickCallback) return false;
  endPick();
  setStatus("Cancelled picking a spot.");
  if (playing()) render();
  return true;
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") cancelPick();
});

map.on("click", (e: L.LeafletMouseEvent) => {
  const p = { lat: e.latlng.lat, lon: e.latlng.lng };
  state.lastPoint = p;
  if (pickCallback) {
    const cb = pickCallback;
    endPick();
    setStatus("");
    if (playing()) render();
    cb(p);
  } else if (playing()) sim.mapTap(p);
});

function locate(cb: (p: LatLon) => void) {
  if (!navigator.geolocation) return setStatus("This browser has no location access", true);
  setStatus("Finding your location...");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setStatus("");
      cb({ lat: pos.coords.latitude, lon: pos.coords.longitude });
    },
    (err) => setStatus(`Location failed: ${err.message}`, true),
    { enableHighAccuracy: true, timeout: 15000 },
  );
}

const helpers = { pick: pickOnMap, locate, stationSet: () => stationSetKey() };

const ramp = difficultyColor;

/** Hiding difficulty in [0, 1]: zones left to search dominate, questions break ties. */
function difficultyValue(d: ZoneDifficulty, maxTied: number, maxQ: number): number {
  const tied = maxTied > 1 ? Math.log(d.tiedWith) / Math.log(maxTied) : 0;
  const q = maxQ > 0 ? d.questions / maxQ : 0;
  return 0.75 * tied + 0.25 * q;
}

function difficultyStats() {
  const d = state.difficulty;
  if (!d) return null;
  let maxTied = 1,
    maxQ = 0;
  for (const x of d) {
    maxTied = Math.max(maxTied, x.tiedWith);
    maxQ = Math.max(maxQ, x.questions);
  }
  return { maxTied, maxQ };
}

/** A hiding zone's colour: by difficulty once scored, else by how late you arrive. */
function zoneColor(
  i: number,
  stats = difficultyStats(),
  start = state.result?.startTime ?? 0,
  end = state.result?.endTime ?? 1,
): string {
  return state.difficulty && stats
    ? ramp(difficultyValue(state.difficulty[i], stats.maxTied, stats.maxQ))
    : ramp(1 - (state.zones[i].arrival - start) / Math.max(1, end - start));
}

function drawMap() {
  zoneLayer.clearLayers();
  questionLayer.clearLayers();
  markerLayer.clearLayers();
  const s = state.settings;
  if (s.origin) {
    L.circleMarker([s.origin.lat, s.origin.lon], {
      radius: 9,
      color: "#fff",
      weight: 3,
      fillColor: COLORS.accent,
      fillOpacity: 1,
      renderer,
    })
      .bindTooltip("Hider start")
      .addTo(markerLayer);
  }
  if (state.tab === "play") {
    sim.draw();
    return;
  }
  sim.draw();
  if (state.tab === "hider") {
    cellLayer.setGrid(null);
    const stats = difficultyStats();
    const start = state.result?.startTime ?? 0;
    const end = state.result?.endTime ?? 1;
    state.zones.forEach((z, i) => {
      const color = zoneColor(i, stats, start, end);
      const circle = L.circle([z.lat, z.lon], {
        radius: z.radiusM,
        color: state.selected === i ? COLORS.ink : color,
        weight: state.selected === i ? 3 : 1.5,
        fillColor: color,
        fillOpacity: state.selected === i ? 0.55 : 0.3,
        renderer,
      });
      circle.bindTooltip(z.name);
      circle.on("click", (e) => {
        if (pickCallback) return;
        L.DomEvent.stopPropagation(e);
        selectZone(i);
      });
      circle.addTo(zoneLayer);
    });
    if (state.selected !== null && RULESETS[s.ruleset].photos) {
      const z = state.zones[state.selected];
      const { stand, ahead } = photoTarget(z, state.photoRoll);
      L.polyline(
        [
          [z.lat, z.lon],
          [stand.lat, stand.lon],
        ],
        { color: COLORS.ink, weight: 1.5, dashArray: "4 4", renderer },
      ).addTo(markerLayer);
      L.polyline(
        [
          [stand.lat, stand.lon],
          [ahead.lat, ahead.lon],
        ],
        { color: categoryStyle("photo").color, weight: 4, renderer },
      ).addTo(markerLayer);
      L.circleMarker([stand.lat, stand.lon], { radius: 7, color: categoryStyle("photo").color, weight: 3, fillColor: "#fff", fillOpacity: 1, renderer })
        .bindTooltip(`Photo spot, facing ${state.photoRoll.facing}`)
        .addTo(markerLayer);
    }
  } else {
    cellLayer.setGrid(state.grid);
    const frac = state.grid?.zoneAliveFraction();
    state.zones.forEach((z, i) => {
      if (frac && frac[i] === 0) return;
      const circle = L.circle([z.lat, z.lon], {
        radius: z.radiusM,
        color: state.selected === i ? COLORS.ink : COLORS.possible,
        weight: state.selected === i ? 3 : 1,
        opacity: state.selected === i ? 1 : 0.7,
        fill: false,
        renderer,
      });
      circle.bindTooltip(`${z.name}${frac ? ` (${Math.round(frac[i] * 100)}% left)` : ""}`);
      circle.on("click", (e) => {
        if (pickCallback) return;
        L.DomEvent.stopPropagation(e);
        selectZone(i);
      });
      circle.addTo(zoneLayer);
    });
    drawQuestions();
  }
}

function drawQuestions() {
  state.questions.forEach((q, i) => {
    const tip = `${i + 1}. ${describeQuestion(q, state.sets, formatDistance)}`;
    const cat = categoryStyle(q.type).color;
    const dot = (p: LatLon, hollow = false) =>
      L.circleMarker([p.lat, p.lon], {
        radius: 6,
        color: hollow ? cat : "#fff",
        weight: hollow ? 3 : 2,
        fillColor: hollow ? "#fff" : cat,
        fillOpacity: 1,
        renderer,
      })
        .bindTooltip(tip)
        .addTo(questionLayer);
    switch (q.type) {
      case "radar":
      case "tentacles":
        dot(q.seeker);
        L.circle([q.seeker.lat, q.seeker.lon], {
          radius: q.radiusM,
          color: cat,
          weight: 2.5,
          dashArray: "8 6",
          fill: false,
          renderer,
        })
          .bindTooltip(tip)
          .addTo(questionLayer);
        break;
      case "thermometer":
        dot(q.from, true);
        dot(q.to);
        L.polyline(
          [
            [q.from.lat, q.from.lon],
            [q.to.lat, q.to.lon],
          ],
          { color: cat, weight: 3, renderer },
        ).addTo(questionLayer);
        break;
      case "measuring":
      case "matching":
        dot(q.seeker);
        break;
      case "transit-line":
        break;
    }
  });
}

// ---------------------------------------------------------------- computation

function serviceDate(): string {
  return state.settings.date.replace(/-/g, "");
}

function startSeconds(): number {
  const [h, m] = state.settings.time.split(":").map(Number);
  return h * 3600 + m * 60;
}

function walkOpts() {
  const s = state.settings;
  return {
    ...DEFAULT_WALK,
    speed: s.walkKmh / 3.6,
    maxAccessM: s.maxAccessM,
    transferSlack: s.transferSlackS,
  };
}

// ------------------------------------------------- timetables from the server

/**
 * The area and day a server-fetched timetable covers, and which sources it
 * came from (missing on timetables fetched before National Rail was added).
 */
interface FeedArea {
  bbox: BBox;
  date: string;
  sources?: string[];
}

/** Half-width of the area fetched around the start point, per game size. */
const AREA_KM: Record<GameSize, number> = { small: 15, medium: 35, large: 100 };
/** How near a bus region's boundary the start must be to fetch that region too. */
const REGION_REACH_KM: Record<GameSize, number> = { small: 3, medium: 8, large: 30 };

function gameArea(origin: LatLon, halfKm = AREA_KM[state.settings.size]): BBox {
  const km = halfKm * 1000;
  const sw = offset(origin, -km, -km);
  const ne = offset(origin, km, km);
  return { minLat: sw.lat, minLon: sw.lon, maxLat: ne.lat, maxLon: ne.lon };
}

const boxQuery = (b: BBox) =>
  `minLat=${b.minLat.toFixed(4)}&minLon=${b.minLon.toFixed(4)}&maxLat=${b.maxLat.toFixed(4)}&maxLon=${b.maxLon.toFixed(4)}`;

/** Whether the server-fetched timetable covers this start point and day. */
function areaCovers(origin: LatLon): boolean {
  const a = state.feedArea;
  // Timetables fetched before National Rail was added are fetched again.
  if (!a || a.date !== serviceDate() || !a.sources) return false;
  const need = gameArea(origin);
  const e = 1e-6;
  return (
    need.minLat >= a.bbox.minLat - e &&
    need.maxLat <= a.bbox.maxLat + e &&
    need.minLon >= a.bbox.minLon - e &&
    need.maxLon <= a.bbox.maxLon + e
  );
}

/** Ask the app's server for the timetables around the start point. */
async function fetchAreaTimetables(origin: LatLon): Promise<boolean> {
  const bbox = gameArea(origin);
  const date = serviceDate();
  try {
    setStatus("Finding timetables for this area...");
    // Bus regions are picked by distance from the start: each region's feed
    // has the buses that cross into its neighbours, so a Manchester game
    // needs only the North West, while a start near a boundary also gets the
    // other side. National Rail covers all of Great Britain. The timetables
    // themselves are cut to the whole game area.
    const km = REGION_REACH_KM[state.settings.size];
    const r = await fetch(`api/timetables/regions?lat=${origin.lat.toFixed(5)}&lon=${origin.lon.toFixed(5)}&km=${km}`);
    if (!r.ok) throw new Error(await r.text());
    const { regions } = (await r.json()) as { regions: string[] };
    if (!regions.length) {
      setStatus("No timetables for this area: automatic timetables cover Great Britain only. Load a GTFS zip instead.", true);
      return false;
    }
    const files: { name: string; data: Uint8Array }[] = [];
    for (const [k, region] of regions.entries()) {
      const name = state.sourceLabels[region] ?? region.replace(/_/g, " ");
      const from = region === "national_rail" ? "National Rail open data" : "the Bus Open Data Service";
      const step = `${name} timetable (${k + 1} of ${regions.length})`;
      setStatus(`Getting the ${step}...`);
      const poll = setInterval(() => void showDownload(region, step, from), 1500);
      try {
        const res = await fetch(`api/timetables/${region}.zip?date=${date}&${boxQuery(bbox)}`);
        if (!res.ok) throw new Error(`${name}: ${await res.text()}`);
        files.push({ name: `${name} ${state.settings.date}`, data: new Uint8Array(await res.arrayBuffer()) });
      } finally {
        clearInterval(poll);
        downloadStep = "";
      }
    }
    // The server rounds the area outward; remember what it actually served.
    await loadFeeds(files, true, { bbox: snapBox(bbox), date, sources: regions });
    return !!state.feed && state.feedArea !== null;
  } catch (e) {
    setStatus(`Could not get timetables: ${(e as Error).message}`, true);
    return false;
  }
}

/** The timetable being waited for, so a late progress report can't show over what came after. */
let downloadStep = "";

/** Say how far the server's own download of a region has got. */
async function showDownload(region: string, step: string, from: string) {
  downloadStep = step;
  const r = await fetch("api/timetables/progress").catch(() => null);
  if (!r?.ok || !(r.headers.get("content-type") ?? "").includes("json")) return;
  const { downloading } = (await r.json()) as { downloading: Record<string, { got: number; total: number }> };
  if (downloadStep !== step) return;
  const d = downloading[region];
  const mb = (n: number) => Math.round(n / 1e6);
  setStatus(
    d
      ? `Downloading the ${step} from ${from}: ${mb(d.got)}${d.total ? ` of ${mb(d.total)}` : ""} MB so far...`
      : `Getting the ${step} ready...`,
  );
}

/** A credit link that opens in a new tab, so a tap mid-game does not leave the app. */
const credit = (href: string, text: string, title = text) =>
  `<a href="${href}" target="_blank" rel="noopener" title="${title}">${text}</a>`;
let timetableCredit = "";

/**
 * Credit the timetables the server fetched, on the map as their licences
 * ask: BODS and NaPTAN under the OGL, National Rail under the Rail
 * Settlement Plan and National Rail Enquiries licences. Zips loaded by hand
 * carry their own terms, which the app cannot know. Kept short, as it sits
 * over the map on phones; hovering a link gives the full name.
 */
function creditTimetables(sources: string[]) {
  const parts: string[] = [];
  if (sources.includes("national_rail")) {
    parts.push(
      `${credit("https://www.raildeliverygroup.com", "RDG", "Rail Delivery Group")}/${credit("https://www.nationalrail.co.uk", "NRE", "National Rail Enquiries")} via ${credit("https://planarnetwork.github.io/gb-transit/", "Planar")}`,
    );
  }
  if (sources.some((s) => s !== "national_rail")) {
    parts.push(credit("https://www.bus-data.dft.gov.uk", "DfT BODS", "DfT Bus Open Data Service"));
  }
  const ogl = credit("https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/", "OGL", "Open Government Licence v3.0");
  const text = parts.length ? `Timetables ${parts.join(", ")}, NaPTAN (${ogl})` : "";
  if (text === timetableCredit) return;
  if (timetableCredit) attribution.removeAttribution(timetableCredit);
  if (text) attribution.addAttribution(text);
  timetableCredit = text;
}

async function loadFeeds(
  files: { name: string; data: Uint8Array }[],
  store: boolean,
  area: FeedArea | null = null,
) {
  const names = files.map((f) => f.name).join(", ");
  setStatus(`Reading ${names}...`);
  await nextFrame();
  try {
    // Only the game day and the night before are kept, so a whole regional
    // feed (London's is 1.6 GB of stop times) fits in memory. Changing the
    // date reloads from the same files.
    const day = serviceDate();
    const feeds = [];
    for (const [k, f] of files.entries()) {
      if (files.length > 1) setStatus(`Reading ${f.name} (${k + 1} of ${files.length})...`);
      await nextFrame();
      try {
        feeds.push(loadGtfsZip(f.data, { dates: [addDays(day, -1), day] }));
      } catch (e) {
        throw new Error(`${f.name}: ${(e as Error).message}`);
      }
    }
    const feed = mergeFeeds(feeds);
    state.feed = feed;
    state.feedName = names;
    state.feedFiles = files;
    state.feedArea = area;
    saveJson("feedArea", area);
    creditTimetables(area?.sources ?? []);
    state.tt = null;
    for (const key of ["station", "rail-station"]) state.sets.delete(key);
    for (const s of gtfsFeatureSets(feed)) state.sets.set(s.key, s);
    // Storing a few hundred MB can take a while; do not hold up the map.
    if (store) void saveFile("gtfs", { name: names, files });
    const range = feed.dateRange
      ? ` Services run ${fmtDate(feed.dateRange[0])} to ${fmtDate(feed.dateRange[1])}.`
      : "";
    setStatus(`Loaded ${names}: ${feed.stations.length} stations, ${feed.routes.length} routes.${range}`);
    const bb = bboxOf(feed.stations);
    if (Number.isFinite(bb.minLat) && !state.settings.origin) {
      fitTo([
        [bb.minLat, bb.minLon],
        [bb.maxLat, bb.maxLon],
      ]);
    }
  } catch (e) {
    setStatus(`Could not read ${(e as Error).message}`, true);
  }
  render();
}

const fmtDate = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

/** Work out the hiding zones. Returns whether there are any. */
async function calculate(forGame = false): Promise<boolean> {
  const s = state.settings;
  const fail = (msg: string) => (setStatus(msg, true), false);
  if (!s.origin) return fail("Set the hider's start point on the map first");
  // A game somewhere a hand-loaded timetable doesn't reach: use the server's instead.
  if (forGame && state.serverTimetables && state.feed && !state.feedArea && !state.feed.stations.some((x) => haversine(x, s.origin!) < 5000)) state.feed = null;
  // The server may only have been out of reach when the page opened.
  if (!state.feed && !state.serverTimetables) await checkServer();
  // With the app's server, timetables follow the start point and date.
  // A zip the user loaded themselves is never replaced.
  if (state.serverTimetables && (!state.feed || (state.feedArea && !areaCovers(s.origin)))) {
    if (!(await fetchAreaTimetables(s.origin))) return false;
  }
  if (!state.feed) return fail("Load a GTFS timetable first");
  if (!feedCoversDay(state.feed, serviceDate()) && state.feedFiles) {
    await loadFeeds(state.feedFiles, false);
    if (!state.feed || !feedCoversDay(state.feed, serviceDate())) return false;
  }
  setStatus("Building the timetable for that day...");
  await nextFrame();
  if (!state.tt || state.tt.date !== serviceDate()) state.tt = buildTimetable(state.feed, serviceDate());
  if (state.tt.length === 0) {
    return fail(`No services run on ${s.date} in this timetable. Pick another date.`);
  }
  setStatus("Finding everywhere the hider can reach...");
  await nextFrame();
  const t0 = startSeconds();
  const hideEnd = t0 + s.hidingMin * 60;
  const r = reach(state.tt, s.origin, t0, hideEnd, walkOpts());
  state.result = r;
  const eligible = (st: number) => s.zoneStations === "all" || isNonBusStation(state.feed!, st);
  state.zones = reachableStations(r)
    .filter(({ station }) => eligible(station))
    .map(({ station, arrival }) => {
    const st = state.feed!.stations[station];
    return { station, name: st.name, lat: st.lat, lon: st.lon, radiusM: s.zoneRadiusM, arrival };
  });
  state.selected = null;
  // Seekers set off from the same start when the hiding period ends.
  const seek = reach(state.tt, s.origin, hideEnd, hideEnd + s.seekerHorizonMin * 60, walkOpts());
  state.seekerEta = Float64Array.from(state.zones, (z) => seek.stationArrival[z.station]);
  state.grid = new CandidateGrid(state.zones);
  sim.zonesChanged();
  const bb = bboxOf([s.origin, ...state.zones], s.zoneRadiusM);
  fitTo([
    [bb.minLat, bb.minLon],
    [bb.maxLat, bb.maxLon],
  ]);
  applyQuestions();
  persist();
  render();
  if (!state.zones.length) {
    setStatus(
      s.zoneStations === "non-bus"
        ? "No rail, metro, tram or ferry stations are reachable. Load a rail feed, or allow any stop."
        : "Nothing is reachable. Check the date, time and start point.",
      true,
    );
    return false;
  }
  setStatus(`${state.zones.length} hiding zones reachable by ${formatTime(hideEnd)}. Scoring them...`);
  await nextFrame();
  const area = state.feedArea ? placesKey(state.feedArea.bbox) : "";
  const moved = state.placesArea !== area;
  if (moved) {
    state.placesArea = area;
    dropPlaces();
  }
  scoreDifficulty();
  if (playing()) sim.fitPossible();
  // Fetch places for the same area once, so questions work straight away.
  if (area && moved) {
    const places = loadPlaces(true);
    // A game starts at once; its place questions join in when they arrive.
    if (!forGame) await places;
  }
  return true;
}

function scoreDifficulty(quiet = false) {
  if (!state.zones.length || !state.settings.origin) return;
  const t = performance.now();
  state.difficulty = scoreZones(
    state.zones,
    state.settings.origin,
    {
      ...effectivePreset(state.settings.size, state.settings.ruleset),
      stationSet: stationSetKey(),
    },
    state.sets,
  );
  if (playing()) setStatus("");
  else if (!quiet) setStatus(`${state.zones.length} hiding zones reachable. Difficulty scored in ${Math.round(performance.now() - t)} ms.`);
  if (quiet) renderSoon();
  else render();
}

/** Which stations the seekers' own station comes from for name length. */
function stationSetKey(): string {
  return state.settings.zoneStations === "non-bus" && state.sets.has("nonbus-station") ? "nonbus-station" : "station";
}

function applyQuestions() {
  state.questionErrors.clear();
  const g = state.grid;
  if (!g) return;
  g.reset();
  state.questions.forEach((q, i) => {
    try {
      applyQuestion(g, q, state.sets);
    } catch (e) {
      state.questionErrors.set(
        i,
        e instanceof MissingFeaturesError
          ? `Needs ${e.subject} places: load places first`
          : (e as Error).message,
      );
    }
  });
}

/** Places fetched before for an area, so a refresh mid-game doesn't ask the public servers again. */
interface SavedPlaces {
  area: string;
  at: number;
  sets: { key: string; label: string; features: FeatureSet["features"] }[];
}
const PLACES_MAX_AGE_MS = 14 * 24 * 3600_000;

/** Waits before asking again for the categories that failed: the public servers are often busy. */
const PLACES_RETRY_S = [20, 60, 180, 600];
/** The latest load; an older one still waiting for a server stops there. */
let placesRun = 0;
/** Categories from the user's own file, which loading by itself never replaces. */
const ownPlaces = new Set<string>();

/** What decides which places are needed: the area, and the wider margins of a large game. */
const placesKey = (bbox: BBox) => JSON.stringify([bbox, state.settings.size === "large"]);

/** The game has moved: another city's places would give wrong answers here. */
function dropPlaces() {
  placesRun++;
  state.placesLoading = false;
  for (const c of POI_CATEGORIES) if (!ownPlaces.has(c.key)) state.sets.delete(c.key);
}

async function loadPlaces(useSaved = false, retry = 0) {
  const pts: LatLon[] = state.zones.length ? state.zones : (state.feed?.stations ?? []);
  if (!pts.length) return setStatus("Calculate reachable zones first", true);
  const run = ++placesRun;
  const large = state.settings.size === "large";
  const area = placesKey(state.feedArea?.bbox ?? bboxOf(pts));
  const stale = () => run !== placesRun;
  // Asked for by hand: these replace the user's own.
  if (!useSaved) ownPlaces.clear();
  // Mid-game, and when trying again, nobody is waiting for these messages.
  const say = (msg: string, error = false) => (retry || playing() || sim.isStarting() ? undefined : setStatus(msg, error));
  const all: FeatureSet[] = [];
  const use = (sets: FeatureSet[]) => {
    all.push(...sets);
    for (const s of sets) if (!ownPlaces.has(s.key)) state.sets.set(s.key, s);
    applyQuestions();
    sim.placesChanged();
    renderSoon();
  };
  state.placesLoading = true;
  try {
    const saved = useSaved ? await loadValue<SavedPlaces>("places") : undefined;
    if (stale()) return;
    const have = saved?.area === area && Date.now() - saved.at < PLACES_MAX_AGE_MS ? saved.sets : [];
    if (have.length) use(have.map((x) => makeFeatureSet(x.key, x.label, x.features)));
    const missing = POI_CATEGORIES.filter((c) => !ownPlaces.has(c.key) && !have.some((x) => x.key === c.key));
    const { failed } = await fetchPois(
      pts,
      {
        padM: large ? 15 * MILE_M : 3 * MILE_M,
        sparsePadM: large ? 60 * MILE_M : 40 * MILE_M,
        onProgress: (done, total) => say(`Fetching places from OpenStreetMap (${done + 1} of ${total})...`),
        // Kept as they come, so a reload doesn't ask for them again.
        onSets: (got) => {
          if (stale()) return;
          use(got);
          void saveValue("places", {
            area,
            at: have.length ? saved!.at : Date.now(),
            sets: all.map(({ key, label, features }) => ({ key, label, features })),
          } satisfies SavedPlaces);
        },
        cancelled: stale,
      },
      missing,
    );
    if (stale()) return;
    if (all.length) scoreDifficulty(true);
    const n = all.reduce((a, s) => a + s.features.length, 0);
    const wait = PLACES_RETRY_S[retry];
    if (failed.length && wait !== undefined) setTimeout(() => !stale() && void loadPlaces(true, retry + 1), wait * 1000);
    say(
      `Loaded ${n} places.` +
        (failed.length ? ` Could not fetch: ${failed.map((f) => f.key).join(", ")} (${wait !== undefined ? "will try again shortly" : "try again later"}).` : ""),
      failed.length > 0,
    );
  } catch (e) {
    say(`Fetching places failed: ${(e as Error).message}`, true);
  } finally {
    if (run === placesRun) state.placesLoading = false;
  }
  renderSoon();
}

async function loadPlacesFile(file: File) {
  try {
    const sets = featureSetsFromGeoJson(JSON.parse(await file.text()));
    for (const s of sets) {
      ownPlaces.add(s.key);
      state.sets.set(s.key, s);
    }
    setStatus(`Loaded ${sets.reduce((a, s) => a + s.features.length, 0)} places from ${file.name}.`);
    applyQuestions();
    scoreDifficulty();
  } catch (e) {
    setStatus(`Could not read ${file.name}: ${(e as Error).message}`, true);
  }
  render();
}

function selectZone(i: number | null) {
  state.selected = i;
  render();
  if (i !== null) {
    const z = state.zones[i];
    if (!map.getBounds().contains([z.lat, z.lon])) map.panTo([z.lat, z.lon]);
    document.querySelector(".list li.selected")?.scrollIntoView({ block: "nearest" });
  }
}

// ---------------------------------------------------------------- panel

const panel = document.getElementById("panel")!;
const app = document.getElementById("app")!;

const step = (n: number, title: string) => el("h2", { class: "step" }, el("b", {}, n), title);

/** Bottom sheet height on a phone: peek, half or full. */
const SHEETS = ["sheet-peek", "sheet-half", "sheet-full"] as const;
let sheet: (typeof SHEETS)[number] = state.tab === "play" ? "sheet-full" : "sheet-half";
function setSheet(next: (typeof SHEETS)[number]) {
  app.classList.remove(sheet);
  sheet = next;
  app.classList.add(sheet);
}
setSheet(sheet);

function setupSection(): HTMLElement {
  const s = state.settings;
  const update = (patch: Partial<Settings>) => {
    Object.assign(state.settings, patch);
    persist();
  };
  const num = (value: number, onChange: (v: number) => void, step = "1") =>
    el("input", {
      type: "number",
      value: String(value),
      step,
      onchange: (e: Event) => onChange(Number((e.target as HTMLInputElement).value)),
    });

  return el(
    "div",
    {},
    step(1, "Timetable"),
    state.serverTimetables
      ? el(
          "div",
          { class: "muted" },
          el("strong", {}, "Automatic in Great Britain: "),
          "set the hider's start point below and press Calculate. Your server fetches National Rail, the bus, tram and Tube timetables (England only) and the map places around it.",
        )
      : null,
    el(
      "div",
      { class: "muted" },
      state.serverTimetables
        ? "Or use your own GTFS zips (for buses outside England, or abroad). Search "
        : "Load a GTFS zip for the game area. Most cities publish one: search ",
      el("a", { href: "https://www.transit.land/operators", target: "_blank" }, "Transitland"),
      " or the ",
      el("a", { href: "https://mobilitydatabase.org", target: "_blank" }, "Mobility Database"),
      ".",
    ),
    filePicker({
      label: "Choose GTFS zips",
      accept: ".zip",
      multiple: true,
      current: state.feedName,
      onFiles: async (list) => {
        const files = await Promise.all(list.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
        await loadFeeds(files, true);
      },
    }),
    el("div", { class: "muted" }, "You can pick several zips, such as a bus feed and a rail feed. Big national feeds: trim them first (see the README)."),

    step(2, "Game"),
    field(
      "Game size",
      el(
        "select",
        {
          onchange: (e: Event) => {
            const size = (e.target as HTMLSelectElement).value as GameSize;
            update({
              size,
              hidingMin: PRESETS[size].hidingPeriodMin,
              zoneRadiusM: PRESETS[size].zoneRadiusM,
            });
            render();
          },
        },
        options(
          Object.values(PRESETS).map((p) => ({ value: p.size, label: p.label })),
          s.size,
        ),
      ),
    ),
    field(
      "Rules",
      el(
        "select",
        {
          onchange: (e: Event) => {
            update({ ruleset: (e.target as HTMLSelectElement).value as Ruleset });
            scoreDifficulty();
            render();
          },
        },
        options(
          Object.values(RULESETS).map((r) => ({ value: r.key, label: r.label })),
          s.ruleset,
        ),
      ),
    ),
    el(
      "div",
      { class: "row" },
      field(
        "Date",
        el("input", {
          type: "date",
          value: s.date,
          onchange: (e: Event) => update({ date: (e.target as HTMLInputElement).value }),
        }),
      ),
      field(
        "Hider leaves at",
        el("input", {
          type: "time",
          value: s.time,
          onchange: (e: Event) => update({ time: (e.target as HTMLInputElement).value }),
        }),
      ),
    ),
    el(
      "div",
      { class: "row" },
      field("Hiding period (min)", num(s.hidingMin, (v) => update({ hidingMin: v }))),
      field("Zone radius (m)", num(Math.round(s.zoneRadiusM), (v) => update({ zoneRadiusM: v }))),
    ),
    field(
      "Hiding zones can be at",
      el(
        "select",
        { onchange: (e: Event) => update({ zoneStations: (e.target as HTMLSelectElement).value as Settings["zoneStations"] }) },
        options(
          [
            { value: "all", label: "Any stop or station" },
            { value: "non-bus", label: "Rail, metro, tram and ferry stations only" },
          ],
          s.zoneStations,
        ),
      ),
    ),
    el(
      "div",
      { class: "pick" },
      icon(ICONS.pin),
      el("code", {}, s.origin ? `Start ${s.origin.lat.toFixed(5)}, ${s.origin.lon.toFixed(5)}` : "Start not set"),
      el(
        "button",
        {
          onclick: () =>
            pickOnMap("Click the map where the hider starts", (p) => {
              update({ origin: p });
              render();
            }),
        },
        "Pick on map",
      ),
      el(
        "button",
        {
          onclick: () =>
            locate((p) => {
              update({ origin: p });
              map.setView([p.lat, p.lon], 13);
              render();
            }),
        },
        "Here",
      ),
    ),
    el(
      "details",
      {},
      el("summary", { class: "muted" }, "Walking settings"),
      el(
        "div",
        { class: "row" },
        field("Walk speed (km/h)", num(s.walkKmh, (v) => update({ walkKmh: v }), "0.1")),
        field("Max walk to first stop (m)", num(s.maxAccessM, (v) => update({ maxAccessM: v }))),
      ),
      el(
        "div",
        { class: "row" },
        field("Change time (s)", num(s.transferSlackS, (v) => update({ transferSlackS: v }))),
        field("Seeker travel horizon (min)", num(s.seekerHorizonMin, (v) => update({ seekerHorizonMin: v }))),
      ),
    ),
    el("div", { style: "margin-top:12px" }, el("button", { class: "primary wide", onclick: () => void calculate() }, "Calculate reachable zones")),

    step(3, "Places (optional)"),
    el(
      "div",
      { class: "muted" },
      "Museums, parks, hospitals and so on, for matching, measuring and tentacle questions. Stations come from the timetable.",
    ),
    el("button", { class: "wide", onclick: () => void loadPlaces() }, "Load from OpenStreetMap"),
    el("div", { class: "or" }, "or use your own"),
    filePicker({
      label: "Choose GeoJSON",
      accept: ".json,.geojson",
      onFiles: ([f]) => loadPlacesFile(f),
    }),
    el(
      "div",
      { class: "muted" },
      [...state.sets.values()].map((x) => `${x.label}: ${x.features.length}`).join(" · "),
    ),
  );
}

function journeyCard(i: number): HTMLElement | null {
  const r = state.result;
  if (!r) return null;
  const z = state.zones[i];
  const stop = r.stationBestStop[z.station];
  const legs = journeyTo(r, stop);
  const d = state.difficulty?.[i];
  const eta = state.seekerEta?.[i];
  return el(
    "div",
    { class: "card" },
    el("strong", {}, z.name),
    el(
      "div",
      { class: "muted" },
      `Arrive ${formatTime(z.arrival)}, ${formatDuration(r.endTime - z.arrival)} to spare.`,
      eta !== undefined && Number.isFinite(eta)
        ? ` Seekers can reach it by ${formatTime(eta)} at the earliest.`
        : " Seekers cannot reach it within the travel horizon.",
    ),
    el(
      "ol",
      { class: "legs" },
      legs.map((l) =>
        el(
          "li",
          {},
          l.mode === "walk"
            ? `${formatTime(l.depart)} walk ${Math.round(l.distM)} m to ${l.to} (${formatDuration(l.arrive - l.depart)})`
            : `${formatTime(l.depart)} ${l.route} from ${l.from} to ${l.to}, arrive ${formatTime(l.arrive)}`,
        ),
      ),
    ),
    d
      ? el(
          "div",
          {},
          el(
            "div",
            {},
            d.tiedWith > 1
              ? `A seeker asking the best questions is left with ${d.tiedWith} zones to search on foot after ${d.questions} questions.`
              : `A seeker asking the best questions could single this zone out in ${d.questions} questions.`,
          ),
          el(
            "details",
            {},
            el("summary", { class: "muted" }, "Questions in that simulation"),
            el(
              "ol",
              { class: "legs" },
              d.path.map((p) => el("li", {}, p)),
            ),
          ),
        )
      : null,
  );
}

function photoCard(i: number): HTMLElement {
  const z = state.zones[i];
  const r = state.photoRoll;
  const compass = (value: Compass, set: (c: Compass) => void) =>
    el(
      "select",
      { onchange: (e: Event) => (set((e.target as HTMLSelectElement).value as Compass), render()) },
      options(
        COMPASS.map((c) => ({ value: c, label: c })),
        value,
      ),
    );
  const { stand } = photoTarget(z, r);
  return el(
    "div",
    { class: "card" },
    el("strong", {}, "Photo of a random location"),
    el("div", { class: "muted" }, `Enter what the card rolled, or roll here. The spot is marked on the map from ${z.name}.`),
    el(
      "div",
      { class: "row" },
      field("Direction", compass(r.direction, (c) => (r.direction = c))),
      field(
        "Distance (ft)",
        el("input", {
          type: "number",
          step: "50",
          value: String(r.distanceFt),
          onchange: (e: Event) => ((r.distanceFt = Number((e.target as HTMLInputElement).value)), render()),
        }),
      ),
      field("Facing", compass(r.facing, (c) => (r.facing = c))),
    ),
    el(
      "div",
      { class: "pick" },
      el("code", {}, `Stand at ${stand.lat.toFixed(5)}, ${stand.lon.toFixed(5)}`),
      el(
        "button",
        {
          onclick: () => {
            state.photoRoll = rollPhoto(z.radiusM);
            render();
          },
        },
        "Roll",
      ),
    ),
  );
}

function hiderSection(): HTMLElement {
  if (!state.result) {
    return el("div", { class: "muted" }, "Set up the game above and calculate to see your hiding options.");
  }
  const stats = difficultyStats();
  const idx = state.zones.map((_, i) => i);
  const sortKey = {
    arrival: (i: number) => state.zones[i].arrival,
    difficulty: (i: number) =>
      state.difficulty && stats ? -difficultyValue(state.difficulty[i], stats.maxTied, stats.maxQ) : 0,
    eta: (i: number) => -(state.seekerEta?.[i] ?? 0),
  }[state.hiderSort];
  idx.sort((a, b) => sortKey(a) - sortKey(b));
  const shown = idx.slice(0, 300);

  return el(
    "div",
    {},
    el(
      "div",
      { class: "legend" },
      "Easy to find",
      el("i", { style: `background: linear-gradient(90deg, ${ramp(0)}, ${ramp(0.5)}, ${ramp(1)})` }),
      "Hard to find",
    ),
    field(
      "Sort hiding zones by",
      el(
        "select",
        {
          onchange: (e: Event) => {
            state.hiderSort = (e.target as HTMLSelectElement).value as AppState["hiderSort"];
            render();
          },
        },
        options(
          [
            { value: "difficulty", label: "Hardest to narrow down" },
            { value: "eta", label: "Furthest for the seekers" },
            { value: "arrival", label: "Earliest arrival" },
          ],
          state.hiderSort,
        ),
      ),
    ),
    state.selected !== null ? journeyCard(state.selected) : null,
    state.selected !== null && RULESETS[state.settings.ruleset].photos ? photoCard(state.selected) : null,
    el(
      "ul",
      { class: "list" },
      shown.map((i) => {
        const z = state.zones[i];
        const d = state.difficulty?.[i];
        const eta = state.seekerEta?.[i];
        return el(
          "li",
          { class: `zone-row${state.selected === i ? " selected" : ""}`, onclick: () => selectZone(i) },
          el("span", { class: "dot", style: `background:${zoneColor(i)}` }),
          el(
            "div",
            {},
            el("div", { class: "name" }, z.name),
            el(
              "div",
              { class: "meta" },
              `Arrive ${formatTime(z.arrival)}`,
              eta !== undefined && Number.isFinite(eta) ? ` · seekers ${formatTime(eta)}` : " · seekers can't reach",
            ),
          ),
          d ? el("span", { class: "chip", title: `After ${d.questions} questions` }, d.tiedWith > 1 ? `${d.tiedWith} left` : "isolated") : null,
        );
      }),
    ),
    idx.length > shown.length ? el("div", { class: "muted" }, `Showing 300 of ${idx.length}.`) : null,
    el("h2", {}, "Answer a question"),
    el("div", { class: "muted" }, "Work out the honest answer for where you are hiding."),
    questionForm(state, "answer", () => render(), helpers),
  );
}

function seekerSection(): HTMLElement {
  if (!state.result || !state.grid) {
    return el("div", { class: "muted" }, "Enter the hider's start point and time above, then calculate.");
  }
  const frac = state.grid.zoneAliveFraction();
  const zonesLeft = [...frac].filter((f) => f > 0).length;
  const remaining = state.zones
    .map((z, i) => ({ z, i, f: frac[i] }))
    .filter((x) => x.f > 0)
    .sort((a, b) => b.f - a.f || a.z.arrival - b.z.arrival)
    .slice(0, 200);

  return el(
    "div",
    {},
    el(
      "div",
      { class: "card" },
      el(
        "div",
        { class: "stat" },
        el("div", { class: "big" }, zonesLeft, el("small", {}, ` / ${state.zones.length}`)),
        el(
          "div",
          {},
          el("strong", {}, "hiding zones still possible"),
          el("div", { class: "muted" }, `About ${state.grid.aliveAreaKm2().toFixed(1)} km² of ground left to search.`),
        ),
      ),
      el("div", { class: "meter" }, el("i", { style: `width:${(100 * zonesLeft) / Math.max(1, state.zones.length)}%` })),
    ),
    el("h2", {}, "Add a question"),
    questionForm(state, "ask", (q) => {
      if (q) {
        state.questions.push(q);
        applyQuestions();
        persist();
      }
      render();
    }, helpers),
    el(
      "div",
      { class: "muted" },
      `Not modelled yet (ask them, but they won't shrink the map): ${RULESETS[state.settings.ruleset].notSupported.join(", ")}.`,
    ),
    state.settings.ruleset === "expert" && state.settings.size !== "large"
      ? el(
          "div",
          { class: "muted" },
          "Expert Mode thermometers are 25 and 50 mi, so in a city game they will rarely split anything.",
        )
      : null,
    RULESETS[state.settings.ruleset].photos
      ? el(
          "details",
          {},
          el("summary", { class: "muted" }, "Known photo questions"),
          el(
            "ul",
            { class: "legs" },
            RULESETS[state.settings.ruleset].photos!.map((p) => el("li", {}, p)),
          ),
        )
      : null,
    el("h2", {}, `Questions asked (${state.questions.length})`),
    state.questions.length
      ? el(
          "ul",
          { class: "list qlog" },
          state.questions.map((q, i) =>
            el(
              "li",
              {},
              el("span", { class: "qicon", style: `--cat:${categoryStyle(q.type).color}`, title: categoryStyle(q.type).label }, icon(categoryStyle(q.type).icon, "")),
              el(
                "span",
                {},
                el("div", { class: "qtitle" }, `${i + 1}. ${describeQuestion(q, state.sets, formatDistance)}`),
                state.questionErrors.has(i)
                  ? el("div", { class: "status error" }, state.questionErrors.get(i)!)
                  : null,
              ),
              el(
                "button",
                {
                  class: "link",
                  title: "Remove",
                  "aria-label": "Remove question",
                  onclick: () => {
                    state.questions.splice(i, 1);
                    applyQuestions();
                    persist();
                    render();
                  },
                },
                icon(ICONS.close),
              ),
            ),
          ),
        )
      : el("div", { class: "muted" }, "None yet."),
    state.questions.length
      ? el(
          "button",
          {
            style: "margin-top:6px",
            onclick: () => {
              state.questions = [];
              applyQuestions();
              persist();
              render();
            },
          },
          "Clear all questions",
        )
      : null,
    el("h2", {}, "Zones still possible"),
    el(
      "ul",
      { class: "list" },
      remaining.map(({ z, i, f }) =>
        el(
          "li",
          { class: `zone-row${state.selected === i ? " selected" : ""}`, onclick: () => selectZone(i) },
          el("span", { class: "dot", style: `background:${COLORS.possible};opacity:${0.35 + 0.65 * f}` }),
          el(
            "div",
            {},
            el("div", { class: "name" }, z.name),
            el("div", { class: "meta" }, `Hider could arrive ${formatTime(z.arrival)}`),
          ),
          el("span", { class: "chip" }, `${Math.round(f * 100)}%`),
        ),
      ),
    ),
  );
}

let advancedOpen = false;
const hudBox = app.appendChild(el("div", { id: "hud" }));
const popupBox = app.appendChild(el("div", { id: "popup" }));
popupBox.addEventListener("keydown", (e) => {
  if (e.key === "Escape") popupBox.querySelector<HTMLElement>(".popup > .x")?.click();
});

/** Redrawing replaces every element: put back the sideways scrolling of card rows and the keyboard focus. */
function rememberPlace(): () => void {
  const at = new Map([...app.querySelectorAll<HTMLElement>("[data-scroll]")].map((x) => [x.dataset.scroll, x.scrollLeft]));
  const body = [".dockbody", ".popup"].map((c) => [c, app.querySelector(c)?.scrollTop ?? 0] as const);
  const popupKey = popupBox.firstElementChild?.getAttribute("data-key");
  const name = (x: Element) => x.getAttribute("aria-label") ?? x.textContent;
  const f = document.activeElement;
  const focused = f instanceof HTMLButtonElement && app.contains(f) ? name(f) : null;
  return () => {
    for (const x of app.querySelectorAll<HTMLElement>("[data-scroll]")) x.scrollLeft = at.get(x.dataset.scroll) ?? 0;
    for (const [c, top] of body) {
      const x = app.querySelector(c);
      if (x && (c !== ".popup" || popupBox.firstElementChild?.getAttribute("data-key") === popupKey)) x.scrollTop = top;
    }
    if (focused) [...app.querySelectorAll("button")].find((b) => name(b) === focused)?.focus({ preventScroll: true });
  };
}

let renderDue = false;
/**
 * Redraw for news from the background, but not under someone typing or
 * choosing from a list: that would wipe it. Then it waits until they leave
 * the box, and a moment longer so the tap that left it still lands.
 */
function renderSoon() {
  const f = document.activeElement;
  const typing = f && app.contains(f) && (f.matches("select, textarea") || (f instanceof HTMLInputElement && !["checkbox", "radio", "button", "file"].includes(f.type)));
  if (!typing) return render();
  if (renderDue) return;
  renderDue = true;
  f.addEventListener("blur", () => setTimeout(() => ((renderDue = false), renderSoon()), 300), { once: true });
}

function render() {
  renderDue = false;
  const keep = rememberPlace();
  if (app.classList.contains("playing") !== playing()) {
    app.classList.toggle("playing");
    map.invalidateSize({ animate: false });
  }
  const game = state.tab === "play" ? sim.screen() : null;
  // A pop-up slides in when it is new, not each time it is redrawn.
  const before = popupBox.firstElementChild?.getAttribute("data-key");
  popupBox.replaceChildren(...(game?.popup ? [game.popup] : []));
  const isNew = game?.popup && game.popup.getAttribute("data-key") !== before;
  if (isNew) game.popup!.classList.add("new");
  hudBox.replaceChildren(...(game?.hud ? [game.hud] : []));
  if (game?.dock) {
    panel.replaceChildren(game.dock);
    keep();
    app.style.setProperty("--dock-h", `${panel.getBoundingClientRect().height}px`);
    if (isNew) popupBox.querySelector<HTMLElement>(".popup")?.focus();
    drawMap();
    return;
  }
  const scroll = panel.scrollTop;
  const logo = el("span");
  logo.innerHTML = LOGO;
  const tabs = { hider: ["Hide", ICONS.hide], seeker: ["Seek", ICONS.seek], play: ["Play", ICONS.play] } as const;
  panel.replaceChildren(
    el(
      "header",
      { class: "topbar" },
      el("button", {
        class: "handle",
        "aria-label": "Resize panel",
        onclick: () => {
          // While picking, the handle cancels the pick and restores the sheet.
          if (cancelPick()) return;
          setSheet(SHEETS[(SHEETS.indexOf(sheet) + 1) % SHEETS.length]);
        },
      }),
      el(
        "div",
        { class: "topbar-main" },
        el("div", { class: "brand" }, logo, el("h1", {}, "Hide + Seek", el("small", {}, "Transit helper"))),
        el(
        "nav",
        { class: "tabs", role: "tablist" },
        (["hider", "seeker", "play"] as const).map((t) =>
          el(
            "button",
            {
              class: state.tab === t ? "active" : "",
              role: "tab",
              "aria-selected": String(state.tab === t),
              onclick: () => {
                state.tab = t;
                if (t === "play" && !sim.hasGame()) setSheet("sheet-full");
                persist();
                render();
              },
            },
            icon(tabs[t][1]),
            tabs[t][0],
          ),
        ),
        ),
      ),
      el("div", { id: "status", class: state.error ? "status error" : "status" }, state.status),
    ),
    ...(state.tab === "play" ? [el("h2", { class: "title" }, "New game"), sim.startScreen()] : []),
    el(
      "details",
      { class: "setup", open: state.tab === "play" ? advancedOpen : !state.result, ontoggle: (e: Event) => state.tab === "play" && (advancedOpen = (e.target as HTMLDetailsElement).open) },
      el("summary", {}, state.tab === "play" ? "Advanced setup" : "Game setup", icon(ICONS.gear)),
      setupSection(),
    ),
    ...(state.tab === "play" ? [] : [el("h2", { class: "title" }, state.tab === "hider" ? "Where can I hide?" : "Where could they be?"), state.tab === "hider" ? hiderSection() : seekerSection()]),
  );
  keep();
  panel.scrollTop = scroll;
  drawMap();
}

const sim = createSim({
  state,
  map,
  renderer,
  cellLayer,
  render: () => render(),
  setStatus,
  pick: pickOnMap,
  picking: () => (pickCallback ? pickPrompt : null),
  cancelPick: () => void cancelPick(),
  locate,
  calculate: () => calculate(true),
  update: (patch) => {
    Object.assign(state.settings, patch);
    persist();
  },
  fit: (points, padM) => {
    if (!points.length) return;
    const b = bboxOf(points, padM);
    fitTo([
      [b.minLat, b.minLon],
      [b.maxLat, b.maxLon],
    ]);
  },
  look: (p, zoom) => map.setView([p.lat, p.lon], zoom),
  leave: () => {
    state.tab = "seeker";
    persist();
    render();
  },
  walkOpts,
  stationSetKey,
});

render();

// Reload the last timetable so a page refresh mid-game keeps working.
// Is this served by the app's own server, which can fetch timetables?
function checkServer(): Promise<void> {
  return fetch("api/timetables")
    .then(async (r) => {
      if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return false;
      const { regions } = (await r.json()) as { regions: { id: string; label: string }[] };
      for (const { id, label } of regions) state.sourceLabels[id] = label;
      return true;
    })
    .catch(() => false)
    .then((ok) => {
      state.serverTimetables = ok;
      render();
    });
}
const serverCheck = checkServer();

loadFile("gtfs").then(async (f) => {
  await serverCheck;
  if (!f?.files?.length) return;
  await loadFeeds(f.files, false, loadJson<FeedArea>("feedArea") ?? null);
  if (state.settings.origin) await calculate();
});

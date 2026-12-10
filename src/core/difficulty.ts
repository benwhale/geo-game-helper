import type { Zone } from "./candidates";
import type { FeatureSet } from "./features";
import { formatDistance, type GamePreset } from "./game";
import { haversine, offset, type LatLon } from "./geo";
import { compileQuestion, compileZoneQuestion, isZoneQuestion, type Question } from "./questions";

export interface ZoneDifficulty {
  /** Questions a greedy seeker needs before this zone is the only one left. */
  questions: number;
  /** Zones still indistinguishable from this one when the seeker runs out of useful questions. */
  tiedWith: number;
  /** The questions asked on the way, for display. */
  path: string[];
}

type Classifier = (z: Zone) => string;

interface Candidate {
  template: string;
  label: string;
  classify: Classifier;
}

function binary(q: Question, sets: Map<string, FeatureSet>): Classifier {
  if (isZoneQuestion(q)) {
    const zp = compileZoneQuestion(q, sets);
    return (z) => (zp(z.station) ? "1" : "0");
  }
  const pred = compileQuestion(q, sets);
  return (p) => (pred(p) ? "1" : "0");
}

/** All questions the simulated seeker could ask from a position. */
function questionPool(
  pos: LatLon,
  preset: GamePreset & { types?: string[]; matchingSubjects?: string[]; stationSet?: string },
  sets: Map<string, FeatureSet>,
  used: Set<string>,
): Candidate[] {
  const allows = (t: string) => !preset.types || preset.types.includes(t);
  const out: Candidate[] = [];
  const add = (template: string, label: string, make: () => Classifier) => {
    if (!used.has(template)) out.push({ template, label, classify: make() });
  };
  for (const r of preset.radarM) {
    add(`radar:${r}`, `Radar ${formatDistance(r)}`, () =>
      binary({ type: "radar", seeker: pos, radiusM: r, answer: "yes" }, sets),
    );
  }
  for (const d of preset.thermometerM) {
    if (used.has(`thermometer:${d}`)) continue;
    for (let deg = 0; deg < 360; deg += 45) {
      const rad = (deg * Math.PI) / 180;
      const to = offset(pos, d * Math.sin(rad), d * Math.cos(rad));
      out.push({
        template: `thermometer:${d}`,
        label: `Thermometer ${formatDistance(d)} heading ${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][deg / 45]}`,
        classify: binary({ type: "thermometer", from: pos, to, answer: "hotter" }, sets),
      });
    }
  }
  for (const [key, set] of sets) {
    if (set.features.length === 0) continue;
    if (set.measuring && allows("measuring"))
      add(`measuring:${key}`, `Measuring: ${set.label}`, () =>
      binary({ type: "measuring", seeker: pos, subject: key, answer: "closer" }, sets),
    );
    if (set.matching && allows("matching") && (!preset.matchingSubjects || preset.matchingSubjects.includes(key)))
      add(`matching:${key}`, `Matching: ${set.label}`, () =>
      binary({ type: "matching", seeker: pos, subject: key, answer: "yes" }, sets),
    );
  }
  if (sets.get("station")?.features.length && allows("matching")) {
    add("matching:name-length", "Matching station name length", () =>
      binary(
        {
          type: "matching",
          seeker: pos,
          subject: "station",
          compare: "name-length",
          stationSet: preset.stationSet,
          answer: "yes",
        },
        sets,
      ),
    );
  }
  for (const t of preset.tentacles) {
    const set = sets.get(t.subject);
    if (!set || set.features.length === 0) continue;
    add(`tentacles:${t.subject}`, `Tentacles: ${set.label}`, () => {
      const inReach = set.index.within(pos, t.radiusM);
      return (p) => {
        if (haversine(p, pos) > t.radiusM || inReach.length === 0) return "-";
        return String(set.index.nearestAmong(p, inReach).index);
      };
    });
  }
  return out;
}

/**
 * Wrap feature sets so the nearest feature to each zone is looked up once.
 * The simulation asks about the same zone points thousands of times, and
 * on a city-sized feed this cuts scoring from about 19 s to 2 s.
 *
 * The cache is keyed on the point object itself, so it only hits for the
 * zone objects passed in; fresh points such as seeker centroids are looked
 * up every time, which is correct but means callers must not copy zones.
 */
function memoiseNearest(sets: Map<string, FeatureSet>): Map<string, FeatureSet> {
  const out = new Map<string, FeatureSet>();
  for (const [key, set] of sets) {
    const base = set.index;
    const cache = new Map<LatLon, { index: number; dist: number }>();
    const index: typeof base = Object.create(base);
    index.nearest = (p, filter) => {
      if (filter) return base.nearest(p, filter);
      let r = cache.get(p);
      if (!r) cache.set(p, (r = base.nearest(p)));
      return r;
    };
    out.set(key, { ...set, index });
  }
  return out;
}

function centroid(zones: Zone[], ids: number[]): LatLon {
  let lat = 0,
    lon = 0;
  for (const i of ids) {
    lat += zones[i].lat;
    lon += zones[i].lon;
  }
  return { lat: lat / ids.length, lon: lon / ids.length };
}

function entropy(groups: Map<string, number[]>, n: number): number {
  let h = 0;
  for (const g of groups.values()) {
    const p = g.length / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Score how hard each zone is to find by building the decision tree of a
 * greedy seeker. At each step the seeker stands at the centre of the zones
 * still possible and asks the question whose answers split those zones most
 * evenly. Answers are taken at each zone's station. Each question template
 * (for example "radar 1 mi") can be asked once.
 */
export function scoreZones(
  zones: Zone[],
  seekerStart: LatLon,
  preset: GamePreset & { types?: string[]; matchingSubjects?: string[]; stationSet?: string },
  sets: Map<string, FeatureSet>,
  opts: { maxDepth?: number } = {},
): ZoneDifficulty[] {
  const maxDepth = opts.maxDepth ?? 25;
  sets = memoiseNearest(sets);
  const result: ZoneDifficulty[] = zones.map(() => ({ questions: 0, tiedWith: 1, path: [] }));

  const visit = (ids: number[], pos: LatLon, used: Set<string>, path: string[]) => {
    const leaf = () => {
      for (const z of ids) result[z] = { questions: path.length, tiedWith: ids.length, path };
    };
    if (ids.length <= 1 || path.length >= maxDepth) return leaf();

    let best: { c: Candidate; groups: Map<string, number[]>; h: number } | null = null;
    for (const c of questionPool(pos, preset, sets, used)) {
      const groups = new Map<string, number[]>();
      for (const z of ids) {
        const k = c.classify(zones[z]);
        let g = groups.get(k);
        if (!g) groups.set(k, (g = []));
        g.push(z);
      }
      if (groups.size < 2) continue;
      const h = entropy(groups, ids.length);
      if (!best || h > best.h + 1e-9) best = { c, groups, h };
    }
    if (!best) return leaf();

    const nextUsed = new Set(used);
    nextUsed.add(best.c.template);
    const nextPath = [...path, best.c.label];
    for (const g of best.groups.values()) {
      visit(g, g.length > 1 ? centroid(zones, g) : pos, nextUsed, nextPath);
    }
  };

  visit(
    zones.map((_, i) => i),
    seekerStart,
    new Set(),
    [],
  );
  return result;
}

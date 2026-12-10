import type { FeatureSet } from "./features";
import { haversine, type LatLon } from "./geo";
import { PointIndex } from "./spatialIndex";
import { WEATHER_METRICS, type WeatherSample } from "./weather";

/**
 * A question as asked by the seekers, together with the hider's answer.
 * Every question compiles to a predicate over a possible hider position.
 */
export type Question =
  | { type: "radar"; seeker: LatLon; radiusM: number; answer: "yes" | "no" }
  | { type: "thermometer"; from: LatLon; to: LatLon; answer: "hotter" | "colder" }
  | { type: "measuring"; seeker: LatLon; subject: string; answer: "closer" | "further" }
  | {
      type: "matching";
      seeker: LatLon;
      subject: string;
      /** "same" compares the nearest feature itself, "name-length" its name length. */
      compare?: "same" | "name-length";
      /**
       * For name length: which stations the seekers' own station is taken
       * from ("station" or "nonbus-station" when zones exclude bus stops).
       */
      stationSet?: string;
      answer: "yes" | "no";
    }
  | {
      type: "tentacles";
      seeker: LatLon;
      subject: string;
      radiusM: number;
      /** Feature id named by the hider, or null for "not within reach". */
      answer: string | null;
    }
  | {
      type: "weather";
      seeker: LatLon;
      /** WEATHER_METRICS key. */
      metric: string;
      /** The seekers' own reading when asked. */
      seekerValue: number;
      /** Readings across the candidate area at the same time. */
      samples: WeatherSample[];
      /** Whether the hider's reading is higher than the seekers'. */
      answer: "higher" | "lower";
    }
  | {
      type: "transit-line";
      /** Route index the seekers are riding. */
      route: number;
      routeName: string;
      answer: "yes" | "no";
    };

export type Predicate = (p: LatLon) => boolean;

export class MissingFeaturesError extends Error {
  constructor(readonly subject: string) {
    super(`No places loaded for "${subject}"`);
  }
}

function nearestKey(set: FeatureSet, p: LatLon, compare: "same" | "name-length"): string | number {
  const n = set.index.nearest(p);
  if (n.index < 0) return "";
  const f = set.features[n.index];
  return compare === "name-length" ? stationNameLength(f.name) : f.id;
}

/** Character count used for "station name length" (spaces and hyphens count). */
export function stationNameLength(name: string): number {
  return [...name.trim()].length;
}

/**
 * Station name length and transit line questions are about the hider's
 * own station (the centre of their hiding zone), so they rule out whole
 * zones rather than areas.
 */
export function isZoneQuestion(q: Question): boolean {
  return q.type === "transit-line" || (q.type === "matching" && q.compare === "name-length");
}

/** Predicate on a station index (into the "station" feature set). */
export function compileZoneQuestion(q: Question, sets: Map<string, FeatureSet>): (station: number) => boolean {
  const set = sets.get("station");
  if (!set || set.features.length === 0) throw new MissingFeaturesError("station");
  if (q.type === "transit-line") {
    const yes = q.answer === "yes";
    return (st) => (set.features[st]?.routes ?? []).includes(q.route) === yes;
  }
  if (q.type === "matching" && q.compare === "name-length") {
    const seekerSet = sets.get(q.stationSet ?? "station") ?? set;
    const seekerKey = nearestKey(seekerSet, q.seeker, "name-length");
    const same = q.answer === "yes";
    return (st) => (stationNameLength(set.features[st]?.name ?? "") === seekerKey) === same;
  }
  throw new Error(`${q.type} is not a zone question`);
}

export function compileQuestion(q: Question, sets: Map<string, FeatureSet>): Predicate {
  const need = (key: string) => {
    const s = sets.get(key);
    if (!s || s.features.length === 0) throw new MissingFeaturesError(key);
    return s;
  };
  switch (q.type) {
    case "radar": {
      const inside = q.answer === "yes";
      return (p) => haversine(p, q.seeker) <= q.radiusM === inside;
    }
    case "thermometer": {
      // Hotter means the hider is closer to the new position than the old one.
      const hotter = q.answer === "hotter";
      return (p) => haversine(p, q.to) < haversine(p, q.from) === hotter;
    }
    case "measuring": {
      const set = need(q.subject);
      const seekerD = set.index.nearest(q.seeker).dist;
      const closer = q.answer === "closer";
      return (p) => set.index.nearest(p).dist < seekerD === closer;
    }
    case "matching": {
      const set = need(q.subject);
      const compare = q.compare ?? "same";
      const seekerKey = nearestKey(set, q.seeker, compare);
      const same = q.answer === "yes";
      return (p) => (nearestKey(set, p, compare) === seekerKey) === same;
    }
    case "tentacles": {
      const set = need(q.subject);
      const inReach = set.index.within(q.seeker, q.radiusM);
      // With nothing in reach the hider answers "not in reach" from anywhere.
      if (q.answer === null)
        return inReach.length === 0 ? () => true : (p) => haversine(p, q.seeker) > q.radiusM;
      const named = set.features.findIndex((f) => f.id === q.answer);
      return (p) => {
        if (haversine(p, q.seeker) > q.radiusM) return false;
        return set.index.nearestAmong(p, inReach).index === named;
      };
    }
    case "weather": {
      // Each point takes the reading of the nearest sample. Only places
      // clearly on the wrong side are ruled out: readings within the
      // metric's tolerance of the seekers' stay, as the hider's own app
      // may disagree slightly with the model.
      const samples = q.samples.filter((x) => Number.isFinite(x.v));
      const idx = new PointIndex(samples, 5000);
      const tol = WEATHER_METRICS.find((m) => m.key === q.metric)?.tolerance ?? 0;
      const higher = q.answer === "higher";
      return (p) => {
        const n = idx.nearest(p);
        if (n.index < 0) return true;
        const v = samples[n.index].v;
        return higher ? v > q.seekerValue - tol : v < q.seekerValue + tol;
      };
    }
    case "transit-line": {
      const set = need("station");
      const yes = q.answer === "yes";
      return (p) => {
        const n = set.index.nearest(p);
        const served = n.index >= 0 && (set.features[n.index].routes ?? []).includes(q.route);
        return served === yes;
      };
    }
  }
}

/** Short human description of a question and its answer. */
export function describeQuestion(q: Question, sets: Map<string, FeatureSet>, fmt: (m: number) => string): string {
  const label = (k: string) => sets.get(k)?.label ?? k;
  switch (q.type) {
    case "radar":
      return `Radar ${fmt(q.radiusM)}: ${q.answer}`;
    case "thermometer":
      return `Thermometer ${fmt(haversine(q.from, q.to))}: ${q.answer}`;
    case "measuring":
      return `Measuring, ${label(q.subject)}: ${q.answer}`;
    case "matching":
      return `Matching, ${q.compare === "name-length" ? "station name length" : label(q.subject)}: ${q.answer}`;
    case "tentacles": {
      const f = sets.get(q.subject)?.features.find((x) => x.id === q.answer);
      return `Tentacles ${fmt(q.radiusM)}, ${label(q.subject)}: ${q.answer === null ? "not in reach" : (f?.name ?? q.answer)}`;
    }
    case "transit-line":
      return `Transit line ${q.routeName}: ${q.answer}`;
    case "weather": {
      const m = WEATHER_METRICS.find((x) => x.key === q.metric);
      return `Weather, ${m?.label ?? q.metric} vs ${q.seekerValue}${m?.unit ?? ""}: ${q.answer}`;
    }
  }
}

/** The positive answer for each binary question type. */
const POSITIVE: Record<Exclude<Question["type"], "tentacles">, string> = {
  weather: "higher",
  radar: "yes",
  thermometer: "hotter",
  measuring: "closer",
  matching: "yes",
  "transit-line": "yes",
};
const NEGATIVE: Record<Exclude<Question["type"], "tentacles">, string> = {
  weather: "lower",
  radar: "no",
  thermometer: "colder",
  measuring: "further",
  matching: "no",
  "transit-line": "no",
};

/**
 * Work out the true answer for a hider standing at a point. Useful for the
 * hider, and for checking answers. The question's own answer is ignored.
 */
export function answerFor(
  q: Question,
  hider: LatLon,
  sets: Map<string, FeatureSet>,
  hiderStation?: number,
): Question["answer"] {
  if (q.type === "tentacles") {
    const set = sets.get(q.subject);
    if (!set || haversine(hider, q.seeker) > q.radiusM) return null;
    const inReach = set.index.within(q.seeker, q.radiusM);
    if (inReach.length === 0) return null;
    return set.features[set.index.nearestAmong(hider, inReach).index].id;
  }
  const positive = { ...q, answer: POSITIVE[q.type] } as Question;
  if (hiderStation !== undefined && isZoneQuestion(q)) {
    return (compileZoneQuestion(positive, sets)(hiderStation) ? POSITIVE[q.type] : NEGATIVE[q.type]) as Question["answer"];
  }
  return (compileQuestion(positive, sets)(hider) ? POSITIVE[q.type] : NEGATIVE[q.type]) as Question["answer"];
}

/** Features a tentacle question could name, nearest first. */
export function tentacleOptions(seeker: LatLon, radiusM: number, set: FeatureSet | undefined) {
  if (!set) return [];
  return set.index
    .within(seeker, radiusM)
    .map((i) => ({ feature: set.features[i], dist: haversine(seeker, set.features[i]) }))
    .sort((a, b) => a.dist - b.dist);
}

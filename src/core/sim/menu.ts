import type { FeatureSet } from "../features";
import { effectivePreset, formatDistance, RULESETS, type GameSize, type Ruleset } from "../game";
import type { LatLon } from "../geo";
import type { Question } from "../questions";
import { WEATHER_METRICS } from "../weather";
import { STANDARD_PHOTOS, type Category } from "./cards";
import type { AskedQuestion } from "./game";

/** One question on the seekers' menu. */
export interface MenuItem {
  category: Category;
  template: string;
  label: string;
  /** Thermometer distance, metres. */
  distanceM?: number;
  /** Build the question as asked from a position (answer is a placeholder). */
  make(pos: LatLon, extra: { route?: number; routeName?: string; id: string }): AskedQuestion;
}

export const CATEGORY_LABEL: Record<Category, string> = {
  matching: "Matching",
  measuring: "Measuring",
  radar: "Radar",
  thermometer: "Thermometer",
  tentacles: "Tentacles",
  photo: "Photo",
  weather: "Weather",
  "transit-line": "Transit line",
};

export function photoList(ruleset: Ruleset): string[] {
  return RULESETS[ruleset].photos ?? STANDARD_PHOTOS;
}

/** Every question the rules allow, given the places loaded. */
export function questionMenu(
  size: GameSize,
  ruleset: Ruleset,
  sets: Map<string, FeatureSet>,
  stationSet: string,
): MenuItem[] {
  const preset = effectivePreset(size, ruleset);
  const allows = (t: string) => preset.types.includes(t as never);
  const out: MenuItem[] = [];
  const item = (
    category: Category,
    template: string,
    label: string,
    q: (pos: LatLon, extra: { route?: number; routeName?: string }) => Question | undefined,
    more: Partial<MenuItem> = {},
  ) =>
    out.push({
      category,
      template,
      label,
      ...more,
      make: (pos, extra) => ({
        id: extra.id,
        category,
        template,
        label,
        question: q(pos, extra),
        ...(more.distanceM !== undefined ? { distanceM: more.distanceM } : {}),
      }),
    });

  for (const r of preset.radarM)
    item("radar", `radar:${Math.round(r)}`, `Radar: are you within ${formatDistance(r)} of us?`, (seeker) => ({
      type: "radar",
      seeker,
      radiusM: r,
      answer: "yes",
    }));
  for (const d of preset.thermometerM)
    item(
      "thermometer",
      `thermometer:${Math.round(d)}`,
      `Thermometer ${formatDistance(d)}: hotter or colder?`,
      (from) => ({ type: "thermometer", from, to: from, answer: "hotter" }),
      { distanceM: d },
    );
  for (const [key, set] of sets) {
    if (!set.features.length) continue;
    if (set.measuring && allows("measuring"))
      item("measuring", `measuring:${key}`, `Measuring: closer to or further from a ${set.label.toLowerCase()}?`, (seeker) => ({
        type: "measuring",
        seeker,
        subject: key,
        answer: "closer",
      }));
    if (set.matching && allows("matching") && (!preset.matchingSubjects || preset.matchingSubjects.includes(key)))
      item("matching", `matching:${key}`, `Matching: is your nearest ${set.label.toLowerCase()} the same as ours?`, (seeker) => ({
        type: "matching",
        seeker,
        subject: key,
        answer: "yes",
      }));
  }
  if (sets.get("station")?.features.length && allows("matching"))
    item("matching", "matching:name-length", "Matching: is your station's name the same length as ours?", (seeker) => ({
      type: "matching",
      seeker,
      subject: "station",
      compare: "name-length",
      stationSet,
      answer: "yes",
    }));
  if (allows("transit-line") && sets.get("station")?.features.length)
    item(
      "transit-line",
      "transit-line",
      "Transit line: does the line we're on stop at your station?",
      (_p, extra) =>
        extra.route === undefined
          ? undefined
          : { type: "transit-line", route: extra.route, routeName: extra.routeName ?? "", answer: "yes" },
    );
  for (const t of preset.tentacles) {
    const set = sets.get(t.subject);
    if (!set?.features.length) continue;
    item(
      "tentacles",
      `tentacles:${t.subject}:${Math.round(t.radiusM)}`,
      `Tentacles ${formatDistance(t.radiusM)}: which ${set.label.toLowerCase()} are you nearest?`,
      (seeker) => ({ type: "tentacles", seeker, subject: t.subject, radiusM: t.radiusM, answer: null }),
    );
  }
  if (allows("weather"))
    for (const m of WEATHER_METRICS)
      item("weather", `weather:${m.key}`, `Weather: is your ${m.label.toLowerCase()} higher than ours?`, (seeker) => ({
        type: "weather",
        seeker,
        metric: m.key,
        seekerValue: NaN,
        samples: [],
        answer: "higher",
      }));
  for (const p of photoList(ruleset))
    out.push({
      category: "photo",
      template: `photo:${p}`,
      label: `Photo: ${p}`,
      make: (_pos, extra) => ({ id: extra.id, category: "photo", template: `photo:${p}`, label: `Photo: ${p}`, photo: p }),
    });
  return out;
}

/** A random unasked question from the same category, for the Randomize powerup. */
export function randomReplacement(
  menu: MenuItem[],
  asked: string[],
  original: { category: Category; template: string },
  rand: () => number,
): MenuItem | undefined {
  const pool = menu.filter(
    (m) =>
      m.category === original.category &&
      m.template !== original.template &&
      !asked.includes(m.template) &&
      // A transit line question needs a line; weather needs fresh readings.
      m.category !== "transit-line" &&
      m.category !== "weather",
  );
  return pool.length ? pool[Math.floor(rand() * pool.length)] : undefined;
}

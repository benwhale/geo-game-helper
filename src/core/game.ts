import { MILE_M } from "./geo";

export type GameSize = "small" | "medium" | "large";

export interface GamePreset {
  size: GameSize;
  label: string;
  hidingPeriodMin: number;
  zoneRadiusM: number;
  radarM: number[];
  thermometerM: number[];
  /** Tentacle questions: subject key and radius. */
  tentacles: { subject: string; radiusM: number }[];
}

const RADAR_MI = [0.25, 0.5, 1, 3, 5, 10, 25, 50, 100];

/** Presets from the Hide and Seek home game rules. */
export const PRESETS: Record<GameSize, GamePreset> = {
  small: {
    size: "small",
    label: "Small (town or part of a city)",
    hidingPeriodMin: 30,
    zoneRadiusM: 0.25 * MILE_M,
    radarM: RADAR_MI.map((m) => m * MILE_M),
    thermometerM: [0.5, 3].map((m) => m * MILE_M),
    tentacles: [],
  },
  medium: {
    size: "medium",
    label: "Medium (city or metro area)",
    hidingPeriodMin: 60,
    zoneRadiusM: 0.25 * MILE_M,
    radarM: RADAR_MI.map((m) => m * MILE_M),
    thermometerM: [0.5, 3, 10].map((m) => m * MILE_M),
    tentacles: ["museum", "library", "cinema", "hospital"].map((subject) => ({
      subject,
      radiusM: MILE_M,
    })),
  },
  large: {
    size: "large",
    label: "Large (region or country)",
    hidingPeriodMin: 180,
    zoneRadiusM: 0.5 * MILE_M,
    radarM: RADAR_MI.map((m) => m * MILE_M),
    thermometerM: [0.5, 3, 10, 50].map((m) => m * MILE_M),
    tentacles: [
      ...["museum", "library", "cinema", "hospital"].map((subject) => ({
        subject,
        radiusM: MILE_M,
      })),
      ...["zoo", "aquarium", "theme_park"].map((subject) => ({ subject, radiusM: 15 * MILE_M })),
    ],
  },
};

export function formatDistance(m: number): string {
  const mi = m / MILE_M;
  if (Math.abs(mi - Math.round(mi * 4) / 4) < 1e-6) {
    const q = Math.round(mi * 4) / 4;
    const frac: Record<number, string> = { 0.25: "¼", 0.5: "½", 0.75: "¾" };
    const whole = Math.floor(q);
    const f = frac[q - whole] ?? "";
    return `${whole || !f ? whole : ""}${f} mi`;
  }
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

export type Ruleset = "standard" | "expert";

export type QuestionType =
  | "radar"
  | "thermometer"
  | "measuring"
  | "matching"
  | "tentacles"
  | "transit-line"
  | "weather";

export interface RulesetInfo {
  key: Ruleset;
  label: string;
  /** Question types this tool can apply under the ruleset. */
  types: QuestionType[];
  radarMi?: number[];
  thermometerMi?: number[];
  /** Place categories allowed as matching subjects (all when absent). */
  matchingSubjects?: string[];
  /** Categories on the ruleset's card that the tool cannot compute yet. */
  notSupported: string[];
  /** Photo questions known for the ruleset (shown for reference only). */
  photos?: string[];
}

/**
 * Expert Mode, from the question menu shown in Hide + Seek: Italy (season
 * 20). Measuring and tentacles are gone, radar and thermometer lose their
 * short and medium options, and weather questions are added ("is your
 * wind speed / humidity / ... higher than mine?"). Matching
 * draws 2 keep 1 on a yes and 4 keep 2 on a no.
 */
export const RULESETS: Record<Ruleset, RulesetInfo> = {
  standard: {
    key: "standard",
    label: "Standard (home game rules)",
    types: ["radar", "thermometer", "measuring", "matching", "tentacles", "transit-line"],
    notSupported: ["photo", "admin divisions", "coastline", "borders", "body of water", "sea level", "landmass"],
  },
  expert: {
    key: "expert",
    label: "Expert Mode (season 20)",
    types: ["radar", "thermometer", "matching", "transit-line", "weather"],
    radarMi: [0.25, 5, 10, 25, 50],
    thermometerMi: [25, 50],
    // From the season 20 menu icons: no consulate, mountain, aquarium or theme park.
    matchingSubjects: ["airport", "museum", "cinema", "zoo", "library", "park", "golf", "hospital"],
    notSupported: ["photo", "admin divisions 1 to 4", "coast or beach", "body of water"],
    // Known so far (from Ben, from the episodes); the menu shows 21 photo icons.
    photos: [
      "Tallest mountain visible from the train station",
      "The train station building",
      "Tallest building over 4 storeys (or none)",
      "Largest inland body of water",
      "Largest coastal body of water",
      "Widest street in the zone",
      "Three buildings visible from the station",
      "Random location (rolled direction and distance from the station, and facing)",
    ],
  },
};

/** The preset for a size with a ruleset's question menu applied. */
export function effectivePreset(
  size: GameSize,
  ruleset: Ruleset = "standard",
): GamePreset & { types: QuestionType[]; matchingSubjects?: string[]; stationSet?: string } {
  const base = PRESETS[size];
  const r = RULESETS[ruleset];
  return {
    ...base,
    radarM: r.radarMi ? r.radarMi.map((m) => m * MILE_M) : base.radarM,
    thermometerM: r.thermometerMi ? r.thermometerMi.map((m) => m * MILE_M) : base.thermometerM,
    tentacles: r.types.includes("tentacles") ? base.tentacles : [],
    types: r.types,
    matchingSubjects: r.matchingSubjects,
  };
}

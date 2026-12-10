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

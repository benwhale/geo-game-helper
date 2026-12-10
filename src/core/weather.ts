import type { LatLon } from "./geo";

/**
 * Expert Mode weather questions: "is your <temperature / rain / humidity /
 * wind> higher than mine?". Answered with current conditions from
 * Open-Meteo (free, no key, CORS enabled), sampled at the seekers' spot and
 * at every candidate zone.
 */
export interface WeatherMetric {
  key: string;
  label: string;
  /** Open-Meteo "current" variable. */
  variable: string;
  unit: string;
  /**
   * Readings this close to the seekers' are never ruled out: the hider's
   * weather app and the model used here won't agree exactly.
   */
  tolerance: number;
}

export const WEATHER_METRICS: WeatherMetric[] = [
  { key: "temperature", label: "Temperature", variable: "temperature_2m", unit: "°C", tolerance: 1 },
  { key: "rain", label: "Rain", variable: "precipitation", unit: "mm", tolerance: 0.2 },
  { key: "humidity", label: "Humidity", variable: "relative_humidity_2m", unit: "%", tolerance: 5 },
  { key: "wind", label: "Wind speed", variable: "wind_speed_10m", unit: "km/h", tolerance: 5 },
  { key: "gusts", label: "Wind gusts", variable: "wind_gusts_10m", unit: "km/h", tolerance: 5 },
];

/**
 * Open-Meteo's free API is for non-commercial use, and each location in a
 * multi-location request counts towards its rate limits.
 */
export const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
/** Coordinates per request; Open-Meteo accepts lists of locations. */
const BATCH = 100;

export interface WeatherSample extends LatLon {
  v: number;
}

/** Current value of one variable at each point. NaN where missing. */
export async function fetchWeather(
  points: LatLon[],
  metric: WeatherMetric,
  fetchImpl: typeof fetch = fetch,
): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < points.length; i += BATCH) {
    const batch = points.slice(i, i + BATCH);
    const params = new URLSearchParams({
      latitude: batch.map((p) => p.lat.toFixed(4)).join(","),
      longitude: batch.map((p) => p.lon.toFixed(4)).join(","),
      current: metric.variable,
      wind_speed_unit: "kmh",
    });
    const res = await fetchImpl(`${OPEN_METEO_URL}?${params}`);
    if (!res.ok) throw new Error(`Open-Meteo returned ${res.status}`);
    const json = (await res.json()) as unknown;
    const list = (Array.isArray(json) ? json : [json]) as { current?: Record<string, number> }[];
    for (let k = 0; k < batch.length; k++) {
      const v = list[k]?.current?.[metric.variable];
      out.push(typeof v === "number" ? v : NaN);
    }
  }
  return out;
}

/**
 * Thin out points to roughly one per spacingM, since weather models are
 * kilometres across and thousands of zones would mean needless requests.
 */
export function thinPoints(points: LatLon[], spacingM = 2000): LatLon[] {
  const seen = new Set<string>();
  const out: LatLon[] = [];
  const dLat = spacingM / 111_320;
  for (const p of points) {
    const dLon = dLat / Math.max(0.05, Math.cos((p.lat * Math.PI) / 180));
    const key = `${Math.round(p.lat / dLat)},${Math.round(p.lon / dLon)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

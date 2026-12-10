import { makeFeatureSet, type Feature, type FeatureSet } from "./features";
import type { BBox } from "./geo";

/** Place categories used by matching, measuring and tentacle questions. */
export interface PoiCategory {
  key: string;
  label: string;
  /** Overpass QL tag filters; any of them matches. */
  filters: string[];
  tentacle?: boolean;
}

export const POI_CATEGORIES: PoiCategory[] = [
  { key: "airport", label: "Commercial airport", filters: ['["aeroway"="aerodrome"]["iata"]'] },
  { key: "park", label: "Park", filters: ['["leisure"="park"]["name"]'] },
  { key: "theme_park", label: "Amusement park", filters: ['["tourism"="theme_park"]'], tentacle: true },
  { key: "zoo", label: "Zoo", filters: ['["tourism"="zoo"]'], tentacle: true },
  { key: "aquarium", label: "Aquarium", filters: ['["tourism"="aquarium"]'], tentacle: true },
  { key: "golf", label: "Golf course", filters: ['["leisure"="golf_course"]'] },
  { key: "museum", label: "Museum", filters: ['["tourism"="museum"]'], tentacle: true },
  { key: "cinema", label: "Movie theatre", filters: ['["amenity"="cinema"]'], tentacle: true },
  { key: "hospital", label: "Hospital", filters: ['["amenity"="hospital"]'], tentacle: true },
  { key: "library", label: "Library", filters: ['["amenity"="library"]'], tentacle: true },
  {
    key: "consulate",
    label: "Foreign consulate",
    filters: ['["office"="diplomatic"]["diplomatic"="consulate"]', '["amenity"="embassy"]'],
  },
  { key: "mountain", label: "Mountain", filters: ['["natural"="peak"]["name"]'] },
];

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";

export function overpassQuery(cats: PoiCategory[], bbox: BBox): string {
  const b = `${bbox.minLat},${bbox.minLon},${bbox.maxLat},${bbox.maxLon}`;
  const parts = cats.flatMap((c) => c.filters.map((f) => `nwr${f}(${b});`));
  return `[out:json][timeout:120];(${parts.join("")});out center tags;`;
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

function matchesFilter(tags: Record<string, string>, filter: string): boolean {
  const re = /\["([^"]+)"(?:="([^"]*)")?\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(filter))) {
    const [, k, v] = m;
    if (!(k in tags)) return false;
    if (v !== undefined && tags[k] !== v) return false;
  }
  return true;
}

/** Sort Overpass elements into feature sets by category. */
export function featureSetsFromOverpass(
  elements: OverpassElement[],
  cats: PoiCategory[] = POI_CATEGORIES,
): FeatureSet[] {
  const buckets = new Map<string, Feature[]>(cats.map((c) => [c.key, []]));
  for (const e of elements) {
    const tags = e.tags ?? {};
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    if (lat === undefined || lon === undefined) continue;
    for (const c of cats) {
      if (!c.filters.some((f) => matchesFilter(tags, f))) continue;
      buckets.get(c.key)!.push({
        id: `${e.type}/${e.id}`,
        name: tags.name ?? tags["name:en"] ?? `${c.label} (unnamed)`,
        lat,
        lon,
      });
    }
  }
  return cats.map((c) => makeFeatureSet(c.key, c.label, buckets.get(c.key)!));
}

export async function fetchPois(
  bbox: BBox,
  cats: PoiCategory[] = POI_CATEGORIES,
  fetchImpl: typeof fetch = fetch,
): Promise<FeatureSet[]> {
  const res = await fetchImpl(OVERPASS_URL, {
    method: "POST",
    body: new URLSearchParams({ data: overpassQuery(cats, bbox) }),
  });
  if (!res.ok) throw new Error(`Overpass returned ${res.status}`);
  const json = (await res.json()) as { elements: OverpassElement[] };
  return featureSetsFromOverpass(json.elements, cats);
}

/**
 * Load places from GeoJSON. Each point feature needs a "category" property
 * matching a category key (e.g. "museum"), and may have "name" and "id".
 */
export function featureSetsFromGeoJson(
  geojson: { features: { geometry: { type: string; coordinates: number[] }; properties?: Record<string, unknown> }[] },
  cats: PoiCategory[] = POI_CATEGORIES,
): FeatureSet[] {
  const buckets = new Map<string, Feature[]>();
  geojson.features.forEach((f, i) => {
    if (f.geometry?.type !== "Point") return;
    const props = f.properties ?? {};
    const key = String(props.category ?? "");
    if (!key) return;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = []));
    const [lon, lat] = f.geometry.coordinates;
    b.push({ id: String(props.id ?? `geojson/${i}`), name: String(props.name ?? key), lat, lon });
  });
  return [...buckets].map(([key, feats]) =>
    makeFeatureSet(key, cats.find((c) => c.key === key)?.label ?? key, feats),
  );
}

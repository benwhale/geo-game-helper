import { makeFeatureSet, type Feature, type FeatureSet } from "./features";
import { bboxOf, type BBox, type LatLon } from "./geo";

/** Place categories used by matching, measuring and tentacle questions. */
export interface PoiCategory {
  key: string;
  label: string;
  /** Overpass QL tag filters; any of them matches. */
  filters: string[];
  tentacle?: boolean;
  /**
   * Rare places (airports, zoos...). The nearest one can be far outside the
   * game area, so they are fetched with a much wider margin.
   */
  sparse?: boolean;
}

export const POI_CATEGORIES: PoiCategory[] = [
  { key: "airport", sparse: true, label: "Commercial airport", filters: ['["aeroway"="aerodrome"]["iata"]'] },
  { key: "park", label: "Park", filters: ['["leisure"="park"]["name"]'] },
  { key: "theme_park", sparse: true, label: "Amusement park", filters: ['["tourism"="theme_park"]'], tentacle: true },
  { key: "zoo", sparse: true, label: "Zoo", filters: ['["tourism"="zoo"]'], tentacle: true },
  { key: "aquarium", sparse: true, label: "Aquarium", filters: ['["tourism"="aquarium"]'], tentacle: true },
  { key: "golf", sparse: true, label: "Golf course", filters: ['["leisure"="golf_course"]'] },
  { key: "museum", label: "Museum", filters: ['["tourism"="museum"]'], tentacle: true },
  { key: "cinema", label: "Movie theatre", filters: ['["amenity"="cinema"]'], tentacle: true },
  { key: "hospital", label: "Hospital", filters: ['["amenity"="hospital"]'], tentacle: true },
  { key: "library", label: "Library", filters: ['["amenity"="library"]'], tentacle: true },
  {
    key: "consulate",
    label: "Foreign consulate",
    filters: ['["office"="diplomatic"]["diplomatic"="consulate"]', '["amenity"="embassy"]'],
  },
  { key: "mountain", sparse: true, label: "Mountain", filters: ['["natural"="peak"]["name"]'] },
];

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
/**
 * Public Overpass servers, tried in order. The main one is often busy or
 * unreachable; a working server is remembered for the next category. Each
 * server that is asked sees the game area's bounding box.
 */
export const OVERPASS_URLS = [
  OVERPASS_URL,
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

export function overpassQuery(cats: PoiCategory[], bbox: BBox): string {
  const b = `${bbox.minLat},${bbox.minLon},${bbox.maxLat},${bbox.maxLon}`;
  const parts = cats.flatMap((c) => c.filters.map((f) => `nwr${f}(${b});`));
  return `[out:json][timeout:180];(${parts.join("")});out center tags;`;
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

export interface FetchPoisResult {
  sets: FeatureSet[];
  /** Categories that failed, with the reason. */
  failed: { key: string; error: string }[];
}

/**
 * Fetch places around the game area, one Overpass request per category so a
 * big area does not hit the server's timeout in one go. Common places get a
 * margin of padM; rare ones get sparsePadM, so the true nearest is found.
 */
export async function fetchPois(
  area: LatLon[],
  opts: {
    padM: number;
    sparsePadM: number;
    onProgress?: (done: number, total: number) => void;
    /** Each category as it arrives, so a game can use it without waiting for the rest. */
    onSets?: (sets: FeatureSet[]) => void;
    /** Checked before each category: true stops the rest. */
    cancelled?: () => boolean;
    /** Overpass servers to try, in order. */
    urls?: string[];
  },
  cats: PoiCategory[] = POI_CATEGORIES,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchPoisResult> {
  const sets: FeatureSet[] = [];
  const failed: FetchPoisResult["failed"] = [];
  const urls = [...(opts.urls ?? OVERPASS_URLS)];
  /** POST to each server in turn until one answers. */
  const query = async (data: string) => {
    let lastError = "";
    for (let k = 0; k < urls.length; k++) {
      try {
        const res = await fetchImpl(urls[k], { method: "POST", body: new URLSearchParams({ data }) });
        if (!res.ok) {
          lastError = `Overpass returned ${res.status}`;
          continue;
        }
        const json = (await res.json()) as { elements: OverpassElement[]; remark?: string };
        // Running out of time or memory comes back as 200 with only some of the places, or none.
        if (json.remark && /error/i.test(json.remark)) {
          lastError = json.remark;
          continue;
        }
        // Try the server that worked first next time.
        if (k > 0) urls.unshift(...urls.splice(k, 1));
        return json;
      } catch (e) {
        lastError = (e as Error).message;
      }
    }
    throw new Error(lastError || "No Overpass server answered");
  };
  for (const [n, c] of cats.entries()) {
    if (opts.cancelled?.()) break;
    opts.onProgress?.(n, cats.length);
    const bbox = bboxOf(area, c.sparse ? opts.sparsePadM : opts.padM);
    try {
      const json = await query(overpassQuery([c], bbox));
      const got = featureSetsFromOverpass(json.elements, [c]);
      sets.push(...got);
      opts.onSets?.(got);
    } catch (e) {
      failed.push({ key: c.key, error: (e as Error).message });
    }
  }
  return { sets, failed };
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

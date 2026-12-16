import { haversine, type LatLon } from "../geo";

/**
 * In a virtual game nobody can take a real photo, so photo questions are
 * answered with a geotagged photo from Wikimedia Commons (free, no key,
 * CORS allowed with origin=*; it also holds the Geograph Britain and
 * Ireland collection, so most of the UK is covered). It looks for one that
 * matches the prompt near the hider first, then any photo nearby.
 *
 * Commons titles usually name the place ("Old Trafford, trams"), which
 * would give the hider away, so photos whose title names a nearby place
 * are passed over when there is another, and the UI keeps the title
 * hidden until the round ends.
 */
export interface NearbyPhoto {
  image: string;
  title: string;
  page: string;
  /** Plain-text author and licence, for attribution during the game. */
  author: string;
  license: string;
  distM: number;
  /** Whether the title mentions one of the names to avoid. */
  namesPlace: boolean;
}

const API = "https://commons.wikimedia.org/w/api.php";

/** Words too common in place names to count as naming the place. */
const STOP = new Set([
  "station", "stop", "road", "street", "lane", "avenue", "park", "square", "place", "bridge", "north", "south",
  "east", "west", "central", "upper", "lower", "great", "little", "high", "new", "old", "the", "and", "railway",
  "tram", "bus", "metro", "interchange", "terminal", "platform", "stand", "gate", "green", "hill", "cross",
  "church", "hall", "market", "end", "town", "city", "centre", "center",
]);

/** Distinctive words from place names (e.g. "Trafford" from "Old Trafford"). */
export function placeWords(names: string[]): Set<string> {
  const out = new Set<string>();
  for (const n of names)
    for (const w of n.toLowerCase().split(/[^\p{L}\p{N}]+/u))
      if (w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)) out.add(w);
  return out;
}

export function titleNamesPlace(title: string, words: Set<string>): boolean {
  return title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((w) => words.has(w));
}

const stripHtml = (s: unknown) =>
  typeof s === "string"
    ? s
        .replace(/<[^>]*>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim()
    : "";

type ApiPages = Record<
  string,
  {
    title: string;
    index?: number;
    coordinates?: { lat: number; lon: number }[];
    imageinfo?: {
      thumburl?: string;
      descriptionurl?: string;
      extmetadata?: Record<string, { value?: unknown }>;
    }[];
  }
>;

const IMAGE_PROPS = {
  prop: "imageinfo|coordinates",
  iiprop: "url|extmetadata",
  iiextmetadatafilter: "Artist|LicenseShortName",
  iiurlwidth: "640",
  format: "json",
  origin: "*",
};

/** Ask Commons and turn the pages into photos, sorted: not naming the place first, then nearest. */
async function queryPhotos(
  params: Record<string, string>,
  pos: LatLon,
  fetchImpl: typeof fetch,
  avoidNames: string[],
  maxDistM = Infinity,
): Promise<NearbyPhoto[]> {
  const res = await fetchImpl(`${API}?${new URLSearchParams({ ...params, ...IMAGE_PROPS })}`);
  if (!res.ok) throw new Error(`Wikimedia Commons returned ${res.status}`);
  const json = (await res.json()) as { query?: { pages?: ApiPages }; error?: { info?: string } };
  // Busy search comes back as 200 with an error body.
  if (json.error) throw new Error(json.error.info ?? "Wikimedia Commons error");
  const words = placeWords(avoidNames);
  const found: NearbyPhoto[] = [];
  for (const p of Object.values(json.query?.pages ?? {})) {
    const info = p.imageinfo?.[0];
    const c = p.coordinates?.[0];
    if (!info?.thumburl || !c || !/\.(jpe?g|png|webp)$/i.test(p.title)) continue;
    const distM = haversine(pos, c);
    if (distM > maxDistM) continue;
    const title = p.title.replace(/^File:/, "");
    found.push({
      image: info.thumburl,
      title,
      page: info.descriptionurl ?? "",
      author: stripHtml(info.extmetadata?.Artist?.value).slice(0, 120) || "unknown author",
      license: stripHtml(info.extmetadata?.LicenseShortName?.value).slice(0, 40),
      distM,
      namesPlace: titleNamesPlace(title, words),
    });
  }
  return found.sort((a, b) => Number(a.namesPlace) - Number(b.namesPlace) || a.distM - b.distM);
}

export async function nearbyPhoto(
  pos: LatLon,
  radiusM: number,
  fetchImpl: typeof fetch = fetch,
  avoidNames: string[] = [],
): Promise<NearbyPhoto | null> {
  const found = await queryPhotos(
    {
      action: "query",
      generator: "geosearch",
      ggscoord: `${pos.lat.toFixed(5)}|${pos.lon.toFixed(5)}`,
      ggsradius: String(Math.max(10, Math.min(10000, Math.round(radiusM)))),
      ggsnamespace: "6",
      ggslimit: "30",
    },
    pos,
    fetchImpl,
    avoidNames,
  );
  return found[0] ?? null;
}

/**
 * Search words for each photo prompt, so a "Train platform" question gets a
 * platform rather than whatever happens to be nearest. Null means any
 * nearby photo will do (a selfie can't be faked).
 */
const PROMPT_TERMS: [RegExp, string | null][] = [
  [/selfie/i, null],
  [/random location/i, null],
  [/tree/i, "tree"],
  [/sky/i, "sky"],
  [/mountain/i, "hill"],
  [/station building/i, "railway station building"],
  [/platform/i, "railway platform"],
  [/inland body of water/i, "lake"],
  [/coastal body of water/i, "sea coast"],
  [/street|path/i, "street"],
  [/tallest structure/i, "tower"],
  [/buildings?/i, "building"],
  [/restaurant/i, "restaurant interior"],
  [/park/i, "park"],
  [/grocery|supermarket/i, "supermarket"],
  [/worship/i, "church"],
];

export function photoSearchTerms(prompt: string): string | null {
  for (const [re, terms] of PROMPT_TERMS) if (re.test(prompt)) return terms;
  return null;
}

/**
 * A photo that answers a photo question for someone at pos: first one
 * matching the prompt within radiusM (Commons full-text search with
 * nearcoord), then any geotagged photo nearby.
 */
export async function promptPhoto(
  prompt: string,
  pos: LatLon,
  radiusM: number,
  fetchImpl: typeof fetch = fetch,
  avoidNames: string[] = [],
): Promise<(NearbyPhoto & { matched: boolean }) | null> {
  const terms = photoSearchTerms(prompt);
  if (terms) {
    // nearcoord takes whole metres or km ("0.5km" doesn't parse).
    const m = Math.round(Math.max(100, Math.min(10000, radiusM)));
    try {
      const found = await queryPhotos(
        {
          action: "query",
          generator: "search",
          gsrsearch: `${terms} filetype:bitmap nearcoord:${m}m,${pos.lat.toFixed(5)},${pos.lon.toFixed(5)}`,
          gsrnamespace: "6",
          gsrlimit: "30",
        },
        pos,
        fetchImpl,
        avoidNames,
        radiusM * 1.1,
      );
      if (found[0]) return { ...found[0], matched: true };
    } catch {
      // Search can be busy: fall back to the plain nearby list.
    }
  }
  const near = await nearbyPhoto(pos, radiusM, fetchImpl, avoidNames);
  return near ? { ...near, matched: false } : null;
}

/**
 * Fetch an image and return it as a data: URL, so the image's own address
 * (which carries the file name) never reaches the seekers. Null when the
 * download fails or is not a reasonably sized image.
 */
export async function imageAsDataUrl(url: string, fetchImpl: typeof fetch = fetch, maxBytes = 1_500_000): Promise<string | null> {
  try {
    const res = await fetchImpl(url);
    const type = (res.headers?.get?.("content-type") ?? "").split(";")[0].trim();
    if (!res.ok || !/^image\/(png|jpe?g|webp|gif)$/i.test(type)) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxBytes) return null;
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type.toLowerCase().replace("image/jpg", "image/jpeg")};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

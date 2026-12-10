import { haversine, type LatLon } from "../geo";

/**
 * The computer hider can't take photos, so it answers photo questions with
 * the nearest geotagged photo on Wikimedia Commons (free, no key, CORS
 * allowed with origin=*). It's a stand-in for "what it looks like around
 * the hider", not an answer to the exact prompt.
 */
export interface NearbyPhoto {
  image: string;
  title: string;
  page: string;
  distM: number;
}

const API = "https://commons.wikimedia.org/w/api.php";

export async function nearbyPhoto(
  pos: LatLon,
  radiusM: number,
  fetchImpl: typeof fetch = fetch,
): Promise<NearbyPhoto | null> {
  const params = new URLSearchParams({
    action: "query",
    generator: "geosearch",
    ggscoord: `${pos.lat.toFixed(5)}|${pos.lon.toFixed(5)}`,
    ggsradius: String(Math.max(10, Math.min(10000, Math.round(radiusM)))),
    ggsnamespace: "6",
    ggslimit: "20",
    prop: "imageinfo|coordinates",
    iiprop: "url",
    iiurlwidth: "640",
    format: "json",
    origin: "*",
  });
  const res = await fetchImpl(`${API}?${params}`);
  if (!res.ok) throw new Error(`Wikimedia Commons returned ${res.status}`);
  const json = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          title: string;
          coordinates?: { lat: number; lon: number }[];
          imageinfo?: { thumburl?: string; descriptionurl?: string }[];
        }
      >;
    };
  };
  let best: NearbyPhoto | null = null;
  for (const p of Object.values(json.query?.pages ?? {})) {
    const info = p.imageinfo?.[0];
    const c = p.coordinates?.[0];
    if (!info?.thumburl || !c || !/\.(jpe?g|png|webp)$/i.test(p.title)) continue;
    const distM = haversine(pos, c);
    if (!best || distM < best.distM)
      best = { image: info.thumburl, title: p.title.replace(/^File:/, ""), page: info.descriptionurl ?? "", distM };
  }
  return best;
}

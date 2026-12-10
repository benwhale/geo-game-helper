import type { LatLon } from "./geo";
import type { GtfsFeed } from "./gtfs";
import { PointIndex } from "./spatialIndex";

/** A named place that questions can refer to (a museum, a station...). */
export interface Feature extends LatLon {
  id: string;
  name: string;
  /** For stations: indices of routes calling there. */
  routes?: number[];
}

export interface FeatureSet {
  /** Stable key, e.g. "museum" or "rail-station". */
  key: string;
  label: string;
  features: Feature[];
  index: PointIndex<Feature>;
  /** Which question kinds this set can be the subject of. */
  measuring: boolean;
  matching: boolean;
}

export function makeFeatureSet(
  key: string,
  label: string,
  features: Feature[],
  kinds: { measuring?: boolean; matching?: boolean } = {},
): FeatureSet {
  return {
    key,
    label,
    features,
    index: new PointIndex(features, 1500),
    measuring: kinds.measuring ?? true,
    matching: kinds.matching ?? true,
  };
}

/** GTFS route types counted as rail for "rail station" questions. */
const RAIL_TYPES = new Set([0, 1, 2, 5, 7, 12, 100, 101, 102, 103, 106, 109, 400, 401, 402, 900]);
export const isRailRouteType = (t: number) =>
  RAIL_TYPES.has(t) || (t >= 100 && t < 200) || (t >= 400 && t < 500) || (t >= 900 && t < 1000);

/** GTFS route types for buses and coaches (basic and extended). */
export const isBusRouteType = (t: number) => t === 3 || t === 11 || (t >= 200 && t < 300) || (t >= 700 && t < 800);

/**
 * Whether a station is served by anything other than buses: rail, metro,
 * tram, ferry, cable car and so on. Many UK games only allow hiding zones at
 * these, as there are tens of thousands of bus stops.
 */
export function isNonBusStation(feed: GtfsFeed, station: number): boolean {
  return feed.stations[station].routes.some((r) => !isBusRouteType(feed.routes[r].type));
}

/** Feature sets derived from a GTFS feed, available without network access. */
export function gtfsFeatureSets(feed: GtfsFeed): FeatureSet[] {
  const stations: Feature[] = feed.stations.map((s) => ({
    id: s.id,
    name: s.name,
    lat: s.lat,
    lon: s.lon,
    routes: s.routes,
  }));
  const rail = stations.filter((s) => s.routes!.some((r) => isRailRouteType(feed.routes[r].type)));
  // "station" backs the station name length and transit line questions.
  const sets = [
    makeFeatureSet("station", "Transit station", stations, { measuring: false, matching: false }),
  ];
  if (rail.length)
    sets.push(makeFeatureSet("rail-station", "Rail station", rail, { matching: false }));
  // Stations that can hold hiding zones in a "no bus stops" game. Used for the
  // seekers' side of station name length in that mode.
  const nonBus = stations.filter((_, i) => isNonBusStation(feed, i));
  if (nonBus.length)
    sets.push(
      makeFeatureSet("nonbus-station", "Rail, metro, tram or ferry station", nonBus, {
        measuring: false,
        matching: false,
      }),
    );
  return sets;
}

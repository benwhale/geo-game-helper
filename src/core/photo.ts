import { offset, type LatLon } from "./geo";

/**
 * Expert Mode "photo of a random location": the card rolls a direction from
 * the station, a distance from the station and a facing direction, and the
 * hider photographs that spot facing that way.
 */
export const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Compass = (typeof COMPASS)[number];

export const FOOT_M = 0.3048;

export const compassDeg = (c: Compass) => COMPASS.indexOf(c) * 45;

export interface PhotoRoll {
  direction: Compass;
  distanceFt: number;
  facing: Compass;
}

/**
 * Roll a location. The exact distances on the card are not known; this
 * rolls a multiple of 100 ft that stays inside the hiding zone.
 */
export function rollPhoto(zoneRadiusM: number, rand: () => number = Math.random): PhotoRoll {
  const maxHundreds = Math.max(1, Math.floor(zoneRadiusM / FOOT_M / 100));
  return {
    direction: COMPASS[Math.floor(rand() * 8)],
    distanceFt: (1 + Math.floor(rand() * maxHundreds)) * 100,
    facing: COMPASS[Math.floor(rand() * 8)],
  };
}

/** Where to stand, and a point 50 m ahead in the facing direction. */
export function photoTarget(station: LatLon, roll: PhotoRoll): { stand: LatLon; ahead: LatLon } {
  const d = roll.distanceFt * FOOT_M;
  const a = (compassDeg(roll.direction) * Math.PI) / 180;
  const stand = offset(station, d * Math.sin(a), d * Math.cos(a));
  const f = (compassDeg(roll.facing) * Math.PI) / 180;
  return { stand, ahead: offset(stand, 50 * Math.sin(f), 50 * Math.cos(f)) };
}

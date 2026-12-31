import { haversine, type LatLon } from "../geo";
import { activeCurses, hideEnd, openQuestion, phase, positionOf, zoneRadiusM, type SimState } from "./game";
import { tripPosition, type Trip } from "./travel";

/**
 * Pacing for virtual play: what the players are waiting for, so the clock
 * can run fast (or skip) to exactly that moment, and hints for the final
 * search, since nobody is there to look around.
 */

/** When the thing the seekers are waiting for happens: arriving, walking into the hider, or the computer's answer. */
export function waitingUntil(s: SimState, t: number, answerDelayS: number): number | null {
  const ends: number[] = [];
  if (s.seeker.trip && t < s.seeker.trip.arrive) ends.push(s.seeker.trip.arrive);
  ends.push(meeting(s, t) ?? -Infinity);
  const q = openQuestion(s);
  if (q?.status === "pending" && s.config.hider === "computer") ends.push(pendingSince(q) + answerDelayS);
  const ahead = ends.filter((x) => x > t);
  return ahead.length ? Math.min(...ahead) : null;
}

/** Game seconds a question takes to reach a hider who plays against the computer. */
const ASKING_S = 60;

/**
 * Hiding from the computer: how far the clock can run before the hider has
 * something to decide, or null when it is their move now. `next` is when
 * the computer seekers act next.
 */
export function hiderWaitsUntil(s: SimState, t: number, next: number | null): number | null {
  const ph = phase(s, t);
  if (ph === "found") return null;
  const trip = s.hider.trip && t < s.hider.trip.arrive ? s.hider.trip.arrive : null;
  if (ph === "hiding") {
    if (t >= hideEnd(s.config)) return t + 1; // about to start
    return trip === null ? null : Math.min(trip, hideEnd(s.config));
  }
  if (ph === "moving") {
    const until = s.hider.moving!.until;
    if (s.hider.zone) return until;
    return t >= until ? t + 1 : trip === null ? null : Math.min(trip, until);
  }
  if (s.hider.pendingDraws.length || s.hider.hand.length > s.hider.maxHand) return null;
  const q = openQuestion(s);
  if (q?.status === "pending") return t < q.askedAt + ASKING_S ? q.askedAt + ASKING_S : null;
  const ahead = [next, s.seeker.trip?.arrive, meeting(s, t)].filter((x): x is number => typeof x === "number" && x > t);
  return ahead.length ? Math.min(...ahead) : t + 30;
}

/** The computer counts its thinking time from when the question was asked. */
const pendingSince = (q: { askedAt: number }) => q.askedAt;

/**
 * The next moment something changes by itself, for the skip button; null
 * when nothing is due. The hider's own arrival counts only on the hider's
 * side: skipping to it would tell the seekers how long the hider travelled.
 */
export function nextEvent(s: SimState, t: number, answerDelayS: number, forHider = false): number | null {
  if (s.foundAt !== undefined) return null;
  const ends = [waitingUntil(s, t, answerDelayS), s.frozenUntil, s.hider.moving?.until];
  if (phase(s, t) === "hiding") ends.push(hideEnd(s.config));
  if (s.hider.trip && forHider) ends.push(s.hider.trip.arrive);
  for (const c of activeCurses(s, t)) ends.push(c.endsAt);
  const ahead = ends.filter((x): x is number => typeof x === "number" && x > t);
  return ahead.length ? Math.min(...ahead) : null;
}

/** The first point on foot between two times that comes within `m` metres of `target`, checked every few metres. */
export function passesWithin(trip: Trip, target: LatLon, from: number, to: number, m: number): (LatLon & { t: number }) | null {
  const end = Math.min(to, trip.arrive);
  for (let t = Math.max(from, trip.depart); ; t = Math.min(end, t + 5)) {
    const { pos, leg } = tripPosition(trip, t);
    if (leg?.mode !== "ride" && haversine(pos, target) <= m) return { ...pos, t };
    if (t >= end) return null;
  }
}

export type Heat = "cold" | "warm" | "hot" | "boiling";
export const HEAT_LABEL: Record<Heat, string> = { cold: "Cold", warm: "Warm", hot: "Hot", boiling: "Boiling" };

/** How close a search came. The steps get finer as the hider gets nearer. */
export function heat(distM: number): Heat {
  return distM > 250 ? "cold" : distM > 120 ? "warm" : distM > 60 ? "hot" : "boiling";
}

/** The next day from `from` (YYYY-MM-DD) with a normal weekday timetable: no weekends, 25 and 26 December or 1 January. */
export function nextWeekday(from: string): string {
  const d = new Date(`${from}T12:00:00Z`);
  for (;;) {
    const iso = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6 && !/-(12-25|12-26|01-01)$/.test(iso)) return iso;
    d.setUTCDate(d.getUTCDate() + 1);
  }
}

/**
 * When the seekers' journey next brings them, on foot, into the hider's zone
 * or (once there) to the hider. Fast running and skipping stop there, so
 * they never step over the endgame.
 */
export function meeting(s: SimState, t: number): number | null {
  const trip = s.seeker.trip;
  const ph = phase(s, t);
  if (!trip || t >= trip.arrive || (ph !== "seeking" && ph !== "endgame")) return null;
  const known = meetings.get(s);
  if (known && known.ph === ph && known.from <= t && (known.at === null || known.at > t)) return known.at;
  const zone = ph === "seeking" ? s.hider.zone : undefined;
  const hit = zone
    ? passesWithin(trip, zone, t, trip.arrive, zoneRadiusM(s))
    : passesWithin(trip, positionOf(s, "hider", t).pos, t, trip.arrive, s.config.foundRadiusM);
  const at = hit && hit.t > t ? hit.t : null;
  meetings.set(s, { ph, from: t, at });
  return at;
}
/** Worked out once per state: a long journey has thousands of steps. */
const meetings = new WeakMap<SimState, { ph: string; from: number; at: number | null }>();

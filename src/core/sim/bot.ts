import type { Zone } from "../candidates";
import type { ZoneDifficulty } from "../difficulty";
import type { FeatureSet } from "../features";
import { haversine, offset, type LatLon } from "../geo";
import type { Timetable } from "../gtfs";
import { answerFor, type Question } from "../questions";
import { cardType, hideEnd, openQuestion, positionOf, type ActionBody, type SimState, type SimZone } from "./game";
import { POWERUPS, rng } from "./cards";
import { planTrip } from "./travel";

/**
 * The computer hider. It picks a hard-to-find zone it can reach, travels
 * there on the timetable, and answers every question truthfully.
 */
export interface BotContext {
  tt: Timetable;
  sets: Map<string, FeatureSet>;
  zones: Zone[];
  difficulty: ZoneDifficulty[] | null;
}

/** Game seconds the computer takes to answer. */
export const BOT_ANSWER_DELAY_S = 90;

function difficultyRank(d: ZoneDifficulty): number {
  return Math.log2(d.tiedWith) * 2 + d.questions;
}

/** Choose a zone: random among the hardest third, seeded so replays agree. */
export function chooseZone(ctx: BotContext, seed: number): Zone | undefined {
  if (!ctx.zones.length) return undefined;
  const idx = ctx.zones.map((_, i) => i);
  if (ctx.difficulty) idx.sort((a, b) => difficultyRank(ctx.difficulty![b]) - difficultyRank(ctx.difficulty![a]));
  const top = idx.slice(0, Math.max(1, Math.ceil(idx.length / 3)));
  return ctx.zones[top[Math.floor(rng(seed ^ 0x5eed)() * top.length)]];
}

/** The opening move: the trip to a spot in the chosen zone. */
export function planHide(s: SimState, ctx: BotContext): ActionBody | null {
  const zone = chooseZone(ctx, s.config.seed);
  if (!zone) return null;
  const rand = rng(s.config.seed ^ 0xb0b);
  const ang = rand() * 2 * Math.PI;
  const r = rand() * 0.5 * s.config.zoneRadiusM;
  const spot = offset(zone, r * Math.sin(ang), r * Math.cos(ang));
  let trip = planTrip(ctx.tt, s.config.origin, spot, s.config.startTime, s.config.walk, { toName: zone.name });
  if (trip.arrive > hideEnd(s.config))
    trip = planTrip(ctx.tt, s.config.origin, zone, s.config.startTime, s.config.walk, { toName: zone.name });
  return { type: "travel", who: "hider", trip };
}

/** Nearest eligible station to a point, as a zone centre. */
export function nearestZone(p: LatLon, zones: Zone[]): SimZone | null {
  let best: Zone | null = null;
  let bd = Infinity;
  for (const z of zones) {
    const d = haversine(p, z);
    if (d < bd) {
      bd = d;
      best = z;
    }
  }
  return best ? { station: best.station, name: best.name, lat: best.lat, lon: best.lon } : null;
}

/** How much the computer values a card in hand. */
function cardValue(id: number, s: SimState): number {
  const c = cardType(id);
  if (c.kind === "time") return c.minutes![s.config.size];
  if (c.key === POWERUPS.duplicate) return 8;
  if (c.key === POWERUPS.veto) return 3;
  return c.kind === "curse" ? 0 : 1;
}

export function bestCards(ids: number[], n: number, s: SimState): number[] {
  return [...ids].sort((a, b) => cardValue(b, s) - cardValue(a, s) || a - b).slice(0, n);
}

/**
 * Card housekeeping the computer does at once: keep the best of each draw,
 * and discard down to the hand limit.
 */
export function botCardActions(s: SimState): ActionBody[] {
  const d = s.hider.pendingDraws[0];
  if (d) return [{ type: "keep", cards: bestCards(d.cards, d.keep, s) }];
  const over = s.hider.hand.length - s.hider.maxHand;
  if (over > 0) {
    const keep = new Set(bestCards(s.hider.hand, s.hider.maxHand, s));
    return [{ type: "discard", cards: s.hider.hand.filter((c) => !keep.has(c)).slice(0, over) }];
  }
  return [];
}

/**
 * The true answer for the hider's current spot. Weather needs live
 * readings, so it is handled by the caller (returns undefined).
 */
export function computeAnswer(
  s: SimState,
  q: Question,
  t: number,
  sets: Map<string, FeatureSet>,
): string | null | undefined {
  if (q.type === "weather") return undefined;
  const pos = positionOf(s, "hider", t).pos;
  return answerFor(q, pos, sets, s.hider.zone?.station) as string | null;
}

/** What the computer hider wants to do at time t (weather and photo answers excluded). */
export function botActions(s: SimState, ctx: BotContext, t: number): ActionBody[] {
  const out: ActionBody[] = [];
  if (!s.hider.trip && !s.hider.zone && haversine(s.hider.pos, s.config.origin) < 1 && t < hideEnd(s.config)) {
    const plan = planHide(s, ctx);
    if (plan) out.push(plan);
    return out;
  }
  if (!s.hider.zone && !s.hider.moving && t >= hideEnd(s.config)) {
    const pos = positionOf(s, "hider", hideEnd(s.config)).pos;
    const zone = nearestZone(pos, ctx.zones);
    if (zone) out.push({ type: "lockZone", zone });
    return out;
  }
  out.push(...botCardActions(s));
  const q = openQuestion(s);
  if (q && q.status === "pending" && t >= q.askedAt + BOT_ANSWER_DELAY_S) {
    if (q.category === "photo") {
      // Answered by the UI with a nearby photo (needs the network).
    } else if (q.question && q.question.type !== "weather") {
      try {
        const a = computeAnswer(s, q.question, t, ctx.sets);
        if (a !== undefined) out.push({ type: "answer", qid: q.id, answer: a });
      } catch {
        // Places not loaded: leave it for the UI to report.
      }
    }
  }
  return out;
}


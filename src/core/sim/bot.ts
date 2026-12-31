import type { Zone } from "../candidates";
import type { ZoneDifficulty } from "../difficulty";
import type { FeatureSet } from "../features";
import { haversine, offset, type LatLon } from "../geo";
import type { GtfsFeed, Timetable } from "../gtfs";
import { answerFor, MissingFeaturesError, type Question } from "../questions";
import {
  averageMin,
  cardType,
  hasPocketwatch,
  hideEnd,
  isPositive,
  openQuestion,
  phase,
  positionOf,
  step,
  type Action,
  type ActionBody,
  type SimState,
  type SimZone,
} from "./game";
import { POWERUPS, rng, type Category } from "./cards";
import { costsCards, sized, spottyCategories, type CurseInfo } from "./curses";
import { DISCARD_ME, NOTHING, TIME_TRAP } from "./expansion1";
import { CONNOISSEUR, RAIL_TYCOON } from "./expert";
import { randomReplacement, type MenuItem } from "./menu";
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
export function chooseZone(ctx: BotContext, seed: number, origin?: LatLon, minDistM = 0): Zone | undefined {
  if (!ctx.zones.length) return undefined;
  let idx = ctx.zones.map((_, i) => i);
  // Not right where the seekers start (they'd be in the zone at once), unless that's all there is.
  if (origin) {
    const away = idx.filter((i) => haversine(ctx.zones[i], origin) > minDistM);
    if (away.length) idx = away;
  }
  if (ctx.difficulty) idx.sort((a, b) => difficultyRank(ctx.difficulty![b]) - difficultyRank(ctx.difficulty![a]));
  const top = idx.slice(0, Math.max(1, Math.ceil(idx.length / 3)));
  return ctx.zones[top[Math.floor(rng(seed ^ 0x5eed)() * top.length)]];
}

/** A random place to hide in a zone: well off the station, and still nearest to it if there is such a place. */
export function hidingSpot(z: LatLon, radiusM: number, rand: () => number, ownZone: (p: LatLon) => boolean = () => true): LatLon {
  let spot: LatLon = z;
  for (let k = 0; k < 30; k++) {
    const angle = rand() * 2 * Math.PI;
    const r = (0.35 + 0.4 * rand()) * radiusM;
    spot = offset(z, r * Math.sin(angle), r * Math.cos(angle));
    if (ownZone(spot)) break;
  }
  return spot;
}

/** The opening move: the trip to a spot in the chosen zone. */
export function planHide(s: SimState, ctx: BotContext): ActionBody | null {
  const zone = chooseZone(ctx, s.config.seed, s.config.origin, 2 * s.config.zoneRadiusM);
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

/** Where a station's own stops and platforms are, for a Time Trap. */
export const stationStops = (feed: GtfsFeed, station: number): LatLon[] =>
  feed.stops.filter((x) => x.station === station).map((x) => ({ lat: x.lat, lon: x.lon }));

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
  // A percentage card, for a round of about two hours.
  if (c.percent) return c.percent * 1.2;
  if (c.dice) return averageMin(c.dice, s.config.size);
  if (c.kind === "time") return c.minutes![s.config.size];
  if (c.key === POWERUPS.duplicate) return 8;
  if (c.key === POWERUPS.veto || c.key === POWERUPS.randomize) return 3;
  if (c.key === TIME_TRAP) return 6;
  if (c.key === NOTHING) return -1;
  // It would end all further draws: only taken when there is no choice.
  if (c.key === "curse-empty-mind") return -5;
  // Curses only a person can cast are dead cards here.
  if (c.curse?.computer === false) return 0;
  // Curses are worth keeping over small time bonuses: the computer casts them.
  return c.kind === "curse" ? 5 : 1;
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
  if (d) {
    const plain = bestCards(d.cards, d.keep, s);
    if (!hasPocketwatch(s)) return [{ type: "keep", cards: plain }];
    // With the Pocketwatch every time bonus drawn takes one place.
    const isTime = (c: number) => cardType(c).kind === "time";
    const all = [...d.cards.filter(isTime), ...bestCards(d.cards.filter((c) => !isTime(c)), d.keep - 1, s)];
    const worth = (cards: number[]) => cards.reduce((a, c) => a + cardValue(c, s), 0);
    return [{ type: "keep", cards: all.length >= d.keep && worth(all) > worth(plain) ? all : plain }];
  }
  // It must be played before anything else, discards included (botCardPlays does).
  if (s.hider.hand.some((c) => cardType(c).key === "curse-empty-mind")) return [];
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
  // Without the places, "out of reach" would be a guess.
  if (q.type === "tentacles" && !sets.has(q.subject)) throw new MissingFeaturesError(q.subject);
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
        // Places not loaded: the UI waits for them, or gives the question back.
      }
    }
  }
  return out;
}


// ------------------------------------------------------------ playing cards

/** Game seconds the computer waits between curses, so the seekers get some peace. */
export const BOT_CURSE_GAP_S = 15 * 60;

/** True when the action would pass the rules right now. */
function allowed(s: SimState, t: number, body: ActionBody): boolean {
  return step(s, { ...body, at: t, by: "hider", id: `bot-check-${t}` } as Action).error === null;
}

/** A small stable hash of a question id, for seeded per-question choices. */
function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The cheapest cards to give up, worst first. */
const cheapest = (ids: number[], s: SimState) => [...ids].sort((a, b) => cardValue(a, s) - cardValue(b, s) || a - b);

/**
 * The cards the computer hider plays by itself: it vetoes or randomizes a
 * question that would give a lot away, casts a curse now and then once the
 * seekers are seeking, cycles weak cards with Discard / Draw and plays Draw
 * 1, Expand 1 straight away. It never plays Move. `menu` is the seekers'
 * question menu, used for Randomize and the Drained Brain bans.
 */
export function botCardPlays(s: SimState, ctx: BotContext, t: number, menu: MenuItem[] = []): ActionBody[] {
  if (s.foundAt !== undefined || s.hider.pendingDraws.length) return [];
  const ph = phase(s, t);
  const hand = s.hider.hand;
  const ofKey = (key: string) => hand.find((c) => cardType(c).key === key);
  const rand = rng(s.config.seed ^ Math.floor(t / 60));

  // Empty Mind must be played at once: take the best three cards in the deck.
  const empty = ofKey("curse-empty-mind");
  if (empty !== undefined) {
    const body: ActionBody = { type: "play", card: empty, pick: bestCards(s.deck, 3, s) };
    return allowed(s, t, body) ? [body] : [];
  }

  // The Curse of the Chasm can force a swap, for free.
  const forced = openQuestion(s);
  if (forced?.mustRandomize) {
    const m = randomReplacement(menu, s.asked, forced, rand);
    if (m) {
      const from = forced.askedFrom ?? positionOf(s, "seeker", forced.askedAt).pos;
      return [{ type: "randomize", qid: forced.id, replacement: m.make(from, { id: `${forced.id}-c` }) }];
    }
  }

  // A question waiting for an answer: veto or randomize it if a "yes" would narrow things a lot.
  const q = openQuestion(s);
  if (q?.status === "pending" && q.question && q.question.type !== "weather") {
    let answer: string | null | undefined;
    try {
      answer = computeAnswer(s, q.question, t, ctx.sets);
    } catch {
      answer = undefined;
    }
    const big = q.category === "radar" || q.category === "matching" || q.category === "tentacles";
    // Mostly on a revealing "yes", but sometimes on a "no" too, so a veto isn't a tell.
    const odds = answer === undefined || !big ? 0 : isPositive(answer) ? 0.7 : 0.3;
    if (rng(s.config.seed ^ hashId(q.id))() < odds) {
      const veto = ofKey(POWERUPS.veto);
      if (veto !== undefined) return [{ type: "veto", qid: q.id, card: veto }];
      const rnd = ofKey(POWERUPS.randomize);
      const m = rnd !== undefined ? randomReplacement(menu, s.asked, q, rand) : undefined;
      if (rnd !== undefined && m) {
        const from = "seeker" in q.question ? q.question.seeker : positionOf(s, "seeker", q.askedAt).pos;
        return [{ type: "randomize", qid: q.id, card: rnd, replacement: m.make(from, { id: `${q.id}-r` }) }];
      }
    }
  }

  // Draw 1, Expand 1 is always worth playing.
  const expand = ofKey(POWERUPS.expand) ?? ofKey(POWERUPS.expand2);
  if (expand !== undefined) return [{ type: "play", card: expand }];

  // A trap near where the seekers are now, whatever zone the hider is in, so it gives nothing away.
  const trap = ofKey(TIME_TRAP);
  if (trap !== undefined && ph === "seeking" && ctx.zones.length) {
    const from = positionOf(s, "seeker", t).pos;
    const near = ctx.zones
      .filter((z) => haversine(z, from) > 500 && !s.traps.some((x) => x.zone.station === z.station))
      .sort((a, b) => haversine(a, from) - haversine(b, from))
      .slice(0, 8);
    const z = near[Math.floor(rand() * near.length)];
    if (z) return [{ type: "play", card: trap, zone: { station: z.station, name: z.name, lat: z.lat, lon: z.lon }, stops: stationStops(ctx.tt.feed, z.station) }];
  }

  // Discard / Draw when there are weak cards to swap.
  for (const [key, n] of [
    [POWERUPS.discard3, 3],
    [POWERUPS.discard2, 2],
    [POWERUPS.discard1, 1],
  ] as const) {
    const card = ofKey(key);
    // Nothing to draw after Empty Mind, so swapping would only lose cards.
    if (card === undefined || s.hider.noDraws) continue;
    const weak = cheapest(
      hand.filter((c) => c !== card && cardValue(c, s) <= 2 && (cardType(c).kind !== "curse" || cardType(c).curse!.computer === false)),
      s,
    );
    if (weak.length >= n) return [{ type: "play", card, discard: weak.slice(0, n) }];
  }

  // A curse, at most one every BOT_CURSE_GAP_S, once the seekers have had a few minutes.
  if ((ph === "seeking" || ph === "endgame") && t >= hideEnd(s.config) + 10 * 60) {
    const last = s.curses.reduce((m, c) => Math.max(m, c.castAt), -Infinity);
    if (t - last < BOT_CURSE_GAP_S) return [];
    for (const card of hand) {
      const info = cardType(card).curse;
      if (!info || info.computer === false) continue;
      const others = hand.filter((c) => c !== card);
      const body = curseCast(s, card, info, others, menu, t);
      if (body && allowed(s, t, body)) return [body];
    }
  }
  return [];
}

/** The play action for casting a curse, paying its cost with the weakest cards, or null. */
function curseCast(s: SimState, card: number, info: CurseInfo, others: number[], menu: MenuItem[], t: number): ActionBody | null {
  const cost = info.cost;
  // Worth a card only while the seekers are riding.
  if (info.key === RAIL_TYCOON && !positionOf(s, "seeker", t).riding) return null;
  const discardMe = costsCards(cost) ? others.find((c) => cardType(c).key === DISCARD_ME) : undefined;
  const cheap = cheapest(others, s).filter((c) => cardType(c).key !== NOTHING);
  let discard: number[] = [];
  if (discardMe !== undefined) discard = [discardMe];
  else switch (cost.kind) {
    case "discard":
      if (cheap.length < cost.n) return null;
      discard = cheap.slice(0, cost.n);
      // Don't throw away a big time bonus (or another curse) for a curse.
      if (discard.some((c) => cardValue(c, s) >= 5)) return null;
      break;
    case "discardPowerup": {
      const p = cheap.find((c) => cardType(c).kind === "powerup" && cardType(c).key !== POWERUPS.duplicate && !(cost.notMove && cardType(c).key === POWERUPS.move));
      if (p === undefined) return null;
      discard = [p];
      break;
    }
    case "discardTimeBonus": {
      const n = cost.n ?? 1;
      discard = cheap.filter((c) => cardType(c).kind === "time").slice(0, n);
      if (discard.length < n) return null;
      break;
    }
    case "discardCurse":
      // Dead curses first; the live ones are worth more cast.
      discard = cheap.filter((c) => cardType(c).curse?.computer === false).slice(0, cost.n);
      if (discard.length < cost.n) return null;
      break;
    case "discardCard":
      discard = cheap.filter((c) => cardType(c).key === cost.key).slice(0, cost.n);
      if (discard.length < cost.n) return null;
      break;
    case "discardMinutes": {
      const need = sized(cost.min, s.config.size);
      let sum = 0;
      for (const c of cheap) {
        const m = cardType(c).minutes?.[s.config.size];
        if (m === undefined || sum >= need) continue;
        discard.push(c);
        sum += m;
      }
      // Not worth much more than the card asks for.
      if (sum < need || sum > need * 1.5) return null;
      break;
    }
    case "discardHand":
      // Only worth it with little to lose.
      if (others.reduce((a, c) => a + cardValue(c, s), 0) > 6) return null;
      break;
    case "discardNonTime":
      if (others.filter((c) => cardType(c).kind !== "time").reduce((a, c) => a + cardValue(c, s), 0) > 6) return null;
      break;
    default:
      break;
  }
  if (info.key === CONNOISSEUR) {
    // The category with the most questions still to come.
    const cat = (c: string) => (c === "transit-line" ? "matching" : c);
    const left = (c: string) => menu.filter((m) => cat(m.category) === c && !s.asked.includes(m.template)).length;
    const category = [...spottyCategories(s.config.ruleset, s.config.size)].sort((a, b) => left(b) - left(a))[0] as Category;
    return { type: "play", card, discard, category };
  }
  if (info.key === "curse-gilded-inquiry") {
    const left = menu.filter((m) => !s.asked.includes(m.template) && !s.banned.some((b) => b.template === m.template) && !s.gilded.length);
    const m = left[Math.floor(rng(s.config.seed ^ card)() * left.length)];
    return m ? { type: "play", card, ban: [{ template: m.template, category: m.category, label: m.label }] } : null;
  }
  if (info.key === "curse-drained-brain") {
    const open = openQuestion(s);
    const cat = (c: string) => (c === "transit-line" ? "matching" : c);
    const seen = new Set<string>();
    const ban: { template: string; category: Category; label: string }[] = [];
    for (const m of menu) {
      if (ban.length === 3) break;
      if (s.asked.includes(m.template) || m.template === open?.template || s.banned.some((b) => b.template === m.template)) continue;
      if (seen.has(cat(m.category))) continue;
      seen.add(cat(m.category));
      ban.push({ template: m.template, category: m.category, label: m.label });
    }
    if (ban.length < 3) return null;
    return { type: "play", card, ban };
  }
  return { type: "play", card, discard };
}

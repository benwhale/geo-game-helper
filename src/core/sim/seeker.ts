import type { Zone } from "../candidates";
import { isNonBusStation, type FeatureSet } from "../features";
import { haversine, LocalProjection, MILE_M, offset, type LatLon } from "../geo";
import type { Timetable } from "../gtfs";
import { compileQuestion, compileZoneQuestion, isZoneQuestion, type Question } from "../questions";
import { reach, walkSeconds } from "../router";
import { PointIndex } from "../spatialIndex";
import { drawRule, rng } from "./cards";
import { sized } from "./curses";
import { BERMUDA, RAIL_TYCOON } from "./expert";
import {
  activeCurses,
  blockingCurse,
  canAskAgain,
  curseBlocksQuestion,
  curseOf,
  hiddenSeconds,
  hideEnd,
  openQuestion,
  phase,
  positionOf,
  step,
  zoneRadiusM,
  type Action,
  type ActionBody,
  type CastCurse,
  type SimQuestion,
  type SimState,
} from "./game";
import { questionMenu, type MenuItem } from "./menu";
import { heat, type Heat } from "./pace";
import { planTrip, tripPosition, walkTrip, type Trip } from "./travel";

/**
 * The computer seekers. They keep a probability for every station the hider
 * could be at, ask the question that tells them most for the cards it gives
 * away, ride the real timetable towards likely places, and search the zone
 * on foot once they are in it.
 *
 * They only use what a person in their place would see: the answers, the
 * curses cast on them, where they have been, whether the endgame has begun
 * and how warm each search was. Nothing here reads the hider's position,
 * zone, hand or journey, except under the Untethered Spirit, which shows
 * the seekers where the hider is.
 */
export interface SeekerContext {
  tt: Timetable;
  sets: Map<string, FeatureSet>;
  /** Stations the hider could reach in the hiding period. */
  zones: Zone[];
  /** Feature set the seekers' own station comes from. */
  stationSet: string;
}

/** Game seconds the computer takes to decide what to do next. */
const THINK_S = 45;
const LOOK_S = 20;
/** Things ruled out keep a sliver of belief, so a surprise never leaves the seekers with nowhere to look. */
const RULED_OUT = 1e-4;
const VISITED = 1e-6;
/** Hours of hiding after which the computer gives up, by game size. */
const GIVE_UP_H = { small: 6, medium: 9, large: 18 };

interface Candidate extends LatLon {
  station: number;
  name: string;
  prior: number;
}

const LOG2 = Math.log2;
const h2 = (p: number) => (p <= 0 || p >= 1 ? 0 : -p * LOG2(p) - (1 - p) * LOG2(1 - p));

function entropy(w: ArrayLike<number>): number {
  let h = 0;
  for (let i = 0; i < w.length; i++) if (w[i] > 0) h -= w[i] * LOG2(w[i]);
  return h;
}

function normalise(w: Float64Array): Float64Array {
  let sum = 0;
  for (const x of w) sum += x;
  if (sum > 0) for (let i = 0; i < w.length; i++) w[i] /= sum;
  return w;
}

/** A stable number from a string, for seeded choices. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Points covering a disc, roughly evenly, as metres east and north of its middle. */
function disc(radiusM: number, n: number): [number, number][] {
  if (n <= 1) return [[0, 0]];
  const out: [number, number][] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const r = radiusM * Math.sqrt((i + 0.5) / n);
    out.push([r * Math.cos(i * golden), r * Math.sin(i * golden)]);
  }
  return out;
}

// ------------------------------------------------------------- where they went

interface Been {
  pos: LatLon;
  t: number;
  /** They stopped here, so a hider's zone here would certainly have been noticed. */
  stopped: boolean;
}

/** The seekers' own journeys: each trip with when it was cut short, if it was. */
function journeys(actions: Action[], t: number): { trip: Trip; end: number }[] {
  const moves = actions.filter((a) => (a.type === "travel" || a.type === "place") && a.who === "seeker").sort((a, b) => a.at - b.at);
  return moves.flatMap((a, i) => (a.type === "travel" ? [{ trip: a.trip, end: Math.min(t, moves[i + 1]?.at ?? t) }] : []));
}

/** Where the seekers have been off transit since `from`. */
function placesBeen(s: SimState, actions: Action[], from: number, t: number, everyS = 60): Been[] {
  const out: Been[] = [];
  if (from <= hideEnd(s.config)) out.push({ pos: s.config.origin, t: hideEnd(s.config), stopped: true });
  for (const { trip, end } of journeys(actions, t)) {
    if (end < from) continue;
    for (const leg of trip.legs) {
      const [a, b] = [leg.path[0], leg.path[leg.path.length - 1]];
      if (leg.mode === "ride") {
        // Waiting on the platform and getting off.
        for (const p of [a, b]) if (p.t >= from && p.t <= end) out.push({ pos: p, t: p.t, stopped: false });
        continue;
      }
      for (let x = Math.max(from, a.t); x <= Math.min(end, b.t); x += everyS) out.push({ pos: tripPosition(trip, x).pos, t: x, stopped: false });
    }
    if (trip.arrive >= from && trip.arrive <= end) out.push({ pos: tripPosition(trip, trip.arrive).pos, t: trip.arrive, stopped: true });
  }
  return out;
}

// -------------------------------------------------------------------- belief

/** What the seekers think: a probability for each station. */
export interface Belief {
  places: Candidate[];
  p: Float64Array;
  /** Stations still worth considering. */
  left: number;
  /** How unsure they are, in bits. */
  bits: number;
}

export class ComputerSeeker {
  private base: { key: string; zones: Zone[]; places: Candidate[] } | null = null;
  private likelihoods = new Map<string, Float64Array>();
  private nearestTo = new Map<string, { index: Int32Array; dist: Float64Array }>();
  private believed: { key: string; ctx: SeekerContext; belief: Belief } | null = null;
  /** Rides on which asking about the line was considered. */
  private rides = new Set<string>();

  // ------------------------------------------------------------ when

  /**
   * When the seekers next do something by themselves: game seconds, possibly
   * already past, or null while they wait for something else (the hiding
   * period, or the hider's answer).
   */
  nextAt(s: SimState, t: number): number | null {
    const ph = phase(s, t);
    if (ph === "found" || ph === "hiding") return null;
    if (ph === "moving") return s.hider.moving && s.hider.moving.until > t ? s.hider.moving.until : null;
    const q = openQuestion(s);
    if (q?.status === "pending") return null;
    const trip = s.seeker.trip;
    const travelling = trip && t < trip.arrive;
    const uTurn = this.uTurn(s, t);
    if (uTurn) return uTurn.at;
    if (travelling) {
      if (s.endgameAt !== undefined && trip.depart < s.endgameAt && this.leavesZone(s, trip)) return s.endgameAt + LOOK_S;
      return this.lineAsk(s, trip, t);
    }
    // Everything they might be waiting on, whichever came last.
    // Dice before every step, doors that won't open: each decision takes longer.
    const slowed = activeCurses(s, t).reduce((m, c) => m + (SLOWS_MIN[c.key] ?? 0), 0) * (ph === "endgame" ? 15 : 60);
    const think = slowed + (ph === "endgame" ? LOOK_S : THINK_S * (0.7 + 0.8 * rng(s.config.seed ^ s.questions.length ^ (s.searches.length * 977))()));
    const since = Math.max(
      hideEnd(s.config),
      trip?.arrive ?? 0,
      s.frozenUntil ?? 0,
      s.hider.lastMove?.until ?? 0,
      ...s.questions.map((x) => (x.status === "travelling" ? 0 : (x.answeredAt ?? 0))),
      ...s.curses.map((c) => (c.clearedAt !== undefined && c.clearedAt > c.castAt ? c.clearedAt : 0)),
      ...s.searches.map((x) => x.at),
    );
    const chore = this.chore(s, t);
    if (chore) return Math.max(since, chore.at);
    if (q?.status === "travelling") return Math.max(since, q.askedAt) + 5;
    return since + think;
  }

  /** A curse that takes the seekers time to deal with, and when they will have done it. */
  private chore(s: SimState, t: number): { curse: CastCurse; at: number } | null {
    // They search on foot from here on, and need no more questions.
    if (s.endgameAt !== undefined) return null;
    for (const c of activeCurses(s, t)) {
      const info = curseOf(c);
      if (info.duration.kind !== "untilCleared" || info.duration.autoMin || c.key === BERMUDA || c.key === RAIL_TYCOON || c.key === "curse-the-u-turn") continue;
      // That one is dealt with by going somewhere else.
      if (c.key === WANDERER) continue;
      const trip = s.seeker.trip;
      const from = Math.max(c.castAt, trip && trip.arrive > c.castAt ? trip.arrive : 0);
      return { curse: c, at: from + choreMinutes(s, c) * 60 };
    }
    // Nothing to do but wait while transit is barred for a time.
    const b = blockingCurse(s, t, "transit");
    return b?.endsAt !== undefined ? { curse: b, at: b.endsAt } : null;
  }

  /** The U-Turn: off at the next stop. */
  private uTurn(s: SimState, t: number): { curse: CastCurse; at: number; off: LatLon | null } | null {
    const curse = activeCurses(s, t).find((c) => c.key === "curse-the-u-turn");
    if (!curse) return null;
    const ride = s.seeker.trip?.legs.find((l) => l.mode === "ride" && l.path[0].t <= curse.castAt && l.path[l.path.length - 1].t > curse.castAt);
    const stop = ride?.path.find((p) => p.t > curse.castAt);
    return stop ? { curse, at: stop.t, off: { lat: stop.lat, lon: stop.lon } } : { curse, at: curse.castAt + 60, off: null };
  }

  /** When to think about asking which line they are on, on this journey. */
  private lineAsk(s: SimState, trip: Trip, t: number): number | null {
    if (s.asked.includes("transit-line") || openQuestion(s) || s.endgameAt !== undefined) return null;
    for (const l of trip.legs) {
      const [a, b] = [l.path[0].t, l.path[l.path.length - 1].t];
      const at = Math.max(a + 30, a);
      if (l.mode === "ride" && b > t && b - at > 60 && !this.rides.has(`${trip.depart}:${a}`)) return at;
    }
    return null;
  }

  /** Whether the rest of a journey would take them out of the zone they have just found. */
  private leavesZone(s: SimState, trip: Trip): boolean {
    const end = tripPosition(trip, trip.arrive).pos;
    return !s.endgameFrom || haversine(end, s.endgameFrom) > zoneRadiusM(s) * 1.2 || trip.legs.some((l) => l.mode === "ride" && l.path[0].t >= s.endgameAt!);
  }

  // ------------------------------------------------------------ what

  /** What the seekers do at time t. Empty when it isn't time yet. */
  act(s: SimState, actions: Action[], ctx: SeekerContext, t: number): ActionBody[] {
    const due = this.nextAt(s, t);
    if (due === null || t < due || !ctx.zones.length) return [];
    const ok = (b: ActionBody) => step(s, { ...b, at: t, by: "seeker", id: `seeker-check-${t}` } as Action).error === null;
    const pos = positionOf(s, "seeker", t).pos;

    const uTurn = this.uTurn(s, t);
    if (uTurn) {
      const off: ActionBody[] = uTurn.off ? [{ type: "place", who: "seeker", pos: uTurn.off }] : [];
      return [...off.filter(ok), { type: "clearCurse", card: uTurn.curse.card }];
    }

    const trip = s.seeker.trip;
    if (trip && t < trip.arrive && s.endgameAt === undefined) return this.onTheWay(s, actions, ctx, trip, t);

    const chore = this.chore(s, t);
    if (chore && chore.curse.endsAt === undefined) {
      const clear: ActionBody = { type: "clearCurse", card: chore.curse.card };
      // Eggs crack and lemons drop, now and then.
      const lost = curseOf(chore.curse).bonus && !chore.curse.bonusMin && rng(s.config.seed ^ (chore.curse.card * 7919))() < 0.25;
      return lost ? [{ type: "curseBonus", card: chore.curse.card }, clear] : [clear];
    }

    if (hiddenSeconds(s, t) > GIVE_UP_H[s.config.size] * 3600) return [{ type: "giveUp" }];

    const q = openQuestion(s);
    const thermo = q?.status === "travelling" && q.question?.type === "thermometer" ? { q, from: q.question.from, distM: q.distanceM ?? 0 } : null;
    if (thermo && haversine(thermo.from, pos) >= thermo.distM * 0.98) return [{ type: "thermometerEnd", qid: thermo.q.id, to: pos }];

    // The Untethered Spirit shows them the hider.
    if (s.hider.untethered) return [this.go(s, ctx, pos, positionOf(s, "hider", t).pos, t)];

    const belief = this.belief(s, actions, ctx, t);
    if (s.endgameAt !== undefined) return [{ type: "travel", who: "seeker", trip: this.searchWalk(s, actions, ctx, belief, pos, t) }];

    const wanderer = activeCurses(s, t).find((c) => c.key === WANDERER);
    let apart = thermo ? { from: thermo.from, m: thermo.distM } : null;
    if (wanderer) {
      const from = this.whereAt(s, actions, wanderer.castAt);
      const m = sized(curseOf(wanderer).values![0], s.config.size) * MILE_M;
      if (haversine(from, pos) >= m) return [{ type: "clearCurse", card: wanderer.card }];
      apart ??= { from, m };
    }

    const next = this.bestTrip(s, ctx, belief, pos, t, apart);
    if (thermo) return [this.go(s, ctx, pos, next.to, t)];
    const menu = this.menu(s, ctx, t);
    const ask = this.bestQuestion(s, ctx, belief, menu, pos);
    if (ask && ask.rate > next.rate) {
      const body: ActionBody = { type: "ask", q: ask.item.make(pos, { id: questionId(s, t) }) };
      if (ok(body)) return [body];
    }
    const thermometer = this.thermometerFor(s, belief, menu, pos, next.to);
    if (thermometer) {
      const body: ActionBody = { type: "ask", q: thermometer.make(pos, { id: questionId(s, t) }) };
      if (ok(body)) return [body];
    }
    return [this.go(s, ctx, pos, next.to, t)];
  }

  /** Riding: is it worth asking whether this line stops at the hider's station? */
  private onTheWay(s: SimState, actions: Action[], ctx: SeekerContext, trip: Trip, t: number): ActionBody[] {
    const leg = trip.legs.find((l) => l.mode === "ride" && l.path[0].t <= t && l.path[l.path.length - 1].t > t);
    // A ride already over by now is past asking about, too.
    for (const l of trip.legs) if (l.mode === "ride" && l.path[0].t + 30 <= t) this.rides.add(`${trip.depart}:${l.path[0].t}`);
    if (!leg || leg.route === undefined) return [];
    const item = this.menu(s, ctx, t).find((m) => m.category === "transit-line");
    if (!item) return [];
    const r = ctx.tt.feed.routes[leg.route];
    const q = item.make(positionOf(s, "seeker", t).pos, { id: questionId(s, t), route: leg.route, routeName: r.shortName || r.longName || r.id });
    const belief = this.belief(s, actions, ctx, t);
    const yes = compileZoneQuestion(q.question!, ctx.sets);
    let p = 0;
    belief.places.forEach((c, i) => yes(c.station) && (p += belief.p[i]));
    return h2(p) > 0.4 ? [{ type: "ask", q }] : [];
  }

  private go(s: SimState, ctx: SeekerContext, from: LatLon, to: LatLon, t: number): ActionBody {
    const b = blockingCurse(s, t, "transit");
    return { type: "travel", who: "seeker", trip: b ? walkTrip(from, to, t, s.config.walk) : planTrip(ctx.tt, from, to, t, s.config.walk) };
  }

  /** Questions the seekers could ask now that the computer can make sense of (not photos or weather). */
  private menu(s: SimState, ctx: SeekerContext, t: number): MenuItem[] {
    return questionMenu(s.config.size, s.config.ruleset, ctx.sets, ctx.stationSet).filter(
      (m) =>
        m.category !== "photo" &&
        m.category !== "weather" &&
        (!s.asked.includes(m.template) || canAskAgain(s, t, m)) &&
        curseBlocksQuestion(s, t, m) === null,
    );
  }

  private whereAt(s: SimState, actions: Action[], t: number): LatLon {
    let pos = s.config.origin;
    for (const a of actions) {
      if (a.at > t || (a.type !== "travel" && a.type !== "place") || a.who !== "seeker") continue;
      pos = a.type === "place" ? a.pos : tripPosition(a.trip, t).pos;
    }
    return pos;
  }

  // ---------------------------------------------------------- belief

  /** Every station the hider might have chosen, with how likely each was before any question. */
  private candidates(s: SimState, ctx: SeekerContext): Candidate[] {
    const move = s.hider.lastMove;
    const key = `${s.config.id}|${move?.at ?? ""}`;
    if (this.base && this.base.key === key && this.base.zones === ctx.zones) return this.base.places;
    const feed = ctx.tt.feed;
    let reached: Set<number>;
    if (move) {
      // They told the seekers which station they left.
      const r = reach(ctx.tt, move.from, move.at, move.until, s.config.walk);
      reached = new Set(feed.stations.flatMap((_, i) => (r.stationArrival[i] <= move.until ? [i] : [])));
      reached.add(move.from.station);
    } else reached = new Set(ctx.zones.map((z) => z.station));
    const eligible = feed.stations.flatMap((_, i) => (s.config.zoneStations === "all" || isNonBusStation(feed, i) ? [i] : []));
    // With bus stops there are thousands: of the rest, only those a walk away matter.
    const all = eligible.length <= 3000;
    const near = all ? null : new PointIndex([...reached].map((i) => feed.stations[i]), 1500);
    const places: Candidate[] = [];
    for (const i of eligible) {
      const st = feed.stations[i];
      const prior = reached.has(i) ? 1 : 0.005;
      if (prior < 1 && near && near.nearest(st).dist > 1200) continue;
      places.push({ station: i, name: st.name, lat: st.lat, lon: st.lon, prior });
    }
    this.base = { key, zones: ctx.zones, places };
    this.likelihoods.clear();
    this.nearestTo.clear();
    return places;
  }

  /**
   * How well each station fits an answer: the share of its zone where that
   * answer would be true. The hider can shuffle about in the zone between
   * questions, so each answer is judged by itself.
   */
  private likelihood(s: SimState, ctx: SeekerContext, places: Candidate[], q: SimQuestion): Float64Array {
    const radius = zoneRadiusM(s);
    const key = `${q.id}|${q.answer}|${Math.round(radius)}`;
    const known = this.likelihoods.get(key);
    if (known) return known;
    const out = new Float64Array(places.length).fill(1);
    const question = { ...q.question!, answer: q.answer } as Question;
    try {
      if (isZoneQuestion(question)) {
        const pred = compileZoneQuestion(question, ctx.sets);
        places.forEach((c, i) => (out[i] = pred(c.station) ? 1 : 0));
      } else {
        const pred = compileQuestion(question, ctx.sets);
        const spots = disc(radius * 0.97, Math.max(1, Math.min(37, Math.floor(80_000 / Math.max(1, places.length)))));
        places.forEach((c, i) => {
          let hits = 0;
          for (const [e, n] of spots) if (pred(offset(c, e, n))) hits++;
          out[i] = hits / spots.length;
        });
      }
    } catch {
      // The places it asks about aren't loaded: it says nothing.
      return out;
    }
    for (let i = 0; i < out.length; i++) {
      // One of three answers may be the Trickster's lie.
      if (q.doubtful) out[i] = 0.7 * out[i] + 0.3 * (1 - out[i]);
      out[i] = Math.max(RULED_OUT, out[i]);
    }
    this.likelihoods.set(key, out);
    return out;
  }

  /** What the seekers can work out by time t. */
  belief(s: SimState, actions: Action[], ctx: SeekerContext, t: number): Belief {
    const answered = s.questions.filter((q) => q.status === "answered" && q.question && q.askedAt >= (s.hider.lastMove?.at ?? 0));
    const been = s.seeker.trip && t < s.seeker.trip.arrive ? Math.floor(t / 60) : s.seeker.trip?.arrive;
    const key = [s.config.id, s.hider.lastMove?.at, s.hider.zoneScale, s.endgameAt, been, ctx.sets.size, answered.map((q) => q.id + q.answer)].join("|");
    if (this.believed?.key === key && this.believed.ctx.zones === ctx.zones && this.believed.ctx.sets === ctx.sets) return this.believed.belief;
    const places = this.candidates(s, ctx);
    const p = Float64Array.from(places, (c) => c.prior);
    for (const q of answered) {
      const l = this.likelihood(s, ctx, places, q);
      for (let i = 0; i < p.length; i++) p[i] *= l[i];
    }
    const radius = zoneRadiusM(s);
    if (s.endgameAt !== undefined && s.endgameFrom) {
      for (let i = 0; i < p.length; i++) if (haversine(places[i], s.endgameFrom) > radius * 1.02) p[i] *= VISITED * VISITED;
    } else {
      // Off transit in the hider's zone the endgame starts, so they aren't anywhere already walked through.
      const factor = new Float64Array(places.length).fill(1);
      for (const b of placesBeen(s, actions, s.hider.lastMove?.until ?? hideEnd(s.config), t))
        for (let i = 0; i < p.length; i++) if (haversine(places[i], b.pos) <= radius * 0.98) factor[i] = Math.min(factor[i], b.stopped ? VISITED : 0.02);
      for (let i = 0; i < p.length; i++) p[i] *= factor[i];
    }
    normalise(p);
    const top = p.reduce((m, x) => Math.max(m, x), 0);
    const belief = { places, p, left: p.reduce((n, x) => n + (x >= top * 0.02 ? 1 : 0), 0), bits: entropy(p) };
    this.believed = { key, ctx: { ...ctx }, belief };
    return belief;
  }

  /** The nearest place of each kind to every station, looked up once. */
  private nearest(set: FeatureSet, places: Candidate[]) {
    const known = this.nearestTo.get(set.key);
    // Places can load part way through a game.
    if (known && this.nearestSets.get(set.key) === set) return known;
    const index = new Int32Array(places.length);
    const dist = new Float64Array(places.length);
    places.forEach((c, i) => {
      const n = set.index.nearest(c);
      index[i] = n.index;
      dist[i] = n.dist;
    });
    const out = { index, dist };
    this.nearestTo.set(set.key, out);
    this.nearestSets.set(set.key, set);
    return out;
  }
  private nearestSets = new Map<string, FeatureSet>();

  // ------------------------------------------------------- questions

  /** How much an answer would tell the seekers, in bits, and how likely a "yes" is. */
  private worth(s: SimState, ctx: SeekerContext, b: Belief, q: Question): { bits: number; yes: number } {
    const { places, p } = b;
    const radius = zoneRadiusM(s);
    let yes = 0;
    // What the answer wouldn't settle: zones it cuts through.
    let blur = 0;
    const share = (i: number, f: number) => {
      yes += p[i] * f;
      if (f > 0 && f < 1) blur += p[i] * h2(f);
    };
    switch (q.type) {
      case "radar":
        for (let i = 0; i < p.length; i++) share(i, clamp((q.radiusM - haversine(places[i], q.seeker) + radius) / (2 * radius)));
        break;
      case "thermometer": {
        const d = haversine(q.from, q.to);
        if (d < 1) return { bits: 0, yes: 0 };
        for (let i = 0; i < p.length; i++) {
          const past = (haversine(places[i], q.from) ** 2 - haversine(places[i], q.to) ** 2) / (2 * d);
          share(i, clamp((past + radius) / (2 * radius)));
        }
        break;
      }
      case "measuring": {
        const set = ctx.sets.get(q.subject);
        if (!set) return { bits: 0, yes: 0 };
        const mine = set.index.nearest(q.seeker).dist;
        const { dist } = this.nearest(set, places);
        for (let i = 0; i < p.length; i++) share(i, clamp((mine - dist[i] + radius) / (2 * radius)));
        break;
      }
      case "matching": {
        const set = ctx.sets.get(q.subject);
        if (!set) return { bits: 0, yes: 0 };
        if (isZoneQuestion(q)) {
          const same = compileZoneQuestion({ ...q, answer: "yes" }, ctx.sets);
          for (let i = 0; i < p.length; i++) share(i, same(places[i].station) ? 1 : 0);
          break;
        }
        const mine = set.index.nearest(q.seeker).index;
        const { index } = this.nearest(set, places);
        for (let i = 0; i < p.length; i++) share(i, index[i] === mine ? 1 : 0);
        break;
      }
      case "tentacles": {
        const set = ctx.sets.get(q.subject);
        const inReach = set?.index.within(q.seeker, q.radiusM) ?? [];
        if (!set || !inReach.length) return { bits: 0, yes: 0 };
        const sums = new Map<number, number>();
        let out = 0;
        for (let i = 0; i < p.length; i++) {
          if (haversine(places[i], q.seeker) > q.radiusM) out += p[i];
          else {
            const k = set.index.nearestAmong(places[i], inReach).index;
            sums.set(k, (sums.get(k) ?? 0) + p[i]);
          }
        }
        return { bits: entropy([out, ...sums.values()]), yes: 1 - out };
      }
      default:
        return { bits: 0, yes: 0 };
    }
    return { bits: Math.max(0, h2(Math.min(1, yes)) - blur), yes };
  }

  /** The question that tells most for the time it takes and the cards it hands over. */
  private bestQuestion(s: SimState, ctx: SeekerContext, b: Belief, menu: MenuItem[], pos: LatLon, needsTravel = false): { item: MenuItem; bits: number; rate: number } | null {
    const lost = activeCurses(s).some((c) => c.key === BERMUDA);
    let best: { item: MenuItem; bits: number; rate: number } | null = null;
    for (const item of menu) {
      if (item.category === "transit-line" || (item.category === "thermometer" && !needsTravel)) continue;
      const q = item.make(pos, { id: "worth" }).question;
      if (!q) continue;
      const w = this.worth(s, ctx, b, q);
      // Any hit lifts the Bermuda Triangle.
      const bits = w.bits + (lost ? 0.4 * w.yes : 0);
      if (bits < 0.08) continue;
      const rate = bits / this.cost(s, item, w.yes);
      if (!best || rate > best.rate) best = { item, bits, rate };
    }
    return best;
  }

  /** Seconds a question costs: the wait, plus what the hider's new cards are worth. */
  private cost(s: SimState, item: MenuItem, yes: number): number {
    const cards = (hit: boolean) => {
      const r = drawRule(s.config.ruleset, item.category, hit);
      return 110 * r.keep + 15 * r.draw;
    };
    return 130 + yes * cards(true) + (1 - yes) * cards(false);
  }

  /** A thermometer that this journey would answer for free, if it tells enough. */
  private thermometerFor(s: SimState, b: Belief, menu: MenuItem[], from: LatLon, to: LatLon): MenuItem | null {
    const d = haversine(from, to);
    const fits = menu.filter((m) => m.category === "thermometer" && m.distanceM! <= d);
    if (!fits.length) return null;
    const w = this.worth(s, { sets: new Map() } as unknown as SeekerContext, b, { type: "thermometer", from, to, answer: "hotter" });
    // Keep the shorter ones for shorter journeys.
    return w.bits > 0.5 ? fits.reduce((a, m) => (m.distanceM! > a.distanceM! ? m : a)) : null;
  }

  // ---------------------------------------------------------- travel

  /** Where to go next: somewhere likely, not far, and good for asking from. */
  private bestTrip(s: SimState, ctx: SeekerContext, b: Belief, pos: LatLon, t: number, apart: { from: LatLon; m: number } | null): { to: LatLon; rate: number } {
    const { places, p } = b;
    const radius = zoneRadiusM(s);
    const r = reach(ctx.tt, pos, t, t + 4 * 3600, s.config.walk);
    const arrive = (i: number) => Math.min(r.stationArrival[places[i].station], t + walkSeconds(haversine(pos, places[i]), s.config.walk));
    const usable = places.flatMap((c, i) => (haversine(c, pos) > radius * 0.5 && (!apart || haversine(c, apart.from) >= apart.m) ? [i] : []));
    if (!usable.length) {
      // Nowhere far enough: head straight out.
      const out = apart ? { lat: 2 * pos.lat - apart.from.lat, lon: 2 * pos.lon - apart.from.lon } : null;
      return { to: apart && out && haversine(pos, apart.from) > 50 ? out : offset(pos, 0, (apart?.m ?? 1000) * 1.1), rate: 0 };
    }
    const chance = (i: number) => p[i] / (arrive(i) - t + 240);
    const byChance = [...usable].sort((x, y) => chance(y) - chance(x) || x - y);
    // The likeliest for the time, plus a spread of others that might be better places to ask from.
    const rand = rng(s.config.seed ^ Math.floor(t));
    const tries = new Set(byChance.slice(0, 16));
    let sum = 0;
    const cumulative = usable.map((i) => (sum += p[i]));
    for (let k = 0; k < 10 && sum > 0; k++) {
      const x = rand() * sum;
      tries.add(usable[cumulative.findIndex((c) => c >= x)] ?? usable[0]);
    }
    const menu = this.menu(s, ctx, t).filter((m) => m.category !== "transit-line" && m.category !== "thermometer");
    let best = { to: places[byChance[0]] as LatLon, rate: -1 };
    for (const i of tries) {
      if (!Number.isFinite(arrive(i))) continue;
      let here = 0;
      for (let j = 0; j < p.length; j++) if (Math.abs(places[j].lat - places[i].lat) < 0.02 && haversine(places[j], places[i]) <= radius) here += p[j];
      const ask = this.bestQuestion(s, ctx, b, menu, places[i]);
      const value = here * (b.bits + 2) + 0.5 * (ask?.bits ?? 0);
      const rate = value / (arrive(i) - t + 60);
      if (rate > best.rate) best = { to: places[i], rate };
    }
    return { to: { lat: best.to.lat, lon: best.to.lon }, rate: best.rate };
  }

  // --------------------------------------------------------- endgame

  /** In the zone: walk to the spot that is likeliest to find the hider, or to say most about where they are. */
  private searchWalk(s: SimState, actions: Action[], ctx: SeekerContext, b: Belief, pos: LatLon, t: number): Trip {
    const radius = zoneRadiusM(s);
    const found = s.config.foundRadiusM;
    const from = s.endgameFrom ?? pos;
    // Every patch of ground in the zones they might have walked into, in metres east and north of there.
    const flat = new LocalProjection(from.lat);
    const metres = (x: LatLon) => ({ e: flat.x(x.lon - from.lon), n: flat.y(x.lat - from.lat) });
    const near = b.places.flatMap((c, i) => (haversine(c, from) <= radius * 1.02 && b.p[i] > 0.001 ? [{ ...metres(c), r: radius, w: b.p[i] }] : []));
    if (!near.length) near.push({ e: 0, n: 0, r: radius * 2, w: 1 });
    const spots: { e: number; n: number; w: number; pos: LatLon }[] = [];
    const gap = found * 0.9;
    const reachM = Math.max(...near.map((z) => Math.hypot(z.e, z.n) + z.r));
    for (let e = -reachM; e <= reachM; e += gap)
      for (let n = -reachM; n <= reachM; n += gap) {
        let w = 0;
        for (const z of near) if (Math.hypot(e - z.e, n - z.n) <= z.r) w += z.w;
        if (w > 0) spots.push({ e, n, w, pos: offset(from, e, n) });
      }

    for (const q of s.questions) {
      if (q.status !== "answered" || !q.question || q.doubtful || isZoneQuestion(q.question) || q.askedAt < (s.hider.lastMove?.at ?? 0)) continue;
      try {
        const pred = compileQuestion({ ...q.question, answer: q.answer } as Question, ctx.sets);
        // Before the endgame the hider may have been somewhere else in the zone.
        const miss = (q.answeredAt ?? 0) >= s.endgameAt! ? 0.001 : 0.25;
        for (const x of spots) if (!pred(x.pos)) x.w *= miss;
      } catch {
        // Places not loaded.
      }
    }
    const looks = s.searches.filter((x) => x.at >= s.endgameAt!).map((x) => ({ ...metres(x.pos), said: heat(x.distM) }));
    for (const l of looks) for (const x of spots) x.w *= warmth(Math.hypot(x.e - l.e, x.n - l.n), l.said);
    // Anyone they had walked past would have been found.
    for (const w of placesBeen(s, actions, s.endgameAt!, t, 15).map((x) => metres(x.pos))) for (const x of spots) if (Math.hypot(x.e - w.e, x.n - w.n) < found * 0.7) x.w *= 0.02;

    const total = spots.reduce((a, x) => a + x.w, 0) || 1;
    for (const x of spots) x.w /= total;
    const sorted = [...spots].sort((a, c) => c.w - a.w);
    const every = Math.ceil(sorted.length / 50);
    const options = sorted.filter((_, i) => i < 40 || i % every === 0);
    // The middle of what is left is often the best place to stand.
    const mid = { e: spots.reduce((a, x) => a + x.w * x.e, 0), n: spots.reduce((a, x) => a + x.w * x.n, 0) };
    options.push({ ...mid, w: 0, pos: offset(from, mid.e, mid.n) });
    const me = metres(pos);
    const likely = sorted.filter((x) => x.w > 1e-7);
    const before = entropy(likely.map((x) => x.w));
    let best: { to: LatLon; score: number } | null = null;
    for (const o of options) {
      const d = Math.hypot(o.e - me.e, o.n - me.n);
      if (d < 8 || looks.some((x) => Math.hypot(x.e - o.e, x.n - o.n) < 8)) continue;
      // How the answer would divide what is left: found, boiling, hot, warm, cold.
      const mass = [0, 0, 0, 0, 0];
      const bits = [0, 0, 0, 0, 0];
      for (const x of likely) {
        const m = Math.hypot(x.e - o.e, x.n - o.n);
        const k = m <= found ? 0 : 1 + HEATS.indexOf(heat(m));
        mass[k] += x.w;
        bits[k] -= x.w * LOG2(x.w);
      }
      let after = 0;
      for (let k = 1; k < mass.length; k++) if (mass[k] > 0) after += bits[k] + mass[k] * LOG2(mass[k]);
      const score = (before - after + 2 * mass[0]) / (walkSeconds(d, s.config.walk) + 40);
      if (!best || score > best.score) best = { to: o.pos, score };
    }
    const to = best?.to ?? offset(pos, 60 * Math.cos(t), 60 * Math.sin(t));
    return haversine(pos, to) > 3000 ? planTrip(ctx.tt, pos, to, t, s.config.walk) : walkTrip(pos, to, t, s.config.walk);
  }
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));

const HEATS: Heat[] = ["boiling", "hot", "warm", "cold"];
const BANDS: Record<Heat, [number, number]> = { boiling: [0, 60], hot: [60, 120], warm: [120, 250], cold: [250, Infinity] };
/** How well a spot this far from a search fits how warm it was. Spots stand for a patch of ground, so the edges are soft. */
function warmth(d: number, said: Heat): number {
  const [lo, hi] = BANDS[said];
  return d >= lo && d <= hi ? 1 : d >= lo - 20 && d <= hi + 20 ? 0.4 : 0.001;
}

const WANDERER = "curse-blind-wanderer";

/** Rough minutes a curse's task would take two people on the street. */
const CHORE_MIN: Record<string, number> = {
  "curse-bridge-troll": 8,
  "curse-cairn": 10,
  "curse-distant-cuisine": 12,
  "curse-egg-partner": 10,
  "curse-endless-tumble": 6,
  "curse-hidden-hangman": 5,
  "curse-impressionable-consumer": 12,
  "curse-labyrinth": 6,
  "curse-lemon-phylactery": 12,
  "curse-luxury-car": 5,
  "curse-ransom-note": 12,
  "curse-the-bird-guide": 10,
  "curse-the-unguided-tourist": 10,
  "curse-water-weight": 8,
  "curse-zoologist": 8,
  "curse-post-office": 20,
  "curse-strider": 25,
  "curse-viral-moment": 15,
  "curse-snack-zone": 15,
};
/** Minutes this curse holds the computer up. A person would find some harder than others, so it varies. */
export function choreMinutes(s: SimState, c: CastCurse): number {
  const luck = 0.7 + 0.8 * rng(s.config.seed ^ (c.card * 104729) ^ Math.floor(c.castAt))();
  if (c.key === "curse-mediocre-travel-agent") return luck * 8 + sized(curseOf(c).values![1], s.config.size);
  if (c.key === "curse-curious-explorer") return luck * 8 + sized([10, 20, 30], s.config.size);
  return luck * (CHORE_MIN[c.key] ?? 10);
}

const questionId = (s: SimState, t: number) => `s${hash(`${s.config.id}|${s.questions.length}|${Math.floor(t * 1000)}`).toString(36)}-${s.questions.length}`;

/** Curses that slow the computer down for as long as they last: rough extra minutes each time it decides what to do. */
export const SLOWS_MIN: Record<string, number> = {
  "curse-gambler-s-feet": 4,
  "curse-jammed-door": 5,
  "curse-right-turn": 3,
  "curse-impenetrable-fog": 4,
};

/** Curses about hands, voices, phones and stamina, which mean nothing to a computer. */
export const COMPUTER_IGNORES = new Set([
  "curse-express-route",
  "curse-non-dominant-hand",
  "curse-shark",
  "curse-runner",
  "curse-long-shot",
  "curse-data-leak",
  "curse-zipped-lip",
  "curse-passenger-princess",
  "curse-landline",
  "curse-seabird",
  "curse-thirsty-toad",
  "curse-hoarfrost",
  "curse-rochambeau",
]);

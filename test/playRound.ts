import type { Zone } from "../src/core/candidates";
import type { FeatureSet } from "../src/core/features";
import { haversine, type LatLon } from "../src/core/geo";
import { botCardActions, botCardPlays, computeAnswer, nearestZone, type BotContext } from "../src/core/sim/bot";
import {
  hideEnd,
  openQuestion,
  phase,
  positionOf,
  railDue,
  replay,
  step,
  trapsReached,
  zoneRadiusM,
  type Action,
  type ActionBody,
  type SimConfig,
  type SimState,
} from "../src/core/sim/game";
import { questionMenu } from "../src/core/sim/menu";
import { meeting, passesWithin } from "../src/core/sim/pace";
import { ComputerSeeker, type SeekerContext } from "../src/core/sim/seeker";
import { planTrip } from "../src/core/sim/travel";

export interface Round {
  s: SimState;
  actions: Action[];
  t: number;
  /** Rejected seeker actions: the computer should never try what the rules refuse. */
  refused: string[];
  /** Slowest single decision, real milliseconds. */
  slowest: number;
}

/**
 * Play a whole round without a browser: a hider who goes to `spot`, answers
 * truthfully and plays cards as the computer hider would, against the
 * computer seekers. `onStep` can add actions of its own.
 */
export function playRound(
  config: SimConfig,
  ctx: SeekerContext & { sets: Map<string, FeatureSet>; zones: Zone[] },
  spot: LatLon,
  opts: { cards?: boolean; maxH?: number; onStep?: (s: SimState, t: number, act: (b: ActionBody, by: Action["by"]) => string | null) => void } = {},
): Round {
  const actions: Action[] = [];
  let s = replay(config, []);
  let t = config.startTime;
  let n = 0;
  const refused: string[] = [];
  const act = (b: ActionBody, by: Action["by"]): string | null => {
    const last = actions[actions.length - 1]?.at ?? -Infinity;
    t = Math.max(t, last + 0.001);
    const a = { ...b, at: t, by, id: `${String(n++).padStart(6, "0")}` } as Action;
    const r = step(s, a);
    if (r.error) {
      if (by === "seeker") refused.push(`${b.type}: ${r.error}`);
      return r.error;
    }
    s = r.state;
    actions.push(a);
    return null;
  };
  act({ type: "travel", who: "hider", trip: planTrip(ctx.tt, config.origin, spot, t, config.walk) }, "hider");
  t = hideEnd(config);
  act({ type: "lockZone", zone: nearestZone(positionOf(s, "hider", t).pos, ctx.zones)! }, "system");
  const seeker = new ComputerSeeker();
  const bot: BotContext = { ...ctx, difficulty: null };
  let slowest = 0;
  const end = t + (opts.maxH ?? 24) * 3600;
  while (t < end && s.foundAt === undefined) {
    const from = t;
    const q = openQuestion(s);
    const trip = s.seeker.trip;
    const ahead = [t + 60, seeker.nextAt(s, t), trip?.arrive, meeting(s, t), q?.status === "pending" ? q.askedAt + 90 : null].filter((x): x is number => typeof x === "number" && x > t);
    const due = seeker.nextAt(s, t);
    if (due === null || due > t) t = Math.min(...ahead);
    const here = positionOf(s, "seeker", t);
    if (phase(s, t) === "seeking" && !here.riding && haversine(here.pos, s.hider.zone!) <= zoneRadiusM(s)) act({ type: "endgame" }, "system");
    const ph = phase(s, t);
    if (ph === "seeking" || ph === "endgame") {
      const hider = positionOf(s, "hider", t).pos;
      const met = trip && from < trip.arrive ? passesWithin(trip, hider, from, t, config.foundRadiusM) : null;
      if (met) act({ type: "search", pos: met }, "seeker");
      else if (ph === "endgame" && trip && t >= trip.arrive && !s.searches.some((x) => x.at >= trip.arrive)) act({ type: "search", pos: here.pos }, "seeker");
    }
    if (s.foundAt !== undefined) break;
    for (const x of trapsReached(s, t)) act({ type: "springTrap", card: x.card }, "system");
    for (const c of railDue(s, t)) act({ type: "railStop", card: c.card }, "system");
    opts.onStep?.(s, t, act);
    for (const a of botCardActions(s)) act(a, "hider");
    if (opts.cards) for (const a of botCardPlays(s, bot, t, questionMenu(config.size, config.ruleset, ctx.sets, ctx.stationSet))) act(a, "hider");
    const open = openQuestion(s);
    if (open?.status === "pending" && t >= open.askedAt + 90) act({ type: "answer", qid: open.id, answer: computeAnswer(s, open.question!, t, ctx.sets) ?? null }, "hider");
    const start = performance.now();
    const next = seeker.act(s, actions, ctx, t);
    slowest = Math.max(slowest, performance.now() - start);
    for (const a of next) if (act(a, "seeker")) break;
  }
  return { s, actions, t, refused, slowest };
}

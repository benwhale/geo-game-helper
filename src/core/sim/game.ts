import type { GameSize, Ruleset } from "../game";
import { haversine, MILE_M, type LatLon } from "../geo";
import type { Question } from "../questions";
import type { WalkOptions } from "../router";
import {
  answerLimitMin,
  CARD_BY_KEY,
  drawRule,
  fullDeck,
  MOVE_MIN,
  POWERUPS,
  rng,
  shuffle,
  type Category,
} from "./cards";
import { CURSE_BY_KEY, curseText, sized, spottyCategories, type CurseInfo } from "./curses";
import { tripPosition, type Trip } from "./travel";

/**
 * A simulated Hide + Seek round, kept as a config plus an ordered list of
 * actions. Every client rebuilds the same state by replaying the actions,
 * so the game can be saved, exported, or shared between two browsers just
 * by exchanging actions. Nothing here touches the network or the DOM.
 */
export interface SimConfig {
  id: string;
  seed: number;
  size: GameSize;
  ruleset: Ruleset;
  /** Service date, YYYYMMDD. */
  date: string;
  /** Hider leaves, seconds after midnight. */
  startTime: number;
  hidingMin: number;
  zoneRadiusM: number;
  origin: LatLon;
  zoneStations: "all" | "non-bus";
  /** Who plays the hider. */
  hider: "computer" | "human";
  /** A search this close to the hider's spot finds them. */
  foundRadiusM: number;
  walk: WalkOptions;
}

export type Role = "hider" | "seeker";

export interface SimZone extends LatLon {
  station: number;
  name: string;
}

export interface AskedQuestion {
  id: string;
  category: Category;
  /** Each template ("radar:8046", "matching:museum") can be asked once. */
  template: string;
  label: string;
  /** For computable questions: the question with a placeholder answer. */
  question?: Question;
  /** For photo questions: what to photograph. */
  photo?: string;
  /** For thermometers: how far the seekers must travel, metres. */
  distanceM?: number;
}

export interface PhotoAnswer {
  /** Image as a data: URL or a web URL. */
  image?: string;
  note?: string;
  /**
   * Where the image came from, when it isn't the hider's own. The title
   * and link can name the place, so seekers only see them after the round.
   */
  credit?: { title: string; url: string; author?: string; license?: string };
}

export type SimQuestionStatus = "travelling" | "pending" | "answered" | "vetoed" | "randomized";

export interface SimQuestion extends AskedQuestion {
  askedAt: number;
  status: SimQuestionStatus;
  deadline?: number;
  answeredAt?: number;
  answer?: string | null;
  /** Hider's own reading for weather questions. */
  hiderValue?: number;
  photoAnswer?: PhotoAnswer;
}

export type ActionBody =
  | { type: "clock"; speed: number; paused: boolean; anchorReal: number }
  | { type: "travel"; who: Role; trip: Trip }
  | { type: "place"; who: Role; pos: LatLon }
  | { type: "lockZone"; zone: SimZone }
  | { type: "ask"; q: AskedQuestion }
  | { type: "thermometerEnd"; qid: string; to: LatLon }
  | { type: "answer"; qid: string; answer: string | null; hiderValue?: number; photo?: PhotoAnswer }
  | { type: "veto"; qid: string; card: number }
  | { type: "randomize"; qid: string; card: number; replacement: AskedQuestion }
  | { type: "keep"; cards: number[] }
  | { type: "discard"; cards: number[] }
  | { type: "play"; card: number; as?: number; discard?: number[]; ban?: { template: string; category: Category; label: string }[] }
  | { type: "clearCurse"; card: number }
  /** The hider claims a curse's bonus (egg cracked, lemon dropped...). */
  | { type: "curseBonus"; card: number }
  | { type: "moveDone"; zone: SimZone }
  | { type: "endgame" }
  | { type: "search"; pos: LatLon }
  /** The seekers stop the round without finding the hider. */
  | { type: "giveUp" };

export type Action = ActionBody & {
  /** Unique id, also the tie-break for ordering. */
  id: string;
  /** Game time the action happened, seconds after midnight. */
  at: number;
  by: Role | "system";
};

export interface Traveller {
  /** Position when the current trip started (or when placed). */
  pos: LatLon;
  trip: Trip | null;
}

export interface LogEntry {
  at: number;
  /** Who can see it: the hider only, or everyone. */
  visible: "all" | "hider";
  text: string;
}

export interface SimState {
  config: SimConfig;
  clock: { anchorGame: number; anchorReal: number; speed: number; paused: boolean };
  hider: Traveller & {
    zone: SimZone | null;
    hand: number[];
    maxHand: number;
    /** Draws waiting for the hider to choose what to keep, oldest first. */
    pendingDraws: { cards: number[]; keep: number }[];
    /** A Move in progress: the seekers are frozen from since until until (the card's fixed time). */
    moving: { since: number; until: number } | null;
    pausedS: number;
  };
  seeker: Traveller;
  deck: number[];
  discardPile: number[];
  reshuffles: number;
  questions: SimQuestion[];
  asked: string[];
  curses: CastCurse[];
  /** Questions banned by the Curse of the Drained Brain. */
  banned: { template: string; label: string }[];
  /** The next question asked at or after this time earns the hider nothing (Impressionable Consumer). */
  freeFrom: number | null;
  endgameAt?: number;
  /** When the round ended: the hider was found, or the seekers gave up. */
  foundAt?: number;
  /** The seekers gave up instead of finding the hider. */
  gaveUp?: boolean;
  searches: { at: number; pos: LatLon; distM: number }[];
  log: LogEntry[];
  /** Actions the rules did not allow, with the reason (for debugging). */
  rejected: { id: string; reason: string }[];
}

export interface CastCurse {
  card: number;
  /** The curse played (a Duplicate copies another card's curse). */
  key: string;
  castAt: number;
  clearedAt?: number;
  /** Timed curses end on their own. */
  endsAt?: number;
  /** Answers left for the Overflowing Chalice. */
  answersLeft?: number;
  /** Category disabled now (Spotty Memory). */
  disabled?: string;
  /** How many times Spotty Memory has rolled. */
  rolls?: number;
  /** Bonus minutes already awarded to the hider. */
  bonusMin?: number;
}

/** Only https: links, and https: or data:image/ images, come out of shared games. */
export function safeUrl(u: unknown, allowDataImage = false): string | undefined {
  if (typeof u !== "string") return undefined;
  if (allowDataImage && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(u)) return u;
  try {
    return new URL(u).protocol === "https:" ? u : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizePhoto(p: PhotoAnswer | undefined): PhotoAnswer | undefined {
  if (!p) return undefined;
  const url = safeUrl(p.credit?.url);
  return {
    image: safeUrl(p.image, true),
    note: typeof p.note === "string" ? p.note.slice(0, 500) : undefined,
    credit: url
      ? {
          title: String(p.credit?.title ?? "").slice(0, 200),
          url,
          author: p.credit?.author === undefined ? undefined : String(p.credit.author).slice(0, 120),
          license: p.credit?.license === undefined ? undefined : String(p.credit.license).slice(0, 40),
        }
      : undefined,
  };
}

export const hideEnd = (c: SimConfig) => c.startTime + c.hidingMin * 60;

export function cardName(id: number): string {
  const key = fullDeck()[id]?.key;
  return CARD_BY_KEY.get(key ?? "")?.name ?? `Card ${id}`;
}
const DECK = fullDeck();
export const cardType = (id: number) => CARD_BY_KEY.get(DECK[id]?.key ?? "")!;

export function initialState(config: SimConfig, realNow = 0): SimState {
  return {
    config,
    clock: { anchorGame: config.startTime, anchorReal: realNow, speed: 1, paused: true },
    hider: {
      pos: config.origin,
      trip: null,
      zone: null,
      hand: [],
      maxHand: 6,
      pendingDraws: [],
      moving: null,
      pausedS: 0,
    },
    seeker: { pos: config.origin, trip: null },
    deck: shuffle(
      DECK.map((c) => c.id),
      rng(config.seed),
    ),
    discardPile: [],
    reshuffles: 0,
    questions: [],
    asked: [],
    curses: [],
    banned: [],
    freeFrom: null,
    searches: [],
    log: [],
    rejected: [],
  };
}

/** Game time now, from the clock anchor and the real time in ms. */
export function gameNow(s: SimState, realNow: number): number {
  const c = s.clock;
  return c.paused ? c.anchorGame : c.anchorGame + ((realNow - c.anchorReal) / 1000) * c.speed;
}

export function positionOf(s: SimState, who: Role, t: number): { pos: LatLon; riding: boolean; route?: number; line?: string } {
  const tr = who === "hider" ? s.hider : s.seeker;
  if (!tr.trip) return { pos: tr.pos, riding: false };
  const { pos, leg } = tripPosition(tr.trip, t);
  return { pos, riding: leg?.mode === "ride", route: leg?.route, line: leg?.label };
}

export type Phase = "hiding" | "seeking" | "moving" | "endgame" | "found";

export function phase(s: SimState, t: number): Phase {
  if (s.foundAt !== undefined) return "found";
  if (s.endgameAt !== undefined) return "endgame";
  // The Move lasts its full time; past it, only until the hider has a zone again.
  if (s.hider.moving && (t < s.hider.moving.until || !s.hider.zone)) return "moving";
  if (!s.hider.zone || t < hideEnd(s.config)) return "hiding";
  return "seeking";
}

export const isPositive = (answer: string | null | undefined) =>
  answer === "yes" || answer === "hotter" || answer === "higher" || answer === "closer";

export function openQuestion(s: SimState): SimQuestion | undefined {
  return s.questions.find((q) => q.status === "pending" || q.status === "travelling");
}

export const curseOf = (c: CastCurse) => CURSE_BY_KEY.get(c.key)!;

/** Curses still in force at time t (all uncleared ones if t is left out). */
export function activeCurses(s: SimState, t?: number) {
  return s.curses.filter(
    (c) =>
      c.clearedAt === undefined &&
      (t === undefined || c.endsAt === undefined || t < c.endsAt) &&
      (c.answersLeft === undefined || c.answersLeft > 0),
  );
}

/** The active curse that stops the seekers asking (or riding), if any. */
export function blockingCurse(s: SimState, t: number, what: "questions" | "transit"): CastCurse | undefined {
  return activeCurses(s, t).find((c) => curseOf(c).blocks[what]);
}

/** Matching covers the transit line question, as in the home game. */
const curseCategory = (c: string) => (c === "transit-line" ? "matching" : c);

/** Why the seekers can't ask this question now because of a curse, or null. */
export function curseBlocksQuestion(s: SimState, t: number, q: { template: string; category: Category }): string | null {
  const b = blockingCurse(s, t, "questions");
  if (b) return `${curseOf(b).name} is active: do it, then mark it cleared, before asking.`;
  if (s.banned.some((x) => x.template === q.template)) return "That question is banned by the Curse of the Drained Brain.";
  for (const c of activeCurses(s, t)) {
    if (c.disabled && curseCategory(q.category) === c.disabled)
      return `Curse of Spotty Memory: ${c.disabled} questions are disabled until the next question.`;
    if (c.key === "curse-urban-explorer" && positionOf(s, "seeker", t).riding)
      return "Curse of the Urban Explorer: no questions on transit or in a station (platforms and station buildings too).";
  }
  return null;
}

/** Extra minutes from curse bonuses (egg cracked, lemon dropped...). */
export function curseBonusMin(s: SimState): number {
  return s.curses.reduce((a, c) => a + (c.bonusMin ?? 0), 0);
}

/** Die roll for a curse's casting cost or Spotty Memory, seeded so replays agree. */
function curseRoll(s: SimState, card: number, n: number): number {
  return 1 + Math.floor(rng(s.config.seed ^ (card * 2654435761) ^ (n * 40503))() * 6);
}

function rollSpotty(s: SimState, c: CastCurse) {
  const cats = spottyCategories(s.config.ruleset, s.config.size);
  // Roll a d6, rerolling numbers with no category (a six in small games).
  for (;;) {
    c.rolls = (c.rolls ?? 0) + 1;
    const r = curseRoll(s, c.card, c.rolls);
    if (r <= cats.length) {
      c.disabled = cats[r - 1];
      return;
    }
  }
}

/** Time bonus in minutes from the hider's hand (a Duplicate doubles the biggest). */
export function timeBonusMin(s: SimState): number {
  const mins = s.hider.hand
    .map((id) => cardType(id))
    .filter((c) => c.kind === "time")
    .map((c) => c.minutes![s.config.size])
    .sort((a, b) => b - a);
  const dups = s.hider.hand.filter((id) => cardType(id).key === POWERUPS.duplicate).length;
  let total = mins.reduce((a, b) => a + b, 0);
  for (let i = 0; i < dups && i < mins.length; i++) total += mins[i];
  return total;
}

/** Seconds the hider stayed hidden (excluding Move pauses), at time t or when found. */
export function hiddenSeconds(s: SimState, t: number): number {
  const end = s.foundAt ?? t;
  // pausedS already holds each Move's full time; take back the part still to come.
  const ahead = s.hider.moving ? Math.max(0, s.hider.moving.until - Math.max(end, s.hider.moving.since)) : 0;
  return Math.max(0, end - hideEnd(s.config) - s.hider.pausedS + ahead);
}

// ------------------------------------------------------------------ reducer

class Reject extends Error {}
const must = (cond: unknown, reason: string | null | undefined) => {
  if (!cond) throw new Reject(reason ?? "Not allowed");
};

function draw(s: SimState, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (s.deck.length === 0) {
      if (s.discardPile.length === 0) break;
      s.reshuffles++;
      s.deck = shuffle(s.discardPile, rng(s.config.seed + s.reshuffles * 7919));
      s.discardPile = [];
    }
    out.push(s.deck.shift()!);
  }
  return out;
}

function removeFromHand(s: SimState, ids: number[]) {
  for (const id of ids) {
    const i = s.hider.hand.indexOf(id);
    must(i >= 0, `${cardName(id)} is not in the hand`);
    s.hider.hand.splice(i, 1);
  }
}

function settle(tr: Traveller, t: number) {
  if (tr.trip) {
    tr.pos = tripPosition(tr.trip, t).pos;
    if (t >= tr.trip.arrive) tr.trip = null;
  }
}

function addQuestion(s: SimState, q: AskedQuestion, at: number) {
  const thermo = q.category === "thermometer" && q.question?.type === "thermometer";
  s.questions.push({
    ...q,
    askedAt: at,
    status: thermo ? "travelling" : "pending",
    deadline: thermo ? undefined : at + answerLimitMin(q.category, s.config.size) * 60,
  });
}

function castCurse(
  s: SimState,
  a: Extract<ActionBody, { type: "play" }>,
  info: CurseInfo,
  others: number[],
  t: number,
  ph: Phase,
  log: (text: string, visible?: LogEntry["visible"]) => void,
) {
  must(ph === "seeking" || ph === "endgame", "Curses are cast once the seekers are seeking");
  must(!(info.notInEndgame && ph === "endgame"), `${info.name} can't be cast in the endgame`);
  const blocker = info.blocks.questions ? blockingCurse(s, t, "questions") : undefined;
  const tBlocker = info.blocks.transit ? blockingCurse(s, t, "transit") : undefined;
  const b = blocker ?? tBlocker;
  must(!b, b && `Only one curse can stop the seekers at a time: wait until ${curseOf(b).name} is cleared`);
  // Casting cost.
  const cost = info.cost;
  let paid: number[] = [];
  const pick = (n: number, ok: (id: number) => boolean, what: string) => {
    const d = a.discard ?? [];
    must(d.length === n && d.every((c) => others.includes(c) && ok(c)), `Casting cost: tick ${what} to discard`);
    paid = d;
  };
  switch (cost.kind) {
    case "discard":
      pick(cost.n, () => true, cost.n === 1 ? "one other card" : `${cost.n} other cards`);
      break;
    case "discardPowerup":
      pick(1, (c) => cardType(c).kind === "powerup", "a power-up");
      break;
    case "discardTimeBonus":
      pick(1, (c) => cardType(c).kind === "time", "a time bonus");
      break;
    case "discardHand":
      paid = others;
      break;
    case "seekersAway": {
      const miles = sized(cost.miles, s.config.size);
      const d = haversine(positionOf(s, "seeker", t).pos, positionOf(s, "hider", t).pos);
      must(d >= miles * MILE_M, `Casting cost: the seekers must be at least ${miles} miles away (they are ${(d / MILE_M).toFixed(1)})`);
      break;
    }
    default:
      break;
  }
  if (info.key === "curse-drained-brain") {
    const ban = a.ban ?? [];
    must(ban.length === 3, "Choose three questions to ban");
    must(new Set(ban.map((q) => curseCategory(q.category))).size === 3, "The three questions must be in different categories");
    const open = openQuestion(s);
    must(!ban.some((q) => q.template === open?.template), "You can't ban the question just asked");
  }
  // A Duplicate stands in for the curse it copies; the copied card stays in hand.
  removeFromHand(s, [a.card, ...paid]);
  s.discardPile.push(...paid);
  if (paid.length) log(`Hider discarded ${paid.map(cardName).join(", ")} to cast ${info.name}`, "hider");
  if (cost.kind === "roll") {
    const r = curseRoll(s, a.card, 0);
    if (cost.failOn.includes(r)) {
      s.discardPile.push(a.card);
      log(`Hider cast ${info.name} and rolled a ${r}: no effect.`);
      return;
    }
    log(`Hider rolled a ${r} for ${info.name}.`, "hider");
  }
  const c: CastCurse = { card: a.card, key: info.key, castAt: t };
  if (info.duration.kind === "minutes") c.endsAt = t + sized(info.duration.min, s.config.size) * 60;
  if (info.duration.kind === "answers") c.answersLeft = info.duration.n;
  s.curses.push(c);
  const txt = curseText(info, s.config.size);
  log(`Hider cast ${info.name}: ${txt.text}`);
  if (cost.kind === "freeQuestion") s.freeFrom = t;
  if (info.key === "curse-drained-brain") {
    s.banned.push(...a.ban!.map((q) => ({ template: q.template, label: q.label })));
    log(`Banned for the rest of the run: ${a.ban!.map((q) => q.label).join(", ")}.`);
  }
  if (info.key === "curse-spotty-memory") {
    rollSpotty(s, c);
    log(`Curse of Spotty Memory: ${c.disabled} questions are disabled until the next question.`);
  }
}

function applyAction(s: SimState, a: Action): void {
  const t = a.at;
  const ph = phase(s, t);
  const log = (text: string, visible: LogEntry["visible"] = "all") => s.log.push({ at: t, text, visible });
  switch (a.type) {
    case "clock":
      s.clock = { anchorGame: t, anchorReal: a.anchorReal, speed: a.speed, paused: a.paused };
      return;
    case "travel":
    case "place": {
      const tr = a.who === "hider" ? s.hider : s.seeker;
      if (a.who === "seeker") {
        must(t >= hideEnd(s.config), "Seekers wait at the start until the hiding period ends");
        must(ph !== "moving", "Seekers must stay put while the hider moves");
        const tb = a.type === "travel" && a.trip.legs.some((l) => l.mode === "ride") ? blockingCurse(s, t, "transit") : undefined;
        must(!tb, tb && `${curseOf(tb).name} is active: no transit until it is cleared.`);
      } else {
        must(ph !== "endgame" && ph !== "found", "The hider can't move in the endgame");
        if (ph === "seeking") {
          const z = s.hider.zone!;
          must(a.type === "place" && haversine(a.pos, z) <= s.config.zoneRadiusM, "After hiding, stay inside your zone");
        }
      }
      settle(tr, t);
      if (a.type === "travel") {
        tr.trip = a.trip;
        log(`${a.who === "hider" ? "Hider" : "Seekers"} set off`, a.who === "hider" ? "hider" : "all");
      } else {
        tr.trip = null;
        tr.pos = a.pos;
      }
      return;
    }
    case "lockZone":
      if (s.hider.zone) return; // already locked (another client got there first)
      must(t >= hideEnd(s.config), "The hiding period has not ended");
      settle(s.hider, t);
      s.hider.trip = null;
      // Whoever is still on the way when time runs out stops at the station.
      if (haversine(s.hider.pos, a.zone) > s.config.zoneRadiusM) s.hider.pos = { lat: a.zone.lat, lon: a.zone.lon };
      s.hider.zone = a.zone;
      log(`Hiding period over. Hider's zone is ${a.zone.name}.`, "hider");
      log("Hiding period over. Seekers, go!");
      return;
    case "ask": {
      must(ph === "seeking" || ph === "endgame", "Questions can be asked once the hiding period is over");
      must(!openQuestion(s), "Wait for the answer to the last question first");
      must(!s.asked.includes(a.q.template), "That question has already been asked");
      const cursed = curseBlocksQuestion(s, t, a.q);
      must(!cursed, cursed);
      s.asked.push(a.q.template);
      addQuestion(s, a.q, t);
      log(`Seekers asked: ${a.q.label}`);
      for (const c of activeCurses(s, t))
        if (c.disabled) {
          rollSpotty(s, c);
          log(`Curse of Spotty Memory: ${c.disabled} questions are now disabled.`);
        }
      return;
    }
    case "thermometerEnd": {
      const q = s.questions.find((x) => x.id === a.qid);
      must(q && q.status === "travelling" && q.question?.type === "thermometer", "No thermometer in progress");
      const from = (q!.question as Extract<Question, { type: "thermometer" }>).from;
      must(haversine(from, a.to) >= (q!.distanceM ?? 0) * 0.98, "The seekers haven't travelled far enough yet");
      q!.question = { ...(q!.question as Extract<Question, { type: "thermometer" }>), to: a.to };
      q!.status = "pending";
      q!.deadline = t + answerLimitMin("thermometer", s.config.size) * 60;
      log("Seekers finished their thermometer");
      return;
    }
    case "answer": {
      const q = s.questions.find((x) => x.id === a.qid);
      must(q && q.status === "pending", "No such question waiting for an answer");
      q!.status = "answered";
      q!.answeredAt = t;
      q!.answer = a.answer;
      q!.hiderValue = a.hiderValue;
      q!.photoAnswer = sanitizePhoto(a.photo);
      log(`Hider answered ${q!.label}${q!.category === "photo" ? " with a photo" : `: ${a.answer ?? "not in reach"}`}`);
      const rule = drawRule(s.config.ruleset, q!.category, isPositive(a.answer));
      if (s.freeFrom !== null && q!.askedAt >= s.freeFrom) {
        s.freeFrom = null;
        log("Free question (Curse of the Impressionable Consumer): the hider draws nothing.", "hider");
        return;
      }
      const chalice = activeCurses(s, t).find((c) => c.answersLeft !== undefined);
      if (chalice) {
        chalice.answersLeft!--;
        rule.draw++;
      }
      const cards = draw(s, rule.draw);
      if (cards.length) s.hider.pendingDraws.push({ cards, keep: Math.min(rule.keep, cards.length) });
      return;
    }
    case "veto":
    case "randomize": {
      const q = s.questions.find((x) => x.id === a.qid);
      must(q && q.status === "pending", "No such question waiting for an answer");
      must(cardType(a.card)?.key === (a.type === "veto" ? POWERUPS.veto : POWERUPS.randomize), "Wrong card");
      removeFromHand(s, [a.card]);
      s.discardPile.push(a.card);
      q!.status = a.type === "veto" ? "vetoed" : "randomized";
      q!.answeredAt = t;
      if (a.type === "veto") {
        log(`Hider vetoed ${q!.label}`);
      } else {
        // A randomized question does not count as asked.
        s.asked = s.asked.filter((x) => x !== q!.template);
        must(!s.asked.includes(a.replacement.template), "Replacement already asked");
        s.asked.push(a.replacement.template);
        addQuestion(s, a.replacement, t);
        log(`Hider randomized ${q!.label}. New question: ${a.replacement.label}`);
      }
      return;
    }
    case "keep": {
      const d = s.hider.pendingDraws[0];
      must(d, "Nothing to keep");
      must(a.cards.length === d.keep && a.cards.every((c) => d.cards.includes(c)), `Keep exactly ${d.keep}`);
      s.hider.pendingDraws.shift();
      s.hider.hand.push(...a.cards);
      s.discardPile.push(...d.cards.filter((c) => !a.cards.includes(c)));
      log(`Hider kept ${a.cards.map(cardName).join(", ")}`, "hider");
      return;
    }
    case "discard":
      removeFromHand(s, a.cards);
      s.discardPile.push(...a.cards);
      log(`Hider discarded ${a.cards.map(cardName).join(", ")}`, "hider");
      return;
    case "play": {
      must(s.hider.hand.includes(a.card), "Card not in hand");
      let effect = cardType(a.card);
      if (effect.key === POWERUPS.duplicate) {
        must(a.as !== undefined && a.as !== a.card && s.hider.hand.includes(a.as), "Choose a card in hand to copy");
        effect = cardType(a.as!);
      }
      must(effect.kind !== "time", "Time bonuses can't be played");
      must(effect.key !== POWERUPS.veto && effect.key !== POWERUPS.randomize, "Play that on a question");
      const others = s.hider.hand.filter((c) => c !== a.card && c !== a.as);
      switch (effect.key) {
        case POWERUPS.discard1:
        case POWERUPS.discard2: {
          const n = effect.key === POWERUPS.discard1 ? 1 : 2;
          must(a.discard?.length === n && a.discard.every((c) => others.includes(c)), `Choose ${n} other card(s) to discard`);
          removeFromHand(s, [a.card, ...a.discard!]);
          s.discardPile.push(a.card, ...a.discard!);
          s.hider.hand.push(...draw(s, n + 1));
          break;
        }
        case POWERUPS.expand:
          removeFromHand(s, [a.card]);
          s.discardPile.push(a.card);
          s.hider.maxHand++;
          s.hider.hand.push(...draw(s, 1));
          break;
        case POWERUPS.move: {
          must(ph === "seeking" && s.hider.zone, "Move can only be played after hiding and before the endgame");
          const zone = s.hider.zone!;
          s.discardPile.push(...s.hider.hand);
          s.hider.hand = [];
          const until = t + sized(MOVE_MIN, s.config.size) * 60;
          s.hider.moving = { since: t, until };
          s.hider.pausedS += until - t;
          s.hider.zone = null;
          log(`Hider played Move and is changing zone. Their station was ${zone.name}. Seekers must wait.`);
          return;
        }
        default: {
          castCurse(s, a, effect.curse!, others, t, ph, log);
          return;
        }
      }
      log(`Hider played ${effect.name}`, "hider");
      return;
    }
    case "curseBonus": {
      const c = s.curses.find((x) => x.card === a.card);
      must(c, "That curse wasn't cast");
      const info = curseOf(c!);
      must(info.bonus, "That curse has no bonus");
      must(!c!.bonusMin, "Bonus already awarded");
      must(ph !== "found", "The round is over");
      c!.bonusMin = sized(info.bonus!.min, s.config.size);
      log(`${info.name}: the hider is awarded ${c!.bonusMin} minutes (${info.bonus!.when}).`);
      return;
    }
    case "clearCurse": {
      const c = s.curses.find((x) => x.card === a.card && x.clearedAt === undefined);
      must(c, "No such active curse");
      c!.clearedAt = t;
      if (!s.discardPile.includes(a.card)) s.discardPile.push(a.card);
      log(`Seekers cleared ${curseOf(c!).name}`);
      return;
    }
    case "moveDone":
      must(s.hider.moving && !s.hider.zone, "The hider is not moving");
      settle(s.hider, t);
      s.hider.trip = null;
      // The seekers stay frozen for the Move's full time even if the hider settles early.
      if (t >= s.hider.moving!.until) s.hider.moving = null;
      if (haversine(s.hider.pos, a.zone) > s.config.zoneRadiusM) s.hider.pos = { lat: a.zone.lat, lon: a.zone.lon };
      s.hider.zone = a.zone;
      log(`Hider's new zone is ${a.zone.name}.`, "hider");
      log("Hider has settled into a new zone. Seekers, carry on.");
      return;
    case "endgame":
      if (s.endgameAt !== undefined) return;
      must(ph === "seeking", "Not in the seeking phase");
      s.endgameAt = t;
      log("Seekers are in the hiding zone and off transit: endgame! The hider must stay put.");
      return;
    case "giveUp":
      must(ph === "seeking" || ph === "endgame", "The seekers can only give up while seeking");
      s.foundAt = t;
      s.gaveUp = true;
      log("Seekers gave up. The hider wins the round.");
      return;
    case "search": {
      must(ph === "seeking" || ph === "endgame", "Nothing to search for yet");
      const hiderPos = positionOf(s, "hider", t).pos;
      const distM = haversine(a.pos, hiderPos);
      s.searches.push({ at: t, pos: a.pos, distM });
      if (distM <= s.config.foundRadiusM) {
        s.foundAt = t;
        log("Seekers found the hider!");
      } else {
        log("Seekers searched a spot: nobody there.");
      }
      return;
    }
  }
}

export function compareActions(a: Action, b: Action): number {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Apply an action all or nothing: it runs on a copy, which replaces the
 * state only if every rule passed. Returns the rejection reason, if any.
 */
function applyAtomic(s: SimState, a: Action): { state: SimState; error: string | null } {
  const copy = structuredClone(s);
  try {
    applyAction(copy, a);
    return { state: copy, error: null };
  } catch (e) {
    // Malformed actions (from a damaged code or a peer) are rejected too.
    const reason = e instanceof Reject ? e.message : `Invalid action: ${(e as Error).message}`;
    s.rejected.push({ id: String(a.id), reason });
    return { state: s, error: reason };
  }
}

/** Rebuild the game state from its config and actions (sorted by time). */
export function replay(config: SimConfig, actions: Action[]): SimState {
  let s = initialState(config);
  for (const a of [...actions].sort(compareActions)) s = applyAtomic(s, a).state;
  return s;
}

/** Apply one more action on top of a state (must not be earlier than the last). */
export function step(s: SimState, a: Action): { state: SimState; error: string | null } {
  return applyAtomic(s, a);
}

/** Check an action against the rules without changing anything. */
export function validate(config: SimConfig, actions: Action[], a: Action): string | null {
  return step(replay(config, actions), a).error;
}

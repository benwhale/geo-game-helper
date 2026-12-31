import type { GameSize, Ruleset } from "../game";
import { haversine, MILE_M, type LatLon } from "../geo";
import type { Question } from "../questions";
import type { WalkOptions } from "../router";
import {
  answerLimitMin,
  CARD_BY_KEY,
  drawRule,
  fullDeck,
  KEY_BY_ID,
  MOVE_MIN,
  POWERUPS,
  rng,
  shuffle,
  type Category,
} from "./cards";
import { costsCards, CURSE_BY_KEY, curseText, sized, spottyCategories, type CurseInfo, type Sized } from "./curses";
import { DISCARD_ME, NOTHING, TIME_TRAP, TRAP_EVERY, TRAP_STEP } from "./expansion1";
import { BEHOLDER, BERMUDA, CONNOISSEUR, FORTUNA, POCKETWATCH, RAIL_TYCOON, SANDMAN } from "./expert";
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
  /** Who plays the seekers: a person unless this says otherwise. Only against a human hider. */
  seeker?: "computer" | "human";
  /** A search this close to the hider's spot finds them. */
  foundRadiusM: number;
  walk: WalkOptions;
  /** Expansion Pack Vol. 1 is shuffled into the deck. */
  expansion1?: boolean;
  /** Card ids dealt instead of the home game's 100 (the draft Expert deck). Expansion cards are added to these. */
  deck?: number[];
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

export type SimQuestionStatus = "travelling" | "pending" | "answered" | "vetoed" | "randomized" | "void";

export interface SimQuestion extends AskedQuestion {
  askedAt: number;
  status: SimQuestionStatus;
  deadline?: number;
  answeredAt?: number;
  answer?: string | null;
  /** Hider's own reading for weather questions. */
  hiderValue?: number;
  photoAnswer?: PhotoAnswer;
  /** Where the seekers were when they asked. */
  askedFrom?: LatLon;
  /** The Curse of the Chasm says to swap it: Randomize costs no card. */
  mustRandomize?: boolean;
  /** How many times over the reward is earned (the Soothsayer: 3 or 0). */
  rewards?: number;
  /** For a question Randomize swapped in: the id of the one first asked. */
  insteadOf?: string;
  /** Answered under the Curse of the Trickster, so it may be a lie. */
  doubtful?: boolean;
}

export type ActionBody =
  | {
      type: "clock";
      speed: number;
      paused: boolean;
      anchorReal: number;
      /** Run no further than this game time. */
      until?: number;
      /** A player pressed pause, as against the app stopping the clock for a pop-up. */
      held?: boolean;
    }
  | { type: "travel"; who: Role; trip: Trip }
  | { type: "place"; who: Role; pos: LatLon }
  | { type: "lockZone"; zone: SimZone }
  | { type: "ask"; q: AskedQuestion }
  | { type: "thermometerEnd"; qid: string; to: LatLon }
  | { type: "answer"; qid: string; answer: string | null; hiderValue?: number; photo?: PhotoAnswer; lie?: boolean; /** Roll for the reward (Fortuna). */ gamble?: boolean }
  | { type: "veto"; qid: string; card: number }
  /** No card when the Curse of the Chasm forces it. */
  | { type: "randomize"; qid: string; card?: number; replacement: AskedQuestion }
  /** The app couldn't answer for the computer (no photo or weather reading): the question is given back. */
  | { type: "void"; qid: string }
  | { type: "keep"; cards: number[] }
  | { type: "discard"; cards: number[] }
  | {
      type: "play";
      card: number;
      as?: number;
      discard?: number[];
      /** Questions chosen: three to ban (Drained Brain), or one secret one (Gilded Inquiry). */
      ban?: { template: string; category: Category; label: string }[];
      /** Cards chosen from the deck (Empty Mind). */
      pick?: number[];
      /** Question category chosen (Connoisseur). */
      category?: Category;
      /** Station for a Time Trap, and where its stops and platforms are. */
      zone?: SimZone;
      stops?: LatLon[];
    }
  /** The new order of the top of the deck, once the Prophet is paid for. */
  | { type: "reorder"; pick: number[] }
  /** The hider predicts the next question (Soothsayer). */
  | { type: "predict"; template: string; label: string }
  /** The seekers guess the hider's station (Long Shot). */
  | { type: "guessStation"; card: number; zone: SimZone }
  /** The seekers visited or passed through a trapped station. */
  | { type: "springTrap"; card: number }
  | { type: "clearCurse"; card: number }
  /** The seekers stopped at a station under the Rail Tycoon. By hand when the app isn't running their journey. */
  | { type: "railStop"; card: number; manual?: boolean }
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
  clock: { anchorGame: number; anchorReal: number; speed: number; paused: boolean; until?: number; held?: boolean };
  hider: Traveller & {
    zone: SimZone | null;
    hand: number[];
    maxHand: number;
    /** Draws waiting for the hider to choose what to keep, oldest first. */
    pendingDraws: { cards: number[]; keep: number }[];
    /** A Move in progress: the seekers are frozen from since until until (the card's fixed time). */
    moving: { since: number; until: number } | null;
    /** The last Move played: answers from before it no longer say where the hider is. */
    lastMove?: { at: number; until: number; from: SimZone };
    pausedS: number;
    /** Size of the zone against the usual radius (Tiny Home, Prosperous Home). */
    zoneScale: number;
    /** What time bonuses in hand are multiplied by (Tiny Home). */
    bonusScale: number;
    /** No more draws this round (Empty Mind). */
    noDraws: boolean;
    /** The Prophet is cast and the top ten cards still need an order. */
    reorder: boolean;
    /** Can move in the endgame, and the seekers see them (Untethered Spirit). */
    untethered: boolean;
  };
  seeker: Traveller;
  /** The seekers can't travel until then (Long Shot). */
  frozenUntil?: number;
  traps: TimeTrap[];
  /** Questions secretly chosen for the Gilded Inquiry. */
  gilded: { template: string; label: string }[];
  /** The hider's prediction of the next question (Soothsayer). */
  prediction: { template: string; label: string } | null;
  deck: number[];
  discardPile: number[];
  reshuffles: number;
  questions: SimQuestion[];
  asked: string[];
  curses: CastCurse[];
  /** Questions banned by the Curse of the Drained Brain. */
  banned: { template: string; label: string }[];
  /** The next question asked at or after this time earns the hider nothing (Impressionable Consumer, Gilded Inquiry): one each. */
  freeQuestions: { from: number; curse: string }[];
  endgameAt?: number;
  /** Where the seekers were then. */
  endgameFrom?: LatLon;
  /** When the round ended: the hider was found, or the seekers gave up. */
  foundAt?: number;
  /** The seekers gave up instead of finding the hider. */
  gaveUp?: boolean;
  searches: { at: number; pos: LatLon; distM: number }[];
  log: LogEntry[];
  /** Actions the rules did not allow, with the reason (for debugging). */
  rejected: { id: string; reason: string }[];
}

export interface TimeTrap {
  card: number;
  zone: SimZone;
  /** The station's stops and platforms: grouped bus stops can be far from the station's point. */
  stops: LatLon[];
  at: number;
  /** When the seekers sprang it, and the minutes it gave. */
  sprungAt?: number;
  bonusMin?: number;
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
  /** Questions left for curses on the next few questions asked. */
  questionsLeft?: number;
  /** Trickster: how many questions had been asked when it was cast. */
  since?: number;
  /** Used up: the Trickster's lie told, the Long Shot guessed, the Sniper's cards drawn. */
  used?: boolean;
  /** Category disabled now (Spotty Memory). */
  disabled?: string;
  /** How many times Spotty Memory has rolled. */
  rolls?: number;
  /** Category chosen for the Connoisseur. */
  category?: string;
  /** Rail Tycoon: when the last stop paid for was reached. */
  railAt?: number;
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
  return CARD_BY_KEY.get(KEY_BY_ID.get(id) ?? "")?.name ?? `Card ${id}`;
}
export const cardType = (id: number) => CARD_BY_KEY.get(KEY_BY_ID.get(id) ?? "")!;

/** Every card in this game, unshuffled. */
function gameDeck(c: SimConfig): number[] {
  const all = fullDeck(c.expansion1).map((x) => x.id);
  return c.deck ? [...c.deck, ...all.slice(fullDeck().length)] : all;
}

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
      zoneScale: 1,
      bonusScale: 1,
      noDraws: false,
      reorder: false,
      untethered: false,
      pendingDraws: [],
      moving: null,
      pausedS: 0,
    },
    seeker: { pos: config.origin, trip: null },
    deck: shuffle(
      gameDeck(config),
      rng(config.seed),
    ),
    discardPile: [],
    reshuffles: 0,
    questions: [],
    asked: [],
    curses: [],
    banned: [],
    freeQuestions: [],
    traps: [],
    gilded: [],
    prediction: null,
    searches: [],
    log: [],
    rejected: [],
  };
}

/** Game time now, from the clock anchor and the real time in ms. */
export function gameNow(s: SimState, realNow: number): number {
  const c = s.clock;
  if (c.paused) return c.anchorGame;
  return Math.min(c.until ?? Infinity, c.anchorGame + ((realNow - c.anchorReal) / 1000) * c.speed);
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
      (c.answersLeft === undefined || c.answersLeft > 0) &&
      (c.questionsLeft === undefined || c.questionsLeft > 0),
  );
}

/** The active curse that stops the seekers asking (or riding), if any. */
export function blockingCurse(s: SimState, t: number, what: "questions" | "transit"): CastCurse | undefined {
  return activeCurses(s, t).find((c) => curseOf(c).blocks[what]);
}

const FREEWHEELER = "curse-freewheeler";
const PLAGUED = "curse-plagued-word";
const EMPTY_MIND = "curse-empty-mind";
/** Stands for no hand limit (Open Mind, Sniper). */
export const NO_HAND_LIMIT = 999;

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
    if (c.key === BERMUDA && q.category !== "radar" && q.category !== "photo")
      return "Curse of the Bermuda Triangle: only photo and radar questions until a radar hits.";
    if (c.key === "curse-urban-explorer" && positionOf(s, "seeker", t).riding)
      return "Curse of the Urban Explorer: no questions on transit or in a station (platforms and station buildings too).";
    if (c.key === FREEWHEELER && !positionOf(s, "seeker", t).riding)
      return "Curse of the Freewheeler: this question must be asked while riding on moving transit.";
    if (c.key === PLAGUED) {
      const miles = sized(curseOf(c).values![1], s.config.size);
      const pos = positionOf(s, "seeker", t).pos;
      if (s.questions.some((x) => x.status !== "void" && x.askedAt >= c.castAt && x.askedFrom && haversine(x.askedFrom, pos) < miles * MILE_M))
        return `Curse of the Plagued Word: no questions within ${miles} miles of one asked since it was cast.`;
    }
  }
  return null;
}

/** The Bermuda Triangle lets the seekers ask any radar again. */
export const canAskAgain = (s: SimState, t: number, q: { category: Category }): boolean =>
  q.category === "radar" && activeCurses(s, t).some((c) => c.key === BERMUDA);

/** The Pocketwatch lets the hider keep any number of time bonuses as one card kept. */
export const hasPocketwatch = (s: SimState): boolean => s.curses.some((c) => c.key === POCKETWATCH);

/** How many of the cards allowed to be kept these use up. */
export function keepSlots(s: SimState, cards: number[]): number {
  const time = cards.filter((c) => cardType(c).kind === "time").length;
  return hasPocketwatch(s) ? cards.length - time + Math.min(1, time) : cards.length;
}

/** Why these can't be the cards kept from the oldest draw, or null. */
export function keepError(s: SimState, cards: number[]): string | null {
  const d = s.hider.pendingDraws[0];
  if (!d) return "Nothing to keep";
  const valid = new Set(cards).size === cards.length && cards.every((c) => d.cards.includes(c));
  return valid && cards.length >= d.keep && keepSlots(s, cards) <= d.keep ? null : `Keep exactly ${d.keep}`;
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

/** The hiding zone's radius now, in metres. */
export const zoneRadiusM = (s: SimState) => s.config.zoneRadiusM * s.hider.zoneScale;

/** What a trap is worth at time t, in minutes. */
export function trapValue(s: SimState, trap: TimeTrap, t: number): number {
  if (trap.bonusMin !== undefined) return trap.bonusMin;
  const end = Math.min(t, s.foundAt ?? t);
  return Math.floor(Math.max(0, end - trap.at) / (sized(TRAP_EVERY, s.config.size) * 60)) * sized(TRAP_STEP, s.config.size);
}

/** Minutes earned from sprung Time Traps. */
export const trapBonusMin = (s: SimState) => s.traps.reduce((a, x) => a + (x.bonusMin ?? 0), 0);

/** Closer than this to a trapped station counts as visiting or passing through it. */
export const TRAP_RADIUS_M = 60;

/** When the seekers first visited or rode through a trap by time t, or null. */
export function trapReachedAt(s: SimState, tr: TimeTrap, t: number): number | null {
  const near = (p: LatLon, m: number) => [tr.zone, ...tr.stops].some((x) => haversine(p, x) <= m);
  for (const l of s.seeker.trip?.legs ?? [])
    for (const p of l.path)
      // A ride's points are its stops, so those match exactly: the stop next door isn't this station.
      if (p.t >= tr.at && p.t <= t && near(p, l.mode === "ride" && tr.stops.length ? 5 : TRAP_RADIUS_M)) return p.t;
  // Riding past nearby isn't a visit: the ride's own stops, checked above, decide that.
  const here = positionOf(s, "seeker", t);
  if (here.riding && tr.stops.length) return null;
  return t >= tr.at && near(here.pos, TRAP_RADIUS_M) ? t : null;
}

/** Unsprung traps the seekers have visited or ridden through by time t. */
export const trapsReached = (s: SimState, t: number): TimeTrap[] =>
  s.traps.filter((tr) => tr.sprungAt === undefined && trapReachedAt(s, tr, t) !== null);

/** Stops the seekers have reached that the Rail Tycoon hasn't paid for yet, and whether their ride is over. */
export function railProgress(s: SimState, c: CastCurse, t: number): { stops: number; last?: number; done: boolean } {
  // The ride they were on when it was cast, or else their next one.
  const ride = s.seeker.trip?.legs.find((l) => l.mode === "ride" && l.path[l.path.length - 1].t > c.castAt);
  if (!ride) return { stops: 0, done: false };
  // The first point is where they got on.
  const reached = ride.path.slice(1).filter((p) => p.t > (c.railAt ?? c.castAt) && p.t <= t);
  return { stops: reached.length, last: reached[reached.length - 1]?.t, done: t >= ride.path[ride.path.length - 1].t };
}

/** Rail Tycoons with cards to draw, or whose ride has ended. */
export const railDue = (s: SimState, t: number): CastCurse[] =>
  activeCurses(s, t).filter((c) => {
    if (c.key !== RAIL_TYCOON) return false;
    const p = railProgress(s, c, t);
    return p.stops > 0 || p.done;
  });

/** Minutes a Random Time Bonus rolled, once the round is over. */
export function rolledMin(s: SimState, id: number): number | undefined {
  const dice = cardType(id).dice;
  return dice && s.foundAt !== undefined ? sized(dice[curseRoll(s, id, 0) - 1], s.config.size) : undefined;
}

/** Average minutes of a Random Time Bonus. */
export const averageMin = (dice: Sized[], size: GameSize): number => dice.reduce((a, d) => a + sized(d, size), 0) / dice.length;

/** All the hider's bonus minutes if the round ended at t: hand, curses and traps. */
export const totalBonusMin = (s: SimState, t: number) => timeBonusMin(s, t) + curseBonusMin(s) + trapBonusMin(s);

/**
 * Time bonus in minutes from the hider's hand at time t (a Duplicate doubles
 * the biggest). Percentage cards count hiding time only, so they don't
 * build on other bonuses. A Random Time Bonus counts as its average until
 * the round ends and it is rolled. The Seventh Seal's doubling is hiding time.
 */
export function timeBonusMin(s: SimState, t = 0): number {
  const seal = s.curses.reduce((a, c) => a + (c.key === "curse-seventh-seal" ? (c.bonusMin ?? 0) : 0), 0);
  const hidden = hiddenSeconds(s, t) / 60 + seal;
  const mins = s.hider.hand
    .filter((id) => cardType(id).kind === "time")
    .map((id) => {
      const c = cardType(id);
      if (c.dice) return rolledMin(s, id) ?? averageMin(c.dice, s.config.size);
      return c.percent ? (hidden * c.percent) / 100 : c.minutes![s.config.size];
    })
    .sort((a, b) => b - a);
  const dups = s.hider.hand.filter((id) => cardType(id).key === POWERUPS.duplicate).length;
  let total = mins.reduce((a, b) => a + b, 0);
  for (let i = 0; i < dups && i < mins.length; i++) total += mins[i];
  return total * s.hider.bonusScale;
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
  if (s.hider.noDraws) return out;
  for (let i = 0; i < n; i++) {
    if (s.deck.length === 0) {
      if (s.discardPile.length === 0) break;
      const back = s.curses.some((c) => c.key === SANDMAN) ? s.discardPile.filter(isTime) : s.discardPile;
      if (back.length === 0) break;
      s.reshuffles++;
      s.deck = shuffle(back, rng(s.config.seed + s.reshuffles * 7919));
      s.discardPile = [];
    }
    out.push(s.deck.shift()!);
  }
  return out;
}

const isTime = (id: number) => cardType(id).kind === "time";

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

/** Draw the Rail Tycoon's cards for stops reached by now, and end it once the seekers get off. */
function payRail(s: SimState, t: number, log: (text: string, visible?: LogEntry["visible"]) => void, gettingOff = false) {
  if (s.foundAt !== undefined) return;
  for (const c of activeCurses(s, t)) {
    if (c.key !== RAIL_TYCOON) continue;
    const p = railProgress(s, c, t);
    if (p.stops) {
      c.railAt = p.last;
      drawRail(s, p.stops, log);
    }
    if (p.done || (gettingOff && positionOf(s, "seeker", t).riding)) {
      c.clearedAt = t;
      if (!s.discardPile.includes(c.card)) s.discardPile.push(c.card);
      log("Curse of the Rail Tycoon is over: the seekers got off.");
    }
  }
}

function drawRail(s: SimState, n: number, log: (text: string, visible?: LogEntry["visible"]) => void) {
  const cards = draw(s, n);
  s.hider.hand.push(...cards);
  if (cards.length) log(`Rail Tycoon: hider drew ${cards.map(cardName).join(", ")}`, "hider");
}

/** The round is over: say what each Random Time Bonus in hand rolled. */
function logRolls(s: SimState, log: (text: string) => void) {
  for (const id of s.hider.hand) {
    const min = rolledMin(s, id);
    if (min !== undefined) log(`Random Time Bonus: rolled a ${curseRoll(s, id, 0)}, worth ${min} minutes.`);
  }
}

function addQuestion(s: SimState, q: AskedQuestion, at: number) {
  const thermo = q.category === "thermometer" && q.question?.type === "thermometer";
  s.questions.push({
    ...q,
    askedAt: at,
    askedFrom: positionOf(s, "seeker", at).pos,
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
  // Nothing can't pay a cost; one Discard Me covers any cost paid in cards.
  const discardMe = costsCards(cost) && a.discard?.length === 1 && others.includes(a.discard[0]) && cardType(a.discard[0]).key === DISCARD_ME;
  const pick = (n: number, ok: (id: number) => boolean, what: string) => {
    const d = a.discard ?? [];
    must(!d.some((c) => cardType(c)?.key === NOTHING), "Nothing can't be used to pay a casting cost");
    must(new Set(d).size === d.length, "Each card can only pay once");
    must(d.length === n && d.every((c) => others.includes(c) && ok(c)), `Casting cost: tick ${what} to discard`);
    paid = d;
  };
  if (discardMe) paid = a.discard!;
  else switch (cost.kind) {
    case "discard":
      pick(cost.n, () => true, cost.n === 1 ? "one other card" : `${cost.n} other cards`);
      break;
    case "discardPowerup":
      pick(1, (c) => cardType(c).kind === "powerup" && !(cost.notMove && cardType(c).key === POWERUPS.move), "a power-up");
      break;
    case "discardTimeBonus":
      pick(cost.n ?? 1, (c) => cardType(c).kind === "time", cost.n ? `${cost.n} time bonuses` : "a time bonus");
      break;
    case "discardCurse":
      pick(cost.n, (c) => cardType(c).kind === "curse", cost.n === 1 ? "another curse" : `${cost.n} other curses`);
      break;
    case "discardCard":
      pick(cost.n, (c) => cardType(c).key === cost.key, `${cost.n} ${CARD_BY_KEY.get(cost.key)!.name} card${cost.n === 1 ? "" : "s"}`);
      break;
    case "discardMinutes": {
      const need = sized(cost.min, s.config.size);
      const d = a.discard ?? [];
      pick(d.length, (c) => !!cardType(c).minutes, "time bonuses (not percentages or random ones)");
      must(d.reduce((x, c) => x + cardType(c).minutes![s.config.size], 0) >= need, `Casting cost: tick time bonuses worth at least ${need} minutes`);
      break;
    }
    case "seekersWithin": {
      const miles = sized(cost.miles, s.config.size);
      const d = haversine(positionOf(s, "seeker", t).pos, positionOf(s, "hider", t).pos);
      must(d <= miles * MILE_M, `Casting cost: the seekers must be within ${miles} miles (they are ${(d / MILE_M).toFixed(1)} away)`);
      break;
    }
    case "halfZone":
      must(
        s.hider.zone && haversine(positionOf(s, "hider", t).pos, s.hider.zone) <= zoneRadiusM(s) / 2,
        "You must be within half your zone's radius of the station",
      );
      break;
    case "lastQuestionInEndgame": {
      const last = s.questions[s.questions.length - 1];
      must(last && s.endgameAt !== undefined && last.askedAt >= s.endgameAt, "Casting cost: the last question must have been asked in the endgame");
      break;
    }
    case "discardHand":
      paid = others;
      break;
    case "discardNonTime":
      paid = others.filter((c) => !isTime(c));
      break;
    case "discardRandom": {
      const from = others.filter((c) => cardType(c).key !== NOTHING);
      must(from.length, "Casting cost: you need another card to discard");
      paid = [from[Math.floor(rng(s.config.seed ^ (a.card * 2654435761) ^ Math.floor(t))() * from.length)]];
      break;
    }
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
  if (info.key === CONNOISSEUR)
    must(a.category && spottyCategories(s.config.ruleset, s.config.size).includes(a.category), "Choose a question category");
  const clash = info.key === FREEWHEELER ? "curse-urban-explorer" : info.key === "curse-urban-explorer" ? FREEWHEELER : null;
  must(!clash || !activeCurses(s, t).some((c) => c.key === clash), "The Freewheeler and the Urban Explorer can't both be active: no question could be asked");
  if (info.key === "curse-gilded-inquiry") {
    must(a.ban?.length === 1, "Choose one question");
    must(!s.asked.includes(a.ban![0].template), "That question has already been asked");
  }
  const picks = a.pick ?? [];
  if (info.key === EMPTY_MIND) {
    const n = Math.min(3, s.deck.length);
    must(picks.length === n && new Set(picks).size === n && picks.every((c) => s.deck.includes(c)), `Choose ${n} cards from the deck`);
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
  if (info.duration.kind === "untilCleared" && info.duration.autoMin) c.endsAt = t + sized(info.duration.autoMin, s.config.size) * 60;
  if (info.duration.kind === "answers") c.answersLeft = info.duration.n;
  if (info.duration.kind === "questions") c.questionsLeft = info.duration.n;
  if (info.key === "curse-trickster") c.since = s.questions.length;
  if (info.duration.kind === "instant") {
    c.clearedAt = t;
    s.discardPile.push(a.card);
  }
  s.curses.push(c);
  const txt = curseText(info, s.config.size);
  log(`Hider cast ${info.name}: ${txt.text}`);
  // A hand with no limit has nothing to reduce.
  if (cost.kind === "handSize" && s.hider.maxHand < NO_HAND_LIMIT) s.hider.maxHand = Math.max(1, s.hider.maxHand - cost.n);
  if (cost.kind === "freeQuestion") s.freeQuestions.push({ from: t, curse: info.name });
  if (info.key === "curse-drained-brain") {
    s.banned.push(...a.ban!.map((q) => ({ template: q.template, label: q.label })));
    log(`Banned for the rest of the run: ${a.ban!.map((q) => q.label).join(", ")}.`);
  }
  if (info.key === "curse-spotty-memory") {
    rollSpotty(s, c);
    log(`Curse of Spotty Memory: ${c.disabled} questions are disabled until the next question.`);
  }
  switch (info.key) {
    case "curse-5-minute-king": {
      const keep = (id: number) => cardType(id).key !== "time-1";
      s.deck = shuffle(s.deck.filter(keep), rng(s.config.seed ^ (a.card * 7919)));
      s.discardPile = s.discardPile.filter(keep);
      break;
    }
    case SANDMAN:
      s.deck = s.deck.filter(isTime);
      s.discardPile = s.discardPile.filter(isTime);
      break;
    case CONNOISSEUR:
      c.category = a.category;
      log(`Curse of the Connoisseur: the hider chose ${a.category} questions.`);
      break;
    case "curse-tiny-home":
      s.hider.zoneScale *= 0.5;
      s.hider.bonusScale *= 1.5;
      break;
    case "curse-prosperous-home":
      s.hider.zoneScale *= 1.5;
      break;
    case "curse-gilded-inquiry":
      s.gilded.push({ template: a.ban![0].template, label: a.ban![0].label });
      log(`Gilded Inquiry: you chose ${a.ban![0].label}.`, "hider");
      break;
    case EMPTY_MIND:
      s.deck = s.deck.filter((id) => !picks.includes(id));
      s.hider.hand.push(...picks);
      s.hider.noDraws = true;
      log(`Hider took ${picks.map(cardName).join(", ")} from the deck`, "hider");
      break;
    case "curse-prophet":
      // The cost is paid before the cards are seen; the order comes in a reorder action.
      s.hider.reorder = s.deck.length > 0;
      break;
    case "curse-open-mind":
      s.hider.maxHand = NO_HAND_LIMIT;
      break;
    case "curse-seventh-seal":
      c.bonusMin = hiddenSeconds(s, t) / 60;
      break;
    case "curse-untethered-spirit":
      s.hider.untethered = true;
      break;
  }
}

/** Curses that act on a question the moment it's asked. */
function onAsk(s: SimState, q: SimQuestion, t: number, log: (text: string, visible?: LogEntry["visible"]) => void) {
  const veto = (why: string) => {
    if (q.status === "vetoed") return;
    q.status = "vetoed";
    q.answeredAt = t;
    log(`${why}: ${q.label} is vetoed.`);
  };
  const active = activeCurses(s, t);
  if (s.prediction) {
    const right = s.prediction.template === q.template;
    q.rewards = right ? 3 : 0;
    log(`Soothsayer: the hider predicted ${s.prediction.label}. ${right ? "Right: triple rewards." : "Wrong: no reward."}`);
    s.prediction = null;
  }
  const g = s.gilded.findIndex((x) => x.template === q.template);
  if (g >= 0) {
    s.gilded.splice(g, 1);
    veto("Curse of the Gilded Inquiry");
    s.hider.hand.push(...draw(s, 3));
    // Its card has done its job.
    const c = active.find((x) => x.key === "curse-gilded-inquiry");
    if (c) c.clearedAt = t;
  }
  for (const c of active) {
    if (c.questionsLeft === undefined) continue;
    c.questionsLeft--;
    if (c.key !== "curse-void" && c.key !== "curse-chasm") continue;
    c.rolls = (c.rolls ?? 0) + 1;
    const r = curseRoll(s, c.card, c.rolls);
    log(`${curseOf(c).name}: rolled a ${r}.`);
    if (r > 4) continue;
    if (c.key === "curse-void") veto(curseOf(c).name);
    else q.mustRandomize = true;
  }
  if (q.status === "vetoed") q.mustRandomize = undefined;
}

/** Once the Prophet is cast, nothing is drawn or played until the cards are in order. */
function prophetFirst(s: SimState) {
  must(!s.hider.reorder, "Put the top ten cards in order first (Curse of the Prophet)");
}

/** Empty Mind is played the moment it's chosen, before any other card. */
function emptyMindFirst(s: SimState) {
  must(!s.hider.hand.some((c) => cardType(c).key === EMPTY_MIND), "Play the Curse of the Empty Mind first: it must be played immediately");
  prophetFirst(s);
}

/** Whether a question is one of the three asked after this Trickster (swapped questions count with the original). */
export function tricksterCovers(s: SimState, c: CastCurse, q: SimQuestion): boolean {
  const after = s.questions.slice(c.since ?? 0).filter((x) => x.insteadOf === undefined && x.status !== "void").slice(0, 3);
  return after.some((x) => x.id === (q.insteadOf ?? q.id));
}

function applyAction(s: SimState, a: Action): void {
  const t = a.at;
  const ph = phase(s, t);
  const log = (text: string, visible: LogEntry["visible"] = "all") => s.log.push({ at: t, text, visible });
  switch (a.type) {
    case "clock":
      s.clock = { anchorGame: t, anchorReal: a.anchorReal, speed: a.speed, paused: a.paused, until: a.until, held: a.held };
      return;
    case "travel":
    case "place": {
      const tr = a.who === "hider" ? s.hider : s.seeker;
      if (a.who === "seeker") {
        must(t >= hideEnd(s.config), "Seekers wait at the start until the hiding period ends");
        must(ph !== "moving", "Seekers must stay put while the hider moves");
        must(s.frozenUntil === undefined || t >= s.frozenUntil, "Curse of the Long Shot: the seekers are frozen");
        const tb = a.type === "travel" && a.trip.legs.some((l) => l.mode === "ride") ? blockingCurse(s, t, "transit") : undefined;
        must(!tb, tb && `${curseOf(tb).name} is active: no transit until it is cleared.`);
      } else {
        must(ph !== "found" && (ph !== "endgame" || s.hider.untethered), "The hider can't move in the endgame");
        if (ph === "seeking" || ph === "endgame") {
          const z = s.hider.zone!;
          must(a.type === "place" && haversine(a.pos, z) <= zoneRadiusM(s), "After hiding, stay inside your zone");
        }
      }
      if (a.who === "seeker") payRail(s, t, log, true);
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
      must(!s.asked.includes(a.q.template) || canAskAgain(s, t, a.q), "That question has already been asked");
      const cursed = curseBlocksQuestion(s, t, a.q);
      must(!cursed, cursed);
      s.asked.push(a.q.template);
      addQuestion(s, a.q, t);
      log(`Seekers asked: ${a.q.label}`);
      onAsk(s, s.questions[s.questions.length - 1], t, log);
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
      prophetFirst(s);
      q!.status = "answered";
      q!.answeredAt = t;
      q!.answer = a.answer;
      q!.hiderValue = a.hiderValue;
      q!.photoAnswer = sanitizePhoto(a.photo);
      // The Trickster covers three questions asked after it, and one lie.
      // All three are marked, even once the lie is told, so the mark isn't a tell.
      const tricks = s.curses.filter((c) => c.key === "curse-trickster" && tricksterCovers(s, c, q!));
      const trick = tricks.find((c) => !c.used);
      must(!a.lie || trick, "You can only lie under the Curse of the Trickster, once");
      if (tricks.length) q!.doubtful = true;
      if (a.lie) {
        trick!.used = true;
        log("Hider told their Trickster lie", "hider");
      }
      log(`Hider answered ${q!.label}${q!.category === "photo" ? " with a photo" : `: ${a.answer ?? "not in reach"}`}`);
      const bermuda = q!.category === "radar" ? activeCurses(s, t).filter((c) => c.key === BERMUDA) : [];
      if (isPositive(a.answer))
        for (const c of bermuda) {
          c.clearedAt = t;
          s.discardPile.push(c.card);
          log("A hit: Curse of the Bermuda Triangle is over.");
        }
      const rule = bermuda.length ? { draw: 2, keep: 1 } : drawRule(s.config.ruleset, q!.category, isPositive(a.answer));
      const beholders = activeCurses(s, t).filter((c) => c.key === BEHOLDER).length;
      if (beholders && q!.category === "photo") {
        log("Photo questions are free (Curse of the Beholder): the hider draws nothing.", "hider");
        return;
      }
      rule.keep += beholders;
      const free = s.freeQuestions.findIndex((x) => q!.askedAt >= x.from);
      if (free >= 0) {
        const [{ curse }] = s.freeQuestions.splice(free, 1);
        log(`Free question (${curse}): the hider draws nothing.`, "hider");
        return;
      }
      if (q!.rewards === 0) return;
      rule.draw += activeCurses(s, t).filter((c) => c.category !== undefined && c.category === curseCategory(q!.category)).length;
      let times = q!.rewards ?? 1;
      if (a.gamble) {
        const f = activeCurses(s, t).find((c) => c.key === FORTUNA);
        must(f, "Rolling for the reward needs the Curse of Fortuna");
        f!.rolls = (f!.rolls ?? 0) + 1;
        const r = curseRoll(s, f!.card, f!.rolls);
        times *= r >= 4 ? 2 : 0;
        log(`Curse of Fortuna: the hider rolled a ${r}. ${r >= 4 ? "Double reward." : "No reward."}`);
      }
      const chalice = activeCurses(s, t).find((c) => c.answersLeft !== undefined);
      if (chalice) {
        chalice.answersLeft!--;
        rule.draw++;
      }
      const keepAll = activeCurses(s, t).some((c) => c.key === "curse-divine-blessing");
      for (let i = 0; i < times; i++) {
        const cards = draw(s, rule.draw);
        if (cards.length) s.hider.pendingDraws.push({ cards, keep: keepAll ? cards.length : Math.min(rule.keep, cards.length) });
      }
      return;
    }
    case "void": {
      const q = s.questions.find((x) => x.id === a.qid);
      must(s.config.hider === "computer", "Only the computer hider can give a question back");
      must(q && q.status === "pending", "No such question waiting for an answer");
      q!.status = "void";
      q!.answeredAt = t;
      s.asked.splice(s.asked.lastIndexOf(q!.template), 1);
      // Curses that last a number of questions still count it down: they acted when it was asked.
      log(`No answer could be found for ${q!.label}. It doesn't count: ask it again or pick another.`);
      return;
    }
    case "veto":
    case "randomize": {
      const q = s.questions.find((x) => x.id === a.qid);
      const forced = a.type === "randomize" && a.card === undefined && !!q?.mustRandomize;
      must(q && (q.status === "pending" || (forced && q.status === "travelling")), "No such question waiting for an answer");
      if (!forced) {
        emptyMindFirst(s);
        must(cardType(a.card!)?.key === (a.type === "veto" ? POWERUPS.veto : POWERUPS.randomize), "Wrong card");
        removeFromHand(s, [a.card!]);
        s.discardPile.push(a.card!);
      }
      q!.status = a.type === "veto" ? "vetoed" : "randomized";
      q!.answeredAt = t;
      if (a.type === "veto") {
        log(`Hider vetoed ${q!.label}`);
      } else {
        // A randomized question does not count as asked.
        s.asked.splice(s.asked.lastIndexOf(q!.template), 1);
        must(!s.asked.includes(a.replacement.template), "Replacement already asked");
        s.asked.push(a.replacement.template);
        addQuestion(s, a.replacement, t);
        const r = s.questions[s.questions.length - 1];
        r.rewards = q!.rewards;
        r.askedFrom = q!.askedFrom;
        r.insteadOf = q!.insteadOf ?? q!.id;
        log(`Hider randomized ${q!.label}. New question: ${a.replacement.label}`);
      }
      return;
    }
    case "keep": {
      const d = s.hider.pendingDraws[0];
      const wrong = keepError(s, a.cards);
      must(!wrong, wrong);
      s.hider.pendingDraws.shift();
      s.hider.hand.push(...a.cards);
      s.discardPile.push(...d.cards.filter((c) => !a.cards.includes(c)));
      log(`Hider kept ${a.cards.map(cardName).join(", ")}`, "hider");
      return;
    }
    case "discard":
      emptyMindFirst(s);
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
      if (effect.key !== EMPTY_MIND) emptyMindFirst(s);
      must(effect.kind !== "time", "Time bonuses can't be played");
      must(effect.kind !== "special" || effect.key === TIME_TRAP, `${effect.name} can't be played`);
      must(effect.key !== POWERUPS.veto && effect.key !== POWERUPS.randomize, "Play that on a question");
      const others = s.hider.hand.filter((c) => c !== a.card && c !== a.as);
      switch (effect.key) {
        case POWERUPS.discard1:
        case POWERUPS.discard2:
        case POWERUPS.discard3: {
          const n = effect.key === POWERUPS.discard1 ? 1 : effect.key === POWERUPS.discard2 ? 2 : 3;
          must(a.discard?.length === n && a.discard.every((c) => others.includes(c)), `Choose ${n} other card(s) to discard`);
          removeFromHand(s, [a.card, ...a.discard!]);
          s.discardPile.push(a.card, ...a.discard!);
          s.hider.hand.push(...draw(s, n + 1));
          break;
        }
        case POWERUPS.expand:
        case POWERUPS.expand2: {
          const n = effect.key === POWERUPS.expand ? 1 : 2;
          removeFromHand(s, [a.card]);
          s.discardPile.push(a.card);
          s.hider.maxHand += n;
          s.hider.hand.push(...draw(s, n));
          break;
        }
        case TIME_TRAP: {
          must(ph !== "found", "The round is over");
          must(a.zone && Number.isFinite(a.zone.lat) && Number.isFinite(a.zone.lon), "Choose a station for the trap");
          removeFromHand(s, [a.card]);
          const { station, name, lat, lon } = a.zone!;
          const stops = (a.stops ?? []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon)).map((p) => ({ lat: p.lat, lon: p.lon }));
          s.traps.push({ card: a.card, zone: { station, name, lat, lon }, stops, at: t });
          log(`Hider placed a Time Trap at ${name}.`);
          return;
        }
        case POWERUPS.move: {
          must(ph === "seeking" && s.hider.zone, "Move can only be played after hiding and before the endgame");
          const zone = s.hider.zone!;
          s.discardPile.push(...s.hider.hand);
          s.hider.hand = [];
          const until = t + sized(MOVE_MIN, s.config.size) * 60;
          s.hider.moving = { since: t, until };
          s.hider.lastMove = { at: t, until, from: zone };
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
      if (info.key === "curse-sniper") {
        must(ph !== "found", "The round is over");
        must(!c!.used && t >= c!.endsAt!, "The seekers have 60 seconds to find you first");
        c!.used = true;
        s.hider.maxHand = NO_HAND_LIMIT;
        s.hider.hand.push(...draw(s, 5));
        log("The seekers missed the Sniper: the hider draws five cards and has no hand limit.");
        return;
      }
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
      must(s.frozenUntil === undefined || t >= s.frozenUntil, "Curse of the Long Shot: frozen seekers can't clear curses");
      c!.clearedAt = t;
      if (!s.discardPile.includes(a.card)) s.discardPile.push(a.card);
      log(`Seekers cleared ${curseOf(c!).name}`);
      return;
    }
    case "railStop": {
      const c = activeCurses(s, t).find((x) => x.card === a.card && x.key === RAIL_TYCOON);
      must(c && ph !== "found", "No Rail Tycoon in force");
      if (a.manual) {
        // A finished journey stays until the next move.
        const onTrip = s.seeker.trip && t < s.seeker.trip.arrive;
        must(!onTrip && !railDue(s, t).includes(c!), "The app counts the stops on this journey");
        drawRail(s, 1, log);
      } else {
        must(railDue(s, t).includes(c!), "No new stop yet");
        payRail(s, t, log);
      }
      return;
    }
    case "reorder": {
      must(s.hider.reorder, "Reordering needs the Curse of the Prophet");
      const top = s.deck.slice(0, 10);
      must(a.pick.length === top.length && top.every((c) => a.pick.includes(c)), "Put all of the top ten cards in order");
      s.deck = [...a.pick, ...s.deck.slice(top.length)];
      s.hider.reorder = false;
      log("Hider reordered the top of the deck", "hider");
      return;
    }
    case "predict":
      must(activeCurses(s, t).some((c) => c.key === "curse-soothsayer"), "Predicting needs the Curse of the Soothsayer");
      must(!openQuestion(s), "Answer the open question first");
      must(!s.asked.includes(a.template), "That question has already been asked");
      s.prediction = { template: a.template, label: a.label };
      log(`Hider predicts the next question: ${a.label}`, "hider");
      return;
    case "guessStation": {
      const c = activeCurses(s, t).find((x) => x.card === a.card && x.key === "curse-long-shot");
      must(c && !c.used, "No Long Shot guess to make");
      must(s.hider.zone && ph !== "moving", "The hider is changing zone: wait to guess");
      c!.used = true;
      c!.clearedAt = t;
      const z = s.hider.zone!;
      if ((z.station === a.zone.station || haversine(z, a.zone) < 1)) {
        log(`Seekers guessed ${a.zone.name}: that is the hider's station!`);
        return;
      }
      const min = sized(curseOf(c!).values![0], s.config.size);
      s.frozenUntil = t + min * 60;
      payRail(s, t, log, true);
      // On transit, they get off at the next stop; on foot, they stop here.
      if (s.seeker.trip) {
        const { pos, leg } = tripPosition(s.seeker.trip, t);
        const next = leg?.mode === "ride" ? leg.path.find((p) => p.t >= t) : undefined;
        s.seeker.trip = null;
        s.seeker.pos = next ? { lat: next.lat, lon: next.lon } : { lat: pos.lat, lon: pos.lon };
      }
      log(`Seekers guessed ${a.zone.name}: wrong. They are frozen for ${min} minutes.`);
      return;
    }
    case "springTrap": {
      const tr = s.traps.find((x) => x.card === a.card && x.sprungAt === undefined);
      must(tr, "No such trap");
      must(ph !== "found", "The round is over");
      // Worth what it was when they got there, however late the app noticed.
      const when = trapReachedAt(s, tr!, t) ?? t;
      tr!.bonusMin = trapValue(s, tr!, when);
      tr!.sprungAt = when;
      s.discardPile.push(a.card);
      log(`Seekers sprang the Time Trap at ${tr!.zone.name}: the hider gains ${tr!.bonusMin} minutes.`);
      return;
    }
    case "moveDone":
      must(s.hider.moving && !s.hider.zone, "The hider is not moving");
      settle(s.hider, t);
      s.hider.trip = null;
      // The seekers stay frozen for the Move's full time even if the hider settles early.
      if (t >= s.hider.moving!.until) s.hider.moving = null;
      if (haversine(s.hider.pos, a.zone) > zoneRadiusM(s)) s.hider.pos = { lat: a.zone.lat, lon: a.zone.lon };
      s.hider.zone = a.zone;
      log(`Hider's new zone is ${a.zone.name}.`, "hider");
      log("Hider has settled into a new zone. Seekers, carry on.");
      return;
    case "endgame":
      if (s.endgameAt !== undefined) return;
      must(ph === "seeking", "Not in the seeking phase");
      s.endgameAt = t;
      s.endgameFrom = positionOf(s, "seeker", t).pos;
      log("Seekers are in the hiding zone and off transit: endgame! The hider must stay put.");
      return;
    case "giveUp":
      must(ph === "seeking" || ph === "endgame", "The seekers can only give up while seeking");
      payRail(s, t, log);
      s.foundAt = t;
      s.gaveUp = true;
      log("Seekers gave up. The hider wins the round.");
      logRolls(s, log);
      return;
    case "search": {
      must(ph === "seeking" || ph === "endgame", "Nothing to search for yet");
      const hiderPos = positionOf(s, "hider", t).pos;
      const distM = haversine(a.pos, hiderPos);
      s.searches.push({ at: t, pos: a.pos, distM });
      if (distM <= s.config.foundRadiusM) {
        payRail(s, t, log);
        s.foundAt = t;
        log("Seekers found the hider!");
        logRolls(s, log);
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
 * When a new action should be stamped: at t, but always just after every
 * action so far. With the clock stopped several happen at the same moment,
 * and equal times would be ordered by id, which can put a later action
 * first (after a reload, or from another tab) and make the rules reject it.
 */
export function stampAfter(actions: Action[], t: number): number {
  const last = actions.reduce((m, a) => Math.max(m, a.at), -Infinity);
  return t > last ? t : last + 0.001;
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

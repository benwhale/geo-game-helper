import type { GameSize, Ruleset } from "../game";
import { DISCARD3, EXPAND2, EXPANSION1_CARDS } from "./expansion1";
import { CORE_CURSES_KEPT, EXPERT_BLOCKS, EXPERT_CURSE_COUNT, EXPERT_CURSES, EXPERT_DRAFT, EXPERT_NEW_CARDS } from "./expert";
import { CURSES, curseText, curseTextAllSizes, sized, type CurseInfo, type Sized } from "./curses";

/**
 * The hider deck from the Hide and Seek home game. Counts and card faces
 * come from the card list at jet-lag-web.pages.dev/cards (blank cards left
 * out), read from the card images on 10 Dec 2026. Time bonus cards print
 * one value per game size: 2/3/5, 4/6/10, 6/9/15, 8/12/20 and 12/18/30
 * minutes (small/medium/large). Power-up text is the printed wording;
 * curses are in curses.ts.
 */
/** "special" cards are in Expansion Pack Vol. 1: Time Trap, Discard Me and Nothing. */
export type CardKind = "time" | "powerup" | "curse" | "special";

export interface CardType {
  key: string;
  kind: CardKind;
  name: string;
  count: number;
  /** One-line rules summary shown on the card. */
  text: string;
  /** Time bonus minutes by game size. */
  minutes?: Record<GameSize, number>;
  /** Percentage time bonuses: this share of the hiding time instead of minutes. */
  percent?: number;
  /** Minutes for each face of a die rolled at the end of the round (Random Time Bonus). */
  dice?: Sized[];
  /** What is still an estimate on this card (draft Expert deck). */
  draft?: string;
  /** Printed text with sized values, as [small, medium, large] for {i}. */
  values?: Sized[];
  /** Full curse data, for curses. */
  curse?: CurseInfo;
}

/** A card's text with the numbers for this game size. */
export function cardText(c: CardType, size: GameSize): string {
  if (c.percent) return `Adds ${c.percent}% of your hiding time, not counting other bonuses, if it is in your hand at the end of the round.`;
  if (c.kind === "time" && c.minutes) return `Adds ${c.minutes![size]} minutes to your hiding time if it is in your hand at the end of the round.`;
  if (c.curse) {
    const t = curseText(c.curse, size);
    return `${t.text} Casting cost: ${t.cost}`;
  }
  return c.text.replace(/\{(\d+)\}/g, (_, i) => String(c.values?.[Number(i)] ? sized(c.values[Number(i)], size) : "?"));
}

/** Minutes a Move gives the hider to settle into a new zone. */
export const MOVE_MIN: Sized = [10, 20, 60];

const time = (key: string, s: number, m: number, l: number, count: number): CardType => ({
  key,
  kind: "time",
  name: `Time bonus +${l} min (large)`,
  count,
  text: `Adds ${s} / ${m} / ${l} min (small / medium / large) to your time if it is in your hand when you are found.`,
  minutes: { small: s, medium: m, large: l },
});

export const POWERUPS = {
  veto: "veto",
  randomize: "randomize",
  discard1: "discard1-draw2",
  discard2: "discard2-draw3",
  expand: "draw1-expand1",
  duplicate: "duplicate",
  move: "move",
  /** Expansion Pack Vol. 1. */
  discard3: DISCARD3,
  expand2: EXPAND2,
} as const;

export const CARD_TYPES: CardType[] = [
  time("time-1", 2, 3, 5, 25),
  time("time-2", 4, 6, 10, 15),
  time("time-3", 6, 9, 15, 10),
  time("time-4", 8, 12, 20, 3),
  time("time-5", 12, 18, 30, 2),
  {
    key: POWERUPS.veto,
    kind: "powerup",
    name: "Veto question",
    count: 4,
    text: "Play instead of answering a question. No answer is given, and no reward is earned. (The question still counts as asked.)",
  },
  {
    key: POWERUPS.randomize,
    kind: "powerup",
    name: "Randomize question",
    count: 4,
    text: "Play instead of answering a question. A new unasked question from the same category is chosen, at random, which you answer instead.",
  },
  {
    key: POWERUPS.discard1,
    kind: "powerup",
    name: "Discard 1, draw 2",
    count: 4,
    text: "Discard one other card from your hand. Then, draw and keep two cards from the hider deck.",
  },
  {
    key: POWERUPS.discard2,
    kind: "powerup",
    name: "Discard 2, draw 3",
    count: 4,
    text: "Discard two other cards from your hand. Then, draw and keep three cards from the hider deck.",
  },
  {
    key: POWERUPS.expand,
    kind: "powerup",
    name: "Draw 1, expand hand by 1",
    count: 2,
    text: "Draw one card from the hider deck. For the rest of the round, you can hold one additional card in your hand.",
  },
  {
    key: POWERUPS.duplicate,
    kind: "powerup",
    name: "Duplicate another card",
    count: 2,
    text: "Play this card as a copy of any other card in your hand. This may be used to duplicate a time bonus at the end of your round.",
  },
  {
    key: POWERUPS.move,
    kind: "powerup",
    name: "Move",
    count: 1,
    text: "Discard your hand and send the seekers the location of your transit station. This card grants a {0} minute period to establish a new hiding zone somewhere else on the game map. The seekers are frozen and your hiding timer is paused until this new hiding period has concluded. This card cannot be played during the endgame.",
    values: [MOVE_MIN],
  },
  ...CURSES.map((c) => ({
    key: c.key,
    kind: "curse" as const,
    name: c.name,
    count: 1,
    text: `${curseTextAllSizes(c).text} Casting cost: ${curseTextAllSizes(c).cost}`,
    curse: c,
  })),
];

export const CARD_BY_KEY = new Map([...CARD_TYPES, ...EXPANSION1_CARDS, ...EXPERT_NEW_CARDS].map((c) => [c.key, c]));

/** One physical card: its position in the full deck list and its type key. */
export interface Card {
  id: number;
  key: string;
}

/**
 * Every card in the deck, unshuffled. Expansion cards follow the home game's
 * 100, so a card's id means the same thing with and without them.
 */
export function fullDeck(expansion1 = false): Card[] {
  const out: Card[] = [];
  for (const t of expansion1 ? [...CARD_TYPES, ...EXPANSION1_CARDS] : CARD_TYPES) for (let i = 0; i < t.count; i++) out.push({ id: out.length, key: t.key });
  return out;
}

const EXPERT_ID_BASE = 1000;
/** Ids kept for each kind of Expert card, more than any deck will hold. */
const EXPERT_BLOCK_SIZE = 50;
const expertId = (key: string, copy: number) => EXPERT_ID_BASE + EXPERT_BLOCKS[key] * EXPERT_BLOCK_SIZE + copy;

/** Every card id any deck can use, and its type key. */
export const KEY_BY_ID = new Map<number, string>([
  ...fullDeck(true).map((c): [number, string] => [c.id, c.key]),
  ...Object.keys(EXPERT_BLOCKS).flatMap((key) => Array.from({ length: EXPERT_BLOCK_SIZE }, (_, i): [number, string] => [expertId(key, i), key])),
]);

/**
 * The draft Expert Mode deck, unshuffled (see expert.ts for what is known and
 * what is estimated). Home game cards keep their ids. The list goes into the
 * game's config, so a game keeps the deck it was started with.
 */
export function expertDeck(): Card[] {
  const core = fullDeck();
  const kept = CORE_CURSES_KEPT.slice(0, Math.max(0, EXPERT_CURSE_COUNT - EXPERT_CURSES.length));
  const counts: [string, number][] = [
    ...EXPERT_DRAFT.map((d): [string, number] => [d.key, d.count]),
    ...EXPERT_CURSES.map((c): [string, number] => [c.key, 1]),
    ...kept.map((key): [string, number] => [key, 1]),
  ];
  return counts.flatMap(([key, count]) => {
    const own = core.filter((c) => c.key === key).slice(0, count);
    return [...own, ...Array.from({ length: count - own.length }, (_, i) => ({ id: expertId(key, i), key }))];
  });
}

/** mulberry32: small seeded RNG so a game replays identically everywhere. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Question categories as far as cards and the once-only rule go. */
export type Category =
  | "matching"
  | "measuring"
  | "radar"
  | "thermometer"
  | "tentacles"
  | "photo"
  | "weather"
  | "transit-line";

/**
 * How many cards the hider draws and keeps for an answered question.
 * Expert Mode (season 20): matching, radar and thermometer draw 2 keep 1 on
 * a yes and 4 keep 2 on a no; weather 2 keep 1, photo 1 keep 1.
 */
export function drawRule(
  ruleset: Ruleset,
  category: Category,
  positiveAnswer: boolean,
): { draw: number; keep: number } {
  if (ruleset === "expert") {
    if (category === "photo") return { draw: 1, keep: 1 };
    if (category === "weather") return { draw: 2, keep: 1 };
    return positiveAnswer ? { draw: 2, keep: 1 } : { draw: 4, keep: 2 };
  }
  switch (category) {
    case "matching":
    case "measuring":
    case "transit-line":
      return { draw: 3, keep: 1 };
    case "radar":
    case "thermometer":
    case "weather":
      return { draw: 2, keep: 1 };
    case "tentacles":
      return { draw: 4, keep: 2 };
    case "photo":
      return { draw: 1, keep: 1 };
  }
}

/** Minutes the hider has to answer. Photos take longer, longest in large games. */
export function answerLimitMin(category: Category, size: GameSize): number {
  if (category === "photo") return size === "large" ? 20 : 10;
  return 5;
}

/** Photo questions for the standard rules (from the home game question list). */
export const STANDARD_PHOTOS = [
  "A tree",
  "The sky",
  "You (a selfie)",
  "Widest street",
  "Tallest structure in your sightline",
  "Any building visible from your station",
  "Tallest building visible from your station",
  "Trace the nearest street or path",
  "Two buildings",
  "Restaurant interior",
  "Train platform",
  "Park",
  "Grocery store aisle",
  "Place of worship",
];

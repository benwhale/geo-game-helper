import type { GameSize, Ruleset } from "../game";

/**
 * The hider deck from the Hide and Seek home game. Counts come from the
 * card list at jet-lag-web.pages.dev/cards (blank cards left out). Time
 * bonus cards print one value per game size; the large values (5 to 30
 * minutes) match that list, and the small and medium values are the ones
 * printed on the cards (40% and 60% of large).
 */
export type CardKind = "time" | "powerup" | "curse";

export interface CardType {
  key: string;
  kind: CardKind;
  name: string;
  count: number;
  /** One-line rules summary shown on the card. */
  text: string;
  /** Time bonus minutes by game size. */
  minutes?: Record<GameSize, number>;
}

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
    text: "Play instead of answering. The question counts as asked, and you draw nothing.",
  },
  {
    key: POWERUPS.randomize,
    kind: "powerup",
    name: "Randomize question",
    count: 4,
    text: "Play instead of answering. A random unasked question from the same category is asked instead.",
  },
  {
    key: POWERUPS.discard1,
    kind: "powerup",
    name: "Discard 1, draw 2",
    count: 4,
    text: "Discard one other card and draw two.",
  },
  {
    key: POWERUPS.discard2,
    kind: "powerup",
    name: "Discard 2, draw 3",
    count: 4,
    text: "Discard two other cards and draw three.",
  },
  {
    key: POWERUPS.expand,
    kind: "powerup",
    name: "Draw 1, expand hand by 1",
    count: 2,
    text: "Draw one card. Your hand limit goes up by one for the rest of the round.",
  },
  {
    key: POWERUPS.duplicate,
    kind: "powerup",
    name: "Duplicate another card",
    count: 2,
    text: "Play as a copy of another card in your hand. Still in hand at the end, it doubles your biggest time bonus.",
  },
  {
    key: POWERUPS.move,
    kind: "powerup",
    name: "Move",
    count: 1,
    text: "Discard your whole hand and tell the seekers your station. Travel to a new zone while your timer pauses and the seekers wait. Not in the endgame.",
  },
  ...(
    [
      ["Bridge Troll", "Seekers must be under a bridge when they ask their next question."],
      ["Cairn", "You build a cairn of natural rocks; the seekers must build one as tall."],
      ["Distant Cuisine", "Seekers must eat at a restaurant themed on a far away country or region."],
      ["Drained Brain", "Ban some questions for the rest of the round (discard your hand to cast)."],
      ["Egg Partner", "Seekers must get an egg and keep it safe; it counts as a seeker."],
      ["Endless Tumble", "Seekers must roll a die 100 ft and land the number you name."],
      ["Gambler's Feet", "Seekers roll a die for how many steps they may take at a time."],
      ["Hidden Hangman", "Seekers must beat you at hangman before asking again."],
      ["Impressionable Consumer", "Seekers must buy something they saw advertised."],
      ["Jammed Door", "Seekers must roll two dice to go through doorways."],
      ["Labyrinth", "You draw a maze; the seekers must solve it before asking again."],
      ["Lemon Phylactery", "Seekers must keep a lemon touching one of them."],
      ["Luxury Car", "Seekers must photograph a car more expensive than the one you photograph."],
      ["Mediocre Travel Agent", "Seekers must visit a place you choose and bring a souvenir."],
      ["Overflowing Chalice", "Your next questions draw an extra card."],
      ["Ransom Note", "Seekers must ask their next question as a cut-out ransom note."],
      ["Right Turn", "Seekers may only turn right at street intersections."],
      ["Spotty Memory", "A rolled question category is disabled for a while."],
      ["The Bird Guide", "Seekers must film a bird for as long as you did."],
      ["The Unguided Tourist", "Seekers must find the place in a Street View image you send."],
      ["The U-Turn", "Seekers must get off and turn back at the next station if heading the wrong way."],
      ["Urban Explorer", "Seekers can't ask questions on platforms or in stations."],
      ["Water Weight", "Seekers must carry a large amount of liquid."],
      ["Zoologist", "Seekers must photograph an animal in the same category as yours."],
    ] as const
  ).map(([name, text]) => ({
    key: `curse-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`,
    kind: "curse" as const,
    name: `Curse of ${name.replace(/^The /, "the ")}`,
    count: 1,
    text: `${text} Paraphrased: check the real card for its casting cost and details.`,
  })),
];

export const CARD_BY_KEY = new Map(CARD_TYPES.map((c) => [c.key, c]));

/** One physical card: its position in the full deck list and its type key. */
export interface Card {
  id: number;
  key: string;
}

/** Every card in the deck, unshuffled. */
export function fullDeck(): Card[] {
  const out: Card[] = [];
  for (const t of CARD_TYPES) for (let i = 0; i < t.count; i++) out.push({ id: out.length, key: t.key });
  return out;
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

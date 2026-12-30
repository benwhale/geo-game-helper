import type { GameSize } from "../game";
import { EXPANSION1_CURSES } from "./expansion1";

/**
 * The 24 curses of the Hide and Seek home game deck, transcribed from the
 * card images at jet-lag-web.pages.dev/cards (lifack.ch/cards is the same
 * site), with the extra rulings from its rulebook page
 * jet-lag-web.pages.dev/docs/hiding/the_hider_deck/curses. Checked 10 Dec 2026.
 *
 * Card text keeps the printed wording. Numbers that differ by game size are
 * written as {0}, {1}, ... in the text and listed in `values` as
 * [small, medium, large]; `curseText` fills in the right one.
 *
 * The structured fields (cost, duration, blocks, bonus) are what the
 * simulator enforces. Anything it cannot check (a photo of a car, a rock
 * tower) is a "manual" cost the players settle themselves.
 */

export type Sized = [small: number, medium: number, large: number];

export type CurseCost =
  /** Discard this many other cards. */
  | { kind: "discard"; n: number }
  | { kind: "discardHand" }
  /** A power-up (some cards' official list leaves out Move). */
  | { kind: "discardPowerup"; notMove?: boolean }
  /** This many time bonuses (one unless given). */
  | { kind: "discardTimeBonus"; n?: number }
  /** This many other curses. */
  | { kind: "discardCurse"; n: number }
  /** This many of one particular card. */
  | { kind: "discardCard"; key: string; n: number }
  /** Time bonuses worth at least this many minutes in total. */
  | { kind: "discardMinutes"; min: Sized }
  /** Seekers must be at least this many miles from the hider. */
  | { kind: "seekersAway"; miles: Sized }
  /** Seekers must be at most this many miles from the hider. */
  | { kind: "seekersWithin"; miles: Sized }
  /** The hider's zone shrinks to half its radius, and they must be inside it. */
  | { kind: "halfZone" }
  /** The last question was asked in the endgame. */
  | { kind: "lastQuestionInEndgame" }
  /** Roll a d6; on these faces the curse has no effect. */
  | { kind: "roll"; failOn: number[] }
  /** The seekers' next question earns the hider nothing. */
  | { kind: "freeQuestion" }
  /** Something the players check themselves (a photo, a maze, a place). */
  | { kind: "manual" };

export type CurseDuration =
  /** Until the seekers do the task and press Cleared. */
  | { kind: "untilCleared"; /** Clears by itself after this long. */ autoMin?: Sized }
  /** A fixed time, by game size. */
  | { kind: "minutes"; min: Sized }
  /** For the rest of the hider's run. */
  | { kind: "restOfRun" }
  /** The next n question answers. */
  | { kind: "answers"; n: number }
  /** The next n questions asked. */
  | { kind: "questions"; n: number }
  /** Takes effect at once and is over. */
  | { kind: "instant" };

export interface CurseInfo {
  key: string;
  /** Printed title, e.g. "Curse of the Bridge Troll". */
  name: string;
  /** Printed effect text, with {i} for sized values. */
  text: string;
  values?: Sized[];
  /** Printed casting cost. */
  costText: string;
  cost: CurseCost;
  duration: CurseDuration;
  /** What it stops the seekers doing while it is active (rulebook: at most one such curse at a time). */
  blocks: { questions: boolean; transit: boolean };
  /** Bonus minutes the hider can be awarded (egg broken, lemon dropped...). */
  bonus?: { min: Sized; when: string };
  /** Can't be cast in the endgame. */
  notInEndgame?: boolean;
  /** False when only a person can cast it (a photo, push-ups, a queue): the computer hider doesn't. */
  computer?: boolean;
  /** Extra ruling from the rulebook's curse notes, shortened. Empty when there is none. */
  ruling: string;
}

const Q = { questions: true, transit: false };
const QT = { questions: true, transit: true };
const NONE = { questions: false, transit: false };

export const CURSES: CurseInfo[] = [
  {
    key: "curse-bridge-troll",
    name: "Curse of the Bridge Troll",
    text: "The seekers must ask their next question from under a bridge.",
    costText: "Seekers must be at least {0} miles from you.",
    values: [[1, 5, 30]],
    cost: { kind: "seekersAway", miles: [1, 5, 30] },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling:
      "A bridge is any elevated structure carrying a path, road or railway. Every seeker must have part of their body under part of the bridge when the question is asked. Remove this curse from the deck if the map has no bridges.",
  },
  {
    key: "curse-cairn",
    name: "Curse of the Cairn",
    text:
      "You have one attempt to stack as many rocks on top of each other as you can in a freestanding tower. Each rock may only touch one other rock. Once you have added a rock to the tower, it may not be removed. Before adding another rock, the tower must stand for at least five seconds. If at any point, any rock other than the base rock touches the ground, your tower has fallen. Once your tower falls, tell the seekers how many rocks high your tower was when it last stood for five seconds. The seekers must then construct a rock tower of the same number of rocks, under the same parameters, before asking another question. If their tower falls, they must restart. The rocks must be found in nature, and both teams must disperse the rocks after building.",
    costText: "Build a rock tower.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling:
      "Don't start building if you couldn't cast a curse right now; once built, cast it at once. \"Found in nature\" just means you find the rocks yourself rather than buy them.",
  },
  {
    key: "curse-distant-cuisine",
    name: "Curse of the Distant Cuisine",
    text:
      "Find a restaurant within your zone that explicitly serves food from a specific foreign country. The seekers must visit a restaurant serving food from a country that is an equal or greater distance away before asking another question.",
    costText: "You must be at the restaurant.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling:
      "The restaurant must name a single country, or a region within one country, in its name or menu (an \"Asian\" restaurant doesn't count). Distance is from your exact spot to the nearest point of that country.",
  },
  {
    key: "curse-drained-brain",
    name: "Curse of the Drained Brain",
    text: "Choose three questions in different categories. The seekers cannot ask those questions for the rest of your run.",
    costText: "Discard your hand.",
    cost: { kind: "discardHand" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling:
      "Can be cast between a question and its answer (discarding your hand before the reward), but you can't ban the question just asked. Banned questions can't be asked even at a higher cost.",
  },
  {
    key: "curse-egg-partner",
    name: "Curse of the Egg Partner",
    text:
      "The seekers must acquire an egg before asking another question. This egg is now treated as an official team member of the seekers. If any team members are abandoned or killed (defined as any crack, in the egg's case) before the end of your run, you are awarded an extra {0} minutes. This curse cannot be played during the endgame.",
    values: [[30, 45, 60]],
    costText: "Discard two cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "untilCleared" },
    blocks: Q,
    bonus: { min: [30, 45, 60], when: "the egg cracks or a seeker is abandoned" },
    notInEndgame: true,
    ruling:
      "It must be a real egg; any visible crack kills it. For other curses that need all seekers to do something, the egg counts as a seeker. Remove it from the deck if you don't want to buy things in the game.",
  },
  {
    key: "curse-endless-tumble",
    name: "Curse of the Endless Tumble",
    text:
      "Seekers must roll a die at least 100 feet and have it land on a 5 or a 6 before they can ask another question. The die must roll the full distance, unaided, using only the momentum from the initial throw and gravity to travel the 100 feet. If the seekers accidentally hit someone with a die, you are awarded a {0} minute bonus.",
    values: [[10, 20, 30]],
    costText: "Roll a die. If it's a 5 or a 6, this card has no effect.",
    cost: { kind: "roll", failOn: [5, 6] },
    duration: { kind: "untilCleared" },
    blocks: Q,
    bonus: { min: [10, 20, 30], when: "the seekers hit someone with the die" },
    ruling: "100 feet is measured along the ground; rolling it down a slope is fine. A lost die or one that doesn't land flat doesn't count.",
  },
  {
    key: "curse-gambler-s-feet",
    name: "Curse of the Gambler's Feet",
    text:
      "For the next {0} minutes, seekers must roll a die before they take any steps in any direction. They may take that many steps before rolling again.",
    values: [[20, 40, 60]],
    costText: "Roll a die. If it's an even number, this curse has no effect.",
    cost: { kind: "roll", failOn: [2, 4, 6] },
    duration: { kind: "minutes", min: [20, 40, 60] },
    blocks: NONE,
    ruling:
      "Use a d6. Seekers may roll separately or share one die. Accidental extra steps are made up by rolling afterwards; extra steps are only allowed where stopping would be unsafe.",
  },
  {
    key: "curse-hidden-hangman",
    name: "Curse of the Hidden Hangman",
    text:
      "Before asking another question or boarding another form of transportation, seekers must beat the hider in a game of hangman. To play, the hider chooses a 5 letter word, and the game ends after either a correct word guess or 7 wrong letter guesses (head, body, two arms, two legs, and a hat). The hider must respond to all queries within 30 seconds. The seekers cannot challenge the hider for 10 minutes after a loss. After {0} losses, the seekers must wait 10 more minutes and then the curse is cleared.",
    values: [[1, 2, 3]],
    costText: "Discard 2 cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "untilCleared" },
    blocks: QT,
    ruling: "The word must be a real dictionary word in the game's language. If the hider takes over 30 seconds to respond, the curse clears at once.",
  },
  {
    key: "curse-impressionable-consumer",
    name: "Curse of the Impressionable Consumer",
    text:
      "Seekers must enter and gain admission (if applicable) to a location or buy a product that they saw an advertisement for before asking another question. This advertisement must be found out in the world, not on a seeker's device, and must be at least 100 feet from the product or location itself.",
    costText: "The seekers' next question is free.",
    cost: { kind: "freeQuestion" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling:
      "Anything whose main purpose is promoting a product, service or business is an advert. For a service they must pay for and receive it; for a place they must go in. Public places like parks don't count.",
  },
  {
    key: "curse-jammed-door",
    name: "Curse of the Jammed Door",
    text:
      "For the next {0} hours, whenever the seekers want to pass through a doorway into a building, business, train, or other vehicle, they must first roll 2 dice. If they do not roll a 7 or higher, they cannot enter that space (including through other doorways.) Any given doorway can be re-attempted after {1} minutes.",
    values: [
      [0.5, 1, 3],
      [5, 10, 15],
    ],
    costText: "Discard two cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "minutes", min: [30, 60, 180] },
    blocks: NONE,
    ruling: "Roll only once the doorway (or train door) is in sight. Doors between parts of the same building don't need a roll.",
  },
  {
    key: "curse-labyrinth",
    name: "Curse of the Labyrinth",
    text:
      "Spend up to {0} minutes drawing a solvable maze and send a photo of it to the seekers. You cannot use the internet to research maze designs. The seekers must solve the maze before asking another question.",
    values: [[10, 20, 30]],
    costText: "Draw a maze.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "Solvable means an unbroken line from start to end. The time starts with your first line; you may restart the maze but not the timer.",
  },
  {
    key: "curse-lemon-phylactery",
    name: "Curse of the Lemon Phylactery",
    text:
      "Before asking another question, the seekers must each find a lemon and affix it to the outermost layer of their clothes or skin. If, at any point, one of these lemons is no longer touching a seeker, you are awarded an extra {0} minutes. This curse cannot be played during the endgame.",
    values: [[30, 45, 60]],
    costText: "Discard a powerup.",
    cost: { kind: "discardPowerup" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    bonus: { min: [30, 45, 60], when: "a lemon stops touching its seeker" },
    notInEndgame: true,
    ruling: "A real lemon, fixed any way, always touching skin or clothes. Tell the hider at once if it falls.",
  },
  {
    key: "curse-luxury-car",
    name: "Curse of the Luxury Car",
    text: "Take a photo of a car. The seekers must take a photo of a more expensive car before asking another question.",
    costText: "A photo of a car.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "Use the car's list price for its model year, ignoring add-ons. The photo must show enough to identify it; if unsure, agree a model and year together.",
  },
  {
    key: "curse-mediocre-travel-agent",
    name: "Curse of the Mediocre Travel Agent",
    text:
      "Choose any publicly-accessible place within {0} miles of the seekers' current location. They cannot currently be on transit. They must go there, and spend at least {1} minutes there, before asking another question. They must send you at least three photos of them enjoying their vacation, and procure an object to bring you as a souvenir. If this souvenir is lost before they can give it to you, you are awarded an extra {2} minutes.",
    values: [
      [0.25, 0.25, 0.5],
      [5, 5, 10],
      [30, 45, 60],
    ],
    costText: "Their vacation destination must be further from you than their current location.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    bonus: { min: [30, 45, 60], when: "the souvenir is lost" },
    ruling: "The destination can be a small area like a park or shop. The souvenir can be any object, but must be with them when they find you.",
  },
  {
    key: "curse-overflowing-chalice",
    name: "Curse of the Overflowing Chalice",
    text: "For the next three questions, you may draw (not keep) an additional card when drawing from the hider deck.",
    costText: "Discard a card.",
    cost: { kind: "discard", n: 1 },
    duration: { kind: "answers", n: 3 },
    blocks: NONE,
    ruling: "Matching and measuring become draw 4 keep 1, radar and thermometer draw 3 keep 1, photo draw 2 keep 1, tentacles draw 5 keep 2.",
  },
  {
    key: "curse-ransom-note",
    name: "Curse of the Ransom Note",
    text:
      "The next question that the seekers ask must be composed of words and letters cut out of any printed material. The question must be coherent, and include at least 5 words.",
    costText: "Spell out \"ransom note\" as a ransom note (without using this card).",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling:
      "Letters come from material found in the wild, not printed by the seekers. Short forms like \"2\" are fine, and extra context (like a thermometer's start pin) can be sent normally.",
  },
  {
    key: "curse-right-turn",
    name: "Curse of the Right Turn",
    text:
      "For the next {0} minutes, the seekers can only turn right at any street intersection. If, at any point, they find themselves in a dead end where they cannot continue forward or turn right for another 1,000 feet, they may do a full 180. A right turn is defined as a road at any angle that veers to the right of the seekers.",
    values: [[20, 40, 60]],
    costText: "Discard a card.",
    cost: { kind: "discard", n: 1 },
    duration: { kind: "minutes", min: [20, 40, 60] },
    blocks: NONE,
    ruling: "Only street intersections count (roads for cars, and their pavements); it has no effect indoors.",
  },
  {
    key: "curse-spotty-memory",
    name: "Curse of Spotty Memory",
    text:
      "For the rest of your run, one random category of questions will be disabled at all times. After this curse is played, seekers must roll a die to determine the category of questions to be disabled. This category remains disabled until the next question is asked, at which point a die is rolled again to choose a new category. The same category can be disabled multiple times in a row.",
    costText: "Discard a time bonus.",
    cost: { kind: "discardTimeBonus" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "Number the categories before the first roll. In small games, with five categories, a six is rerolled.",
  },
  {
    key: "curse-the-bird-guide",
    name: "Curse of the Bird Guide",
    text:
      "You have one chance to film a bird for as long as possible, up to {0} minutes straight. If, at any point, the bird leaves the frame, your timer is stopped. The seekers must then film a bird for the same amount of time or longer before asking another question.",
    values: [[5, 10, 15]],
    costText: "Film a bird.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "The bird must be in frame from the start; any recognisable part counts. Seekers get unlimited attempts.",
  },
  {
    key: "curse-the-unguided-tourist",
    name: "Curse of the Unguided Tourist",
    text:
      "Send the seekers an unzoomed Google Street View image from a street within 500 feet of where they are now. The shot has to be parallel to the horizon and include at least one human-built structure other than a road. Without using the internet for research, they must find what you sent them in real life before they can use transportation or ask another question. They must send a picture to the hider for verification.",
    costText: "Seekers must be outside.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: QT,
    ruling: "Kerbs and pavements don't count as the structure. Remove it where Street View coverage is poor.",
  },
  {
    key: "curse-the-u-turn",
    name: "Curse of the U-Turn",
    text:
      "The seekers must disembark their current mode of transportation at the next station (as long as that station is serviced by another form of transit in the next {0} hours.)",
    values: [[0.5, 0.5, 1]],
    costText: "Seekers must be heading the wrong way. (Their next station is further from you than they are.)",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: NONE,
    ruling: "The next station is the next stop their train or bus actually makes. You may ask them to confirm it; it still works if the line curves back towards you later.",
  },
  {
    key: "curse-urban-explorer",
    name: "Curse of the Urban Explorer",
    text: "For the rest of your run, seekers cannot ask questions when they are on transit or in a transit station.",
    costText: "Discard 2 cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "Questions already asked on transit must still be answered. Seekers may ask just outside a station, but not on a platform or in a station building.",
  },
  {
    key: "curse-water-weight",
    name: "Curse of Water Weight",
    text:
      "The seekers must acquire and carry at least 2 liters of liquid per seeker for the rest of your run. They cannot ask another question until they have acquired the liquid. The water may be distributed between seekers as they see fit. If the liquid is lost or abandoned at any point after acquisition, the hider is awarded a {0} minute bonus.",
    values: [[30, 30, 60]],
    costText: "Seekers must be within 1,000 feet (300 meters) of a body of water.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    bonus: { min: [30, 30, 60], when: "the liquid is lost or abandoned" },
    ruling:
      "Drinks they already carried don't count. It's abandoned once no seeker is within 10 feet. The body of water must be on the map and can't be a pool.",
  },
  {
    key: "curse-zoologist",
    name: "Curse of the Zoologist",
    text:
      "Take a photo of a wild fish, bird, mammal, reptile, amphibian, or bug. The seekers must take a picture of a wild animal in the same category before asking another question.",
    costText: "A photo of an animal.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "Wild means not kept by people (farms and sanctuaries don't count). Settle disputes with Wikipedia; crustaceans and other animals outside these categories don't count.",
  },
];

export const CURSE_BY_KEY = new Map([...CURSES, ...EXPANSION1_CURSES].map((c) => [c.key, c]));

/** Costs paid with cards, which a Discard Me can cover whole. */
export const costsCards = (c: CurseCost) => c.kind.startsWith("discard");

const SIZE_INDEX: Record<GameSize, number> = { small: 0, medium: 1, large: 2 };

export const sized = (v: Sized, size: GameSize) => v[SIZE_INDEX[size]];

function fill(text: string, values: Sized[] | undefined, show: (v: Sized) => string): string {
  return text.replace(/\{(\d+)\}/g, (_, i) => (values?.[Number(i)] ? show(values[Number(i)]) : "?"));
}

/** Card text with the numbers for this game size. */
export function curseText(c: CurseInfo, size: GameSize): { text: string; cost: string } {
  const show = (v: Sized) => String(sized(v, size));
  return { text: fill(c.text, c.values, show), cost: fill(c.costText, c.values, show) };
}

/** Card text with all three sizes, as printed ("S 1 / M 5 / L 30"). */
export function curseTextAllSizes(c: CurseInfo): { text: string; cost: string } {
  const show = (v: Sized) => `S ${v[0]} / M ${v[1]} / L ${v[2]}`;
  return { text: fill(c.text, c.values, show), cost: fill(c.costText, c.values, show) };
}

/**
 * Expert Mode expansion (season 20): 50 cards, on sale from Nebula since
 * 25 Nov 2026. No card list is public yet. "store" cards are legible in the
 * store's product photos (store.nebula.tv/products/jet-lag-the-game-expert-mode-expansion-pack);
 * "episode" cards are as shown on screen in season 20, and the home-game
 * printing may word them differently.
 * Recorded for reference, not shuffled into the simulator's deck.
 */
export const EXPERT_CURSES_SEEN: {
  name: string;
  text: string;
  costText: string;
  source: "store" | "episode";
}[] = [
  {
    name: "Curse of the Pocketwatch",
    text:
      "For the rest of the round, during any card draw, you may keep as many time bonuses as you wish. In instances where the hider may keep multiple cards, the choice to keep multiple time bonuses counts as one card kept.",
    costText: "Reduce your hand size by 1.",
    source: "store",
  },
  {
    name: "Curse of the Sandman",
    text: "Remove everything other than time bonuses from the deck for the rest of the round.",
    costText: "Discard everything in your hand other than time bonuses.",
    source: "store",
  },
  {
    name: "Curse of the Bermuda Triangle",
    text:
      "Seekers may only ask photo and radar questions until they get a hit.",
    costText: "While this curse is active, any radar may be asked as many times as you wish, at a cost of draw 2 keep 1. There is no penalty for a miss.",
    source: "episode",
  },
  {
    name: "Curse of the Rail Tycoon",
    text:
      "Draw and keep one card for every station the seekers stop at before they next disembark.",
    costText: "Discard one random card.",
    source: "episode",
  },
  {
    name: "Curse of Rochambeau",
    text:
      "Seekers may not disembark their train until they defeat the hider in a game of Rock-Paper-Scissors. You may attempt a game in between each stop on the train.",
    costText: "Discard at least 30 minutes worth of time bonuses.",
    source: "episode",
  },
  {
    name: "Curse of the Connoisseur",
    text:
      "Choose a question category. For the rest of the round, you may draw (not keep) an additional card when the seekers ask a question from that category.",
    costText: "Discard a card.",
    source: "episode",
  },
  {
    name: "Curse of the Thirsty Toad",
    text:
      "For the rest of the round, the seekers must submerge their hand in water whenever they ask a question. The water cannot be traveling with them.",
    costText: "Discard two curses.",
    source: "episode",
  },
  {
    name: "Curse of the Beholder",
    text:
      "For the rest of the round, all non-photo questions allow you to keep an extra card.",
    costText: "Photo questions are free for the rest of the round.",
    source: "episode",
  },
  {
    name: "Curse of the Snack Zone",
    text:
      "Before asking another question, the seekers must acquire a snack created in the country they're playing in, and—without colluding—use the same one-word adjective to describe it. They may make an attempt every 15 minutes, but may never re-use words.",
    costText: "Eat a snack created in the country you're playing in.",
    source: "episode",
  },
  {
    name: "Curse of Fortuna",
    text:
      "For the rest of the round, you may roll a die after answering a question, but before drawing cards. If you roll a four or above, your reward is doubled. If you roll a three or below, you get no reward. You do not need to roll the die.",
    costText: "Discard a random card.",
    source: "episode",
  },
];

/** Question categories Spotty Memory rolls over, in die order. */
export function spottyCategories(ruleset: "standard" | "expert", size: GameSize): string[] {
  if (ruleset === "expert") return ["matching", "radar", "thermometer", "weather", "photo"];
  const all = ["matching", "measuring", "radar", "thermometer", "tentacles", "photo"];
  return size === "small" ? all.filter((c) => c !== "tentacles") : all;
}

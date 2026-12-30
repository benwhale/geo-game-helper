import type { CardType } from "./cards";
import type { CurseInfo, Sized } from "./curses";

/**
 * A DRAFT of the Expert Mode hider deck (season 20, Hide + Seek: Italy).
 *
 * No card list is public yet. What is known comes from the Expert Mode
 * Expansion Pack's store photos, from cards shown on screen in season 20 and
 * from viewers' comments; the home-game printing may word things
 * differently. The rest is estimated from the home game's deck. Every
 * estimate says so, in EXPERT_DRAFT's `basis` and in a card's `draft` note.
 *
 * To add a card once its text is known:
 *  1. A curse goes in EXPERT_CURSES, and takes the place of the last curse in
 *     CORE_CURSES_KEPT. Any other card goes in EXPERT_NEW_CARDS.
 *  2. Give it the next free number in EXPERT_BLOCKS. Never change or reuse a
 *     number: saved games refer to cards by it.
 *  3. For a card that isn't a curse, add its count to EXPERT_DRAFT and take
 *     the same number off the estimates there.
 * A game stores the ids of the cards it was dealt, so adding cards or changing
 * counts leaves saved games alone. Values and text are looked up by id: a
 * corrected number of minutes also changes the totals of saved games.
 */

const NONE = { questions: false, transit: false };

export const POCKETWATCH = "curse-pocketwatch";
export const SANDMAN = "curse-sandman";
export const BERMUDA = "curse-bermuda-triangle";
export const RAIL_TYCOON = "curse-rail-tycoon";
export const CONNOISSEUR = "curse-connoisseur";
export const BEHOLDER = "curse-beholder";
export const FORTUNA = "curse-fortuna";

/** Expert curses whose card text and cost are both known. */
export const EXPERT_CURSES: CurseInfo[] = [
  {
    // Store photo.
    key: POCKETWATCH,
    name: "Curse of the Pocketwatch",
    text:
      "For the rest of the round, during any card draw, you may keep as many time bonuses as you wish. In instances where the hider may keep multiple cards, the choice to keep multiple time bonuses counts as one card kept.",
    costText: "Reduce your hand size by 1.",
    cost: { kind: "handSize", n: 1 },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "",
  },
  {
    // Store photo, and shown in season 20.
    key: SANDMAN,
    name: "Curse of the Sandman",
    text: "Remove everything other than time bonuses from the deck for the rest of the round.",
    costText: "Discard everything in your hand other than time bonuses.",
    cost: { kind: "discardNonTime" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "",
  },
  {
    key: BERMUDA,
    name: "Curse of the Bermuda Triangle",
    text: "Seekers may only ask photo and radar questions until they get a hit.",
    costText:
      "While this curse is active, any radar may be asked as many times as you wish, at a cost of draw 2 keep 1. There is no penalty for a miss.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: NONE,
    ruling: "The app clears it when a radar is answered yes.",
  },
  {
    key: RAIL_TYCOON,
    name: "Curse of the Rail Tycoon",
    text: "Draw and keep one card for every station the seekers stop at before they next disembark.",
    costText: "Discard one random card.",
    cost: { kind: "discardRandom" },
    duration: { kind: "untilCleared" },
    blocks: NONE,
    ruling: "The app draws the cards as the seekers' journey reaches each stop, and clears it when they get off.",
  },
  {
    key: "curse-rochambeau",
    name: "Curse of Rochambeau",
    text:
      "Seekers may not disembark their train until they defeat the hider in a game of Rock-Paper-Scissors. You may attempt a game in between each stop on the train.",
    costText: "Discard at least {0} minutes worth of time bonuses.",
    values: [[12, 18, 30]],
    cost: { kind: "discardMinutes", min: [12, 18, 30] },
    duration: { kind: "untilCleared" },
    blocks: NONE,
    computer: false,
    ruling:
      "Plays can be sent one at a time, as long as the second side can't see the first play. It clears by itself if the train reaches its terminus or the seekers must get off for a reason outside the game. Only cast it while they are on transit without reserved seats.",
  },
  {
    key: CONNOISSEUR,
    name: "Curse of the Connoisseur",
    text:
      "Choose a question category. For the rest of the round, you may draw (not keep) an additional card when the seekers ask a question from that category.",
    costText: "Discard a card.",
    cost: { kind: "discard", n: 1 },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "",
  },
  {
    key: "curse-thirsty-toad",
    name: "Curse of the Thirsty Toad",
    text:
      "For the rest of the round, the seekers must submerge their hand in water whenever they ask a question. The water cannot be traveling with them.",
    costText: "Discard two curses.",
    cost: { kind: "discardCurse", n: 2 },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "",
  },
  {
    key: BEHOLDER,
    name: "Curse of the Beholder",
    text: "For the rest of the round, all non-photo questions allow you to keep an extra card.",
    costText: "Photo questions are free for the rest of the round.",
    cost: { kind: "manual" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "A free question earns the hider no cards.",
  },
  {
    key: "curse-snack-zone",
    name: "Curse of the Snack Zone",
    text:
      "Before asking another question, the seekers must acquire a snack created in the country they're playing in, and—without colluding—use the same one-word adjective to describe it. They may make an attempt every 15 minutes, but may never re-use words.",
    costText: "Eat a snack created in the country you're playing in.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: { questions: true, transit: false },
    computer: false,
    ruling:
      "Any food is a snack. A packaged one must show it was made in the country you're playing in; an unpackaged one counts if some of the making or assembly happened there.",
  },
  {
    key: FORTUNA,
    name: "Curse of Fortuna",
    text:
      "For the rest of the round, you may roll a die after answering a question, but before drawing cards. If you roll a four or above, your reward is doubled. If you roll a three or below, you get no reward. You do not need to roll the die.",
    costText: "Discard a random card.",
    cost: { kind: "discardRandom" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    // The roll breaks even on average, so the computer has no use for it.
    computer: false,
    ruling: "",
  },
  {
    key: "curse-hoarfrost",
    name: "Curse of the Hoarfrost",
    text: "For the rest of the round, at least one seeker must be holding a piece of ice when they ask a question.",
    costText: "You must be holding a piece of ice.",
    cost: { kind: "manual" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-viral-moment",
    name: "Curse of the Viral Moment",
    text:
      "The seekers must successfully flip a bottle, landing it upright, before asking another question. They may only attempt a flip once every 30 minutes. This curse cannot be played during the endgame.",
    costText: "You have one attempt to flip a bottle. If it does not land upright, this curse has no effect.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: { questions: true, transit: false },
    notInEndgame: true,
    computer: false,
    ruling: "",
  },
];

/** What is still unsure on an Expert curse whose text is known. */
const CURSE_DRAFT_NOTES: Record<string, string> = {
  "curse-rochambeau": "The 30-minute cost is from season 20 (a large game). The small and medium costs are estimates.",
  "curse-viral-moment":
    "The 30-minute wait is from season 20 (a large game); smaller games may have a shorter one. Flip your bottle before casting: if it doesn't land upright, discard this card instead.",
};

/**
 * Expert curses known only from rulings in the rulebook. Their card text and
 * casting cost haven't been seen, so they are left out of the draft deck.
 */
export const EXPERT_CURSES_WITHOUT_TEXT = [
  "Curse of William Tell",
  "Curse of the Cha Cha Slide",
  "Curse of the Hitchhiker",
  "Curse of the Doorman",
  "Curse of the Open Heart",
];

/**
 * Home game curses that fill the draft's curses up to 24, the home game's
 * number. A Luxury Car was reportedly drawn in season 20, so some do stay;
 * which others is a guess. As Expert curses are added, the last ones here go.
 */
export const CORE_CURSES_KEPT = [
  "curse-luxury-car",
  "curse-hidden-hangman",
  "curse-jammed-door",
  "curse-drained-brain",
  "curse-spotty-memory",
  "curse-mediocre-travel-agent",
  "curse-urban-explorer",
  "curse-lemon-phylactery",
  "curse-egg-partner",
  "curse-water-weight",
  "curse-the-u-turn",
  "curse-bridge-troll",
  "curse-gambler-s-feet",
  "curse-right-turn",
];

/** Curses in the draft deck, as in the home game. */
export const EXPERT_CURSE_COUNT = 24;

export const TIME_45 = "time-45";
export const RANDOM_TIME = "time-random";

/**
 * Only large-game values have been seen. Home game bonuses print 40% and 60%
 * of the large value for small and medium games, so these do too.
 */
const scaled = (large: number): Sized => [large * 0.4, large * 0.6, large];

/** Expert cards other than curses that the home game doesn't have. */
export const EXPERT_NEW_CARDS: CardType[] = [
  {
    key: TIME_45,
    kind: "time",
    name: "Time bonus +45 min (large)",
    count: 0,
    text: "Adds 18 / 27 / 45 min (small / medium / large) to your time if it is in your hand when you are found.",
    minutes: { small: 18, medium: 27, large: 45 },
    draft: "45 minutes is from season 20 (a large game). The small and medium values are estimates.",
  },
  {
    key: RANDOM_TIME,
    kind: "time",
    name: "Random Time Bonus",
    count: 0,
    text: "Roll a die at the end of the round. 1: {0} minutes, 2: {1} minutes, 3: {2} minutes, 4: {3} minutes, 5: {4} minutes, 6: {5} minutes",
    values: [10, 20, 30, 40, 50, 60].map(scaled),
    dice: [10, 20, 30, 40, 50, 60].map(scaled),
    draft: "10 to 60 minutes is from season 20 (a large game). The small and medium values are estimates.",
  },
  // Counts live in EXPERT_DRAFT; a curse is one card, as in the other decks.
  ...EXPERT_CURSES.map((c) => ({
    key: c.key,
    kind: "curse" as const,
    name: c.name,
    count: 1,
    text: "",
    curse: c,
    draft: CURSE_DRAFT_NOTES[c.key],
  })),
];

/** Number for each kind of card's ids. Add to the end; never change one. */
export const EXPERT_BLOCKS: Record<string, number> = {
  // More copies of home game cards than its box holds.
  "time-4": 0,
  "time-5": 1,
  [TIME_45]: 2,
  [RANDOM_TIME]: 3,
  [POCKETWATCH]: 4,
  [SANDMAN]: 5,
  [BERMUDA]: 6,
  [RAIL_TYCOON]: 7,
  "curse-rochambeau": 8,
  [CONNOISSEUR]: 9,
  "curse-thirsty-toad": 10,
  [BEHOLDER]: 11,
  "curse-snack-zone": 12,
  [FORTUNA]: 13,
  "curse-hoarfrost": 14,
  "curse-viral-moment": 15,
};

/**
 * Time bonuses and power-ups in the draft. It keeps the home game's shape: 55
 * time bonuses, 21 power-ups and 24 curses. The 25 five-minute bonuses are
 * gone, and their places go to bigger bonuses.
 */
export const EXPERT_DRAFT: { key: string; count: number; basis: "reported" | "estimate"; why: string }[] = [
  { key: "time-2", count: 15, basis: "reported", why: "viewers think the home game's number is unchanged" },
  { key: "time-3", count: 10, basis: "estimate", why: "the home game's number" },
  { key: "time-4", count: 10, basis: "estimate", why: "home game has 3" },
  { key: "time-5", count: 8, basis: "estimate", why: "home game has 2" },
  { key: TIME_45, count: 4, basis: "estimate", why: "a hider held 3 at once, so at least 3" },
  { key: RANDOM_TIME, count: 8, basis: "estimate", why: "seen in the show, number unknown" },
  { key: "veto", count: 4, basis: "reported", why: "viewers counted 4 in episode 1" },
  { key: "randomize", count: 4, basis: "estimate", why: "the home game's number" },
  { key: "discard1-draw2", count: 4, basis: "estimate", why: "the home game's number" },
  { key: "discard2-draw3", count: 4, basis: "estimate", why: "the home game's number" },
  { key: "draw1-expand1", count: 2, basis: "estimate", why: "the home game's number" },
  { key: "duplicate", count: 2, basis: "reported", why: "viewers counted 2 in episode 1" },
  { key: "move", count: 1, basis: "estimate", why: "the home game's number" },
];

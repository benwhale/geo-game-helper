import type { CardType } from "./cards";
import type { CurseInfo, Sized } from "./curses";

/**
 * Hide + Seek Expansion Pack Vol. 1: 80 playable cards, an optional extra
 * for the home game deck. The box holds 95 cards: these 80, a rules card,
 * and 14 curses printed a second time in the other units (miles here).
 *
 * Checked 30 Dec 2026:
 * - Curse text and costs: two player transcriptions compared card by card,
 *   austins.computer/low-effort/jetlag-expansion-curses.html and
 *   github.com/lucacasonato/jetlagapp (rules/expansion_deck.md). They agree
 *   on all 50 curses except Seventh Seal's casting cost (see there).
 * - Other cards and all counts: the second source only, matching the
 *   inventory in github.com/leoherzog/jltg-hide-and-seek (EXPANSION.md).
 * - Rulings: the official reference rules, rules.jetlagthegame.com/expansion,
 *   shortened. Rulings starting "In this app" are ours.
 */

const Q = { questions: true, transit: false };
const NONE = { questions: false, transit: false };
const MINUTES_RULE =
  "You can't discard part of a time bonus, so you may have to discard more minutes than the cost asks for.";
const OFF_TRANSIT = "Off-transit means they have got off and their train or bus has left.";
const POWERUPS_RULE = "Power-ups are Veto, Randomize, Duplicate, the Discard / Draw cards and the Expand cards.";

/** `computer: false` marks curses that only a person can cast sensibly. */
export const EXPANSION1_CURSES: CurseInfo[] = [
  {
    key: "curse-5-minute-king",
    name: "Curse of the 5-Minute King",
    text: "Remove all {0} minute bonuses from the deck for the rest of your run. After doing so, you must reshuffle the deck.",
    values: [[2, 3, 5]],
    costText: "Discard two {0} minute bonus cards.",
    cost: { kind: "discardCard", key: "time-1", n: 2 },
    duration: { kind: "instant" },
    blocks: NONE,
    ruling: "In this app, copies in the discard pile are removed too, but ones in your hand stay.",
  },
  {
    key: "curse-tiny-home",
    name: "Curse of the Tiny Home",
    text: "All time bonus cards held at the end of this round are worth 50% extra.",
    costText: "The radius of your hiding zone is halved. This curse cannot be played during the endgame.",
    cost: { kind: "halfZone" },
    duration: { kind: "instant" },
    blocks: NONE,
    notInEndgame: true,
    ruling: "You must be within half the radius of your station when you cast it.",
  },
  {
    key: "curse-mind-meld",
    name: "Curse of the Mind Meld",
    text:
      "On the count of three, any two seekers say any word at the same time. Assuming they're not the same word, they must wait {0} minutes, and both seekers say a new word that they believe to be the midpoint between the last two words. You may not say any words that have already been said, or do anything at all to indicate what word you will say next. Seekers may not ask another question until they both say the same word.",
    values: [[1, 3, 5]],
    costText: "Discard a card.",
    cost: { kind: "discard", n: 1 },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "Needs at least two seekers.",
  },
  {
    key: "curse-soothsayer",
    name: "Curse of the Soothsayer",
    text:
      "For the rest of the round, you may choose to predict the next question after each question is asked. If you are right, you earn triple rewards. If you are wrong, you earn no reward.",
    costText: "Discard a curse.",
    cost: { kind: "discardCurse", n: 1 },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    computer: false,
    ruling: "Triple rewards are earned one after another, not all at once: draw two keep one, three times over.",
  },
  {
    key: "curse-express-route",
    name: "Curse of the Express Route",
    text: "Seekers cannot disembark any transit for the next {0} minutes, unless they've reached the end of a line.",
    values: [[10, 20, 30]],
    costText: "Discard at least {0} minutes worth of time bonuses.",
    cost: { kind: "discardMinutes", min: [10, 20, 30] },
    duration: { kind: "minutes", min: [10, 20, 30] },
    blocks: NONE,
    ruling: MINUTES_RULE,
  },
  {
    key: "curse-archaeologist",
    name: "Curse of the Archaeologist",
    text:
      "Send the seekers a photo of a building or structure whose age you can verify to within a century. The seekers must find a building or structure (whose age they can also verify) from the same century or earlier before asking another question.",
    costText: "A standard photo of a building or structure.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling:
      "Any manmade object counts. You need a credible source that names that object. Partly rebuilt structures keep their original date; fully rebuilt ones, or ones built to look old, don't.",
  },
  {
    key: "curse-void",
    name: "Curse of the Void",
    text: "For the next three questions that the seekers ask, roll a die. If you roll a 1, 2, 3, or 4, that question is automatically vetoed.",
    costText: "Discard a veto.",
    cost: { kind: "discardCard", key: "veto", n: 1 },
    duration: { kind: "questions", n: 3 },
    blocks: NONE,
    ruling: "In this app, the die is rolled for you as each question is asked. A vetoed question counts as asked and earns no reward.",
  },
  {
    key: "curse-impenetrable-fog",
    name: "Curse of the Impenetrable Fog",
    text:
      "For the next hour, any time the seekers reach a street intersection, they must assign each direction to a number on their die. They may assign a direction to multiple numbers, but each direction must be assigned to at least one. Then, they roll the die to see what direction to go.",
    costText: "Roll a die. If it's odd, this curse has no effect.",
    cost: { kind: "roll", failOn: [1, 3, 5] },
    duration: { kind: "minutes", min: [60, 60, 60] },
    blocks: NONE,
    ruling:
      "An intersection is any point on a named path or street where you could turn onto another named one. With more than six directions, use a random number generator.",
  },
  {
    key: "curse-gilded-inquiry",
    name: "Curse of the Gilded Inquiry",
    text:
      "Secretly choose one question. If the seekers ask that question after this curse is played, the question is automatically vetoed and you instantly draw and keep three extra cards.",
    costText: "The seekers' next question is free.",
    cost: { kind: "freeQuestion" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "Vetoed works just like the Veto card: no answer, no normal reward, and the question is out of the game for the round.",
  },
  {
    key: "curse-rewind",
    name: "Curse of the Rewind",
    text: "Seekers must ask their next question from the exact place they asked their last question.",
    costText: "The last question must have been asked during the end game.",
    cost: { kind: "lastQuestionInEndgame" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "It's the hider's job to keep track of where the last question was asked.",
  },
  {
    key: "curse-non-dominant-hand",
    name: "Curse of the Non-Dominant Hand",
    text:
      "For the next {0} minutes, seekers may not use their dominant hand for any game-related task. That includes using their phone, completing a challenge, or writing anything on a map. If you're ambidextrous, choose a hand.",
    values: [[30, 45, 60]],
    costText: "Discard a card.",
    cost: { kind: "discard", n: 1 },
    duration: { kind: "minutes", min: [30, 45, 60] },
    blocks: NONE,
    ruling: "",
  },
  {
    key: "curse-oracle",
    name: "Curse of the Oracle",
    text:
      "Seekers must flip a coin and predict its outcome while it is in the air. If they are correct, they do it again. If they are wrong, they must wait {0} minutes. They may not ask another question until they get it correct three times in a row.",
    values: [[1, 3, 5]],
    costText: "Discard two cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "",
  },
  {
    key: "curse-shark",
    name: "Curse of the Shark",
    text: "For the next {0} minutes, the seekers are not allowed to stop walking for any reason.",
    values: [[30, 45, 60]],
    costText: "Discard a power-up.",
    cost: { kind: "discardPowerup", notMove: true },
    duration: { kind: "minutes", min: [30, 45, 60] },
    blocks: NONE,
    ruling: POWERUPS_RULE,
  },
  {
    key: "curse-runner",
    name: "Curse of the Runner",
    text: "For the next {0} minutes, the seekers are only allowed to run or be still. They may not walk.",
    values: [[30, 45, 60], [4, 6, 10]],
    costText: "Discard {1} minutes worth of time bonuses.",
    cost: { kind: "discardMinutes", min: [4, 6, 10] },
    duration: { kind: "minutes", min: [30, 45, 60] },
    blocks: NONE,
    ruling: `Running means both feet are never on the ground at once. To be still with both feet down, stay still for at least 5 seconds. ${MINUTES_RULE}`,
  },
  {
    key: "curse-bargain-hunter",
    name: "Curse of the Bargain Hunter",
    text:
      "Send the seekers a picture of a discounted price tag (or other written discount) that you found in the real world. They must find an item that is equally (or more) discounted, by percentage, before asking another question.",
    costText: "A photo of a price tag.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "The discount must be clearly marked, in a store that sells the item in person; not online, in a publication, or just a low price.",
  },
  {
    key: "curse-trickster",
    name: "Curse of the Trickster",
    text:
      "You may lie -- or provide a false photo -- for one of the next three questions that the seekers ask. As always, you must send a photo of this curse when cast.",
    costText: "Discard a curse.",
    cost: { kind: "discardCurse", n: 1 },
    duration: { kind: "questions", n: 3 },
    blocks: NONE,
    computer: false,
    ruling:
      "You don't have to lie: all three answers may be true. In this app, answers that could be the lie don't rule out any of the seekers' map.",
  },
  {
    key: "curse-untethered-spirit",
    name: "Curse of the Untethered Spirit",
    text: "You may move freely within your hiding zone during this round's endgame.",
    costText: "The tracker is reversed.",
    cost: { kind: "manual" },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    computer: false,
    ruling:
      "In this app, a reversed tracker means the seekers see you on the map for the rest of the round and you no longer see them. The official rules don't explain it.",
  },
  {
    key: "curse-strider",
    name: "Curse of the Strider",
    text:
      "Walk or run any total distance over the course of 30 minutes. The seekers must travel that same distance together, on foot before asking another question (e.g. the hider runs 3 miles, the seekers must each walk/run 3 miles.)",
    costText: "Travel a distance on foot.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-strongman",
    name: "Curse of the Strongman",
    text:
      "One hider completes as many push-ups as they can over the course of 15 minutes. They may use any standard of push-up (ie. using knees, chest touches ground, chest touches fist, etc.) The seekers must collectively do this many push-ups of the same standard before asking another question.",
    costText: "Do X push-ups.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-empty-mind",
    name: "Curse of the Empty Mind",
    text: "Search through the deck and choose any three cards to add to your hand. You must play this curse immediately.",
    costText: "You cannot draw cards for the rest of the round.",
    cost: { kind: "manual" },
    duration: { kind: "instant" },
    blocks: NONE,
    ruling: "It's played the moment you choose it, and the three cards must be picked before the next question.",
  },
  {
    key: "curse-pomologist",
    name: "Curse of the Pomologist",
    text:
      "Send the seekers a photo of a fruit, along with a link to its corresponding Wikipedia page. They must find the same type of fruit before asking another question.",
    costText: "A photo of a fruit.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "The page's title sets how exact they must be: a page for one variety means that variety, the page for \"apple\" means any apple. You can't create a page.",
  },
  {
    key: "curse-divine-blessing",
    name: "Curse of the Divine Blessing",
    text: "For the rest of the round, keep all cards drawn. Hand size limit still applies.",
    costText: "Discard 3 curses.",
    cost: { kind: "discardCurse", n: 3 },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    ruling: "",
  },
  {
    key: "curse-chasm",
    name: "Curse of the Chasm",
    text: "For the next three questions that the seekers ask, they must roll a die. If they roll a 1, 2, 3, or 4, that question is automatically randomized.",
    costText: "Discard a randomize.",
    cost: { kind: "discardCard", key: "randomize", n: 1 },
    duration: { kind: "questions", n: 3 },
    blocks: NONE,
    ruling: "In this app, the die is rolled for you as each question is asked. If the category has nothing left to swap to, the question stands.",
  },
  {
    key: "curse-clone",
    name: "Curse of the Clone",
    text:
      "Find a stranger in public and note the following things about them: Do they have long sleeves or short sleeves? Do they have long pants/skirt or short pants/skirt? Do they have glasses or no glasses? Do they have a hat or no hat? Do they have a bag or no bag? The seekers must find a stranger with the same qualities before asking another question.",
    costText: "Find a stranger.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "Long sleeves go past the elbow; long trousers or skirts go past the knee.",
  },
  {
    key: "curse-featherless-flight",
    name: "Curse of Featherless Flight",
    text:
      "Construct a paper airplane. You may practice throwing it, but you get one official attempt to measure how far it flies horizontally. The seekers must construct, throw, and retrieve an airplane from at least the same distance before asking another question.",
    costText: "Throw and retrieve a paper airplane.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "Any shape, but only paper. It may be thrown from a height to fly further.",
  },
  {
    key: "curse-anonymous-benefactor",
    name: "Curse of the Anonymous Benefactor",
    text:
      "Seekers must place one dollar/euro/pound (or your country's equivalent) in a public place and confirm that it has been taken by a stranger before asking another question. Seekers cannot speak directly to any strangers about the money.",
    costText: "Donate money under the same circumstances.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-prophet",
    name: "Curse of the Prophet",
    text: "Rearrange the top ten cards of the deck in any order you choose.",
    costText: "Discard two cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "instant" },
    blocks: NONE,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-open-mind",
    name: "Curse of the Open Mind",
    text: "You no longer have a hand size limit.",
    costText: "Discard your hand.",
    cost: { kind: "discardHand" },
    duration: { kind: "instant" },
    blocks: NONE,
    ruling: "",
  },
  {
    key: "curse-seventh-seal",
    name: "Curse of the Seventh Seal",
    text: "Your current hiding time, excluding bonuses, is doubled. All remaining time this run is not doubled.",
    // One transcription prints this cost; the other prints none and flags the gap.
    costText: "Discard six curses.",
    cost: { kind: "discardCurse", n: 6 },
    duration: { kind: "instant" },
    blocks: NONE,
    ruling: "The casting cost comes from a single transcription: check it against the card.",
  },
  {
    key: "curse-sniper",
    name: "Curse of the Sniper",
    text:
      "Send the seekers a photo you've taken of them. Upon receiving this curse, they have 60 seconds to take a photo of you and end your run. If they fail, draw and keep five cards. You no longer have a maximum hand size.",
    costText: "A photo of the seekers.",
    cost: { kind: "manual" },
    duration: { kind: "minutes", min: [1, 1, 1] },
    blocks: NONE,
    computer: false,
    ruling: "Every seeker must be visible in your photo. The 60 seconds start when they get the curse and the photo.",
  },
  {
    key: "curse-okaihau-express",
    name: "Curse of the Okaihau Express",
    text:
      "Seekers must record and send a video of themselves singing the full, memorized lyrics of Okaihau Express by Peter Cape -- without any outside support -- before asking another question. It is up to you, however, to prove if they have made a mistake.",
    costText: "Discard three time bonuses.",
    cost: { kind: "discardTimeBonus", n: 3 },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "The full lyrics are in the official rules at rules.jetlagthegame.com/expansion.",
  },
  {
    key: "curse-data-leak",
    name: "Curse of the Data Leak",
    text:
      "For the rest of the run, seekers must tell you their route and destination every time they board any form of transit. They may not disembark at any other destination unless forced to.",
    values: [[4, 6, 10]],
    costText: "Discard {0} minutes worth of time bonuses.",
    cost: { kind: "discardMinutes", min: [4, 6, 10] },
    duration: { kind: "restOfRun" },
    blocks: NONE,
    computer: false,
    ruling: `The route is the start, the destination and the line. If they're forced off it, they must tell you at once. ${MINUTES_RULE}`,
  },
  {
    key: "curse-prosperous-home",
    name: "Curse of the Prosperous Home",
    text: "Expand the radius of your hiding zone by 50%.",
    values: [[10, 15, 20]],
    costText: "Discard at least {0} minutes worth of time bonuses.",
    cost: { kind: "discardMinutes", min: [10, 15, 20] },
    duration: { kind: "instant" },
    blocks: NONE,
    ruling: MINUTES_RULE,
  },
  {
    key: "curse-queue",
    name: "Curse of the Queue",
    text:
      "Seekers may not ask another question until they've waited in line for at least five minutes. They may wait in different lines, but they cannot wait in the same line more than once. They may not let people cut in front of them in line, and lines must have at least two people when they enter them.",
    costText: "You must currently be in line somewhere.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "They stop being in line once nobody is in front of them.",
  },
  {
    key: "curse-zipped-lip",
    name: "Curse of the Zipped Lip",
    text:
      "Seekers can only communicate to one another through gestures and closed-mouth non-word sounds for the next {0} minutes. They can speak to other people, but cannot speak or write any message intended for another seeker.",
    values: [[10, 20, 30]],
    costText: "Discard a power-up.",
    cost: { kind: "discardPowerup", notMove: true },
    duration: { kind: "minutes", min: [10, 20, 30] },
    blocks: NONE,
    ruling: `Needs at least two seekers. ${POWERUPS_RULE}`,
  },
  {
    key: "curse-passenger-princess",
    name: "Curse of the Passenger Princess",
    text:
      "The hider selects one seeker to be the passenger princess for the next {0} minutes. The other seeker is the driver. The passenger princess is not permitted to carry their own belongings, do any research, hold any maps, or discuss the game in any way. They may be involved in clearing curses if instructed to do so.",
    values: [[30, 45, 60]],
    costText: "Discard two cards.",
    cost: { kind: "discard", n: 2 },
    duration: { kind: "minutes", min: [30, 45, 60] },
    blocks: NONE,
    computer: false,
    ruling:
      "Can't be played with only one seeker; with more than two, there is still one passenger princess. They may chat as normal but must act as though the game doesn't exist.",
  },
  {
    key: "curse-pong-champion",
    name: "Curse of the Pong Champion",
    text:
      "Throw a die into a container (maximum 6 inches in diameter) from any distance you choose. You have three attempts. Seekers must throw a die into a container from the same horizontal distance before asking another question, but must wait {0} minutes between attempts.",
    values: [[1, 3, 5]],
    costText: "Successfully land the die in three attempts.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "No practice or outside help, for either side. The die must come to rest in the container.",
  },
  {
    key: "curse-long-shot",
    name: "Curse of the Long Shot",
    text:
      "Once this curse is cast, the seekers have five minutes to provide one guess as to what transit station you are centered at. If they are correct, you must tell them so. If they are incorrect, they are frozen for {0} minutes.",
    values: [[18, 27, 45], [2, 5, 50]],
    costText: "Seekers must be within {1} miles of you.",
    cost: { kind: "seekersWithin", miles: [2, 5, 50] },
    duration: { kind: "minutes", min: [5, 5, 5] },
    blocks: NONE,
    ruling:
      "While frozen they can't clear curses or take transit. If they're on transit, they get off at the next chance and wait there.",
  },
  {
    key: "curse-planespotter",
    name: "Curse of the Planespotter",
    text: "The seekers must take a photo of an airplane and send it to the hider before asking another question.",
    costText: "Seekers must be within 10 miles of a commercial airport.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-post-office",
    name: "Curse of the Post Office",
    text: "Seekers must successfully mail a letter with their next question in it to your home address before asking another question.",
    costText:
      "Seekers must be within 0.5 miles of a post office that is open for the next hour. You must provide them with your home address.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "Once the letter is mailed, they may ask the question any other way too.",
  },
  {
    key: "curse-landline",
    name: "Curse of the Landline",
    text: "For the next two hours, seekers may only use their phone for game-related purposes while it is charging via a wall outlet.",
    values: [[2, 5, 50]],
    costText: "Seekers must be at least {0} miles from you.",
    cost: { kind: "seekersAway", miles: [2, 5, 50] },
    duration: { kind: "minutes", min: [120, 120, 120] },
    blocks: NONE,
    ruling: "",
  },
  {
    key: "curse-grass-toucher",
    name: "Curse of the Grass-Toucher",
    text:
      "The next question that the seekers ask must be asked at least 250 feet from any named street (on Google Maps.) As always, no trespassing.",
    costText: "This curse must be cast at least 250 feet from any named street.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "",
  },
  {
    key: "curse-freewheeler",
    name: "Curse of the Freewheeler",
    text: "The next three questions that the seekers ask must be asked while on a moving form of transit.",
    values: [[2, 5, 50]],
    costText: "Seekers must be at least {0} miles from you.",
    cost: { kind: "seekersAway", miles: [2, 5, 50] },
    duration: { kind: "questions", n: 3 },
    blocks: NONE,
    ruling: "In this app, it can't be active together with the Curse of the Urban Explorer, which bans questions on transit.",
  },
  {
    key: "curse-seabird",
    name: "Curse of the Seabird",
    text:
      "Seekers must photograph a bird within 10 feet of a body of water. If, after {0} minutes, no bird has been photographed, this curse is automatically cleared.",
    values: [[30, 45, 60]],
    costText: "Seekers must be off-transit within 0.5 miles of a natural body of water.",
    cost: { kind: "manual" },
    // The card doesn't say it stops questions, so it doesn't here.
    duration: { kind: "untilCleared", autoMin: [30, 45, 60] },
    blocks: NONE,
    computer: false,
    ruling: `Any body of water big enough to show on your map app counts. ${OFF_TRANSIT}`,
  },
  {
    key: "curse-curious-explorer",
    name: "Curse of the Curious Explorer",
    text:
      "Seekers must spend at least {0} minutes in a museum before asking another question. If there is an entry fee, they may wait in the lobby or directly outside.",
    values: [[10, 20, 30]],
    costText: "Seekers must be off-transit within 0.5 miles of a museum that is open for at least another hour.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: `A museum is anything your map app calls one. If it has closed by the time they arrive, they may wait outside. ${OFF_TRANSIT}`,
  },
  {
    key: "curse-quill",
    name: "Curse of the Quill",
    text:
      "Before asking another question, the seekers must spell out the name of the category they intend to use (e.g. PHOTO or MATCHING) by sending photos of handwritten letters they've found out in the world. The letters do not all need to be found in the same place, but they must be created by other people and not printed by any kind of machine. They cannot use a letter twice.",
    costText: "Seekers must be at least 500 feet from any transit station.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: "The words are MATCHING, MEASURING, RADAR, THERMOMETER, PHOTO and TENTACLES. The letters must look written by hand: pen, paint, chalk and so on.",
  },
  {
    key: "curse-blind-wanderer",
    name: "Curse of the Blind Wanderer",
    text: "Seekers must ask their next question at least {0} miles from where they are right now.",
    values: [[1, 3, 10], [2, 6, 20]],
    costText: "Seekers must be at least {1} miles from you.",
    cost: { kind: "seekersAway", miles: [2, 6, 20] },
    duration: { kind: "untilCleared" },
    blocks: Q,
    ruling: "",
  },
  {
    key: "curse-plagued-word",
    name: "Curse of the Plagued Word",
    text:
      "For the next {0} hours, asking a question creates a {1} mile radius where questions cannot be asked until this curse expires.",
    values: [[1, 1, 2], [0.25, 1, 5], [1, 3, 25]],
    costText: "Seekers must be at least {2} miles from you.",
    cost: { kind: "seekersAway", miles: [1, 3, 25] },
    duration: { kind: "minutes", min: [60, 60, 120] },
    blocks: NONE,
    ruling: "",
  },
  {
    key: "curse-hide-and-seek-ception",
    name: "Curse of the Hide-And-Seek-Ception",
    text:
      "All seekers but one must close their eyes. Without discussion, the remaining seeker must go somewhere at least 1,000 feet away and not within direct eyeshot in any direction. The other seekers must find them, without asking them for any information, before asking another question.",
    costText: "The seekers must be off-transit, at least 1,000 feet from a transit station.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: `Needs at least two seekers. The one hiding may call or text to say they're in position, but nothing more. ${OFF_TRANSIT}`,
  },
  {
    key: "curse-shrewd-critic",
    name: "Curse of the Shrewd Critic",
    text:
      "Without using the internet, the seekers must find and visit a location (going inside or immediately outside) that has at least a 4.3 star average rating on Google Maps before asking another question. If their guess was wrong, they must wait {0} minutes before guessing another location. They cannot be on transit when submitting a guess.",
    values: [[2, 5, 10]],
    costText:
      "Seekers must be currently off-transit within 500 feet of a location that has at least a 4.3 star average rating on Google Maps.",
    cost: { kind: "manual" },
    duration: { kind: "untilCleared" },
    blocks: Q,
    computer: false,
    ruling: `If the place has no pin or no reviews, they may guess again at once. ${OFF_TRANSIT}`,
  },
];

export const DISCARD_ME = "discard-me";
export const NOTHING = "nothing";
export const TIME_TRAP = "time-trap";
export const DISCARD3 = "discard3-draw4";
export const EXPAND2 = "draw2-expand2";

/** A time trap gains `step` minutes every `every` minutes after it's placed. */
export const TRAP_EVERY: Sized = [15, 30, 60];
export const TRAP_STEP: Sized = [4, 6, 10];

const percent = (pct: number): CardType => ({
  key: `time-percent-${pct}`,
  kind: "time",
  name: `Time bonus +${pct}%`,
  count: 4,
  text: `Adds ${pct}% of your hiding time, not counting other bonuses, if it is in your hand when you are found.`,
  percent: pct,
});

export const EXPANSION1_CARDS: CardType[] = [
  {
    key: "time-6",
    kind: "time",
    name: "Time bonus +60 min (large)",
    count: 4,
    text: "Adds 20 / 36 / 60 min (small / medium / large) to your time if it is in your hand when you are found.",
    minutes: { small: 20, medium: 36, large: 60 },
  },
  percent(5),
  percent(10),
  {
    key: DISCARD3,
    kind: "powerup",
    name: "Discard 3, draw 4",
    count: 4,
    text: "Discard three other cards from your hand. Then, draw and keep four cards from the hider deck.",
  },
  {
    key: EXPAND2,
    kind: "powerup",
    name: "Draw 2, expand hand by 2",
    count: 2,
    text: "Draw two cards from the hider deck. For the rest of the round, you can hold two additional cards in your hand.",
  },
  {
    key: DISCARD_ME,
    kind: "special",
    name: "Discard Me",
    count: 2,
    text:
      "You can choose to discard this card to pay for the entirety of a curse's casting cost, so long as that card's casting cost involves discarding cards.",
  },
  {
    key: NOTHING,
    kind: "special",
    name: "Nothing",
    count: 5,
    text: "This card does nothing. It cannot be played or used to pay for another card's casting cost.",
  },
  {
    key: TIME_TRAP,
    kind: "special",
    name: "Time Trap",
    count: 5,
    text:
      "Place this card on any transit station and inform the seekers of its location. Every {0} minutes, increase this card's value by {1} minutes. If the seekers ever visit or pass through the trapped station, remove this card and add its value to your hiding time.",
    values: [TRAP_EVERY, TRAP_STEP],
  },
  ...EXPANSION1_CURSES.map((c) => ({ key: c.key, kind: "curse" as const, name: c.name, count: 1, text: "", curse: c })),
];

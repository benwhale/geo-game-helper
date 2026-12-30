import { describe, expect, it } from "vitest";
import { buildTimetable } from "../src/core/gtfs";
import { DEFAULT_WALK } from "../src/core/router";
import { gtfsFeatureSets } from "../src/core/features";
import { offset } from "../src/core/geo";
import { cardText, CARD_TYPES, fullDeck, POWERUPS } from "../src/core/sim/cards";
import { curseText } from "../src/core/sim/curses";
import { DISCARD_ME, EXPANSION1_CARDS, EXPANSION1_CURSES, NOTHING, TIME_TRAP } from "../src/core/sim/expansion1";
import {
  activeCurses,
  hideEnd,
  hiddenSeconds,
  initialState,
  openQuestion,
  step,
  timeBonusMin,
  totalBonusMin,
  trapsReached,
  zoneRadiusM,
  type Action,
  type ActionBody,
  type SimConfig,
  type SimState,
} from "../src/core/sim/game";
import { botCardActions, botCardPlays, type BotContext } from "../src/core/sim/bot";
import { questionMenu, randomReplacement } from "../src/core/sim/menu";
import { decodeGame, encodeGame } from "../src/core/sim/share";
import { planTrip } from "../src/core/sim/travel";
import { DATE, ORIGIN, toyFeed } from "./fixture";

const feed = toyFeed();
const tt = buildTimetable(feed, DATE);
const sets = new Map(gtfsFeatureSets(feed).map((s) => [s.key, s]));
const config: SimConfig = {
  id: "x1", seed: 42, size: "small", ruleset: "standard", date: DATE, startTime: 8 * 3600, hidingMin: 30,
  zoneRadiusM: 400, origin: ORIGIN, zoneStations: "all", hider: "human", foundRadiusM: 30, walk: DEFAULT_WALK, expansion1: true,
};
const t1 = hideEnd(config);
const deck = fullDeck(true);
const id = (key: string, nth = 0) => deck.filter((c) => c.key === key)[nth].id;
const bravo = feed.stations.find((x) => x.name === "Bravo")!;
const zone = { station: feed.stations.indexOf(bravo), name: "Bravo", lat: bravo.lat, lon: bravo.lon };
const menu = questionMenu("small", "standard", sets, "station");
const radars = menu.filter((m) => m.category === "radar");
let n = 0;
const run = (s: SimState, at: number, body: ActionBody, by: Action["by"] = "hider") =>
  step(s, { ...body, at, by, id: `x${String(n++).padStart(5, "0")}` } as Action);
const ok = (s: SimState, at: number, body: ActionBody, by: Action["by"] = "hider") => {
  const r = run(s, at, body, by);
  expect(r.error).toBeNull();
  return r.state;
};
const ask = (s: SimState, at: number, i: number, qid = `q${i}`) => ok(s, at, { type: "ask", q: radars[i].make(ORIGIN, { id: qid })! }, "seeker");

function seeking(hand: number[], cfg = config): SimState {
  let s = initialState(cfg);
  s = ok(s, cfg.startTime + 60, { type: "place", who: "hider", pos: bravo });
  s = ok(s, t1, { type: "lockZone", zone });
  s.hider.hand = [...hand];
  s.deck = s.deck.filter((c) => !hand.includes(c));
  return s;
}

describe("Expansion Pack Vol. 1 deck", () => {
  it("is 80 cards after the home game's 100, which keep their ids", () => {
    expect(fullDeck()).toHaveLength(100);
    expect(deck).toHaveLength(180);
    expect(deck.slice(0, 100)).toEqual(fullDeck());
    expect(EXPANSION1_CURSES).toHaveLength(50);
    expect(new Set(deck.map((c) => c.key)).size).toBe(CARD_TYPES.length + EXPANSION1_CARDS.length);
    const added = EXPANSION1_CARDS.filter((c) => c.kind !== "curse").map((c) => [c.key, c.count]);
    expect(Object.fromEntries(added)).toEqual({
      "time-6": 4, "time-percent-5": 4, "time-percent-10": 4, "discard3-draw4": 4, "draw2-expand2": 2, "discard-me": 2, nothing: 5, "time-trap": 5,
    });
  });

  it("is only in the deck when switched on, and survives a game code", () => {
    expect(initialState(config).deck).toHaveLength(180);
    expect(initialState({ ...config, expansion1: undefined }).deck.every((c) => c < 100)).toBe(true);
    expect(decodeGame(encodeGame({ config, actions: [] })).config.expansion1).toBe(true);
  });

  it("fills in every sized value", () => {
    for (const c of EXPANSION1_CARDS)
      for (const size of ["small", "medium", "large"] as const) expect(cardText(c, size)).not.toMatch(/\{\d\}|\?\s(min|mile|hour)/);
    const shot = EXPANSION1_CURSES.find((c) => c.key === "curse-long-shot")!;
    expect(curseText(shot, "large")).toEqual({ text: expect.stringContaining("frozen for 45 minutes"), cost: "Seekers must be within 50 miles of you." });
  });
});

describe("Expansion Pack Vol. 1 cards", () => {
  it("scores percentage bonuses on hiding time only, and Tiny Home adds half again", () => {
    const tiny = id("curse-tiny-home");
    let s = seeking([id("time-percent-10"), id("time-percent-5"), id("time-6"), tiny]);
    // 100 minutes hidden: 10 + 5 + 20 (small game).
    expect(timeBonusMin(s, t1 + 6000)).toBeCloseTo(35);
    s = ok(s, t1 + 10, { type: "play", card: tiny });
    expect(timeBonusMin(s, t1 + 6000)).toBeCloseTo(52.5);
    expect(zoneRadiusM(s)).toBe(200);
    expect(run(s, t1 + 20, { type: "place", who: "hider", pos: offset(bravo, 300, 0) }).error).toMatch(/inside your zone/);
  });

  it("only casts Tiny Home from inside the halved zone", () => {
    const tiny = id("curse-tiny-home");
    const s = ok(seeking([tiny]), t1 + 5, { type: "place", who: "hider", pos: offset(bravo, 300, 0) });
    expect(run(s, t1 + 10, { type: "play", card: tiny }).error).toMatch(/half/);
  });

  it("draws for Discard 3 and Expand 2", () => {
    const d3 = id(POWERUPS.discard3);
    const x2 = id(POWERUPS.expand2);
    const junk = [id("time-1"), id("time-1", 1), id(NOTHING)];
    let s = ok(seeking([d3, x2, ...junk]), t1 + 10, { type: "play", card: d3, discard: junk });
    expect(s.hider.hand).toHaveLength(5);
    s.hider.hand = [x2];
    s = ok(s, t1 + 20, { type: "play", card: x2 });
    expect(s.hider.hand).toHaveLength(2);
    expect(s.hider.maxHand).toBe(8);
  });

  it("lets Discard Me pay a whole card cost, and Nothing pay none", () => {
    const seal = id("curse-seventh-seal");
    const me = id(DISCARD_ME);
    const oracle = id("curse-oracle");
    const no = id(NOTHING);
    const s = seeking([seal, me, oracle, no, id("time-1")]);
    expect(run(s, t1 + 10, { type: "play", card: oracle, discard: [no, id("time-1")] }).error).toMatch(/Nothing/);
    expect(run(s, t1 + 10, { type: "play", card: no }).error).toMatch(/can't be played/);
    expect(run(s, t1 + 10, { type: "play", card: me }).error).toMatch(/can't be played/);
    const r = ok(s, t1 + 1200, { type: "play", card: seal, discard: [me] });
    expect(r.curses[0].bonusMin).toBe(20);
    expect(totalBonusMin(r, t1 + 3600)).toBe(22);
    // Not for costs that aren't paid in cards.
    const wander = id("curse-blind-wanderer");
    const near = ok(seeking([wander, me]), t1 + 5, { type: "place", who: "seeker", pos: bravo }, "seeker");
    expect(run(near, t1 + 10, { type: "play", card: wander, discard: [me] }).error).toMatch(/miles away/);
  });

  it("counts minutes for minute costs, allowing overpayment", () => {
    const route = id("curse-express-route");
    const cards = [id("time-3"), id("time-2"), id("time-percent-10"), id("time-5")];
    const s = seeking([route, ...cards]);
    expect(run(s, t1 + 10, { type: "play", card: route, discard: [cards[0]] }).error).toMatch(/at least 10 minutes/);
    expect(run(s, t1 + 10, { type: "play", card: route, discard: [cards[0], cards[2]] }).error).toMatch(/percentages/);
    ok(s, t1 + 10, { type: "play", card: route, discard: [cards[0], cards[1]] });
    ok(s, t1 + 10, { type: "play", card: route, discard: [cards[3]] });
  });

  it("grows a Time Trap and springs it when the seekers ride through", () => {
    const trap = id(TIME_TRAP);
    let s = seeking([trap]);
    const trip = planTrip(tt, ORIGIN, feed.stations.find((x) => x.name === "Charlie") ?? bravo, t1 + 60, DEFAULT_WALK);
    const ride = trip.legs.find((l) => l.mode === "ride")!;
    expect(ride).toBeTruthy();
    const mid = ride.path[Math.min(1, ride.path.length - 1)];
    s = ok(s, t1 + 10, { type: "play", card: trap, zone: { station: 9, name: "Trap", lat: mid.lat, lon: mid.lon } });
    expect(s.hider.hand).toEqual([]);
    expect(trapsReached(s, t1 + 20)).toEqual([]);
    s = ok(s, t1 + 60, { type: "travel", who: "seeker", trip }, "seeker");
    expect(trapsReached(s, mid.t - 60)).toEqual([]);
    expect(trapsReached(s, mid.t + 1)).toHaveLength(1);
    // 31 minutes: two steps of 4 in a small game.
    // Pressed by hand with no recorded pass, 31 minutes on: two steps of 4 in a small game.
    const byHand = ok({ ...s, seeker: { ...s.seeker, trip: null, pos: ORIGIN } }, t1 + 10 + 31 * 60, { type: "springTrap", card: trap }, "seeker");
    expect(totalBonusMin(byHand, t1 + 9999)).toBe(8);
    // The train passed within the first 15 minutes, so it's worth nothing yet.
    s = ok(s, t1 + 10 + 31 * 60, { type: "springTrap", card: trap }, "system");
    expect(totalBonusMin(s, t1 + 9999)).toBe(0);
    expect(run(s, t1 + 9000, { type: "springTrap", card: trap }, "system").error).not.toBeNull();
  });
});

describe("Expansion Pack Vol. 1 review fixes", () => {
  it("springs a trap at a stop far from its station's point, valued when they passed", () => {
    const trap = id(TIME_TRAP);
    const centre = offset(bravo, 0, 5000);
    const stops = [offset(centre, -70, 0), offset(centre, 70, 0)];
    const zone = { station: 50, name: "Echo", ...centre };
    const at = t1 + 10;
    const pass = at + 16 * 60;
    const path = [{ ...offset(stops[0], -2000, 0), t: pass - 300 }, { ...stops[0], t: pass }, { ...offset(stops[0], 9000, 0), t: pass + 1800 }];
    const trip = { depart: pass - 300, arrive: pass + 1800, legs: [{ mode: "ride" as const, label: "1", from: "", to: "", path }] };
    let s = ok(seeking([trap]), at, { type: "play", card: trap, zone, stops });
    s = ok(s, pass - 300, { type: "travel", who: "seeker", trip }, "seeker");
    expect(trapsReached(s, pass - 60)).toEqual([]);
    expect(trapsReached(s, pass + 60)).toHaveLength(1);
    // Noticed after the 30 minute step, passed after the 15 minute one.
    expect(ok(s, pass + 1500, { type: "springTrap", card: trap }, "system").traps[0].bonusMin).toBe(4);
    // A bus at the stop across the road, 30 m off, isn't at this station.
    const other = { ...trip, legs: [{ ...trip.legs[0], path: path.map((p) => ({ ...offset(p, 0, 30), t: p.t })) }] };
    const s2 = ok(ok(seeking([trap]), at, { type: "play", card: trap, zone, stops }), pass - 300, { type: "travel", who: "seeker", trip: other }, "seeker");
    for (const dt of [-5, -1, 0, 1, 5, 900]) expect(trapsReached(s2, pass + dt)).toEqual([]);
  });

  it("settles after a Move by the zone's new size, and holds Long Shot guesses until then", () => {
    const settle = (key: string, pay: number[], east: number) => {
      const curse = id(key);
      const move = id(POWERUPS.move);
      let s = ok(seeking([curse, move, ...pay]), t1 + 10, { type: "play", card: curse, discard: pay });
      s = ok(s, t1 + 20, { type: "play", card: move });
      s = ok(s, t1 + 30, { type: "place", who: "hider", pos: offset(bravo, east, 0) });
      return ok(s, t1 + 40, { type: "moveDone", zone }).hider.pos;
    };
    expect(settle("curse-tiny-home", [], 300).lon).toBeCloseTo(bravo.lon, 8);
    expect(settle("curse-prosperous-home", [id("time-5")], 500).lon).toBeCloseTo(offset(bravo, 500, 0).lon, 8);
    const shot = id("curse-long-shot");
    const move = id(POWERUPS.move);
    let s = ok(seeking([shot, move]), t1 + 5, { type: "place", who: "seeker", pos: offset(bravo, 1000, 0) }, "seeker");
    s = ok(s, t1 + 10, { type: "play", card: shot });
    s = ok(s, t1 + 20, { type: "play", card: move });
    expect(run(s, t1 + 30, { type: "guessStation", card: shot, zone }, "seeker").error).toMatch(/changing zone/);
  });

  it("gives one free question per curse, named after it", () => {
    const g = id("curse-gilded-inquiry");
    const c = id("curse-impressionable-consumer");
    const r = radars[4];
    let s = ok(seeking([g, c]), t1 + 10, { type: "play", card: g, ban: [{ template: r.template, category: r.category, label: r.label }] });
    s = ok(s, t1 + 11, { type: "play", card: c });
    s = ok(s, t1 + 12, { type: "clearCurse", card: c }, "seeker");
    const draws = [0, 1, 2].map((i) => {
      s = ask(s, t1 + 20 + i * 10, i);
      s = ok(s, t1 + 25 + i * 10, { type: "answer", qid: `q${i}`, answer: "no" });
      return s.hider.pendingDraws.length;
    });
    expect(draws).toEqual([0, 0, 1]);
    expect(s.log.some((l) => l.text.includes("Free question (Curse of the Gilded Inquiry)"))).toBe(true);
  });

  it("the computer doesn't swap cards when it can't draw", () => {
    const feedZones: BotContext = { tt, sets, zones: [], difficulty: null };
    const s = seeking([id(POWERUPS.discard1), id("time-1")], { ...config, hider: "computer" });
    expect(botCardPlays(s, feedZones, t1 + 60, menu)).toHaveLength(1);
    s.hider.noDraws = true;
    expect(botCardPlays(s, feedZones, t1 + 60, menu)).toEqual([]);
  });

  it("Discard Me pays for the Drained Brain without losing the hand", () => {
    const d = id("curse-drained-brain");
    const me = id(DISCARD_ME);
    const cats = [...new Map(menu.map((m) => [m.category === "transit-line" ? "matching" : m.category, m])).values()].slice(0, 3);
    const ban = cats.map((m) => ({ template: m.template, category: m.category, label: m.label }));
    const s = ok(seeking([d, me, id("time-5")]), t1 + 10, { type: "play", card: d, discard: [me], ban });
    expect(s.hider.hand).toEqual([id("time-5")]);
  });
});

describe("Expansion Pack Vol. 1 curses", () => {
  it("5-Minute King takes the smallest bonuses out of the deck for good", () => {
    const king = id("curse-5-minute-king");
    const pay = [id("time-1"), id("time-1", 1)];
    const before = seeking([king, ...pay]);
    const s = ok(before, t1 + 10, { type: "play", card: king, discard: pay });
    expect([...s.deck, ...s.discardPile].some((c) => deck[c].key === "time-1")).toBe(false);
    expect(s.deck).toHaveLength(before.deck.length - 23);
  });

  it("Empty Mind is played first, takes three chosen cards and ends drawing", () => {
    const empty = id("curse-empty-mind");
    const other = id("curse-right-turn");
    const pick = [id("time-5"), id("time-6"), id("time-6", 1)];
    let s = seeking([empty, other, id("time-1")]);
    expect(run(s, t1 + 10, { type: "play", card: other, discard: [id("time-1")] }).error).toMatch(/Empty Mind/);
    expect(run(s, t1 + 10, { type: "play", card: empty, pick: pick.slice(1) }).error).toMatch(/Choose 3/);
    s = ok(s, t1 + 10, { type: "play", card: empty, pick });
    expect(s.hider.hand).toEqual([other, id("time-1"), ...pick]);
    s = ask(s, t1 + 20, 0);
    s = ok(s, t1 + 30, { type: "answer", qid: "q0", answer: "no" });
    expect(s.hider.pendingDraws).toEqual([]);
  });

  it("Prophet reorders the top ten", () => {
    const p = id("curse-prophet");
    const pay = [id("time-1"), id("time-1", 1)];
    let s = seeking([p, ...pay]);
    const pick = s.deck.slice(0, 10).reverse();
    expect(run(s, t1 + 5, { type: "reorder", pick }).error).toMatch(/Prophet/);
    s = ok(s, t1 + 10, { type: "play", card: p, discard: pay });
    expect(s.hider.hand).toEqual([]);
    const asked = ask(s, t1 + 11, 0);
    expect(run(asked, t1 + 12, { type: "answer", qid: "q0", answer: "no" }).error).toMatch(/order first/);
    expect(run(s, t1 + 12, { type: "reorder", pick: pick.slice(1) }).error).toMatch(/top ten/);
    s = ok(s, t1 + 12, { type: "reorder", pick });
    expect(s.deck.slice(0, 10)).toEqual(pick);
  });

  it("Divine Blessing keeps every card drawn; Soothsayer triples or cancels a reward", () => {
    const bless = id("curse-divine-blessing");
    const sooth = id("curse-soothsayer");
    const pay = [id("curse-cairn"), id("curse-zoologist"), id("curse-labyrinth"), id("curse-luxury-car")];
    let s = seeking([bless, sooth, ...pay]);
    s = ok(s, t1 + 10, { type: "play", card: sooth, discard: [pay[0]] });
    s = ok(s, t1 + 20, { type: "predict", template: radars[0].template, label: radars[0].label });
    s = ask(s, t1 + 30, 0);
    s = ok(s, t1 + 40, { type: "answer", qid: "q0", answer: "no" });
    expect(s.hider.pendingDraws.map((d) => [d.cards.length, d.keep])).toEqual([[2, 1], [2, 1], [2, 1]]);
    s.hider.pendingDraws = [];
    s = ok(s, t1 + 50, { type: "predict", template: radars[3].template, label: radars[3].label });
    s = ask(s, t1 + 60, 1);
    s = ok(s, t1 + 70, { type: "answer", qid: "q1", answer: "no" });
    expect(s.hider.pendingDraws).toEqual([]);
    s = ok(s, t1 + 80, { type: "play", card: bless, discard: pay.slice(1) });
    s = ask(s, t1 + 90, 2);
    s = ok(s, t1 + 95, { type: "answer", qid: "q2", answer: "no" });
    expect(s.hider.pendingDraws.map((d) => [d.cards.length, d.keep])).toEqual([[2, 2]]);
  });

  it("Gilded Inquiry vetoes the chosen question and draws three", () => {
    const g = id("curse-gilded-inquiry");
    const r = radars[1];
    let s = seeking([g]);
    expect(run(s, t1 + 10, { type: "play", card: g }).error).toMatch(/Choose one/);
    s = ok(s, t1 + 10, { type: "play", card: g, ban: [{ template: r.template, category: r.category, label: r.label }] });
    expect(s.log.filter((l) => l.visible === "all").some((l) => l.text.includes(r.label))).toBe(false);
    s = ask(s, t1 + 20, 1);
    expect(s.questions[0].status).toBe("vetoed");
    expect(s.hider.hand).toHaveLength(3);
    expect(openQuestion(s)).toBeUndefined();
  });

  it("Void vetoes and Chasm swaps about two thirds of the next three questions", () => {
    let vetoed = 0;
    let swapped = 0;
    for (let seed = 0; seed < 40; seed++) {
      const v = id("curse-void");
      const c = id("curse-chasm");
      let s = seeking([v, c, id(POWERUPS.veto), id(POWERUPS.randomize)], { ...config, seed });
      let c1 = ok(s, t1 + 10, { type: "play", card: c, discard: [id(POWERUPS.randomize)] });
      s = ok(s, t1 + 10, { type: "play", card: v, discard: [id(POWERUPS.veto)] });
      for (let i = 0; i < 4; i++) {
        s = ask(s, t1 + 20 + i * 20, i);
        const hit = s.questions[i].status === "vetoed";
        if (i === 3) expect(hit).toBe(false);
        if (hit) vetoed++;
        else s = ok(s, t1 + 30 + i * 20, { type: "answer", qid: `q${i}`, answer: "no" });
      }
      c1 = ask(c1, t1 + 20, 0);
      const q = openQuestion(c1)!;
      const m = randomReplacement(menu, c1.asked, q, () => 0)!;
      const body: ActionBody = { type: "randomize", qid: q.id, replacement: m.make(ORIGIN, { id: "swap" })! };
      if (q.mustRandomize) {
        swapped++;
        const after = ok(c1, t1 + 30, body);
        expect(openQuestion(after)?.id).toBe("swap");
      } else expect(run(c1, t1 + 30, body).error).not.toBeNull();
    }
    expect(vetoed / 120).toBeGreaterThan(0.5);
    expect(vetoed / 120).toBeLessThan(0.83);
    expect(swapped / 40).toBeGreaterThan(0.45);
    expect(swapped / 40).toBeLessThan(0.88);
  });

  it("Trickster allows one lie in the next three questions, and marks all three", () => {
    const tr = id("curse-trickster");
    let s = ask(seeking([tr, id("curse-cairn")]), t1 + 5, 4);
    s = ok(s, t1 + 10, { type: "play", card: tr, discard: [id("curse-cairn")] });
    expect(run(s, t1 + 12, { type: "answer", qid: "q4", answer: "yes", lie: true }).error).toMatch(/only lie/);
    s = ok(s, t1 + 12, { type: "answer", qid: "q4", answer: "no" });
    s = ask(s, t1 + 20, 0);
    s = ok(s, t1 + 25, { type: "answer", qid: "q0", answer: "yes", lie: true });
    s = ask(s, t1 + 30, 1);
    expect(run(s, t1 + 35, { type: "answer", qid: "q1", answer: "yes", lie: true }).error).toMatch(/only lie/);
    s = ok(s, t1 + 35, { type: "answer", qid: "q1", answer: "no" });
    s = ask(s, t1 + 40, 2);
    s = ok(s, t1 + 45, { type: "answer", qid: "q2", answer: "no" });
    s = ask(s, t1 + 50, 3);
    s = ok(s, t1 + 55, { type: "answer", qid: "q3", answer: "no" });
    expect(s.questions.map((q) => !!q.doubtful)).toEqual([false, true, true, true, false]);
    expect(s.log.filter((l) => l.visible === "all").some((l) => /lie/i.test(l.text) && !/cast/.test(l.text))).toBe(false);
  });

  it("Freewheeler needs a moving ride, and can't deadlock with Urban Explorer", () => {
    const f = id("curse-freewheeler");
    const u = id("curse-urban-explorer");
    let s = seeking([f, u, id("time-1"), id("time-1", 1)]);
    s = ok(s, t1 + 5, { type: "place", who: "seeker", pos: offset(bravo, 20000, 0) }, "seeker");
    s = ok(s, t1 + 10, { type: "play", card: f });
    expect(run(s, t1 + 20, { type: "ask", q: radars[0].make(ORIGIN, { id: "q" })! }, "seeker").error).toMatch(/Freewheeler/);
    expect(run(s, t1 + 20, { type: "play", card: u, discard: [id("time-1"), id("time-1", 1)] }).error).toMatch(/both/);
  });

  it("Plagued Word closes the area around each question asked", () => {
    const p = id("curse-plagued-word");
    const far = offset(bravo, 5000, 0);
    let s = ok(seeking([p]), t1 + 5, { type: "place", who: "seeker", pos: far }, "seeker");
    s = ok(s, t1 + 10, { type: "play", card: p });
    s = ask(s, t1 + 20, 0);
    s = ok(s, t1 + 25, { type: "answer", qid: "q0", answer: "no" });
    const again: ActionBody = { type: "ask", q: radars[1].make(far, { id: "q1" })! };
    expect(run(s, t1 + 30, again, "seeker").error).toMatch(/Plagued/);
    const moved = ok(s, t1 + 30, { type: "place", who: "seeker", pos: offset(far, 500, 0) }, "seeker");
    expect(run(moved, t1 + 40, again, "seeker").error).toBeNull();
    expect(run(s, t1 + 10 + 3600, again, "seeker").error).toBeNull();
  });

  it("Long Shot freezes the seekers after a wrong guess", () => {
    const l = id("curse-long-shot");
    let s = ok(seeking([l]), t1 + 5, { type: "place", who: "seeker", pos: offset(bravo, 1000, 0) }, "seeker");
    s = ok(s, t1 + 10, { type: "play", card: l });
    const right = ok(s, t1 + 20, { type: "guessStation", card: l, zone }, "seeker");
    expect(right.frozenUntil).toBeUndefined();
    const wrong = ok(s, t1 + 20, { type: "guessStation", card: l, zone: { ...zone, station: 99, lat: zone.lat + 1 } }, "seeker");
    const go: ActionBody = { type: "place", who: "seeker", pos: ORIGIN };
    expect(run(wrong, t1 + 60, go, "seeker").error).toMatch(/frozen/);
    expect(run(wrong, t1 + 20 + 18 * 60, go, "seeker").error).toBeNull();
    expect(run(s, t1 + 10 + 301, { type: "guessStation", card: l, zone }, "seeker").error).not.toBeNull();
  });

  it("Untethered Spirit frees the hider in the endgame; Sniper pays out after a minute", () => {
    const u = id("curse-untethered-spirit");
    const sn = id("curse-sniper");
    let s = ok(seeking([u, sn]), t1 + 10, { type: "endgame" }, "system");
    const go: ActionBody = { type: "place", who: "hider", pos: offset(bravo, 100, 0) };
    expect(run(s, t1 + 20, go).error).toMatch(/endgame/);
    s = ok(s, t1 + 20, { type: "play", card: u });
    s = ok(s, t1 + 30, go);
    expect(run(s, t1 + 35, { type: "place", who: "hider", pos: offset(bravo, 900, 0) }).error).toMatch(/zone/);
    s = ok(s, t1 + 40, { type: "play", card: sn });
    expect(run(s, t1 + 60, { type: "curseBonus", card: sn }).error).toMatch(/60 seconds/);
    s = ok(s, t1 + 101, { type: "curseBonus", card: sn });
    expect(s.hider.hand).toHaveLength(5);
    expect(run(s, t1 + 110, { type: "curseBonus", card: sn }).error).not.toBeNull();
  });

  it("Rewind needs an endgame question; Seabird clears by itself", () => {
    const w = id("curse-rewind");
    const b = id("curse-seabird");
    let s = ask(seeking([w, b]), t1 + 10, 0);
    s = ok(s, t1 + 15, { type: "answer", qid: "q0", answer: "no" });
    expect(run(s, t1 + 20, { type: "play", card: w }).error).toMatch(/endgame/);
    s = ok(s, t1 + 20, { type: "play", card: b });
    expect(activeCurses(s, t1 + 20 + 29 * 60)).toHaveLength(1);
    expect(activeCurses(s, t1 + 20 + 30 * 60)).toHaveLength(0);
  });
});

describe("computer hider with Expansion Pack Vol. 1", () => {
  const zones = feed.stations.map((st, i) => ({ station: i, name: st.name, lat: st.lat, lon: st.lon, radiusM: 400, arrival: 0 }));
  const ctx: BotContext = { tt, sets, zones, difficulty: null };

  it("plays whole rounds without an illegal or stuck move", () => {
    let plays = 0;
    const keys = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      let s = seeking([], { ...config, hider: "computer", seed });
      s.hider.hand = [id("curse-empty-mind")];
      s.deck = s.deck.filter((c) => c !== s.hider.hand[0]);
      if (seed % 4) s.hider.hand = [];
      let at = t1 + 700;
      let i = 0;
      for (let turn = 0; turn < 60; turn++, at += 120) {
        if (!openQuestion(s) && i < menu.length) {
          const q = menu[i++].make(ORIGIN, { id: `q${turn}` });
          if (q) s = run(s, at, { type: "ask", q }, "seeker").state;
        }
        for (let k = 0; k < 20; k++) {
          const body = botCardActions(s)[0] ?? botCardPlays(s, ctx, at, menu)[0];
          if (!body) break;
          const r = run(s, at, body);
          expect(r.error, JSON.stringify(body)).toBeNull();
          s = r.state;
          plays++;
          if (body.type === "play") keys.add(deck[body.card].key);
          expect(k).toBeLessThan(19);
        }
        const q = openQuestion(s);
        if (q?.status === "pending") s = ok(s, at + 60, { type: "answer", qid: q.id, answer: "no" });
        for (const c of activeCurses(s, at + 61)) s = run(s, at + 61, { type: "clearCurse", card: c.card }, "seeker").state;
      }
      expect(s.hider.hand.length).toBeLessThanOrEqual(s.hider.maxHand + 1);
      expect(hiddenSeconds(s, at)).toBeGreaterThan(0);
    }
    expect(plays).toBeGreaterThan(50);
    expect([...keys]).toEqual(expect.arrayContaining([TIME_TRAP, "curse-empty-mind"]));
    for (const c of EXPANSION1_CURSES) if (c.computer === false) expect(keys.has(c.key)).toBe(false);
  });
});

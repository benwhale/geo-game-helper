import { describe, expect, it } from "vitest";
import { buildTimetable } from "../src/core/gtfs";
import { DEFAULT_WALK } from "../src/core/router";
import { gtfsFeatureSets } from "../src/core/features";
import { CARD_BY_KEY, cardText, expertDeck, KEY_BY_ID } from "../src/core/sim/cards";
import { CORE_CURSES_KEPT, EXPERT_BLOCKS, EXPERT_CURSES, EXPERT_NEW_CARDS, RANDOM_TIME, TIME_45 } from "../src/core/sim/expert";
import {
  activeCurses, cardType, hideEnd, initialState, railDue, rolledMin, step, timeBonusMin,
  type Action, type ActionBody, type SimConfig, type SimState,
} from "../src/core/sim/game";
import { botCardActions, botCardPlays } from "../src/core/sim/bot";
import { questionMenu } from "../src/core/sim/menu";
import { decodeGame, encodeGame } from "../src/core/sim/share";
import type { Trip } from "../src/core/sim/travel";
import { DATE, ORIGIN, toyFeed } from "./fixture";

const feed = toyFeed();
const tt = buildTimetable(feed, DATE);
const sets = new Map(gtfsFeatureSets(feed).map((s) => [s.key, s]));
const deck = expertDeck();
const config: SimConfig = {
  id: "e1", seed: 42, size: "large", ruleset: "expert", date: DATE, startTime: 8 * 3600, hidingMin: 30,
  zoneRadiusM: 400, origin: ORIGIN, zoneStations: "all", hider: "human", foundRadiusM: 30, walk: DEFAULT_WALK, deck: deck.map((c) => c.id),
};
const t1 = hideEnd(config);
const id = (key: string, nth = 0) => deck.filter((c) => c.key === key)[nth].id;
const bravo = feed.stations.find((x) => x.name === "Bravo")!;
const zone = { station: feed.stations.indexOf(bravo), name: "Bravo", lat: bravo.lat, lon: bravo.lon };
const menu = questionMenu("large", "expert", sets, "station");
const of = (category: string, i = 0) => menu.filter((m) => m.category === category)[i];
let n = 0;
const run = (s: SimState, at: number, body: ActionBody, by: Action["by"] = "hider") =>
  step(s, { ...body, at, by, id: `x${String(n++).padStart(5, "0")}` } as Action);
const ok = (s: SimState, at: number, body: ActionBody, by: Action["by"] = "hider") => {
  const r = run(s, at, body, by);
  expect(r.error).toBeNull();
  return r.state;
};
function seeking(hand: number[]): SimState {
  let s = initialState(config);
  s = ok(s, config.startTime + 60, { type: "place", who: "hider", pos: bravo });
  s = ok(s, t1, { type: "lockZone", zone });
  s.hider.hand = [...hand];
  s.deck = s.deck.filter((c) => !hand.includes(c));
  return s;
}
/** Ask a question and answer it, leaving any draw waiting. */
function qa(s: SimState, at: number, m: (typeof menu)[number], answer: string | null, more: object = {}): SimState {
  const qid = `q${n}`;
  s = ok(s, at, { type: "ask", q: m.make(ORIGIN, { id: qid }) }, "seeker");
  return ok(s, at + 1, { type: "answer", qid, answer, ...more });
}
const draws = (s: SimState) => s.hider.pendingDraws.map((d) => [d.cards.length, d.keep]);

describe("draft Expert deck", () => {
  it("has the home game's shape, with unique ids that resolve", () => {
    expect(deck).toHaveLength(100);
    expect(new Set(deck.map((c) => c.id)).size).toBe(100);
    for (const c of deck) expect(KEY_BY_ID.get(c.id)).toBe(c.key);
    const kinds = (k: string) => deck.filter((c) => CARD_BY_KEY.get(c.key)!.kind === k).length;
    expect([kinds("time"), kinds("powerup"), kinds("curse")]).toEqual([55, 21, 24]);
    expect(deck.some((c) => c.key === "time-1")).toBe(false);
    for (const c of EXPERT_CURSES) expect(deck.filter((x) => x.key === c.key)).toHaveLength(1);
  });

  it("numbers every Expert card, once", () => {
    for (const c of EXPERT_NEW_CARDS) expect(EXPERT_BLOCKS[c.key]).toBeTypeOf("number");
    expect(new Set(Object.values(EXPERT_BLOCKS)).size).toBe(Object.keys(EXPERT_BLOCKS).length);
    for (const key of CORE_CURSES_KEPT) expect(CARD_BY_KEY.has(key)).toBe(true);
    for (const c of EXPERT_NEW_CARDS)
      for (const size of ["small", "medium", "large"] as const) expect(cardText(c, size)).not.toMatch(/\{\d\}|\?/);
  });

  it("is dealt from the config, survives a game code, and leaves other games alone", () => {
    expect(new Set(initialState(config).deck)).toEqual(new Set(config.deck));
    expect(initialState({ ...config, expansion1: true }).deck).toHaveLength(180);
    expect(initialState({ ...config, deck: undefined }).deck.every((c) => c < 100)).toBe(true);
    expect(decodeGame(encodeGame({ config, actions: [] })).config.deck).toEqual(config.deck);
    expect(() => decodeGame(encodeGame({ config: { ...config, deck: [99999] }, actions: [] }))).toThrow(/damaged/);
  });
});

describe("Expert cards", () => {
  it("rolls Random Time Bonuses only when the round ends", () => {
    const r = id(RANDOM_TIME);
    let s = seeking([r, id(TIME_45)]);
    expect(rolledMin(s, r)).toBeUndefined();
    expect(timeBonusMin(s, t1 + 60)).toBe(35 + 45);
    s = ok(s, t1 + 60, { type: "giveUp" }, "seeker");
    const rolled = rolledMin(s, r)!;
    expect([10, 20, 30, 40, 50, 60]).toContain(rolled);
    expect(timeBonusMin(s)).toBe(rolled + 45);
    expect(s.log.at(-1)!.text).toContain(`worth ${rolled} minutes`);
  });

  it("Pocketwatch: keeps any number of time bonuses as one card", () => {
    const pw = id("curse-pocketwatch");
    const [a, b, veto, dup] = [id("time-2"), id("time-3"), id("veto"), id("duplicate")];
    let s = seeking([pw]);
    s.hider.pendingDraws = [{ cards: [a, b, veto, dup], keep: 2 }];
    expect(run(s, t1 + 5, { type: "keep", cards: [a, b, veto] }).error).toMatch(/exactly 2/);
    s = ok(s, t1 + 6, { type: "play", card: pw });
    expect(s.hider.maxHand).toBe(5);
    expect(run(s, t1 + 7, { type: "keep", cards: [a, veto, dup] }).error).not.toBeNull();
    expect(run(s, t1 + 7, { type: "keep", cards: [a, a, veto] }).error).not.toBeNull();
    expect(botCardActions(s)[0]).toMatchObject({ type: "keep", cards: expect.arrayContaining([a, b]) });
    expect(ok(s, t1 + 7, { type: "keep", cards: [a, b, veto] }).hider.hand).toEqual([a, b, veto]);
  });

  it("Sandman: only time bonuses are left, reshuffles included", () => {
    const sm = id("curse-sandman");
    let s = seeking([sm, id("time-2"), id("veto"), id("curse-luxury-car")]);
    s = ok(s, t1 + 5, { type: "play", card: sm });
    expect(s.hider.hand).toEqual([id("time-2")]);
    expect(s.deck.length).toBe(54);
    expect(s.deck.every((c) => cardType(c).kind === "time")).toBe(true);
    s.deck = [];
    s.discardPile = [id("veto"), id("time-3")];
    s = qa(s, t1 + 10, of("radar"), "no");
    expect(s.hider.pendingDraws[0].cards).toEqual([id("time-3")]);
  });

  it("Bermuda Triangle: photo and radar only, radars repeat, a hit ends it", () => {
    const bt = id("curse-bermuda-triangle");
    let s = ok(seeking([bt]), t1 + 5, { type: "play", card: bt });
    expect(run(s, t1 + 6, { type: "ask", q: of("weather").make(ORIGIN, { id: "w" }) }, "seeker").error).toMatch(/Bermuda/);
    s = qa(s, t1 + 10, of("radar"), "no");
    s = qa(s, t1 + 20, of("radar"), "no");
    expect(draws(s)).toEqual([[2, 1], [2, 1]]);
    s = qa(s, t1 + 30, of("radar"), "yes");
    expect(activeCurses(s)).toHaveLength(0);
    expect(run(s, t1 + 40, { type: "ask", q: of("radar").make(ORIGIN, { id: "r" }) }, "seeker").error).toMatch(/already/);
    expect(draws(qa(s, t1 + 40, of("radar", 1), "no"))[3]).toEqual([4, 2]);
  });

  it("Rail Tycoon: a card for each stop of the ride, then it ends", () => {
    const rt = id("curse-rail-tycoon");
    const at = (k: number) => ({ lat: ORIGIN.lat + k * 0.01, lon: ORIGIN.lon });
    const path = [0, 1, 2, 3].map((k) => ({ ...at(k), t: t1 + 100 + k * 100 }));
    const trip = { depart: t1 + 100, arrive: t1 + 400, legs: [{ mode: "ride", label: "T", path }] } as unknown as Trip;
    let s = seeking([rt, id("time-2")]);
    s = ok(s, t1 + 50, { type: "travel", who: "seeker", trip }, "seeker");
    s = ok(s, t1 + 150, { type: "play", card: rt });
    expect(s.hider.hand).toEqual([]); // the other card paid for it
    expect(railDue(s, t1 + 190)).toHaveLength(0);
    s = ok(s, t1 + 310, { type: "railStop", card: rt }, "system");
    expect(s.hider.hand).toHaveLength(2);
    expect(run(s, t1 + 320, { type: "railStop", card: rt }, "system").error).toMatch(/No new stop/);
    // Getting off early ends it with nothing more; riding on pays for the last stop.
    const off = ok(s, t1 + 330, { type: "place", who: "seeker", pos: at(2) }, "seeker");
    expect([off.hider.hand.length, activeCurses(off).length]).toEqual([2, 0]);
    const end = ok(s, t1 + 500, { type: "place", who: "seeker", pos: at(3) }, "seeker");
    expect([end.hider.hand.length, activeCurses(end).length]).toEqual([3, 0]);
  });

  it("Rail Tycoon: stops are counted by hand once an app journey is over", () => {
    const rt = id("curse-rail-tycoon");
    const path = [0, 1].map((k) => ({ lat: ORIGIN.lat + k * 0.01, lon: ORIGIN.lon, t: t1 + 100 + k * 100 }));
    const trip = { depart: t1 + 100, arrive: t1 + 200, legs: [{ mode: "ride", label: "T", path }] } as unknown as Trip;
    const manual: ActionBody = { type: "railStop", card: rt, manual: true };
    const s = ok(seeking([rt, id("time-2")]), t1 + 50, { type: "travel", who: "seeker", trip }, "seeker");
    expect(run(ok(s, t1 + 150, { type: "play", card: rt }), t1 + 160, manual, "seeker").error).toMatch(/counts the stops/);
    const after = ok(s, t1 + 300, { type: "play", card: rt });
    expect(after.seeker.trip).not.toBeNull();
    expect(ok(after, t1 + 310, manual, "seeker").hider.hand).toHaveLength(1);
  });

  it("needs another card for a random discard", () => {
    const f = id("curse-fortuna");
    expect(run(seeking([f]), t1 + 5, { type: "play", card: f }).error).toMatch(/another card/);
  });

  it("Connoisseur: one more card drawn in the chosen category", () => {
    const c = id("curse-connoisseur");
    let s = seeking([c, id("time-2")]);
    expect(run(s, t1 + 5, { type: "play", card: c, discard: [id("time-2")] }).error).toMatch(/category/);
    s = ok(s, t1 + 5, { type: "play", card: c, discard: [id("time-2")], category: "photo" });
    s = qa(s, t1 + 10, of("photo"), null);
    s = qa(s, t1 + 20, of("radar"), "yes");
    expect(draws(s)).toEqual([[2, 1], [2, 1]]);
  });

  it("Beholder: photos are free and other questions keep one more", () => {
    const b = id("curse-beholder");
    let s = ok(seeking([b]), t1 + 5, { type: "play", card: b });
    s = qa(s, t1 + 10, of("photo"), null);
    expect(draws(s)).toEqual([]);
    s = qa(s, t1 + 20, of("radar"), "yes");
    s = qa(s, t1 + 30, of("radar", 1), "no");
    expect(draws(s)).toEqual([[2, 2], [4, 3]]);
  });

  it("Fortuna: double or nothing, only if the hider rolls", () => {
    const f = id("curse-fortuna");
    const seen = new Set<number>();
    let s = ok(seeking([f, id("time-2")]), t1 + 5, { type: "play", card: f });
    expect(draws(qa(s, t1 + 10, of("photo"), null))).toHaveLength(1);
    for (let i = 0; i < 6; i++) {
      s.hider.pendingDraws = [];
      s = qa(s, t1 + 10 * (i + 1), of("photo", i), null, { gamble: true });
      const roll = Number(/rolled a (\d)/.exec(s.log.filter((l) => l.text.includes("Fortuna: the hider")).at(-1)!.text)![1]);
      expect(draws(s)).toHaveLength(roll >= 4 ? 2 : 0);
      seen.add(roll >= 4 ? 2 : 0);
    }
    expect(seen.size).toBe(2);
    const plain = seeking([]);
    const asked = ok(plain, t1 + 10, { type: "ask", q: of("photo").make(ORIGIN, { id: "p" }) }, "seeker");
    expect(run(asked, t1 + 11, { type: "answer", qid: "p", answer: null, gamble: true }).error).toMatch(/Fortuna/);
  });

  it("Viral Moment stops questions until cleared, and not in the endgame", () => {
    const v = id("curse-viral-moment");
    const radar: ActionBody = { type: "ask", q: of("radar").make(ORIGIN, { id: "r" }) };
    let s = ok(seeking([v]), t1 + 5, { type: "play", card: v });
    expect(run(s, t1 + 6, radar, "seeker").error).toMatch(/Viral Moment/);
    s = ok(s, t1 + 7, { type: "clearCurse", card: v }, "seeker");
    ok(s, t1 + 8, radar, "seeker");
    const end = ok(seeking([v]), t1 + 5, { type: "endgame" }, "system");
    expect(run(end, t1 + 6, { type: "play", card: v }).error).toMatch(/endgame/);
  });

  it("the computer can cast the curses that don't need a person", () => {
    const ctx = { tt, sets, zones: [], difficulty: null };
    const at = t1 + 11 * 60;
    for (const [key, extra] of [["pocketwatch", []], ["sandman", []], ["bermuda-triangle", []], ["connoisseur", [id("veto")]], ["beholder", []]] as [string, number[]][]) {
      const card = id(`curse-${key}`);
      const [body] = botCardPlays(seeking([card, ...extra]), ctx, at, menu);
      expect(body).toMatchObject({ type: "play", card });
    }
    for (const key of ["rochambeau", "snack-zone", "fortuna", "hoarfrost", "viral-moment"])
      expect(botCardPlays(seeking([id(`curse-${key}`), id("time-5"), id("time-2")]), ctx, at, menu)).toEqual([]);
  });
});

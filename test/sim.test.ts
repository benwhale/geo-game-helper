import { describe, expect, it } from "vitest";
import { buildTimetable } from "../src/core/gtfs";
import { DEFAULT_WALK, reach, reachableStations } from "../src/core/router";
import { gtfsFeatureSets } from "../src/core/features";
import { haversine, offset } from "../src/core/geo";
import type { Zone } from "../src/core/candidates";
import { fullDeck, CARD_TYPES, drawRule, POWERUPS } from "../src/core/sim/cards";
import { planTrip, tripPosition } from "../src/core/sim/travel";
import {
  cardType,
  hiddenSeconds,
  hideEnd,
  phase,
  positionOf,
  replay,
  step,
  activeCurses,
  curseBonusMin,
  timeBonusMin,
  type SimState,
  type Action,
  type ActionBody,
  type SimConfig,
} from "../src/core/sim/game";
import { botActions, botCardPlays, type BotContext } from "../src/core/sim/bot";
import { questionMenu, randomReplacement } from "../src/core/sim/menu";
import { encodeGame, decodeGame } from "../src/core/sim/share";
import { CURSES, curseText } from "../src/core/sim/curses";
import { DATE, ORIGIN, toyFeed } from "./fixture";

const feed = toyFeed();
const tt = buildTimetable(feed, DATE);
const sets = new Map(gtfsFeatureSets(feed).map((s) => [s.key, s]));
const START = 8 * 3600;

const config: SimConfig = {
  id: "test",
  seed: 42,
  size: "small",
  ruleset: "standard",
  date: DATE,
  startTime: START,
  hidingMin: 30,
  zoneRadiusM: 400,
  origin: ORIGIN,
  zoneStations: "all",
  hider: "computer",
  foundRadiusM: 30,
  walk: DEFAULT_WALK,
};

function zones(): Zone[] {
  const r = reach(tt, ORIGIN, START, hideEnd(config), DEFAULT_WALK);
  return reachableStations(r).map(({ station, arrival }) => ({
    station,
    name: feed.stations[station].name,
    lat: feed.stations[station].lat,
    lon: feed.stations[station].lon,
    radiusM: config.zoneRadiusM,
    arrival,
  }));
}

/** A tiny game driver: actions with increasing ids. */
function game(cfg = config) {
  const actions: Action[] = [];
  let n = 0;
  return {
    actions,
    state: () => replay(cfg, actions),
    act(at: number, body: ActionBody, by: Action["by"] = "seeker") {
      const a = { ...body, at, by, id: `a${String(n++).padStart(4, "0")}` } as Action;
      actions.push(a);
      const s = replay(cfg, actions);
      const rej = s.rejected.find((r) => r.id === a.id);
      return rej?.reason ?? null;
    },
  };
}

describe("deck", () => {
  it("has the home game's card counts", () => {
    const deck = fullDeck();
    const count = (kind: string) => deck.filter((c) => CARD_TYPES.find((t) => t.key === c.key)!.kind === kind).length;
    expect(count("time")).toBe(55);
    expect(count("powerup")).toBe(21);
    expect(count("curse")).toBe(24);
  });
  it("draws per the rules", () => {
    expect(drawRule("standard", "tentacles", true)).toEqual({ draw: 4, keep: 2 });
    expect(drawRule("standard", "matching", false)).toEqual({ draw: 3, keep: 1 });
    expect(drawRule("expert", "matching", false)).toEqual({ draw: 4, keep: 2 });
    expect(drawRule("expert", "radar", true)).toEqual({ draw: 2, keep: 1 });
  });
});

describe("travel", () => {
  it("rides the timetable and interpolates positions", () => {
    const to = feed.stations.find((s) => s.name === "Delta")!;
    const trip = planTrip(tt, ORIGIN, to, START, DEFAULT_WALK);
    expect(trip.legs.some((l) => l.mode === "ride" && l.label === "R1")).toBe(true);
    // R1 leaves Alpha at 08:00 and reaches Delta at 08:09.
    expect(trip.arrive).toBeLessThanOrEqual(START + 9 * 60 + 1);
    const mid = tripPosition(trip, START + 4 * 60);
    expect(mid.leg?.mode).toBe("ride");
    const end = tripPosition(trip, trip.arrive + 60);
    expect(haversine(end.pos, to)).toBeLessThan(1);
    expect(end.leg).toBeNull();
  });
  it("walks when that is quicker", () => {
    const near = offset(ORIGIN, 200, 0);
    const trip = planTrip(tt, ORIGIN, near, START, DEFAULT_WALK);
    expect(trip.legs).toHaveLength(1);
    expect(trip.legs[0].mode).toBe("walk");
  });
});

describe("game", () => {
  const ctx: BotContext = { tt, sets, zones: zones(), difficulty: null };

  /** Let the computer hider act at time t until it has nothing to do. */
  function runBot(g: ReturnType<typeof game>, t: number) {
    for (let i = 0; i < 10; i++) {
      const acts = botActions(g.state(), ctx, t);
      if (!acts.length) return;
      for (const a of acts) expect(g.act(t, a, "hider")).toBeNull();
    }
  }

  it("plays a whole round against the computer hider", () => {
    const g = game();
    runBot(g, START);
    let s = g.state();
    expect(s.hider.trip).not.toBeNull();
    expect(s.hider.trip!.arrive).toBeLessThanOrEqual(hideEnd(config));
    expect(phase(s, START + 60)).toBe("hiding");

    // Seekers can't leave early.
    expect(g.act(START + 60, { type: "place", who: "seeker", pos: ORIGIN })).toMatch(/wait/);

    const t1 = hideEnd(config);
    runBot(g, t1);
    s = g.state();
    expect(s.hider.zone).not.toBeNull();
    expect(phase(s, t1)).toBe("seeking");

    // Ask a radar question; one at a time.
    const menu = questionMenu("small", "standard", sets, "station");
    const radar = menu.find((m) => m.template.startsWith("radar:"))!;
    expect(g.act(t1 + 10, { type: "ask", q: radar.make(ORIGIN, { id: "q1" }) })).toBeNull();
    const other = menu.filter((m) => m.category === "radar")[1];
    expect(g.act(t1 + 20, { type: "ask", q: other.make(ORIGIN, { id: "q2" }) })).toMatch(/Wait/);

    runBot(g, t1 + 200);
    s = g.state();
    const q1 = s.questions.find((q) => q.id === "q1")!;
    expect(q1.status).toBe("answered");
    const hiderPos = positionOf(s, "hider", t1 + 200).pos;
    const radius = (q1.question as { radiusM: number }).radiusM;
    expect(q1.answer).toBe(haversine(hiderPos, ORIGIN) <= radius ? "yes" : "no");
    // The computer kept one of the two cards it drew.
    expect(s.hider.hand.length).toBe(1);
    expect(s.hider.pendingDraws).toHaveLength(0);
    // Asked once only.
    expect(g.act(t1 + 300, { type: "ask", q: radar.make(ORIGIN, { id: "q3" }) })).toMatch(/already/);

    // Walk to the hider's spot, start the endgame and find them.
    const spot = positionOf(g.state(), "hider", t1 + 400).pos;
    expect(g.act(t1 + 400, { type: "place", who: "seeker", pos: spot })).toBeNull();
    expect(g.act(t1 + 401, { type: "endgame" })).toBeNull();
    expect(phase(g.state(), t1 + 402)).toBe("endgame");
    expect(g.act(t1 + 402, { type: "travel", who: "hider", trip: { legs: [], depart: 0, arrive: 0 } }, "hider")).toMatch(
      /endgame/,
    );
    expect(g.act(t1 + 500, { type: "search", pos: offset(spot, 200, 0) })).toBeNull();
    expect(g.state().foundAt).toBeUndefined();
    expect(g.act(t1 + 600, { type: "search", pos: offset(spot, 10, 0) })).toBeNull();
    s = g.state();
    expect(s.foundAt).toBe(t1 + 600);
    expect(hiddenSeconds(s, t1 + 9999)).toBe(600);
  });

  it("handles veto, randomize and powerups", () => {
    const g = game({ ...config, hider: "human", seed: 7 });
    const t1 = hideEnd(config);
    const station = feed.stations.find((x) => x.name === "Bravo")!;
    expect(g.act(START + 60, { type: "place", who: "hider", pos: station }, "hider")).toBeNull();
    expect(g.act(t1, { type: "lockZone", zone: { station: 1, name: "Bravo", lat: station.lat, lon: station.lon } }, "hider")).toBeNull();

    // Give the hider a hand by answering photo questions (1 keep 1) until
    // a veto and a randomize show up.
    const menu = questionMenu("small", "standard", sets, "station");
    let t = t1;
    const s0 = g.state();
    const vetoId = s0.deck.find((id) => cardType(id).key === POWERUPS.veto)!;
    expect(vetoId).toBeDefined();
    let k = 0;
    while (!g.state().hider.hand.includes(vetoId) && k < 200) {
      const s = g.state();
      const d = s.hider.pendingDraws[0];
      if (d) {
        const pick = d.cards.includes(vetoId) ? vetoId : d.cards[0];
        expect(g.act(++t, { type: "keep", cards: [pick] }, "hider")).toBeNull();
        if (s.hider.hand.length >= 5) g.act(++t, { type: "discard", cards: [g.state().hider.hand[0]] }, "hider");
        continue;
      }
      // Reuse templates by inventing unique photo prompts.
      const q = { id: `p${k}`, category: "photo" as const, template: `photo:x${k}`, label: "Photo", photo: "x" };
      expect(g.act(++t, { type: "ask", q })).toBeNull();
      expect(g.act(++t, { type: "answer", qid: q.id, answer: null, photo: { note: "hi" } }, "hider")).toBeNull();
      k++;
    }
    expect(g.state().hider.hand).toContain(vetoId);

    const radar = menu.find((m) => m.category === "radar")!;
    expect(g.act(++t, { type: "ask", q: radar.make(ORIGIN, { id: "r1" }) })).toBeNull();
    expect(g.act(++t, { type: "veto", qid: "r1", card: vetoId }, "hider")).toBeNull();
    let s = g.state();
    expect(s.questions.find((q) => q.id === "r1")!.status).toBe("vetoed");
    expect(s.asked).toContain(radar.template);
    expect(s.hider.pendingDraws).toHaveLength(0);

    // Randomize picks another radar distance.
    const repl = randomReplacement(menu, s.asked, radar, () => 0.5)!;
    expect(repl.category).toBe("radar");
    expect(repl.template).not.toBe(radar.template);
  });

  it("scores time bonuses with a duplicate", () => {
    const s = replay(config, []);
    const deck = fullDeck();
    const big = deck.find((c) => c.key === "time-5")!.id;
    const small = deck.find((c) => c.key === "time-1")!.id;
    const dup = deck.find((c) => c.key === POWERUPS.duplicate)!.id;
    s.hider.hand = [big, small];
    expect(timeBonusMin(s)).toBe(12 + 2);
    s.hider.hand = [big, small, dup];
    expect(timeBonusMin(s)).toBe(12 + 12 + 2);
  });

  it("replays identically and survives export", () => {
    const g = game();
    runBot(g, START);
    runBot(g, hideEnd(config));
    const code = encodeGame({ config, actions: g.actions });
    const back = decodeGame(code);
    expect(JSON.stringify(replay(back.config, back.actions))).toBe(JSON.stringify(g.state()));
  });
});

describe("computer photos", () => {
  it("picks the nearest geotagged image", async () => {
    const { nearbyPhoto } = await import("../src/core/sim/photos");
    const near = offset(ORIGIN, 50, 0);
    const far = offset(ORIGIN, 300, 0);
    const body = {
      query: {
        pages: {
          1: { title: "File:Far.jpg", coordinates: [far], imageinfo: [{ thumburl: "far.jpg", descriptionurl: "p1" }] },
          2: { title: "File:Near.JPG", coordinates: [near], imageinfo: [{ thumburl: "near.jpg", descriptionurl: "p2" }] },
          3: { title: "File:Map.svg", coordinates: [ORIGIN], imageinfo: [{ thumburl: "map.png" }] },
        },
      },
    };
    let url = "";
    const fake = (async (u: string) => {
      url = u;
      return { ok: true, json: async () => body };
    }) as unknown as typeof fetch;
    const p = await nearbyPhoto(ORIGIN, 400, fake);
    expect(p?.image).toBe("near.jpg");
    expect(p?.title).toBe("Near.JPG");
    expect(url).toContain("ggsradius=400");
  });

  it("passes over photos whose title names the place, and credits neutrally", async () => {
    const { nearbyPhoto, placeWords } = await import("../src/core/sim/photos");
    const body = {
      query: {
        pages: {
          1: {
            title: "File:Old Trafford, trams - geograph.org.uk - 2166443.jpg",
            coordinates: [offset(ORIGIN, 20, 0)],
            imageinfo: [{ thumburl: "named.jpg", descriptionurl: "p1" }],
          },
          2: {
            title: "File:IMG 2041.jpg",
            coordinates: [offset(ORIGIN, 200, 0)],
            imageinfo: [
              {
                thumburl: "plain.jpg",
                descriptionurl: "p2",
                extmetadata: {
                  Artist: { value: '<a href="//x">Jane &amp; Co</a>' },
                  LicenseShortName: { value: "CC BY-SA 2.0" },
                },
              },
            ],
          },
        },
      },
    };
    const fake = (async () => ({ ok: true, json: async () => body })) as unknown as typeof fetch;
    const p = await nearbyPhoto(ORIGIN, 400, fake, ["Old Trafford", "Trafford Bar"]);
    expect(p?.image).toBe("plain.jpg");
    expect(p?.namesPlace).toBe(false);
    expect(p?.author).toBe("Jane & Co");
    expect(p?.license).toBe("CC BY-SA 2.0");
    // Common words like "Old" or "Station" don't count as naming a place.
    expect([...placeWords(["Old Trafford Station"])]).toEqual(["trafford"]);
    // With nothing else, the naming photo is still used.
    const only = { query: { pages: { 1: body.query.pages[1] } } };
    const p2 = await nearbyPhoto(ORIGIN, 400, (async () => ({ ok: true, json: async () => only })) as unknown as typeof fetch, [
      "Old Trafford",
    ]);
    expect(p2?.namesPlace).toBe(true);
  });

  it("embeds the image so its file name isn't shown", async () => {
    const { imageAsDataUrl } = await import("../src/core/sim/photos");
    const img = (type: string) =>
      (async () => ({
        ok: true,
        headers: new Headers({ "content-type": type }),
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      })) as unknown as typeof fetch;
    expect(await imageAsDataUrl("x", img("image/jpeg"))).toBe("data:image/jpeg;base64,AQID");
    expect(await imageAsDataUrl("x", img("text/html"))).toBeNull();
  });
});

describe("zone lock", () => {
  it("stops a late hider at the station", () => {
    const g = game({ ...config, hider: "human" });
    const delta = feed.stations.find((x) => x.name === "Delta")!;
    const beyond = offset(delta, 3000, 0);
    const trip = planTrip(tt, ORIGIN, beyond, START, DEFAULT_WALK);
    expect(trip.arrive).toBeGreaterThan(hideEnd(config));
    expect(g.act(START, { type: "travel", who: "hider", trip }, "hider")).toBeNull();
    const zone = { station: 3, name: "Delta", lat: delta.lat, lon: delta.lon };
    expect(g.act(hideEnd(config), { type: "lockZone", zone }, "system")).toBeNull();
    const s = g.state();
    expect(haversine(positionOf(s, "hider", hideEnd(config) + 600).pos, delta)).toBeLessThan(config.zoneRadiusM);
  });
});

describe("shared games are untrusted", () => {
  function started() {
    const g = game({ ...config, hider: "human" });
    const bravo = feed.stations.find((x) => x.name === "Bravo")!;
    g.act(START, { type: "place", who: "hider", pos: bravo }, "hider");
    g.act(hideEnd(config), { type: "lockZone", zone: { station: 1, name: "Bravo", lat: bravo.lat, lon: bravo.lon } }, "hider");
    return g;
  }

  it("leaves the state untouched when an action is rejected part way", () => {
    const g = started();
    const t = hideEnd(config) + 10;
    const radar = questionMenu("small", "standard", sets, "station").find((m) => m.category === "radar")!;
    expect(g.act(t, { type: "ask", q: radar.make(ORIGIN, { id: "x1" }) })).toBeNull();
    expect(g.act(t + 1, { type: "answer", qid: "x1", answer: "no" }, "hider")).toBeNull();
    const d = g.state().hider.pendingDraws[0];
    expect(g.act(t + 2, { type: "keep", cards: [d.cards[0]] }, "hider")).toBeNull();
    const before = g.state();
    expect(before.hider.hand).toHaveLength(1);
    // The first card is in the hand, the second isn't: nothing may be discarded.
    const err = g.act(t + 3, { type: "discard", cards: [before.hider.hand[0], before.deck[0]] }, "hider");
    expect(err).toMatch(/not in the hand/);
    const after = g.state();
    expect(after.hider.hand).toEqual(before.hider.hand);
    expect(after.discardPile).toEqual(before.discardPile);
  });

  it("drops unsafe photo links", () => {
    const g = started();
    const t = hideEnd(config) + 10;
    const q = { id: "p1", category: "photo" as const, template: "photo:x", label: "Photo", photo: "x" };
    g.act(t, { type: "ask", q });
    g.act(t + 1, {
      type: "answer",
      qid: "p1",
      answer: null,
      photo: { image: "javascript:alert(1)", credit: { title: "x", url: "javascript:alert(1)" }, note: "hi" },
    }, "hider");
    const pa = g.state().questions[0].photoAnswer!;
    expect(pa.image).toBeUndefined();
    expect(pa.credit).toBeUndefined();
    expect(pa.note).toBe("hi");
  });

  it("checks the thermometer distance in the rules", () => {
    const g = started();
    const t = hideEnd(config) + 10;
    const thermo = questionMenu("small", "standard", sets, "station").find((m) => m.category === "thermometer")!;
    g.act(t, { type: "ask", q: thermo.make(ORIGIN, { id: "th" }) });
    expect(g.act(t + 1, { type: "thermometerEnd", qid: "th", to: offset(ORIGIN, 10, 0) })).toMatch(/far enough/);
    expect(g.act(t + 2, { type: "thermometerEnd", qid: "th", to: offset(ORIGIN, thermo.distanceM! + 5, 0) })).toBeNull();
  });

  it("rejects damaged game codes", () => {
    const bad = encodeGame({ config: { ...config, size: "huge" as never }, actions: [] });
    expect(() => decodeGame(bad)).toThrow(/damaged/);
    expect(() => decodeGame("HS1:!!!")).toThrow(/damaged/);
    expect(() => decodeGame("nope")).toThrow(/isn't/);
  });
});

describe("curses", () => {
  const t1 = hideEnd(config);
  const deck = fullDeck();
  const id = (key: string, nth = 0) => deck.filter((c) => c.key === key)[nth].id;
  let n = 0;
  const run = (s: SimState, at: number, body: ActionBody, by: Action["by"] = "hider") =>
    step(s, { ...body, at, by, id: `c${String(n++).padStart(4, "0")}` } as Action);

  /** A human-hider game in the seeking phase, with this hand. */
  function seeking(hand: number[], cfg = config): SimState {
    const g = game({ ...cfg, hider: "human" });
    const station = feed.stations.find((x) => x.name === "Bravo")!;
    g.act(START + 60, { type: "place", who: "hider", pos: station }, "hider");
    g.act(t1, { type: "lockZone", zone: { station: 1, name: "Bravo", lat: station.lat, lon: station.lon } }, "hider");
    const s = g.state();
    s.hider.hand = [...hand];
    s.deck = s.deck.filter((c) => !hand.includes(c));
    return s;
  }

  it("has all 24 home-game curses with printed text and a casting cost", () => {
    expect(CURSES).toHaveLength(24);
    for (const c of CURSES) {
      expect(CARD_TYPES.find((t) => t.key === c.key)?.curse).toBe(c);
      const txt = curseText(c, "medium");
      expect(txt.text).not.toMatch(/\{\d\}/);
      expect(txt.cost.length).toBeGreaterThan(3);
    }
    const troll = CURSES.find((c) => c.key === "curse-bridge-troll")!;
    expect(curseText(troll, "large").cost).toBe("Seekers must be at least 30 miles from you.");
  });

  it("blocks questions until cleared and allows only one blocking curse", () => {
    const menu = questionMenu("small", "standard", sets, "station");
    const zoo = id("curse-zoologist");
    const car = id("curse-luxury-car");
    let s = seeking([zoo, car]);
    let r = run(s, t1 + 10, { type: "play", card: zoo });
    expect(r.error).toBeNull();
    s = r.state;
    const radar = menu.find((m) => m.category === "radar")!;
    expect(run(s, t1 + 20, { type: "ask", q: radar.make(ORIGIN, { id: "q1" }) }, "seeker").error).toMatch(/Zoologist/);
    expect(run(s, t1 + 20, { type: "play", card: car }).error).toMatch(/one curse/);
    s = run(s, t1 + 30, { type: "clearCurse", card: zoo }, "seeker").state;
    expect(run(s, t1 + 40, { type: "ask", q: radar.make(ORIGIN, { id: "q1" }) }, "seeker").error).toBeNull();
  });

  it("enforces discard costs", () => {
    const right = id("curse-right-turn");
    const a = id("time-1");
    const b = id("time-1", 1);
    const s = seeking([right, a, b]);
    expect(run(s, t1 + 10, { type: "play", card: right }).error).toMatch(/Casting cost/);
    const r = run(s, t1 + 10, { type: "play", card: right, discard: [a] });
    expect(r.error).toBeNull();
    expect(r.state.hider.hand).toEqual([b]);
    // Right Turn lasts 20 minutes in a small game.
    expect(activeCurses(r.state, t1 + 10 + 19 * 60)).toHaveLength(1);
    expect(activeCurses(r.state, t1 + 10 + 20 * 60)).toHaveLength(0);
  });

  it("checks the seekers' distance for the Bridge Troll", () => {
    const troll = id("curse-bridge-troll");
    const s = seeking([troll]);
    const near = run(s, t1 + 5, { type: "place", who: "seeker", pos: offset(s.hider.pos, 100, 0) }, "seeker").state;
    expect(run(near, t1 + 10, { type: "play", card: troll }).error).toMatch(/at least 1 miles/);
    const far = run(s, t1 + 5, { type: "place", who: "seeker", pos: offset(s.hider.pos, 2000, 0) }, "seeker").state;
    expect(run(far, t1 + 10, { type: "play", card: troll }).error).toBeNull();
  });

  it("awards curse bonuses once", () => {
    const egg = id("curse-egg-partner");
    const x = id("time-1");
    const y = id("time-2");
    let s = seeking([egg, x, y], { ...config, size: "medium" });
    s = run(s, t1 + 10, { type: "play", card: egg, discard: [x, y] }).state;
    s = run(s, t1 + 20, { type: "curseBonus", card: egg }, "seeker").state;
    expect(curseBonusMin(s)).toBe(45);
    expect(run(s, t1 + 30, { type: "curseBonus", card: egg }).error).toMatch(/already/);
  });

  it("Drained Brain bans three questions in different categories", () => {
    const menu = questionMenu("small", "standard", sets, "station");
    const brain = id("curse-drained-brain");
    const other = id("time-1");
    const s = seeking([brain, other]);
    const pick = (cat: string) => menu.find((m) => m.category === cat)!;
    const ban = ["radar", "thermometer", "photo"].map((c) => ({ template: pick(c).template, category: pick(c).category, label: pick(c).label }));
    expect(run(s, t1 + 10, { type: "play", card: brain, ban: [ban[0], ban[0], ban[1]] }).error).toMatch(/different/);
    const r = run(s, t1 + 10, { type: "play", card: brain, ban });
    expect(r.error).toBeNull();
    expect(r.state.hider.hand).toEqual([]);
    expect(run(r.state, t1 + 20, { type: "ask", q: pick("radar").make(ORIGIN, { id: "q1" }) }, "seeker").error).toMatch(/banned/);
  });

  it("Overflowing Chalice draws one extra card for three answers", () => {
    const chalice = id("curse-overflowing-chalice");
    const x = id("time-1");
    let s = seeking([chalice, x]);
    s = run(s, t1 + 10, { type: "play", card: chalice, discard: [x] }).state;
    for (let k = 0; k < 4; k++) {
      const q = { id: `p${k}`, category: "photo" as const, template: `photo:x${k}`, label: "Photo", photo: "x" };
      s = run(s, t1 + 100 + k * 10, { type: "ask", q }, "seeker").state;
      s = run(s, t1 + 101 + k * 10, { type: "answer", qid: q.id, answer: null }).state;
      const d = s.hider.pendingDraws[0];
      expect(d.cards).toHaveLength(k < 3 ? 2 : 1);
      s = run(s, t1 + 102 + k * 10, { type: "keep", cards: [d.cards[0]] }).state;
    }
  });

  it("Impressionable Consumer makes the next question free", () => {
    const ad = id("curse-impressionable-consumer");
    let s = seeking([ad]);
    s = run(s, t1 + 10, { type: "play", card: ad }).state;
    s = run(s, t1 + 20, { type: "clearCurse", card: ad }, "seeker").state;
    const q = { id: "p1", category: "photo" as const, template: "photo:x", label: "Photo", photo: "x" };
    s = run(s, t1 + 30, { type: "ask", q }, "seeker").state;
    s = run(s, t1 + 40, { type: "answer", qid: "p1", answer: null }).state;
    expect(s.hider.pendingDraws).toHaveLength(0);
  });

  it("Impressionable Consumer skips a question already pending when cast", () => {
    const ad = id("curse-impressionable-consumer");
    let s = seeking([ad]);
    const q0 = { id: "p0", category: "photo" as const, template: "photo:a", label: "Photo", photo: "x" };
    s = run(s, t1 + 5, { type: "ask", q: q0 }, "seeker").state;
    s = run(s, t1 + 10, { type: "play", card: ad }).state;
    s = run(s, t1 + 15, { type: "answer", qid: "p0", answer: null }).state;
    expect(s.hider.pendingDraws).toHaveLength(1);
  });

  it("Move freezes the seekers for its full time", () => {
    const move = id(POWERUPS.move);
    let s = seeking([move]);
    const tm = t1 + 600;
    s = run(s, tm, { type: "play", card: move }).state;
    expect(phase(s, tm + 60)).toBe("moving");
    const z = { station: 0, name: "Alpha", lat: ORIGIN.lat, lon: ORIGIN.lon };
    s = run(s, tm + 120, { type: "moveDone", zone: z }).state;
    // Settled after 2 minutes, but a small-game Move lasts 10.
    expect(phase(s, tm + 9 * 60)).toBe("moving");
    expect(phase(s, tm + 10 * 60)).toBe("seeking");
    expect(hiddenSeconds(s, tm + 5 * 60)).toBe(600);
    expect(hiddenSeconds(s, tm + 15 * 60)).toBe(600 + 5 * 60);
  });

  it("Spotty Memory disables a rolled category and rerolls after each question", () => {
    const spotty = id("curse-spotty-memory");
    const tb = id("time-1");
    let s = seeking([spotty, tb]);
    s = run(s, t1 + 10, { type: "play", card: spotty, discard: [tb] }).state;
    const c = activeCurses(s, t1 + 10)[0];
    expect(["matching", "measuring", "radar", "thermometer", "photo"]).toContain(c.disabled);
  });
});

describe("computer hider plays its cards", () => {
  const t1 = hideEnd(config);
  const deck = fullDeck();
  const id = (key: string, nth = 0) => deck.filter((c) => c.key === key)[nth].id;
  const ctx: BotContext = { tt, sets, zones: zones(), difficulty: null };
  const menu = questionMenu("small", "standard", sets, "station");
  let n = 0;
  const run = (s: SimState, at: number, body: ActionBody, by: Action["by"] = "hider") =>
    step(s, { ...body, at, by, id: `b${String(n++).padStart(4, "0")}` } as Action);

  function seeking(hand: number[]): SimState {
    const g = game({ ...config, hider: "computer" });
    const station = feed.stations.find((x) => x.name === "Bravo")!;
    g.act(START + 60, { type: "place", who: "hider", pos: station }, "hider");
    g.act(t1, { type: "lockZone", zone: { station: 1, name: "Bravo", lat: station.lat, lon: station.lon } }, "hider");
    const s = g.state();
    s.hider.hand = [...hand];
    s.deck = s.deck.filter((c) => !hand.includes(c));
    return s;
  }

  it("casts a curse with the weakest card as its cost, then waits before the next", () => {
    const right = id("curse-right-turn");
    const small = id("time-1");
    const big = id("time-5");
    let s = seeking([right, big, small]);
    // Not in the first ten minutes of seeking.
    expect(botCardPlays(s, ctx, t1 + 60, menu)).toEqual([]);
    const t = t1 + 11 * 60;
    const plays = botCardPlays(s, ctx, t, menu);
    expect(plays).toEqual([{ type: "play", card: right, discard: [small] }]);
    s = run(s, t, plays[0]).state;
    expect(activeCurses(s, t + 1).map((c) => c.key)).toEqual(["curse-right-turn"]);
    expect(s.hider.hand).toEqual([big]);
    s.hider.hand.push(id("curse-zoologist"));
    expect(botCardPlays(s, ctx, t + 60, menu)).toEqual([]);
  });

  it("vetoes most revealing questions, and some others so a veto isn't a tell", () => {
    const veto = id(POWERUPS.veto);
    const radar = menu.find((m) => m.category === "radar")!;
    const bravo = feed.stations.find((x) => x.name === "Bravo")!;
    const far = offset(ORIGIN, -50000, 0);
    const count = (from: { lat: number; lon: number }) => {
      let n = 0;
      for (let k = 0; k < 40; k++) {
        const s = run(seeking([veto]), t1 + 10, { type: "ask", q: radar.make(from, { id: `q${k}` }) }, "seeker").state;
        const plays = botCardPlays(s, ctx, t1 + 20, menu);
        if (plays.length) {
          expect(plays).toEqual([{ type: "veto", qid: `q${k}`, card: veto }]);
          expect(run(s, t1 + 20, plays[0]).error).toBeNull();
          n++;
        }
      }
      return n;
    };
    const yes = count(bravo);
    const no = count(far);
    expect(yes).toBeGreaterThan(18);
    expect(yes).toBeLessThan(40);
    expect(no).toBeGreaterThan(2);
    expect(no).toBeLessThan(yes);
  });

  it("plays Draw 1, Expand 1 at once", () => {
    const ex = id(POWERUPS.expand);
    const s = seeking([ex]);
    const plays = botCardPlays(s, ctx, t1 + 5, menu);
    expect(plays).toEqual([{ type: "play", card: ex }]);
    const after = run(s, t1 + 5, plays[0]).state;
    expect(after.hider.maxHand).toBe(7);
    expect(after.hider.hand).toHaveLength(1);
  });

  it("lets the seekers give up, which ends the round", () => {
    const s = seeking([]);
    expect(run(s, START + 60, { type: "giveUp" }, "seeker").error).not.toBeNull();
    const r = run(s, t1 + 600, { type: "giveUp" }, "seeker");
    expect(r.error).toBeNull();
    expect(r.state.gaveUp).toBe(true);
    expect(phase(r.state, t1 + 700)).toBe("found");
    expect(hiddenSeconds(r.state, t1 + 9999)).toBe(600);
  });
});

describe("automatic photos", () => {
  it("maps prompts to search words", async () => {
    const { photoSearchTerms } = await import("../src/core/sim/photos");
    expect(photoSearchTerms("Train platform")).toBe("railway platform");
    expect(photoSearchTerms("A tree")).toBe("tree");
    expect(photoSearchTerms("Place of worship")).toBe("church");
    expect(photoSearchTerms("The train station building")).toBe("railway station building");
    expect(photoSearchTerms("You (a selfie)")).toBeNull();
  });

  it("searches for the prompt near the hider, then falls back to the nearest photo", async () => {
    const { promptPhoto } = await import("../src/core/sim/photos");
    const near = offset(ORIGIN, 80, 0);
    const urls: string[] = [];
    const page = (title: string, at: { lat: number; lon: number }) => ({
      title,
      coordinates: [at],
      imageinfo: [{ thumburl: `${title}.jpg`, descriptionurl: title }],
    });
    const fake = (searchHits: object) =>
      (async (u: string) => {
        urls.push(u);
        const isSearch = new URL(u).searchParams.get("generator") === "search";
        const pages = isSearch ? searchHits : { 1: page("File:Anything.jpg", near) };
        return { ok: true, json: async () => ({ query: { pages } }) };
      }) as unknown as typeof fetch;

    const hit = await promptPhoto("A tree", ORIGIN, 400, fake({ 1: page("File:Oak.jpg", near) }));
    expect(hit?.title).toBe("Oak.jpg");
    expect(hit?.matched).toBe(true);
    const q = new URL(urls[0]).searchParams.get("gsrsearch")!;
    expect(q).toMatch(/^tree filetype:bitmap nearcoord:400m,51\.5/);

    // A match too far away doesn't count; nor does an empty search.
    const far = offset(ORIGIN, 5000, 0);
    const miss = await promptPhoto("A tree", ORIGIN, 400, fake({ 1: page("File:FarOak.jpg", far) }));
    expect(miss?.title).toBe("Anything.jpg");
    expect(miss?.matched).toBe(false);
  });
});

describe("computer hider's zone", () => {
  it("doesn't hide where the seekers start", async () => {
    const { chooseZone } = await import("../src/core/sim/bot");
    const ctx: BotContext = { tt, sets, zones: zones(), difficulty: null };
    for (let seed = 0; seed < 20; seed++) {
      const z = chooseZone(ctx, seed, ORIGIN, 800)!;
      expect(haversine(z, ORIGIN)).toBeGreaterThan(800);
    }
  });
});

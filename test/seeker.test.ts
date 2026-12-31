import { describe, expect, it } from "vitest";
import { DATE, ORIGIN, toyFeed } from "./fixture";
import { playRound } from "./playRound";
import { gtfsFeatureSets, makeFeatureSet } from "../src/core/features";
import { haversine, offset, type LatLon } from "../src/core/geo";
import { buildTimetable } from "../src/core/gtfs";
import { DEFAULT_WALK } from "../src/core/router";
import { cardType, hideEnd, replay, stampAfter, type Action, type ActionBody, type SimConfig, type SimState } from "../src/core/sim/game";
import { hidingSpot } from "../src/core/sim/bot";
import { CARD_BY_KEY, fullDeck, POWERUPS, rng } from "../src/core/sim/cards";
import { hiderWaitsUntil } from "../src/core/sim/pace";
import { COMPUTER_IGNORES, ComputerSeeker, SLOWS_MIN, type SeekerContext } from "../src/core/sim/seeker";
import { isSavedGame } from "../src/core/sim/share";
import { planTrip, walkTrip } from "../src/core/sim/travel";

const feed = toyFeed();
const tt = buildTimetable(feed, DATE);
const START = 8 * 3600;
const config: SimConfig = {
  id: "hunt", seed: 11, size: "small", ruleset: "standard", date: DATE, startTime: START, hidingMin: 30, zoneRadiusM: 400,
  origin: ORIGIN, zoneStations: "all", hider: "human", seeker: "computer", foundRadiusM: 30, walk: DEFAULT_WALK,
};
const END = hideEnd(config);
const zones = feed.stations.map((s, station) => ({ station, name: s.name, lat: s.lat, lon: s.lon, radiusM: 400, arrival: START + 600 }));
const sets = new Map(gtfsFeatureSets(feed).map((x) => [x.key, x]));
sets.set("park", makeFeatureSet("park", "Park", [1000, 3500, 5500].map((e, i) => ({ id: `p${i}`, name: `Park ${i}`, ...offset(ORIGIN, e, i * 700) }))));
const ctx: SeekerContext = { tt, sets, zones, stationSet: "station" };
const zoneAt = (name: string) => zones.find((z) => z.name.startsWith(name))!;

/** A game under way, built one action at a time. */
function game(home: LatLon = zoneAt("Delta")) {
  const actions: Action[] = [];
  const add = (t: number, by: Action["by"], body: ActionBody) => {
    actions.push({ ...body, by, at: stampAfter(actions, t), id: String(actions.length).padStart(5, "0") } as Action);
    const s = replay(config, actions);
    expect(s.rejected).toEqual([]);
    return s;
  };
  add(START, "hider", { type: "place", who: "hider", pos: home });
  add(END, "system", { type: "lockZone", zone: { ...zoneAt("Delta") } });
  return { actions, add, state: () => replay(config, actions) };
}

describe("the computer seekers", () => {
  it("find a hider at every station but the start, and never try what the rules refuse", () => {
    for (const z of zones.filter((x) => haversine(x, ORIGIN) > 800)) {
      const g = playRound({ ...config, id: z.name }, ctx, offset(z, 120, -150), { cards: true, maxH: 8 });
      expect(g.refused).toEqual([]);
      expect(g.s.foundAt, z.name).toBeDefined();
      expect(g.s.gaveUp, z.name).toBeUndefined();
    }
  });

  it("start again after the hider plays Move, and still find them", () => {
    const moves = fullDeck().filter((c) => c.key === POWERUPS.move).map((c) => c.id);
    const to = zoneAt("Bravo");
    let moved = false;
    const g = playRound({ ...config, deck: moves }, ctx, zoneAt("Foxtrot"), {
      maxH: 8,
      onStep: (s, t, act) => {
        const card = s.hider.hand.find((c) => moves.includes(c));
        if (!moved && card !== undefined && act({ type: "play", card }, "hider") === null) {
          moved = true;
          act({ type: "travel", who: "hider", trip: planTrip(tt, zoneAt("Foxtrot"), to, t, config.walk) }, "hider");
        } else if (s.hider.moving && !s.hider.zone && s.hider.trip && t >= s.hider.trip.arrive) act({ type: "moveDone", zone: { ...to } }, "hider");
      },
    });
    expect(moved).toBe(true);
    expect(g.refused).toEqual([]);
    expect(g.s.hider.zone?.name).toBe(to.name);
    expect(g.s.foundAt).toBeDefined();
    expect(g.s.gaveUp).toBeUndefined();
  });

  it("act the same whatever they can't see: the hider's spot, hand and secret choices", () => {
    const g = game();
    const s = g.state();
    const hidden: SimState = structuredClone(s);
    hidden.hider.pos = offset(ORIGIN, 9000, 9000);
    hidden.hider.zone = { ...zoneAt("Bravo") };
    hidden.hider.hand = [1, 2, 3];
    hidden.gilded = [{ template: "radar:402", label: "x" }];
    const t = new ComputerSeeker().nextAt(s, END)! + 1;
    const act = (x: SimState) => new ComputerSeeker().act(x, g.actions, ctx, t);
    expect(act(s).length).toBeGreaterThan(0);
    expect(act(hidden)).toEqual(act(s));
  });

  it("believe the answers, but not ones from before a Move", () => {
    const g = game();
    g.add(END + 60, "seeker", { type: "ask", q: { id: "q", category: "radar", template: "radar:4828", label: "Radar", question: { type: "radar", seeker: ORIGIN, radiusM: 4828, answer: "yes" } } });
    const s = g.add(END + 120, "hider", { type: "answer", qid: "q", answer: "no" });
    const chance = (st: SimState, name: string) => {
      const b = new ComputerSeeker().belief(st, g.actions, ctx, END + 130);
      return b.p[b.places.findIndex((x) => x.name.startsWith(name))];
    };
    expect(chance(s, "Delta")).toBeGreaterThan(0.3);
    expect(chance(s, "Bravo")).toBeLessThan(0.01);
    const moved = structuredClone(s);
    moved.hider.lastMove = { at: END + 125, until: END + 126, from: zoneAt("Bravo") };
    expect(chance(moved, "Bravo")).toBeGreaterThan(0.3);
  });

  it("wait for the answer, and for the hider's head start", () => {
    const g = game();
    const seekers = new ComputerSeeker();
    expect(seekers.nextAt(replay(config, []), START + 60)).toBeNull();
    const s = g.add(END + 60, "seeker", { type: "ask", q: { id: "q", category: "photo", template: "photo:Park", label: "Photo: Park", photo: "Park" } });
    expect(seekers.nextAt(s, END + 600)).toBeNull();
    expect(seekers.act(s, g.actions, ctx, END + 600)).toEqual([]);
  });

  it("take time over a curse, then clear it", () => {
    const g = game();
    const s = structuredClone(g.state());
    const card = fullDeck().find((c) => c.key === "curse-ransom-note")!.id;
    expect(cardType(card).kind).toBe("curse");
    s.curses.push({ card, key: "curse-ransom-note", castAt: END + 10 });
    const seekers = new ComputerSeeker();
    const at = seekers.nextAt(s, END + 20)!;
    expect(at).toBeGreaterThan(END + 5 * 60);
    expect(seekers.act(s, g.actions, ctx, at - 5)).toEqual([]);
    expect(seekers.act(s, g.actions, ctx, at)).toEqual([{ type: "clearCurse", card }]);
  });
});

describe("curses and places the seekers meet part way through", () => {
  const card = (key: string) => fullDeck(true).find((c) => c.key === key)!.id;

  it("are slowed by curses that make every step a chore", () => {
    const s = structuredClone(game().state());
    const before = new ComputerSeeker().nextAt(s, END + 20)!;
    s.curses.push({ card: card("curse-jammed-door"), key: "curse-jammed-door", castAt: END + 10, endsAt: END + 3600 });
    expect(new ComputerSeeker().nextAt(s, END + 20)! - before).toBe(SLOWS_MIN["curse-jammed-door"] * 60);
  });

  it("knows which curses it handles by real keys", () => {
    for (const k of [...Object.keys(SLOWS_MIN), ...COMPUTER_IGNORES]) expect(CARD_BY_KEY.has(k), k).toBe(true);
  });

  it("think again when places arrive in the same map", () => {
    const g = game();
    const seekers = new ComputerSeeker();
    const some = new Map(sets);
    some.delete("park");
    const asked = { id: "q", category: "matching" as const, template: "matching:park", label: "Matching", question: { type: "matching" as const, seeker: ORIGIN, subject: "park", answer: "yes" as const } };
    g.add(END + 60, "seeker", { type: "ask", q: asked });
    const s = g.add(END + 120, "hider", { type: "answer", qid: "q", answer: "no" });
    const bravo = () => {
      const b = seekers.belief(s, g.actions, { ...ctx, sets: some }, END + 130);
      return b.p[b.places.findIndex((x) => x.name === "Bravo")];
    };
    const blind = bravo();
    some.set("park", sets.get("park")!);
    expect(bravo()).toBeLessThan(blind / 5);
  });
});

describe("a place picked for the hider", () => {
  it("is off the station but inside its zone", () => {
    const rand = rng(3);
    for (let i = 0; i < 50; i++) {
      const d = haversine(zoneAt("Delta"), hidingSpot(zoneAt("Delta"), 400, rand));
      expect(d).toBeGreaterThan(120);
      expect(d).toBeLessThan(320);
    }
  });
});

describe("the clock when hiding from the computer", () => {
  it("stops for the hider's decisions and runs to what they wait for", () => {
    expect(hiderWaitsUntil(replay(config, []), START, null)).toBeNull();
    const trip = walkTrip(ORIGIN, offset(ORIGIN, 500, 0), START, DEFAULT_WALK);
    const away = { ...trip, id: "1", at: START, by: "hider", type: "travel", who: "hider", trip } as unknown as Action;
    expect(hiderWaitsUntil(replay(config, [away]), START + 1, null)).toBe(trip.arrive);

    const g = game();
    expect(hiderWaitsUntil(g.state(), END + 1, END + 40)).toBe(END + 40);
    const asked = g.add(END + 60, "seeker", { type: "ask", q: { id: "q", category: "photo", template: "photo:Park", label: "Photo: Park", photo: "Park" } });
    expect(hiderWaitsUntil(asked, END + 61, null)).toBe(END + 120);
    expect(hiderWaitsUntil(asked, END + 121, null)).toBeNull();
    const drawn = g.add(END + 130, "hider", { type: "answer", qid: "q", answer: null });
    expect(drawn.hider.pendingDraws).toHaveLength(1);
    expect(hiderWaitsUntil(drawn, END + 131, END + 180)).toBeNull();
  });
});

describe("saved games", () => {
  it("only take computer seekers against a person", () => {
    expect(isSavedGame({ config, actions: [] })).toBe(true);
    expect(isSavedGame({ config: { ...config, hider: "computer" }, actions: [] })).toBe(false);
    expect(isSavedGame({ config: { ...config, seeker: "someone" }, actions: [] })).toBe(false);
  });
});

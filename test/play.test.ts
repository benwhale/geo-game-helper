import { describe, expect, it } from "vitest";
import { makeFeatureSet } from "../src/core/features";
import { offset } from "../src/core/geo";
import { DEFAULT_WALK } from "../src/core/router";
import { heat, meeting, nextEvent, nextWeekday, passesWithin, waitingUntil } from "../src/core/sim/pace";
import { questionMenu } from "../src/core/sim/menu";
import { curseBlocksQuestion, gameNow, hideEnd, replay, stampAfter, type Action, type ActionBody, type SimConfig } from "../src/core/sim/game";
import { walkTrip } from "../src/core/sim/travel";
import { questionWords } from "../src/ui/deck";

const origin = { lat: 51.5, lon: -0.1 };
const START = 10 * 3600;
const config: SimConfig = {
  id: "t", seed: 7, size: "small", ruleset: "standard", date: "20270104", startTime: START, hidingMin: 30, zoneRadiusM: 400,
  origin, zoneStations: "all", hider: "computer", foundRadiusM: 30, walk: DEFAULT_WALK,
};
const END = hideEnd(config);
const zone = { station: 0, name: "Home", ...offset(origin, 3000, 0) };
let n = 0;
const at = (t: number, by: Action["by"], body: ActionBody) => ({ ...body, at: t, by, id: `${String(t).padStart(6, "0")}-${String(n++).padStart(4, "0")}` }) as Action;
const lock = at(END, "hider", { type: "lockZone", zone });
const photo = (id: string) => at(END + 10, "seeker", { type: "ask", q: { id, category: "photo", template: "photo:Park", label: "Photo: Park", photo: "Park" } });

describe("pacing", () => {
  it("skips to the end of the head start without giving away the hider's arrival", () => {
    const trip = walkTrip(origin, zone, START, DEFAULT_WALK);
    const s = replay(config, [at(START, "hider", { type: "travel", who: "hider", trip: { ...trip, arrive: START + 600 } })]);
    expect(nextEvent(s, START, 90)).toBe(END);
    expect(nextEvent(s, START, 90, true)).toBe(START + 600);
  });

  it("waits for the nearer of the answer and the arrival", () => {
    const trip = walkTrip(origin, offset(origin, 1000, 0), END + 5, DEFAULT_WALK);
    const s = replay(config, [lock, at(END + 5, "seeker", { type: "travel", who: "seeker", trip }), photo("q1")]);
    expect(s.rejected).toEqual([]);
    expect(waitingUntil(s, END + 20, 90)).toBe(END + 100);
    expect(waitingUntil(s, END + 101, 90)).toBe(trip.arrive);
    expect(waitingUntil(s, trip.arrive, 90)).toBeNull();
  });

  it("notices walking past the hider between two checks, but not riding past", () => {
    const trip = walkTrip(origin, offset(origin, 1000, 0), 0, DEFAULT_WALK);
    const hider = offset(origin, 500, 20);
    expect(passesWithin(trip, hider, 0, trip.arrive, 30)).not.toBeNull();
    expect(passesWithin(trip, hider, 0, trip.arrive / 4, 30)).toBeNull();
    expect(passesWithin({ ...trip, legs: trip.legs.map((l) => ({ ...l, mode: "ride" as const })) }, hider, 0, trip.arrive - 1, 30)).toBeNull();
  });

  it("gets warmer closer in", () => {
    expect([400, 200, 100, 40].map(heat)).toEqual(["cold", "warm", "hot", "boiling"]);
  });

  it("picks a normal weekday", () => {
    expect(nextWeekday("2026-12-31")).toBe("2026-12-31");
    expect(nextWeekday("2027-01-01")).toBe("2027-01-04");
    expect(nextWeekday("2026-12-25")).toBe("2026-12-28");
  });
});

describe("actions while the clock is stopped", () => {
  it("stay in the order they happened, whatever their ids", () => {
    const first = photo("q1");
    const t = stampAfter([lock, first], first.at);
    expect(t).toBeGreaterThan(first.at);
    const s = replay(config, [lock, first, { type: "veto", qid: "q1", card: -1, at: t, by: "hider", id: "000000" }]);
    expect(s.rejected.map((r) => r.reason)).toEqual(["Wrong card"]);
    expect(stampAfter([lock, first], first.at + 5)).toBe(first.at + 5);
  });
});

describe("giving a question back", () => {
  it("lets the seekers ask again and earns the hider nothing", () => {
    const s = replay(config, [lock, photo("q1"), at(END + 100, "system", { type: "void", qid: "q1" }), { ...photo("q2"), at: END + 110, id: "999999" }]);
    expect(s.rejected).toEqual([]);
    expect(s.questions.map((q) => q.status)).toEqual(["void", "pending"]);
    expect(s.hider.pendingDraws).toEqual([]);
  });

  it("is only for the computer hider", () => {
    const s = replay({ ...config, hider: "human" }, [lock, photo("q1"), at(END + 100, "system", { type: "void", qid: "q1" })]);
    expect(s.rejected).toHaveLength(1);
    expect(s.questions[0].status).toBe("pending");
  });
});

describe("question cards", () => {
  const f = [{ id: "a", name: "A", ...origin }];
  const sets = new Map(["museum:Museum", "library:Library", "station:Transit station"].map((x) => x.split(":")).map(([k, l]) => [k, makeFeatureSet(k, l, f)]));
  const words = (ruleset: "standard" | "expert") => new Map(questionMenu("medium", ruleset, sets, "station").map((m) => [m.template, questionWords(m).big]));

  it("puts the few words that matter in big type", () => {
    const w = words("standard");
    expect(w.get("radar:8047")).toBe("5 mi");
    expect(w.get("thermometer:805")).toBe("½ mi");
    expect(w.get("matching:museum")).toBe("Museum");
    expect(w.get("matching:name-length")).toBe("Station name");
    expect(w.get("measuring:library")).toBe("Library");
    expect(w.get("tentacles:museum:1609")).toBe("Museum");
    expect(w.get("photo:Train platform")).toBe("Train platform");
    expect(words("expert").get("weather:wind")).toBe("Wind speed");
  });
});

describe("journeys through the hider's zone", () => {
  const near = { station: 0, name: "Home", ...offset(origin, 1000, 0) };
  const lockNear = at(END, "hider", { type: "lockZone", zone: near });
  const trip = walkTrip(origin, offset(origin, 2000, 0), END + 5, DEFAULT_WALK);
  const go = at(END + 5, "seeker", { type: "travel", who: "seeker", trip });

  it("stop the clock on the way in, not at the far end", () => {
    const s = replay(config, [lockNear, go]);
    const stop = meeting(s, END + 10)!;
    expect(stop).toBeGreaterThan(END + 10);
    expect(stop).toBeLessThan(trip.arrive / 2 + (END + 5) / 2);
    expect(waitingUntil(s, END + 10, 90)).toBe(stop);
    expect(nextEvent(s, END + 10, 90)).toBe(stop);
    const e = replay(config, [lockNear, go, at(stop, "system", { type: "endgame" })]);
    expect(e.rejected).toEqual([]);
    expect(e.endgameFrom!.lat).toBeCloseTo(offset(origin, 600, 0).lat, 3);
  });

  it("don't stop for a zone passed on a train", () => {
    const ride = { ...trip, legs: trip.legs.map((l) => ({ ...l, mode: "ride" as const })) };
    const s = replay(config, [lockNear, at(END + 5, "seeker", { type: "travel", who: "seeker", trip: ride })]);
    expect(meeting(s, END + 10)).toBeNull();
  });
});

describe("the clock", () => {
  it("never runs past its target, however long the page was away", () => {
    const s = replay(config, [lock, at(END + 1, "system", { type: "clock", speed: 300, paused: false, anchorReal: 0, until: END + 600 })]);
    expect(gameNow(s, 1000)).toBe(END + 301);
    expect(gameNow(s, 3600_000)).toBe(END + 600);
  });
});

describe("a question given back under the Plagued Word", () => {
  it("doesn't stop the seekers asking again on the spot", () => {
    const s = replay(config, [lock, photo("q1")]);
    s.curses.push({ card: 1, key: "curse-plagued-word", castAt: END, endsAt: Infinity } as never);
    const ask = { template: "photo:Tree", category: "photo" as const };
    s.questions[0].askedFrom = origin;
    expect(curseBlocksQuestion(s, END + 20, ask)).toContain("Plagued Word");
    s.questions[0].status = "void";
    expect(curseBlocksQuestion(s, END + 20, ask)).toBeNull();
  });
});

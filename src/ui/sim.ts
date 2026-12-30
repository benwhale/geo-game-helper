import L from "leaflet";
import { applyQuestion, CandidateGrid } from "../core/candidates";
import { isNonBusStation } from "../core/features";
import { formatDistance, RULESETS } from "../core/game";
import { haversine, type LatLon } from "../core/geo";
import { formatDuration, formatTime } from "../core/gtfs";
import { describeQuestion, MissingFeaturesError, type Question } from "../core/questions";
import type { WalkOptions } from "../core/router";
import { fetchWeather, thinPoints, WEATHER_METRICS } from "../core/weather";
import { botActions, botCardPlays, stationStops, BOT_ANSWER_DELAY_S, computeAnswer, type BotContext } from "../core/sim/bot";
import { CARD_BY_KEY, expertDeck, MOVE_MIN, POWERUPS, type Category } from "../core/sim/cards";
import { costsCards, curseText, sized, spottyCategories } from "../core/sim/curses";
import { DISCARD_ME, TIME_TRAP } from "../core/sim/expansion1";
import { BEHOLDER, CONNOISSEUR, EXPERT_CURSES, EXPERT_CURSES_WITHOUT_TEXT, EXPERT_DRAFT, FORTUNA, RAIL_TYCOON } from "../core/sim/expert";
import {
  activeCurses,
  canAskAgain,
  curseBlocksQuestion,
  curseBonusMin,
  curseOf,
  cardType,
  gameNow,
  hiddenSeconds,
  hideEnd,
  openQuestion,
  phase,
  positionOf,
  replay,
  safeUrl,
  hasPocketwatch,
  keepError,
  keepSlots,
  NO_HAND_LIMIT,
  railDue,
  rolledMin,
  totalBonusMin,
  trapBonusMin,
  trapsReached,
  trapValue,
  tricksterCovers,
  zoneRadiusM,
  type Action,
  type ActionBody,
  type PhotoAnswer,
  type Role,
  type SimConfig,
  type SimQuestion,
  type SimState,
  type SimZone,
} from "../core/sim/game";
import { CATEGORY_LABEL, questionMenu, randomReplacement, type MenuItem } from "../core/sim/menu";
import { decodeGame, encodeGame, isSavedGame, mergeActions, type SavedGame, type SyncMessage } from "../core/sim/share";
import { imageAsDataUrl, promptPhoto } from "../core/sim/photos";
import { photoTarget, rollPhoto } from "../core/photo";
import { describeTrip, planTrip, type Trip } from "../core/sim/travel";
import type { CellLayer } from "./cellLayer";
import { el, field, filePicker, options } from "./dom";
import type { AppState } from "./main";
import { loadJson, saveJson } from "./store";
import { cardBack, cardFace, pile, playNeeds } from "./deck";
import { categoryStyle, COLORS, icon, ICONS } from "./theme";

/** What the simulator needs from the main app. */
export interface SimHost {
  state: AppState;
  map: L.Map;
  renderer: L.Renderer;
  cellLayer: CellLayer;
  render(): void;
  setStatus(msg: string, error?: boolean): void;
  pick(prompt: string, cb: (p: LatLon) => void): void;
  locate(cb: (p: LatLon) => void): void;
  /** Recalculate reachable zones for the current settings. */
  calculate(): Promise<void>;
  walkOpts(): WalkOptions;
  stationSetKey(): string;
}

type View = Role | "both";

const SPEEDS = [1, 2, 5, 10, 30, 60];
/** Per tab, and kept across reloads of that tab. */
const clientId =
  sessionStorage.getItem("geo-game-helper:sim-client") ??
  (() => {
    const id = Math.random().toString(36).slice(2, 8);
    sessionStorage.setItem("geo-game-helper:sim-client", id);
    return id;
  })();
let counter = 0;

export function createSim(host: SimHost) {
  const layer = L.layerGroup().addTo(host.map);
  const savedGame = loadJson<unknown>("sim");
  let game: SavedGame | null = isSavedGame(savedGame) ? savedGame : null;
  let s: SimState | null = null;
  let grid: CandidateGrid | null = null;
  let view: View = (sessionStorage.getItem("geo-game-helper:sim-view") as View) || "seeker";
  let newHider: SimConfig["hider"] = "computer";
  let askCategory: Category | "" = "";
  let askTemplate = "";
  const selected = new Set<number>();
  let keepSel = new Set<number>();
  /** The card tapped in the hand, shown full size with its buttons. */
  let focus: number | null = null;
  /** Draws already shown, so their cards flip in only once. */
  const seenDraws = new Set<string>();
  /** Drained Brain being cast: the card played, and the questions picked so far by category. */
  let banPick: { card: number; as?: number; discard?: number[]; picks: Record<string, string> } | null = null;
  /** The Prophet's new order so far. */
  let order: number[] = [];
  /** Gilded Inquiry or Empty Mind being cast: what is picked so far. */
  let pickFor: { card: number; as?: number; discard: number[]; key: string; cards: number[]; template: string } | null = null;
  /** Shuffle Expansion Pack Vol. 1 into new games. */
  let newExpansion = loadJson<boolean>("expansion1") === true;
  /** Deal the draft Expert deck in new Expert Mode games. */
  let newExpertDeck = loadJson<boolean>("expert-deck") !== false;
  let photoDraft: PhotoAnswer = {};
  /** Fortuna: the question whose reward the hider will roll for. */
  let gambleOn: string | null = null;
  let busy = false;
  let lastSig = "";
  let importText = "";

  const app = () => host.state;
  const zones = () => app().zones;

  // -------------------------------------------------------------- sync

  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("geo-game-helper-sim") : null;
  const send = (m: SyncMessage) => channel?.postMessage(m);
  channel?.addEventListener("message", (e: MessageEvent<SyncMessage>) => {
    const m = e.data;
    if (m.type === "hello") {
      if (game && (m.gameId === "" || m.gameId === game.config.id)) send({ type: "game", game });
    } else if (m.type === "game") {
      if (!isSavedGame(m.game)) return;
      if (!game) adopt(m.game, "Joined the game from another tab.");
      else if (m.game.config.id === game.config.id) merge(m.game.actions);
    } else if (m.type === "action" && game && m.gameId === game.config.id) {
      if (isSavedGame({ config: game.config, actions: [m.action] })) merge([m.action]);
    } else if (m.type === "heartbeat" && game && m.gameId === game.config.id) {
      peers.set(m.clientId, Date.now());
    }
  });

  // One tab runs the automation (computer hider, zone lock, endgame): the
  // lowest client id among tabs heard from in the last few seconds.
  const peers = new Map<string, number>();
  setInterval(() => {
    if (game) send({ type: "heartbeat", gameId: game.config.id, clientId });
  }, 1500);
  function isAutomationHost(): boolean {
    const cutoff = Date.now() - 5000;
    for (const [id, seen] of peers) {
      if (seen < cutoff) peers.delete(id);
      else if (id < clientId) return false;
    }
    return true;
  }
  send({ type: "hello", gameId: game?.config.id ?? "" });

  function merge(actions: Action[]) {
    if (!game) return;
    const r = mergeActions(game.actions, actions);
    if (!r.added) return;
    game.actions = r.actions;
    save();
    rebuild();
    host.render();
  }

  function save() {
    if (game) saveJson("sim", game);
    else localStorage.removeItem("geo-game-helper:sim");
  }

  async function adopt(g: SavedGame, msg: string) {
    game = g;
    save();
    const st = app().settings;
    const c = g.config;
    Object.assign(st, {
      size: c.size,
      ruleset: c.ruleset,
      date: `${c.date.slice(0, 4)}-${c.date.slice(4, 6)}-${c.date.slice(6, 8)}`,
      time: formatTime(c.startTime),
      hidingMin: c.hidingMin,
      zoneRadiusM: c.zoneRadiusM,
      origin: c.origin,
      zoneStations: c.zoneStations,
    });
    if (c.hider === "computer") view = "seeker";
    if (app().feed) await host.calculate();
    rebuild();
    host.setStatus(msg);
    host.render();
  }

  // -------------------------------------------------------------- state

  let gridKey: { zones: unknown; scale: number } = { zones: null, scale: 1 };
  function rebuild() {
    if (!game) {
      s = null;
      grid = null;
      return;
    }
    s = replay(game.config, game.actions);
    // Tiny Home and Prosperous Home change every possible zone's size.
    const scale = s.hider.zoneScale;
    if (!grid || gridKey.zones !== zones() || gridKey.scale !== scale) {
      grid = zones().length ? new CandidateGrid(scale === 1 ? zones() : zones().map((z) => ({ ...z, radiusM: z.radiusM * scale }))) : null;
      gridKey = { zones: zones(), scale };
    }
    if (grid) {
      grid.reset();
      for (const q of s.questions) {
        // An answer that may be the Trickster's lie can't rule anything out.
        if (q.status !== "answered" || !q.question || q.doubtful) continue;
        try {
          applyQuestion(grid, { ...q.question, answer: q.answer } as Question, app().sets);
        } catch {
          // Places not loaded in this browser; shown in the question list.
        }
      }
    }
  }

  const now = () => (s ? gameNow(s, Date.now()) : 0);

  function dispatch(body: ActionBody, by: Action["by"]): string | null {
    if (!game || !s) return "No game running";
    const last = game.actions.reduce((m, a) => Math.max(m, a.at), game.config.startTime);
    const at = body.type === "clock" ? now() : Math.max(now(), last);
    const a = {
      ...body,
      at,
      by,
      id: `${String(Math.floor(at)).padStart(6, "0")}-${clientId}-${String(counter++).padStart(5, "0")}`,
    } as Action;
    const next = replay(game.config, [...game.actions, a]);
    const rej = next.rejected.find((r) => r.id === a.id);
    if (rej) {
      host.setStatus(rej.reason, true);
      return rej.reason;
    }
    game.actions.push(a);
    save();
    send({ type: "action", gameId: game.config.id, action: a });
    rebuild();
    host.render();
    return null;
  }

  const setClock = (patch: { speed?: number; paused?: boolean; jumpS?: number }) => {
    if (!s) return;
    const c = s.clock;
    const at = now() + (patch.jumpS ?? 0);
    if (!game) return;
    const a = {
      type: "clock",
      speed: patch.speed ?? c.speed,
      paused: patch.paused ?? c.paused,
      anchorReal: Date.now(),
      at,
      by: "system",
      id: `${String(Math.floor(at)).padStart(6, "0")}-${clientId}-${String(counter++).padStart(5, "0")}`,
    } as Action;
    game.actions.push(a);
    save();
    send({ type: "action", gameId: game.config.id, action: a });
    rebuild();
    host.render();
  };

  // -------------------------------------------------------------- helpers

  function botContext(): BotContext | null {
    const st = app();
    if (!st.tt || !zones().length) return null;
    return { tt: st.tt, sets: st.sets, zones: zones(), difficulty: st.difficulty };
  }

  /** Nearest station that can hold a zone, anywhere in the timetable. */
  function nearestStation(p: LatLon): SimZone | null {
    const feed = app().feed;
    if (!feed || !game) return null;
    let best = -1;
    let bd = Infinity;
    feed.stations.forEach((st, i) => {
      if (game!.config.zoneStations === "non-bus" && !isNonBusStation(feed, i)) return;
      const d = haversine(p, st);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    if (best < 0) return null;
    const st = feed.stations[best];
    return { station: best, name: st.name, lat: st.lat, lon: st.lon };
  }

  function travel(who: Role) {
    host.pick(`Click where the ${who === "hider" ? "hider" : "seekers"} should go`, (to) => {
      const tt = app().tt;
      if (!tt || !s || !game) return;
      const from = positionOf(s, who, now()).pos;
      host.setStatus("Planning the journey...");
      const trip = planTrip(tt, from, to, now(), game.config.walk);
      if (dispatch({ type: "travel", who, trip }, who) !== null) return;
      const late = who === "hider" && phase(s, now()) === "hiding" && trip.arrive > hideEnd(game.config);
      host.setStatus(
        `Arrive ${formatTime(trip.arrive)} (${formatDuration(trip.arrive - trip.depart)}).` +
          (late ? " That's after the hiding period ends: you'll stop at the nearest station when time is up." : ""),
        late,
      );
    });
  }

  function markHere(who: Role, pos: LatLon) {
    dispatch({ type: "place", who, pos }, who);
  }

  const describeAsked = (q: SimQuestion): string => {
    if (q.status === "vetoed") return `${q.label}: vetoed`;
    if (q.status === "randomized") return `${q.label}: randomized`;
    if (q.status === "travelling") return `${q.label}: seekers are travelling`;
    if (q.status === "pending") return `${q.label}: waiting for the answer`;
    const maybe = q.doubtful ? " (may be the Trickster's lie, so not used on the map)" : "";
    if (q.category === "photo") return `${q.label}: photo sent${maybe}`;
    if (!q.question) return q.label;
    const text = describeQuestion({ ...q.question, answer: q.answer } as Question, app().sets, formatDistance);
    const v = q.hiderValue !== undefined ? ` (hider ${q.hiderValue})` : "";
    return `${text}${v}${maybe}`;
  };

  // -------------------------------------------------------------- automation

  /** Runs every half second: the clock, the computer hider and automatic rule triggers. */
  function tick() {
    if (!s || !game || app().tab !== "play") return;
    const t = now();
    const clock = document.getElementById("sim-clock");
    if (clock) clock.replaceChildren(...clockFace(t));
    drawLayer();

    if (s.foundAt !== undefined || !isAutomationHost()) return;
    const ctx = botContext();
    // The computer hider.
    if (game.config.hider === "computer" && ctx && !busy) {
      for (const a of botActions(s, ctx, t)) if (dispatch(a, "hider")) break;
      const menu = questionMenu(game.config.size, game.config.ruleset, app().sets, host.stationSetKey());
      for (const a of botCardPlays(s, ctx, t, menu)) if (dispatch(a, "hider")) break;
      const q = openQuestion(s);
      if (q?.status === "pending" && t >= q.askedAt + BOT_ANSWER_DELAY_S) {
        if (q.question?.type === "weather") {
          busy = true;
          answerWeather(q).finally(() => (busy = false));
        } else if (q.category === "photo") {
          busy = true;
          answerPhotoForComputer(q).finally(() => (busy = false));
        }
      }
    }
    // A hider still between zones when the Move time runs out settles at the nearest station.
    if (s.hider.moving && !s.hider.zone && t >= s.hider.moving.until) {
      const z = nearestStation(positionOf(s, "hider", t).pos);
      if (z) dispatch({ type: "moveDone", zone: z }, "system");
    }
    // Lock a human hider's zone when the hiding period ends.
    if (!s.hider.zone && !s.hider.moving && t >= hideEnd(game.config) && game.config.hider === "human") {
      const z = nearestStation(positionOf(s, "hider", hideEnd(game.config)).pos);
      if (z) dispatch({ type: "lockZone", zone: z }, "system");
    }
    const ph = phase(s, t);
    const seeker = positionOf(s, "seeker", t);
    if (ph === "seeking" && s.hider.zone && !seeker.riding && haversine(seeker.pos, s.hider.zone) <= zoneRadiusM(s))
      dispatch({ type: "endgame" }, "system");
    if ((ph === "endgame" || ph === "seeking") && !seeker.riding) {
      const hider = positionOf(s, "hider", t).pos;
      if (haversine(seeker.pos, hider) <= game.config.foundRadiusM) dispatch({ type: "search", pos: seeker.pos }, "seeker");
    }
    for (const tr of trapsReached(s, t)) if (dispatch({ type: "springTrap", card: tr.card }, "system")) break;
    for (const c of railDue(s, t)) if (dispatch({ type: "railStop", card: c.card }, "system")) break;
    // Re-render the panel when something visible changes on its own.
    const q = openQuestion(s);
    const sig = [ph, activeCurses(s, t).length, s.frozenUntil !== undefined && t < s.frozenUntil, q?.id, q?.status, q?.deadline !== undefined && t > q.deadline, s.seeker.trip && t >= s.seeker.trip.arrive, s.hider.trip && t >= s.hider.trip.arrive].join("|");
    if (sig !== lastSig) {
      lastSig = sig;
      host.render();
    }
  }
  setInterval(tick, 500);

  /** The Fortuna choice for an answer a person sends, used once. */
  function rollIt(): boolean | undefined {
    const on = gambleOn !== null && gambleOn === openQuestion(s!)?.id && game?.config.hider === "human" && activeCurses(s!, now()).some((c) => c.key === FORTUNA);
    gambleOn = null;
    return on || undefined;
  }

  async function answerWeather(q: SimQuestion) {
    if (!s || q.question?.type !== "weather") return;
    const metric = WEATHER_METRICS.find((m) => m.key === (q.question as { metric: string }).metric)!;
    const pos = positionOf(s, "hider", now()).pos;
    try {
      const [v] = await fetchWeather([pos], metric);
      if (!Number.isFinite(v)) throw new Error("no reading");
      const seekerValue = (q.question as { seekerValue: number }).seekerValue;
      dispatch({ type: "answer", qid: q.id, answer: v > seekerValue ? "higher" : "lower", hiderValue: v, gamble: rollIt() }, "hider");
    } catch (e) {
      host.setStatus(`Weather lookup for the hider failed: ${(e as Error).message}`, true);
    }
  }

  /**
   * Find a photo that answers a photo question from where the hider is:
   * one matching the prompt from Wikimedia Commons, or failing that any
   * photo nearby. Expert Mode's random location rolls a spot first.
   */
  async function autoPhoto(q: SimQuestion, forComputer: boolean): Promise<PhotoAnswer> {
    if (!s || !game) return {};
    const prompt = q.photo ?? q.label;
    let pos = positionOf(s, "hider", now()).pos;
    let radius = zoneRadiusM(s);
    let rolled = "";
    if (/random location/i.test(prompt) && s.hider.zone) {
      const roll = rollPhoto(zoneRadiusM(s));
      pos = photoTarget(s.hider.zone, roll).stand;
      radius = 150;
      rolled = `Rolled ${roll.distanceFt} ft ${roll.direction} of the station, facing ${roll.facing}. `;
    }
    const who = forComputer ? "The computer can't take photos, so this" : "This";
    try {
      // Names of places around the hider: photos titled with them are passed over.
      const feed = app().feed;
      const avoid = feed ? feed.stations.filter((st) => haversine(st, pos) <= 3000).map((st) => st.name) : [];
      if (s.hider.zone) avoid.push(s.hider.zone.name);
      const p = await promptPhoto(prompt, pos, radius, fetch, avoid);
      // Embed the image itself, re-encoded, so neither its address (which
      // holds the file name) nor its metadata reaches the seekers. If that
      // fails, send no image rather than the address.
      const raw = p ? await imageAsDataUrl(p.image) : null;
      const image = raw ? await reencodeImage(raw).catch(() => undefined) : undefined;
      if (p && image)
        return {
          image,
          note: `${rolled}${who} is a geotagged photo from Wikimedia Commons ${p.matched ? `that matches "${prompt}"` : `(none matched "${prompt}", so the nearest photo)`}, about ${formatDistance(p.distM)} from the hider.`,
          credit: { title: p.title, url: p.page, author: p.author, license: p.license },
        };
      return {
        note: p
          ? `${rolled}Couldn't download a photo from near the hider.`
          : `${rolled}There are no geotagged photos near the hider on Wikimedia Commons.`,
      };
    } catch (e) {
      return { note: `${rolled}Couldn't fetch a nearby photo (${(e as Error).message}).` };
    }
  }

  async function answerPhotoForComputer(q: SimQuestion) {
    const photo = await autoPhoto(q, true);
    dispatch({ type: "answer", qid: q.id, answer: null, photo }, "hider");
  }

  // -------------------------------------------------------------- start

  async function startGame() {
    const st = app();
    const set = st.settings;
    if (!st.feed) return host.setStatus("Load a timetable first (Game setup above)", true);
    if (!set.origin) return host.setStatus("Set the hider's start point first (Game setup above)", true);
    await host.calculate();
    if (!zones().length) return;
    const [h, m] = set.time.split(":").map(Number);
    const config: SimConfig = {
      id: `${Date.now().toString(36)}${clientId}`,
      seed: Math.floor(Math.random() * 2 ** 31),
      size: set.size,
      ruleset: set.ruleset,
      date: set.date.replace(/-/g, ""),
      startTime: h * 3600 + m * 60,
      hidingMin: set.hidingMin,
      zoneRadiusM: set.zoneRadiusM,
      origin: set.origin,
      zoneStations: set.zoneStations,
      hider: newHider,
      foundRadiusM: 30,
      walk: host.walkOpts(),
      expansion1: newExpansion || undefined,
      deck: set.ruleset === "expert" && newExpertDeck ? expertDeck().map((c) => c.id) : undefined,
    };
    game = { config, actions: [] };
    view = newHider === "computer" ? "seeker" : view;
    grid = null;
    askCategory = "";
    save();
    rebuild();
    send({ type: "game", game });
    host.setStatus("Game ready. Press play to start the clock.");
    host.render();
  }

  // -------------------------------------------------------------- panel

  /** The big clock and a line on the phase, for the clock card. */
  function clockFace(t: number): HTMLElement[] {
    const text = clockText(t);
    const [time, ...rest] = text.split(" · ");
    const m = /^(\d\d:\d\d)(:\d\d)(\+1)?$/.exec(time);
    const [hm, sec] = m ? [m[1], m[2] + (m[3] ? ` ${m[3]}` : "")] : [time, ""];
    return [el("div", { class: "time" }, hm, el("small", {}, sec)), el("div", { class: "phase" }, rest.join(" · "))];
  }

  function clockText(t: number): string {
    if (!s || !game) return "";
    const ph = phase(s, t);
    const end = hideEnd(game.config);
    const what =
      ph === "hiding"
        ? `hiding, ${formatDuration(Math.max(0, end - t))} left`
        : ph === "found"
          ? `found after ${formatDuration(hiddenSeconds(s, t))}`
          : ph === "moving"
            ? "hider is moving, seekers wait"
            : `${ph === "endgame" ? "endgame" : "seeking"}, hider hidden ${formatDuration(hiddenSeconds(s, t))}`;
    const clockSecs = Math.floor(t) % 60;
    // formatTime marks the next day with "+1": keep it after the seconds.
    const hm = formatTime(t);
    const nextDay = hm.endsWith("+1") ? "+1" : "";
    return `${hm.replace("+1", "")}:${String(clockSecs).padStart(2, "0")}${nextDay} · ${what}${s.clock.paused ? " · paused" : s.clock.speed > 1 ? ` · ${s.clock.speed}x` : ""}`;
  }

  function setupCard(): HTMLElement {
    const st = app();
    return el(
      "div",
      {},
      el(
        "div",
        { class: "muted" },
        "Play a whole round on the real timetable with a game clock. Uses the timetable, start point, time and rules from Game setup above, and any places you have loaded.",
      ),
      field(
        "Hider",
        el(
          "select",
          { onchange: (e: Event) => (newHider = (e.target as HTMLSelectElement).value as SimConfig["hider"]) },
          options(
            [
              { value: "computer", label: "Computer (you seek)" },
              { value: "human", label: "A person (play with a friend, or both sides yourself)" },
            ],
            newHider,
          ),
        ),
      ),
      el(
        "label",
        { class: "check" },
        el("input", {
          type: "checkbox",
          checked: newExpansion,
          onchange: (e: Event) => saveJson("expansion1", (newExpansion = (e.target as HTMLInputElement).checked)),
        }),
        el("span", {}, "Add Expansion Pack Vol. 1 to the deck (80 more cards, 50 of them curses)"),
      ),
      st.settings.ruleset === "expert" ? expertDeckChoice() : null,
      el(
        "button",
        { class: "primary wide", onclick: startGame, disabled: !st.feed || !st.settings.origin },
        "Start a new game",
      ),
      !st.feed || !st.settings.origin
        ? el("div", { class: "muted" }, "Load a timetable and set a start point in Game setup first.")
        : null,
      el("h2", {}, "Join a game"),
      el(
        "div",
        { class: "muted" },
        "A game started in another tab or window of this browser joins automatically. From another device, paste its game code:",
      ),
      el("textarea", {
        rows: 3,
        style: "width:100%",
        placeholder: "HS1:...",
        oninput: (e: Event) => (importText = (e.target as HTMLTextAreaElement).value),
      }),
      el(
        "button",
        {
          onclick: () => {
            try {
              adopt(decodeGame(importText), "Game loaded from code.");
            } catch (e) {
              host.setStatus((e as Error).message, true);
            }
          },
        },
        "Load game code",
      ),
    );
  }

  /** Switch for the draft Expert deck, with what is known and what is estimated. */
  function expertDeckChoice(): HTMLElement {
    const deck = expertDeck();
    const curses = deck.filter((c) => CARD_BY_KEY.get(c.key)!.kind === "curse").length;
    return el(
      "div",
      {},
      el(
        "label",
        { class: "check" },
        el("input", {
          type: "checkbox",
          checked: newExpertDeck,
          onchange: (e: Event) => saveJson("expert-deck", (newExpertDeck = (e.target as HTMLInputElement).checked)),
        }),
        el("span", {}, `Deal the draft Expert deck (${deck.length} cards; many of the counts are estimates). Untick for the home game deck.`),
      ),
      el(
        "details",
        {},
        el("summary", {}, "What's in the draft deck"),
        el(
          "ul",
          { class: "legs" },
          EXPERT_DRAFT.map((d) =>
            el(
              "li",
              {},
              `${d.count} × ${CARD_BY_KEY.get(d.key)!.name} `,
              el("span", { class: "muted" }, `${d.basis === "estimate" ? "Estimated count" : "Reported count"}: ${d.why}.`),
            ),
          ),
          el("li", {}, `${EXPERT_CURSES.length} Expert curses, one of each `, el("span", { class: "muted" }, `Text seen in season 20 or the store photos: ${EXPERT_CURSES.map((c) => c.name.replace(/^Curse of (the )?/, "")).join(", ")}.`)),
          el("li", {}, `${curses - EXPERT_CURSES.length} home game curses `, el("span", { class: "muted" }, "Estimated: they fill the deck up to the home game's 24 curses until more Expert ones are known.")),
        ),
        el("div", { class: "muted" }, `Left out because their card text isn't known: ${EXPERT_CURSES_WITHOUT_TEXT.map((n) => n.replace(/^Curse of (the )?/, "")).join(", ")}.`),
      ),
    );
  }

  function clockBar(): HTMLElement {
    const c = s!.clock;
    return el(
      "div",
      { class: `card sim-clock${c.paused ? " paused" : ""}` },
      el("div", { id: "sim-clock", role: "timer" }, ...clockFace(now())),
      el(
        "div",
        { class: "row", style: "margin-top:10px" },
        el("button", { class: c.paused ? "primary" : "", onclick: () => setClock({ paused: !c.paused }) }, c.paused ? "▶ Play" : "⏸ Pause"),
        el(
          "select",
          { title: "Clock speed", onchange: (e: Event) => setClock({ speed: Number((e.target as HTMLSelectElement).value) }) },
          options(
            SPEEDS.map((x) => ({ value: String(x), label: `${x}x speed` })),
            String(c.speed),
          ),
        ),
        el("button", { title: "Skip ahead 5 minutes", onclick: () => setClock({ jumpS: 300 }) }, "+5 min"),
      ),
    );
  }

  function viewPicker(): HTMLElement | null {
    if (!game) return null;
    const human = game.config.hider === "human";
    const opts: { value: View; label: string }[] = human
      ? [
          { value: "seeker", label: "Seekers" },
          { value: "hider", label: "Hider" },
          { value: "both", label: "Both (show everything)" },
        ]
      : [{ value: "seeker", label: "Seekers (against the computer)" }];
    if (!human && s?.foundAt !== undefined) opts.push({ value: "both", label: "Show the hider's side" });
    return field(
      "Playing as",
      el(
        "select",
        {
          onchange: (e: Event) => {
            view = (e.target as HTMLSelectElement).value as View;
            sessionStorage.setItem("geo-game-helper:sim-view", view);
            host.render();
          },
        },
        options(opts, view),
      ),
    );
  }

  function travellerCard(who: Role): HTMLElement {
    const t = now();
    const tr = who === "hider" ? s!.hider : s!.seeker;
    const p = positionOf(s!, who, t);
    const ph = phase(s!, t);
    const frozen = s!.frozenUntil !== undefined && t < s!.frozenUntil;
    const canMove =
      who === "seeker"
        ? t >= hideEnd(game!.config) && ph !== "moving" && ph !== "found" && !frozen
        : ph === "hiding" || ph === "moving";
    const canPlace = who === "seeker" ? canMove : ph === "hiding" || ph === "moving" || ph === "seeking" || (ph === "endgame" && s!.hider.untethered);
    const trip = tr.trip && t < tr.trip.arrive ? tr.trip : null;
    return el(
      "div",
      { class: "card" },
      el(
        "div",
        { class: "who", style: `--who:${who === "hider" ? COLORS.hider : COLORS.seeker}` },
        el("i"),
        who === "hider" ? "Hider" : "Seekers",
        p.riding ? el("span", { class: "chip" }, `on ${p.line}`) : trip ? el("span", { class: "chip" }, "on the way") : null,
      ),
      trip ? el("ol", { class: "legs" }, describeTrip(trip, formatTime).map((x) => el("li", {}, x))) : null,
      el(
        "div",
        { class: "row", style: "margin-top:4px" },
        el("button", { disabled: !canMove, onclick: () => travel(who) }, "Travel to..."),
        el(
          "button",
          {
            disabled: !canPlace,
            title: "Set your position by clicking the map",
            onclick: () => host.pick("Click where you are", (pos) => markHere(who, pos)),
          },
          "On map",
        ),
        el("button", { disabled: !canPlace, title: "Use this device's location", onclick: () => host.locate((pos) => markHere(who, pos)) }, icon(ICONS.locate), "GPS"),
      ),
      trip && !p.riding
        ? el("button", { style: "margin-top:4px", onclick: () => markHere(who, p.pos) }, "Stop here")
        : null,
      who === "seeker" && frozen && ph !== "found"
        ? el("div", { class: "muted" }, `Frozen until ${formatTime(s!.frozenUntil!)} (Curse of the Long Shot).`)
        : null,
      who === "seeker" && !canMove && ph === "hiding"
        ? el("div", { class: "muted" }, `Seekers leave at ${formatTime(hideEnd(game!.config))}.`)
        : null,
      who === "hider" && ph === "seeking"
        ? el("div", { class: "muted" }, "You can move around inside your zone with \"I'm here\" until the endgame.")
        : null,
    );
  }

  function questionCard(q: SimQuestion): HTMLElement {
    const t = now();
    const late = q.deadline !== undefined && t > q.deadline;
    const pa = q.photoAnswer;
    const c = categoryStyle(q.category);
    return el(
      "li",
      {},
      el("span", { class: "qicon", style: `--cat:${c.color}`, title: c.label }, icon(c.icon, "")),
      el(
        "div",
        {},
        el("div", { class: "qtitle" }, describeAsked(q)),
        q.status === "pending" && q.deadline !== undefined
          ? el("div", { class: late ? "status error" : "meta" }, late ? "Answer is overdue" : `Answer due by ${formatTime(q.deadline)}`)
          : null,
        pa ? photoView(pa) : null,
      ),
    );
  }

  function photoView(pa: PhotoAnswer): HTMLElement {
    return el(
      "div",
      { class: "photo" },
      safeUrl(pa.image, true) ? el("img", { src: safeUrl(pa.image, true), alt: "Hider's photo", referrerpolicy: "no-referrer" }) : null,
      pa.note ? el("div", { class: "muted" }, pa.note) : null,
      pa.credit ? photoCredit(pa.credit) : null,
    );
  }

  /**
   * Attribution for a Commons photo. Its title and page usually name the
   * place, so until the round is over only the author and licence show.
   */
  function photoCredit(c: NonNullable<PhotoAnswer["credit"]>): HTMLElement {
    const neutral = `Photo: Wikimedia Commons${c.license ? `, ${c.license}` : ""}${c.author ? `, by ${c.author}` : ""}`;
    if (s?.foundAt === undefined)
      return el("div", { class: "muted" }, `${neutral}. The title and link appear when the round ends.`);
    const url = safeUrl(c.url);
    return url
      ? el("a", { class: "muted", href: url, target: "_blank", rel: "noopener noreferrer" }, `${neutral}: ${c.title}`)
      : el("div", { class: "muted" }, `${neutral}: ${c.title}`);
  }

  const streetViewLink = (p: LatLon & { heading?: number }) =>
    `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.lat.toFixed(6)},${p.lon.toFixed(6)}${p.heading !== undefined ? `&heading=${p.heading}` : ""}`;

  function askForm(): HTMLElement {
    const t = now();
    const ph = phase(s!, t);
    const open = openQuestion(s!);
    const seeker = positionOf(s!, "seeker", t);
    const menu = questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey());
    const available = menu.filter((m) => (!s!.asked.includes(m.template) || canAskAgain(s!, t, m)) && !s!.banned.some((b) => b.template === m.template));
    const cats = [...new Set(available.map((m) => m.category))];
    if (askCategory && !cats.includes(askCategory)) askCategory = "";
    const items = available.filter((m) => m.category === askCategory);
    if (!items.some((m) => m.template === askTemplate)) askTemplate = items[0]?.template ?? "";
    const item = items.find((m) => m.template === askTemplate);
    const blocked =
      ph === "hiding"
        ? "Questions open when the hiding period ends."
        : ph === "moving"
          ? "The hider is moving: wait."
          : ph === "found"
            ? "The round is over."
            : open
              ? "Wait for the last question to be answered."
              : item
                ? curseBlocksQuestion(s!, t, item)
                : null;
    const needsLine = item?.category === "transit-line" && seeker.route === undefined;

    // Thermometer in progress.
    if (open?.status === "travelling" && open.question?.type === "thermometer") {
      const d = haversine(open.question.from, seeker.pos);
      const need = menu.find((m) => m.template === open.template)?.distanceM ?? 0;
      return el(
        "div",
        { class: "card" },
        el("strong", {}, open.label),
        el("div", { class: "muted" }, `Travelled ${formatDistance(d)} of ${formatDistance(need)} so far. Travel on, then finish here.`),
        el(
          "button",
          {
            class: "primary",
            disabled: d < need * 0.98,
            onclick: () => dispatch({ type: "thermometerEnd", qid: open.id, to: seeker.pos }, "seeker"),
          },
          "Finish thermometer here",
        ),
      );
    }

    return el(
      "div",
      { class: "card" },
      blocked ? el("div", { class: "muted" }, blocked) : null,
      el(
        "div",
        { class: "qgrid", role: "radiogroup", "aria-label": "Question category" },
        cats.map((c) => {
          const st = categoryStyle(c);
          const n = available.filter((m) => m.category === c).length;
          return el(
            "button",
            {
              class: `qtile${askCategory === c ? " active" : ""}`,
              style: `--cat:${st.color}`,
              role: "radio",
              "aria-checked": String(askCategory === c),
              title: st.blurb,
              onclick: () => ((askCategory = askCategory === c ? "" : c), host.render()),
            },
            icon(st.icon),
            el("span", { class: "qname" }, CATEGORY_LABEL[c]),
            el("span", { class: "count" }, `${n} left`),
          );
        }),
      ),
      askCategory
        ? el(
            "div",
            { style: `--cat:${categoryStyle(askCategory).color}` },
            el(
              "div",
              { class: "qhead" },
              icon(categoryStyle(askCategory).icon),
              el("div", {}, el("strong", {}, CATEGORY_LABEL[askCategory as Category]), el("div", { class: "muted" }, categoryStyle(askCategory).blurb)),
            ),
            el(
              "div",
              { class: "qoptions", role: "radiogroup" },
              items.map((m) =>
                el(
                  "button",
                  {
                    class: `qoption${m.template === askTemplate ? " active" : ""}`,
                    role: "radio",
                    "aria-checked": String(m.template === askTemplate),
                    onclick: () => ((askTemplate = m.template), host.render()),
                  },
                  m.label,
                ),
              ),
            ),
          )
        : el("div", { class: "muted" }, "Pick a category to see its questions."),
      needsLine ? el("div", { class: "muted" }, "Only while you are riding a line.") : null,
      el(
        "button",
        { class: "primary wide", style: askCategory ? `background:${categoryStyle(askCategory).color};border-color:${categoryStyle(askCategory).color}` : undefined, disabled: !!blocked || !item || needsLine || busy, onclick: () => item && ask(item) },
        busy ? "Fetching weather..." : "Ask",
      ),
      el(
        "div",
        { class: "muted" },
        `Not modelled (these can't shrink the map): ${RULESETS[game!.config.ruleset].notSupported.filter((x) => x !== "photo").join(", ")}.`,
      ),
    );
  }

  async function ask(item: MenuItem) {
    if (!s || !game) return;
    const t = now();
    const p = positionOf(s, "seeker", t);
    const route = p.route;
    const r = route !== undefined ? app().feed?.routes[route] : undefined;
    const q = item.make(p.pos, {
      id: `q${Date.now().toString(36)}${clientId}`,
      route,
      routeName: r ? r.shortName || r.longName || r.id : "",
    });
    if (q.question?.type === "weather") {
      const metric = WEATHER_METRICS.find((m) => m.key === (q.question as { metric: string }).metric)!;
      const alive = grid?.zoneAliveFraction();
      const pts = thinPoints(
        zones().filter((_, i) => !alive || alive[i] > 0),
        game.config.size === "large" ? 8000 : 2000,
      );
      busy = true;
      host.render();
      try {
        const values = await fetchWeather([p.pos, ...pts], metric);
        if (!Number.isFinite(values[0])) throw new Error("No reading for your location");
        q.question = {
          ...q.question,
          seekerValue: values[0],
          samples: pts.map((x, i) => ({ lat: x.lat, lon: x.lon, v: values[i + 1] })),
        };
      } catch (e) {
        busy = false;
        host.setStatus(`Weather lookup failed: ${(e as Error).message}`, true);
        return host.render();
      }
      busy = false;
    }
    if (dispatch({ type: "ask", q }, "seeker") === null) askCategory = "";
    host.render();
  }

  function cursesCard(forSeeker: boolean): HTMLElement | null {
    const t = now();
    const size = game!.config.size;
    const list = activeCurses(s!, t);
    // Bonuses can still be claimed after a curse is cleared (the egg can crack later).
    const bonusable = s!.curses.filter((c) => curseOf(c).bonus && !c.bonusMin && !list.includes(c));
    if (!list.length && !bonusable.length && !s!.banned.length) return null;
    const bonusBtn = (c: (typeof list)[number]) => {
      const b = curseOf(c).bonus;
      return b && !c.bonusMin && s!.foundAt === undefined
        ? el(
            "button",
            { class: "link", title: `Award the hider ${sized(b.min, size)} minutes`, onclick: () => dispatch({ type: "curseBonus", card: c.card }, forSeeker ? "seeker" : "hider") },
            `Bonus: ${b.when}`,
          )
        : null;
    };
    return el(
      "div",
      { class: "card banner" },
      el("strong", {}, "Active curses"),
      el(
        "ul",
        { class: "legs" },
        list.map((c) => {
          const info = curseOf(c);
          const d = info.duration;
          const state =
            c.endsAt !== undefined
              ? `until ${formatTime(c.endsAt)}`
              : c.questionsLeft !== undefined
                ? `${c.questionsLeft} more question${c.questionsLeft === 1 ? "" : "s"}`
              : c.answersLeft !== undefined
                ? `${c.answersLeft} more answer${c.answersLeft === 1 ? "" : "s"}`
                : c.category
                  ? `${CATEGORY_LABEL[c.category as Category]} questions, rest of the run`
                : c.disabled
                  ? `${CATEGORY_LABEL[c.disabled as Category] ?? c.disabled} disabled now`
                  : d.kind === "restOfRun"
                    ? "rest of the run"
                    : info.blocks.questions || info.blocks.transit
                      ? `no ${[info.blocks.questions ? "questions" : "", info.blocks.transit ? "transit" : ""].filter(Boolean).join(" or ")} until cleared`
                      : "until cleared";
          return el(
            "li",
            {},
            el("strong", {}, info.name),
            ` (cast ${formatTime(c.castAt)}, ${state}): ${curseText(info, size).text} `,
            info.ruling ? el("div", { class: "muted" }, info.ruling) : null,
            forSeeker && d.kind === "untilCleared"
              ? el("button", { class: "link", onclick: () => dispatch({ type: "clearCurse", card: c.card }, "seeker") }, "Cleared")
              : null,
            // On a journey the app counts the stops itself.
            c.key === RAIL_TYCOON && !(s!.seeker.trip && t < s!.seeker.trip.arrive)
              ? el("button", { class: "link", onclick: () => dispatch({ type: "railStop", card: c.card, manual: true }, forSeeker ? "seeker" : "hider") }, "The seekers stopped at a station: the hider draws one")
              : null,
            forSeeker && c.key === "curse-long-shot"
              ? el(
                  "button",
                  {
                    class: "link",
                    onclick: () =>
                      host.pick("Click the station you think the hider is at", (p) => {
                        const zone = nearestStation(p);
                        if (zone) dispatch({ type: "guessStation", card: c.card, zone }, "seeker");
                      }),
                  },
                  "Guess the station",
                )
              : null,
            bonusBtn(c),
          );
        }),
        bonusable.map((c) => el("li", { class: "muted" }, `${curseOf(c).name} (cleared) `, bonusBtn(c))),
        s!.banned.length ? el("li", {}, `Banned (Drained Brain): ${s!.banned.map((b) => b.label).join(", ")}`) : null,
      ),
    );
  }

  /** Time Traps on the map, and a Sniper the seekers have missed. */
  function trapsCard(forSeeker: boolean): HTMLElement | null {
    const t = now();
    const live = s!.traps.filter((x) => x.sprungAt === undefined);
    const missed = s!.foundAt === undefined ? s!.curses.filter((c) => c.key === "curse-sniper" && !c.used && t >= c.endsAt!) : [];
    if (!live.length && !missed.length) return null;
    const by = forSeeker ? "seeker" : "hider";
    return el(
      "div",
      { class: "card banner" },
      live.length ? el("strong", {}, "Time Traps") : null,
      el(
        "ul",
        { class: "legs" },
        live.map((x) =>
          el(
            "li",
            {},
            `${x.zone.name}: worth ${trapValue(s!, x, t)} min now (placed ${formatTime(x.at)}). `,
            s!.foundAt === undefined
              ? el(
                  "button",
                  { class: "link", title: "It also springs by itself when the seekers' journey goes through the station", onclick: () => dispatch({ type: "springTrap", card: x.card }, by) },
                  forSeeker ? "We went through it" : "They went through it",
                )
              : null,
          ),
        ),
        missed.map((c) =>
          el("li", {}, "Curse of the Sniper: the 60 seconds are up. ", el("button", { class: "link", onclick: () => dispatch({ type: "curseBonus", card: c.card }, by) }, "No photo: the hider draws five")),
        ),
      ),
    );
  }

  function seekerPanel(): HTMLElement {
    const t = now();
    const frac = grid?.zoneAliveFraction();
    const left = frac ? [...frac].filter((f) => f > 0).length : 0;
    const ph = phase(s!, t);
    return el(
      "div",
      {},
      travellerCard("seeker"),
      grid
        ? el(
            "div",
            { class: "muted" },
            `${left} of ${zones().length} hiding zones still possible, about ${grid.aliveAreaKm2().toFixed(1)} km².`,
          )
        : null,
      cursesCard(true),
      trapsCard(true),
      ph !== "hiding" ? tableCard(true) : null,
      el("h2", {}, "Ask a question"),
      askForm(),
      ph === "endgame"
        ? el(
            "div",
            { class: "card" },
            el("strong", {}, "Endgame"),
            el(
              "div",
              { class: "muted" },
              `The hider is somewhere in this zone and can't move. Walk around with "Travel to..." or mark spots: you find them when you get within ${game!.config.foundRadiusM} m.`,
            ),
            el(
              "button",
              { onclick: () => host.pick("Click a spot to search", (pos) => dispatch({ type: "search", pos }, "seeker")) },
              "Search a spot",
            ),
          )
        : null,
      ph === "seeking" || ph === "endgame"
        ? el(
            "button",
            {
              class: "link",
              style: "margin-top:8px",
              onclick: () => {
                if (Date.now() - giveUpArmed < 3000) {
                  if (dispatch({ type: "giveUp" }, "seeker") === null) host.setStatus("Round over: the hider is revealed on the map.");
                }
                else {
                  giveUpArmed = Date.now();
                  host.setStatus("Press Give up again to end the round and reveal the hider.");
                }
              },
            },
            icon(ICONS.flag),
            "Give up and reveal the hider",
          )
        : null,
    );
  }
  let giveUpArmed = 0;

  /** Whether the category has another question to swap to. */
  const canSwap = (q: SimQuestion) =>
    !!randomReplacement(questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey()), s!.asked, q, Math.random);

  function hiderAnswerCard(q: SimQuestion): HTMLElement {
    const t = now();
    const hand = s!.hider.hand;
    const veto = hand.find((c) => cardType(c).key === POWERUPS.veto);
    const rand = hand.find((c) => cardType(c).key === POWERUPS.randomize);
    const parts: (HTMLElement | null)[] = [el("strong", {}, `Question: ${q.label}`)];
    const swap = (card?: number) => {
      const m = randomReplacement(menu, s!.asked, q, Math.random);
      if (!m) return host.setStatus("No other question in that category to swap to", true);
      const from =
        q.question && "seeker" in q.question
          ? q.question.seeker
          : q.question?.type === "thermometer"
            ? q.question.from
            : positionOf(s!, "seeker", q.askedAt).pos;
      const replacement = m.make(from, { id: `q${Date.now().toString(36)}${clientId}` });
      dispatch({ type: "randomize", qid: q.id, card, replacement }, "hider");
    };
    const menu = questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey());
    if (q.mustRandomize && canSwap(q)) {
      parts.push(
        el("div", { class: "muted" }, "The Curse of the Chasm randomizes this question. It costs no card."),
        el("button", { class: "primary", onclick: () => swap() }, "Swap the question"),
      );
      return el("div", { class: "card banner" }, ...parts.filter((x): x is HTMLElement => x !== null));
    }
    const canLie = s!.curses.some((c) => c.key === "curse-trickster" && !c.used && tricksterCovers(s!, c, q));
    // Photos earn nothing under the Beholder, so there is nothing to roll for.
    const free = q.category === "photo" && activeCurses(s!, t).some((c) => c.key === BEHOLDER);
    if (!free && activeCurses(s!, t).some((c) => c.key === FORTUNA))
      parts.push(
        el(
          "label",
          { class: "check" },
          el("input", { type: "checkbox", checked: gambleOn === q.id, onchange: (e: Event) => (gambleOn = (e.target as HTMLInputElement).checked ? q.id : null) }),
          el("span", {}, "Roll for the reward (Fortuna): 4 or more doubles it, 3 or less earns nothing"),
        ),
      );
    if (q.deadline !== undefined)
      parts.push(el("div", { class: t > q.deadline ? "status error" : "muted" }, `Answer by ${formatTime(q.deadline)}`));
    if (q.category === "photo") {
      const pos = positionOf(s!, "hider", t).pos;
      parts.push(
        el(
          "div",
          { class: "muted" },
          "Playing for real? Take the photo and attach it. Playing virtually? Let the app find a matching photo from near your spot, or pick a view in Street View and attach a screenshot.",
        ),
        el(
          "button",
          {
            class: "primary",
            disabled: busy,
            onclick: async () => {
              busy = true;
              host.render();
              try {
                photoDraft = await autoPhoto(q, false);
                if (!photoDraft.image) host.setStatus(photoDraft.note ?? "No photo found", true);
              } finally {
                busy = false;
                host.render();
              }
            },
          },
          icon(ICONS.camera),
          busy ? "Finding a photo..." : "Find a photo for me",
        ),
        el("a", { href: streetViewLink(pos), target: "_blank", rel: "noopener noreferrer" }, "Open Street View at my spot"),
        filePicker({
          label: "Attach photo",
          accept: "image/*",
          current: photoDraft.image?.startsWith("data:") ? "Photo attached" : undefined,
          onFiles: async ([f]) => {
            photoDraft.image = await shrinkImage(f);
            host.render();
          },
        }),
        el("input", {
          type: "url",
          placeholder: "or paste an image link",
          value: photoDraft.image?.startsWith("http") ? photoDraft.image : "",
          onchange: (e: Event) => ((photoDraft.image = (e.target as HTMLInputElement).value || undefined), host.render()),
        }),
        el("input", {
          type: "text",
          placeholder: "Note (optional)",
          value: photoDraft.note ?? "",
          onchange: (e: Event) => (photoDraft.note = (e.target as HTMLInputElement).value || undefined),
        }),
        safeUrl(photoDraft.image, true) ? photoView(photoDraft) : null,
        el(
          "button",
          {
            class: "primary",
            disabled: !safeUrl(photoDraft.image, true),
            onclick: () => {
              if (dispatch({ type: "answer", qid: q.id, answer: null, photo: { ...photoDraft }, gamble: rollIt() }, "hider") === null) photoDraft = {};
            },
          },
          "Send photo",
        ),
        canLie
          ? el(
              "button",
              {
                disabled: !safeUrl(photoDraft.image, true),
                onclick: () => {
                  if (dispatch({ type: "answer", qid: q.id, answer: null, photo: { ...photoDraft }, lie: true, gamble: rollIt() }, "hider") === null) photoDraft = {};
                },
              },
              "Send it as my false photo (Trickster)",
            )
          : null,
      );
    } else if (q.question?.type === "weather") {
      parts.push(
        el("button", { class: "primary", disabled: busy, onclick: () => ((busy = true), answerWeather(q).finally(() => ((busy = false), host.render()))) }, "Check my weather and answer"),
      );
    } else if (q.question) {
      let answer: string | null | undefined;
      let err = "";
      try {
        answer = computeAnswer(s!, q.question, t, app().sets);
      } catch (e) {
        err = e instanceof MissingFeaturesError ? `Load ${e.subject} places first (Game setup, step 3)` : (e as Error).message;
      }
      const shown =
        answer === undefined
          ? ""
          : describeQuestion({ ...q.question, answer } as Question, app().sets, formatDistance).split(": ").slice(1).join(": ");
      parts.push(
        err ? el("div", { class: "status error" }, err) : el("div", { style: "font-weight:600;margin:4px 0" }, `Your true answer: ${shown}`),
        el(
          "button",
          { class: "primary", disabled: answer === undefined, onclick: () => dispatch({ type: "answer", qid: q.id, answer: answer ?? null, gamble: rollIt() }, "hider") },
          "Send answer",
        ),
        canLie && answer !== undefined && lieFor(answer) !== undefined
          ? el(
              "button",
              { onclick: () => dispatch({ type: "answer", qid: q.id, answer: lieFor(answer!)!, lie: true, gamble: rollIt() }, "hider") },
              `Lie: answer "${lieFor(answer) ?? "not in reach"}" (Trickster)`,
            )
          : null,
      );
    }
    parts.push(
      el(
        "div",
        { class: "row", style: "margin-top:6px" },
        el("button", { disabled: veto === undefined, onclick: () => dispatch({ type: "veto", qid: q.id, card: veto! }, "hider") }, veto === undefined ? "Veto (no card)" : "Play Veto"),
        el(
          "button",
          {
            disabled: rand === undefined,
            onclick: () => swap(rand!),
          },
          rand === undefined ? "Randomize (no card)" : "Play Randomize",
        ),
      ),
    );
    return el("div", { class: "card banner" }, ...parts.filter((x): x is HTMLElement => x !== null));
  }

  /** The false answer to a two-way question; null ("not in reach") for a tentacles one; undefined when there is none. */
  function lieFor(answer: string | null): string | null | undefined {
    const pairs = [["yes", "no"], ["hotter", "colder"], ["higher", "lower"], ["closer", "further"]];
    for (const [a, b] of pairs) if (answer === a || answer === b) return answer === a ? b : a;
    return answer === null ? undefined : null;
  }

  /** Curse of the Soothsayer: predict the next question. */
  function predictCard(): HTMLElement | null {
    if (openQuestion(s!) || s!.foundAt !== undefined || !activeCurses(s!, now()).some((c) => c.key === "curse-soothsayer")) return null;
    return el(
      "div",
      { class: "card" },
      el("strong", {}, "Soothsayer: predict the next question"),
      el("div", { class: "muted" }, s!.prediction ? `You predicted ${s!.prediction.label}.` : "Right earns triple rewards, wrong earns none. You can also leave it."),
      questionSelect(s!.prediction?.template ?? "", (m) => dispatch({ type: "predict", template: m.template, label: m.label }, "hider")),
    );
  }

  /** A menu of the questions still unasked. */
  function questionSelect(value: string, onPick: (m: MenuItem) => void): HTMLElement {
    const menu = questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey());
    const avail = menu.filter((m) => !s!.asked.includes(m.template) && !s!.banned.some((b) => b.template === m.template));
    return el(
      "select",
      {
        "aria-label": "Question",
        onchange: (e: Event) => {
          const m = avail.find((x) => x.template === (e.target as HTMLSelectElement).value);
          if (m) onPick(m);
        },
      },
      el("option", { value: "" }, "(choose a question)"),
      avail.map((m) => el("option", { value: m.template, selected: m.template === value }, m.label)),
    );
  }

  /** The Prophet, once cast and paid for: put the top ten cards in order. */
  function prophetPicker(): HTMLElement | null {
    if (!s!.hider.reorder) return (order = []), null;
    const size = game!.config.size;
    const top = s!.deck.slice(0, 10);
    order = order.filter((c) => top.includes(c));
    const send = (pick: number[]) => {
      if (dispatch({ type: "reorder", pick }, "hider") === null) ((order = []), host.render());
    };
    return el(
      "div",
      { class: "card banner" },
      el("strong", {}, "Curse of the Prophet: reorder the top of the deck"),
      el("div", { class: "muted" }, "Tap the cards in the order they should be drawn, first card first."),
      el("button", { class: "primary", disabled: order.length !== top.length, onclick: () => send([...order]) }, `Set the order (${order.length} of ${top.length})`),
      el("button", { class: "link", onclick: () => send(top) }, "Leave them as they are"),
      el(
        "div",
        { class: "cards", style: "margin-top:10px" },
        top.map((id) => {
          const at = order.indexOf(id);
          return cardFace(id, {
            size,
            selected: at >= 0,
            badge: at >= 0 ? String(at + 1) : undefined,
            onclick: () => {
              if (at >= 0) order.splice(at, 1);
              else order.push(id);
              host.render();
            },
          });
        }),
      ),
    );
  }

  /** Gilded Inquiry's secret question or Empty Mind's three cards. */
  function castPicker(): HTMLElement | null {
    if (!pickFor || !s!.hider.hand.includes(pickFor.card)) return (pickFor = null);
    const p = pickFor;
    const size = game!.config.size;
    const done = () => {
      pickFor = null;
      selected.clear();
      focus = null;
    };
    const cancel = el("button", { class: "link", onclick: () => ((pickFor = null), host.render()) }, "Cancel");
    if (p.key === "curse-gilded-inquiry") {
      const menu = questionMenu(size, game!.config.ruleset, app().sets, host.stationSetKey());
      const m = menu.find((x) => x.template === p.template);
      return el(
        "div",
        { class: "card banner" },
        el("strong", {}, "Curse of the Gilded Inquiry: choose a secret question"),
        el("div", { class: "muted" }, "If the seekers ask it, it's vetoed and you draw three cards."),
        questionSelect(p.template, (x) => ((p.template = x.template), host.render())),
        el(
          "button",
          {
            class: "primary",
            disabled: !m,
            onclick: () => {
              const ban = [{ template: m!.template, category: m!.category, label: m!.label }];
              if (dispatch({ type: "play", card: p.card, as: p.as, discard: p.discard, ban }, "hider") === null) (done(), host.render());
            },
          },
          "Cast",
        ),
        cancel,
      );
    }
    if (p.key === CONNOISSEUR)
      return el(
        "div",
        { class: "card banner" },
        el("strong", {}, "Curse of the Connoisseur: choose a category"),
        el("div", { class: "muted" }, "You draw one more card (without keeping more) for every question in it."),
        el(
          "div",
          { class: "row" },
          spottyCategories(game!.config.ruleset, size).map((c) =>
            el(
              "button",
              {
                onclick: () => {
                  if (dispatch({ type: "play", card: p.card, as: p.as, discard: p.discard, category: c as Category }, "hider") === null) (done(), host.render());
                },
              },
              CATEGORY_LABEL[c as Category],
            ),
          ),
        ),
        cancel,
      );
    // Empty Mind lists each kind of card once, in a fixed order, so it doesn't show the draw order.
    const from = [...s!.deck].sort((a, b) => a - b);
    const copies = new Map<string, number[]>();
    for (const id of from) copies.set(cardType(id).key, [...(copies.get(cardType(id).key) ?? []), id]);
    const n = Math.min(3, from.length);
    p.cards = p.cards.filter((c) => from.includes(c));
    return el(
      "div",
      { class: "card banner" },
      el("strong", {}, "Curse of the Empty Mind: choose three cards"),
      el(
        "div",
        { class: "muted" },
        "Take any three cards from the deck; tap a card again for another copy. You draw no more cards this round.",
      ),
      el(
        "button",
        {
          class: "primary",
          disabled: p.cards.length !== n,
          onclick: () => {
            if (dispatch({ type: "play", card: p.card, as: p.as, discard: p.discard, pick: [...p.cards] }, "hider") === null) (done(), host.render());
          },
        },
        `Cast (${p.cards.length} of ${n})`,
      ),
      cancel,
      el(
        "div",
        { class: "cards", style: "margin-top:10px" },
          [...copies.values()].map((ids) => {
            const took = ids.filter((id) => p.cards.includes(id)).length;
            return cardFace(ids[0], {
              size,
              selected: took > 0,
              badge: took ? `Take ${took}` : ids.length > 1 ? `×${ids.length}` : undefined,
              onclick: () => {
                if (p.cards.length < n && took < ids.length) p.cards.push(ids[took]);
                else p.cards = p.cards.filter((id) => !ids.includes(id));
                host.render();
              },
            });
          }),
      ),
    );
  }

  /** The table: draw deck, discard pile and the hand's numbers. */
  function tableCard(forSeeker: boolean): HTMLElement {
    const size = game!.config.size;
    const top = s!.discardPile[s!.discardPile.length - 1];
    const hand = s!.hider.hand;
    const secret = forSeeker && s!.foundAt === undefined;
    return el(
      "div",
      { class: "table" },
      pile("in the deck", s!.deck.length),
      // The seekers don't see what the hider threw away until the round is over.
      pile("discarded", s!.discardPile.length, top !== undefined && !secret ? cardFace(top, { size }) : undefined),
      el(
        "div",
        { class: "info" },
        el("strong", {}, secret ? `Hider holds ${hand.length} card${hand.length === 1 ? "" : "s"}` : s!.hider.maxHand >= NO_HAND_LIMIT ? `Hand ${hand.length} (no limit)` : `Hand ${hand.length} of ${s!.hider.maxHand}`),
        secret
          ? el("div", { class: "cards fan", "aria-hidden": "true" }, hand.map(() => cardBack()))
          : el("div", { class: "muted" }, `Time bonus if found now: +${Math.round(totalBonusMin(s!, now()))} min`),
      ),
    );
  }

  function handCard(): HTMLElement {
    const size = game!.config.size;
    const hand = s!.hider.hand;
    const d = s!.hider.pendingDraws[0];
    const over = hand.length - s!.hider.maxHand;
    if (focus !== null && !hand.includes(focus)) focus = null;
    for (const c of [...selected]) if (!hand.includes(c) || c === focus) selected.delete(c);
    for (const c of [...keepSel]) if (!d?.cards.includes(c)) keepSel.delete(c);
    const drawKey = d ? d.cards.join(",") : "";
    const flip = !!d && !seenDraws.has(drawKey);
    if (d) seenDraws.add(drawKey);
    const focusNeeds = focus !== null ? playNeeds(focus, size, [...selected]) : null;

    const onCard = (id: number) => {
      if (focus === null || id === focus) {
        focus = id === focus ? null : id;
        selected.clear();
      } else if (focusNeeds && focusNeeds.n > 0) {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
      } else {
        focus = id;
        selected.clear();
      }
      host.render();
    };
    const badgeFor = (id: number) => {
      if (!selected.has(id)) return undefined;
      return cardType(focus!).key === POWERUPS.duplicate && [...selected][0] === id ? "Copy" : "Pay";
    };

    return el(
      "div",
      {},
      tableCard(false),
      d
        ? el(
            "div",
            { class: "card banner draw-reveal" },
            el("strong", {}, `You drew ${d.cards.length} card${d.cards.length === 1 ? "" : "s"}`),
            el("div", { class: "muted" }, d.keep === d.cards.length ? "Tap Keep to add them to your hand." : `Tap the ${d.keep === 1 ? "one" : d.keep} to keep. ${hasPocketwatch(s!) ? "All the time bonuses you keep count as one (Pocketwatch). " : ""}The rest go to the discard pile.`),
            el(
              "div",
              { class: "cards" },
              d.cards.map((id) =>
                cardFace(id, {
                  size,
                  flip,
                  selected: keepSel.has(id) || d.keep === d.cards.length,
                  badge: keepSel.has(id) ? "Keep" : undefined,
                  onclick: () => {
                    if (keepSel.has(id)) keepSel.delete(id);
                    else {
                      // Over the number to keep: the first one tapped gives way (with the Pocketwatch, one that isn't a time bonus).
                      while (keepSel.size && keepSlots(s!, [...keepSel, id]) > d.keep) {
                        const kept = [...keepSel];
                        keepSel.delete((hasPocketwatch(s!) ? kept.find((c) => cardType(c).kind !== "time") : undefined) ?? kept[0]);
                      }
                      keepSel.add(id);
                    }
                    host.render();
                  },
                }),
              ),
            ),
            el(
              "button",
              {
                class: "primary wide",
                disabled: d.keep !== d.cards.length && keepError(s!, [...keepSel]) !== null,
                onclick: () => {
                  const keep = d.keep === d.cards.length ? d.cards : [...keepSel];
                  if (dispatch({ type: "keep", cards: keep }, "hider") === null) keepSel = new Set();
                },
              },
              d.keep === d.cards.length ? "Keep" : hasPocketwatch(s!) ? `Keep ${keepSel.size}` : `Keep ${keepSel.size} of ${d.keep}`,
            ),
          )
        : null,
      banPicker(),
      castPicker(),
      prophetPicker(),
      el("h2", {}, "Your hand"),
      over > 0 ? el("div", { class: "status error" }, `Over the limit: play or discard ${over}.`) : null,
      curseBonusMin(s!) ? el("div", { class: "muted" }, `Curse bonuses so far: +${Math.round(curseBonusMin(s!))} min.`) : null,
      trapBonusMin(s!) ? el("div", { class: "muted" }, `From sprung Time Traps: +${trapBonusMin(s!)} min.`) : null,
      hand.length
        ? el(
            "div",
            { class: "cards" },
            hand.map((id) =>
              cardFace(id, {
                size,
                selected: id === focus || selected.has(id),
                badge: id === focus ? "Chosen" : badgeFor(id),
                dim: focusNeeds?.filter !== undefined && id !== focus && !focusNeeds.filter(id),
                onclick: () => onCard(id),
              }),
            ),
          )
        : el("div", { class: "muted" }, "No cards yet. You draw after answering questions."),
      focus !== null ? cardTray(focus) : hand.length ? el("div", { class: "muted" }, "Tap a card to read it, play it or discard it.") : null,
    );
  }

  /** The chosen card, full size, with what playing it needs and the buttons. */
  function cardTray(id: number): HTMLElement {
    const size = game!.config.size;
    const c = cardType(id);
    const others = [...selected];
    const needs = playNeeds(id, size, others);
    const onQuestion = c.key === POWERUPS.veto || c.key === POWERUPS.randomize;
    const playable = c.kind === "curse" || c.key === TIME_TRAP || (c.kind === "powerup" && !onQuestion);
    const progress = needs?.progress?.(others);
    const ready = !needs || (others.length >= needs.n && (!progress || progress.done));
    const discardMe = c.curse && costsCards(c.curse.cost) ? s!.hider.hand.find((x) => x !== id && cardType(x).key === DISCARD_ME) : undefined;
    const play = (payWith?: number) => {
      const dup = c.key === POWERUPS.duplicate;
      const as = dup ? others[0] : undefined;
      const effect = as !== undefined ? cardType(as) : c;
      if (effect.key === "curse-drained-brain") {
        banPick = { card: id, as, discard: payWith !== undefined ? [payWith] : undefined, picks: {} };
        return host.render();
      }
      const discard = payWith !== undefined ? [payWith] : dup ? others.slice(1) : others;
      if (["curse-gilded-inquiry", "curse-empty-mind", CONNOISSEUR].includes(effect.key)) {
        pickFor = { card: id, as, discard, key: effect.key, cards: [], template: "" };
        return host.render();
      }
      if (effect.key === TIME_TRAP) {
        host.pick("Click the station to trap", (p) => {
          const zone = nearestStation(p);
          if (zone && dispatch({ type: "play", card: id, as, zone, stops: stationStops(app().feed!, zone.station) }, "hider") === null) {
            selected.clear();
            focus = null;
          }
        });
        return;
      }
      const body: ActionBody = payWith !== undefined ? { type: "play", card: id, discard } : dup ? { type: "play", card: id, as, discard: others.slice(1) } : { type: "play", card: id, discard: others };
      if (dispatch(body, "hider") === null) {
        selected.clear();
        focus = null;
      }
    };
    return el(
      "div",
      { class: "tray" },
      cardFace(id, { size, full: true }),
      c.kind === "time"
        ? el("div", { class: "hint" }, "Keep it: it counts only while it's in your hand.")
        : onQuestion
          ? el("div", { class: "hint" }, "Play it on a question: the buttons appear when the seekers ask one.")
          : needs && needs.n > 0
            ? el("div", { class: "hint" }, `Tap ${needs.what} in your hand above (${progress?.text ?? `${Math.min(others.length, needs.n)} of ${needs.n}`}).`)
            : needs
              ? el("div", { class: "hint" }, needs.what)
              : c.curse?.cost.kind === "discardHand"
                ? el("div", { class: "hint" }, "Casting it discards the rest of your hand.")
                : null,
      el(
        "div",
        { class: "row" },
        playable ? el("button", { class: "primary", disabled: !ready, onclick: () => play() }, c.kind === "curse" ? "Cast curse" : c.key === TIME_TRAP ? "Place on a station" : "Play card") : null,
        discardMe !== undefined ? el("button", { onclick: () => play(discardMe) }, "Pay with Discard Me") : null,
        el(
          "button",
          {
            onclick: () => {
              if (dispatch({ type: "discard", cards: [id] }, "hider") === null) focus = null;
            },
          },
          "Discard",
        ),
        el("button", { class: "link", onclick: () => ((focus = null), selected.clear(), host.render()) }, "Close"),
      ),
    );
  }

  /** Curse of the Drained Brain: pick three questions in different categories to ban. */
  function banPicker(): HTMLElement | null {
    if (!banPick || !s!.hider.hand.includes(banPick.card)) return (banPick = null);
    const menu = questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey());
    const open = openQuestion(s!);
    const avail = menu.filter((m) => !s!.asked.includes(m.template) && !s!.banned.some((b) => b.template === m.template) && m.template !== open?.template);
    const catOf = (c: string) => (c === "transit-line" ? "matching" : c);
    const cats = [...new Set(avail.map((m) => catOf(m.category)))];
    const picks = banPick.picks;
    const chosen = Object.entries(picks).filter(([, v]) => v);
    return el(
      "div",
      { class: "card banner" },
      el("strong", {}, "Curse of the Drained Brain: ban three questions"),
      el("div", { class: "muted" }, `Pick one question in each of three different categories. ${banPick.discard ? "Discard Me pays the cost, so you keep the rest of your hand." : "Casting it discards the rest of your hand."}`),
      cats.map((cat) =>
        field(
          CATEGORY_LABEL[cat as Category] ?? cat,
          el(
            "select",
            { onchange: (e: Event) => ((picks[cat] = (e.target as HTMLSelectElement).value), host.render()) },
            el("option", { value: "" }, "(none)"),
            avail.filter((m) => catOf(m.category) === cat).map((m) => el("option", { value: m.template, selected: picks[cat] === m.template }, m.label)),
          ),
        ),
      ),
      el(
        "button",
        {
          class: "primary",
          disabled: chosen.length !== 3,
          onclick: () => {
            const ban = chosen.map(([, tpl]) => avail.find((m) => m.template === tpl)!).map((m) => ({ template: m.template, category: m.category, label: m.label }));
            if (dispatch({ type: "play", card: banPick!.card, as: banPick!.as, discard: banPick!.discard, ban }, "hider") === null) {
              banPick = null;
              selected.clear();
            }
          },
        },
        "Cast",
      ),
      el("button", { class: "link", onclick: () => ((banPick = null), host.render()) }, "Cancel"),
    );
  }

  function hiderPanel(): HTMLElement {
    const t = now();
    const ph = phase(s!, t);
    const q = openQuestion(s!);
    const z = s!.hider.zone;
    return el(
      "div",
      {},
      z
        ? el("div", { class: "card" }, el("strong", {}, `Your zone: ${z.name}`), el("div", { class: "muted" }, `${Math.round(zoneRadiusM(s!))} m around the station.`))
        : ph === "hiding"
          ? el(
              "div",
              { class: "muted" },
              `Get to a station by ${formatTime(hideEnd(game!.config))}. Your zone will be the nearest station to where you are then. The "I'm hiding" tab shows where you can reach.`,
            )
          : null,
      travellerCard("hider"),
      ph === "moving"
        ? el(
            "div",
            { class: "card banner" },
            el("strong", {}, "Moving"),
            el(
              "div",
              { class: "muted" },
              s!.hider.zone
                ? `Settled at ${s!.hider.zone.name}. The seekers stay frozen and your timer paused until ${formatTime(s!.hider.moving!.until)}.`
                : `Travel to a new station by ${formatTime(s!.hider.moving!.until)} (${sized(MOVE_MIN, game!.config.size)} minutes). Your timer is paused and the seekers are frozen until then. If you haven't settled by then, your zone is the nearest station.`,
            ),
            s!.hider.zone
              ? null
              : el(
              "button",
              {
                class: "primary",
                onclick: () => {
                  const st = nearestStation(positionOf(s!, "hider", t).pos);
                  if (st) dispatch({ type: "moveDone", zone: st }, "hider");
                },
              },
              "Settle at the nearest station",
            ),
          )
        : null,
      q && (q.status === "pending" || (q.mustRandomize && canSwap(q))) ? hiderAnswerCard(q) : q?.status === "travelling" ? el("div", { class: "muted" }, `Seekers are doing a ${q.label}.`) : null,
      cursesCard(false),
      trapsCard(false),
      predictCard(),
      handCard(),
    );
  }

  function resultCard(): HTMLElement | null {
    if (s?.foundAt === undefined) return null;
    const hidden = hiddenSeconds(s, s.foundAt);
    const bonus = Math.round(totalBonusMin(s, s.foundAt));
    const parts = [
      curseBonusMin(s) ? `${Math.round(curseBonusMin(s))} from curses` : "",
      trapBonusMin(s) ? `${trapBonusMin(s)} from Time Traps` : "",
    ].filter(Boolean);
    const size = game!.config.size;
    return el(
      "div",
      { class: "card banner result-hero" },
      el("div", { class: "big" }, s.gaveUp ? "The seekers gave up" : `Found at ${formatTime(s.foundAt)}`),
      el("div", { class: "big", style: "color:var(--accent)" }, formatDuration(hidden + bonus * 60)),
      el(
        "div",
        { class: "muted" },
        `Hidden for ${formatDuration(hidden)}, plus ${bonus} min of bonuses${parts.length ? ` (${parts.join(", ")})` : ""}.` +
          (s.hider.zone ? ` The zone was ${s.hider.zone.name}.` : ""),
      ),
      s.hider.hand.length
        ? el("div", {}, el("div", { class: "muted" }, "The hider's hand:"), el("div", { class: "cards" }, s.hider.hand.map((id) => cardFace(id, { size, flip: true, rolled: rolledMin(s!, id) }))))
        : null,
      el(
        "div",
        { class: "row", style: "justify-content:center;margin-top:10px" },
        el("button", { class: "primary", onclick: () => playAgain() }, "Play again"),
      ),
    );
  }

  /** A fresh round with the same setup and the same kind of hider. */
  function playAgain() {
    if (!game) return;
    newHider = game.config.hider;
    newExpansion = !!game.config.expansion1;
    if (game.config.ruleset === "expert") newExpertDeck = !!game.config.deck;
    game = null;
    s = null;
    focus = null;
    selected.clear();
    keepSel = new Set();
    save();
    startGame();
  }

  function logCard(): HTMLElement {
    const showHider = view !== "seeker" || s!.foundAt !== undefined;
    const entries = s!.log.filter((e) => e.visible === "all" || showHider).slice(-40).reverse();
    return el(
      "details",
      {},
      el("summary", { class: "muted" }, "Game log"),
      el("ul", { class: "legs" }, entries.map((e) => el("li", {}, `${formatTime(e.at)} ${e.text}`))),
    );
  }

  function shareCard(): HTMLElement {
    return el(
      "details",
      {},
      el("summary", { class: "muted" }, "Play with someone else"),
      el(
        "div",
        { class: "muted" },
        "Open this page in another tab or window and it joins this game live; one of you picks Hider and the other Seekers. To move the game to another device, copy the game code and load it there (it's a snapshot, not live). Each browser needs the same timetable loaded, and places if you use matching or measuring.",
      ),
      el(
        "button",
        {
          onclick: async () => {
            const code = encodeGame(game!);
            try {
              await navigator.clipboard.writeText(code);
              host.setStatus(`Game code copied (${Math.round(code.length / 1024)} KB).`);
            } catch {
              host.setStatus("Could not copy: your browser blocked the clipboard.", true);
            }
          },
        },
        "Copy game code",
      ),
    );
  }

  function section(): HTMLElement {
    if (!game) return setupCard();
    if (!s) rebuild();
    const q = openQuestion(s!);
    const seekerSide = view === "seeker" || view === "both";
    const hiderSide = view === "hider" || view === "both";
    const misses = !zones().length
      ? el("div", { class: "status error" }, "This browser has no hiding zones for the game yet: load the same timetable, then press Calculate in Game setup.")
      : null;
    return el(
      "div",
      {},
      clockBar(),
      misses,
      viewPicker(),
      resultCard(),
      seekerSide ? seekerPanel() : null,
      hiderSide && game.config.hider === "human" ? el("h2", {}, "Hider") : null,
      hiderSide && game.config.hider === "human" ? hiderPanel() : null,
      el("h2", {}, `Questions (${s!.questions.length})`),
      s!.questions.length
        ? el("ul", { class: "list qlog" }, [...s!.questions].reverse().map((x) => questionCard(x)))
        : el("div", { class: "muted" }, "None yet."),
      q?.status === "pending" && seekerSide && game.config.hider === "computer"
        ? el("div", { class: "muted" }, `The computer answers about ${BOT_ANSWER_DELAY_S / 60} game minutes after you ask.`)
        : null,
      logCard(),
      shareCard(),
      el(
        "button",
        {
          style: "margin-top:10px",
          onclick: () => {
            if (!confirmEnd()) return;
            game = null;
            s = null;
            save();
            host.render();
          },
        },
        "End this game",
      ),
    );
  }

  let endArmed = 0;
  function confirmEnd(): boolean {
    // Two clicks within 3 s, instead of a blocking confirm() dialog.
    if (Date.now() - endArmed < 3000) return true;
    endArmed = Date.now();
    host.setStatus("Click End this game again to confirm.");
    return false;
  }

  // -------------------------------------------------------------- map

  function drawLayer() {
    layer.clearLayers();
    if (!s || !game || app().tab !== "play") return;
    const t = now();
    const r = host.renderer;
    // The Untethered Spirit reverses the tracker: the seekers see the hider, not the other way round.
    const showHider = view !== "seeker" || s.foundAt !== undefined || s.hider.untethered;
    const showZone = view !== "seeker" || s.foundAt !== undefined;
    const showSeekers = view !== "hider" || s.foundAt !== undefined || !s.hider.untethered;
    const tripLine = (trip: Trip | null, color: string) => {
      if (!trip || t >= trip.arrive) return;
      for (const leg of trip.legs)
        L.polyline(
          leg.path.map((p) => [p.lat, p.lon] as [number, number]),
          { color, weight: leg.mode === "ride" ? 4 : 2, dashArray: leg.mode === "walk" ? "4 4" : undefined, opacity: 0.8, renderer: r },
        ).addTo(layer);
    };
    for (const q of s.questions) {
      const qq = q.question;
      if (!qq || q.status !== "answered") continue;
      if (qq.type === "radar" || qq.type === "tentacles")
        L.circle([qq.seeker.lat, qq.seeker.lon], { radius: qq.radiusM, color: categoryStyle(q.category).color, weight: 2.5, dashArray: "8 6", fill: false, renderer: r })
          .bindTooltip(describeAsked(q))
          .addTo(layer);
      if (qq.type === "thermometer")
        L.polyline(
          [
            [qq.from.lat, qq.from.lon],
            [qq.to.lat, qq.to.lon],
          ],
          { color: categoryStyle(q.category).color, weight: 3, renderer: r },
        )
          .bindTooltip(describeAsked(q))
          .addTo(layer);
    }
    for (const x of s.searches)
      L.circleMarker([x.pos.lat, x.pos.lon], { radius: 5, color: COLORS.ink, weight: 2, fillColor: "#fff", fillOpacity: 1, renderer: r })
        .bindTooltip(`Searched ${formatTime(x.at)}`)
        .addTo(layer);
    for (const x of s.traps)
      if (x.sprungAt === undefined)
        L.circleMarker([x.zone.lat, x.zone.lon], { radius: 8, color: COLORS.ink, weight: 3, fillColor: "#ffb703", fillOpacity: 1, renderer: r })
          .bindTooltip(`Time Trap: ${x.zone.name}`)
          .addTo(layer);
    if (showSeekers) {
      tripLine(s.seeker.trip, COLORS.seeker);
      const sp = positionOf(s, "seeker", t).pos;
      L.circleMarker([sp.lat, sp.lon], { radius: 9, color: "#fff", weight: 3, fillColor: COLORS.seeker, fillOpacity: 1, renderer: r })
        .bindTooltip("Seekers")
        .addTo(layer);
    }
    if (showHider) {
      if (s.hider.zone && showZone)
        L.circle([s.hider.zone.lat, s.hider.zone.lon], { radius: zoneRadiusM(s), color: COLORS.hider, weight: 2.5, fillOpacity: 0.1, renderer: r }).addTo(layer);
      tripLine(s.hider.trip, COLORS.hider);
      const hp = positionOf(s, "hider", t).pos;
      L.circleMarker([hp.lat, hp.lon], { radius: 9, color: "#fff", weight: 3, fillColor: COLORS.hider, fillOpacity: 1, renderer: r })
        .bindTooltip("Hider")
        .addTo(layer);
    }
  }

  /** Called by the main map draw when the Play tab is showing. */
  function draw() {
    if (app().tab !== "play") {
      layer.clearLayers();
      return;
    }
    host.cellLayer.setGrid(game && (view !== "hider" || s?.foundAt !== undefined) ? grid : null);
    drawLayer();
  }

  /** Zones were recalculated (new timetable or settings). */
  function zonesChanged() {
    grid = null;
    rebuild();
  }

  rebuild();
  return { section, draw, zonesChanged, hasGame: () => !!game };
}

/** Downscale a photo so game codes and saved games stay small. */
async function shrinkImage(file: File, maxPx = 800): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    return await reencodeImage(url, maxPx, 0.7);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Draw an image onto a canvas and encode it again as JPEG. This drops all
 * EXIF/XMP metadata (which can hold a description or GPS position) and
 * caps the size.
 */
async function reencodeImage(src: string, maxPx = 800, quality = 0.85): Promise<string> {
  const img = new Image();
  await new Promise((res, rej) => {
    img.onload = res;
    img.onerror = rej;
    img.src = src;
  });
  const k = Math.min(1, maxPx / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", quality);
}


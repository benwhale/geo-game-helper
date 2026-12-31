import L from "leaflet";
import { applyQuestion, CandidateGrid } from "../core/candidates";
import { isNonBusStation } from "../core/features";
import { formatDistance, PRESETS, type GameSize } from "../core/game";
import { haversine, MILE_M, type LatLon } from "../core/geo";
import { formatDuration, formatTime } from "../core/gtfs";
import { describeQuestion, MissingFeaturesError, type Question } from "../core/questions";
import type { WalkOptions } from "../core/router";
import { fetchWeather, thinPoints, WEATHER_METRICS } from "../core/weather";
import { botActions, botCardPlays, chooseZone, hidingSpot, stationStops, BOT_ANSWER_DELAY_S, computeAnswer, type BotContext } from "../core/sim/bot";
import { CARD_BY_KEY, drawRule, expertDeck, POWERUPS, type Category } from "../core/sim/cards";
import { costsCards, curseText, sized, spottyCategories } from "../core/sim/curses";
import { DISCARD_ME, TIME_TRAP } from "../core/sim/expansion1";
import { BEHOLDER, CONNOISSEUR, EXPERT_CURSES, EXPERT_CURSES_WITHOUT_TEXT, EXPERT_DRAFT, FORTUNA, RAIL_TYCOON } from "../core/sim/expert";
import {
  activeCurses,
  blockingCurse,
  canAskAgain,
  curseBlocksQuestion,
  curseBonusMin,
  curseOf,
  cardType,
  gameNow,
  hiddenSeconds,
  hideEnd,
  isPositive,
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
  stampAfter,
  totalBonusMin,
  trapBonusMin,
  trapsReached,
  trapValue,
  tricksterCovers,
  zoneRadiusM,
  type Action,
  type ActionBody,
  type CastCurse,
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
import { heat, HEAT_LABEL, hiderWaitsUntil, nextEvent, nextWeekday, passesWithin, waitingUntil, type Heat } from "../core/sim/pace";
import { COMPUTER_IGNORES, ComputerSeeker, SLOWS_MIN, type SeekerContext } from "../core/sim/seeker";
import { planTrip, type Trip } from "../core/sim/travel";
import type { CellLayer } from "./cellLayer";
import { el, field, filePicker } from "./dom";
import type { AppState } from "./main";
import { loadJson, saveJson } from "./store";
import { answerWord, cardBack, cardFace, playNeeds, questionFace, questionWords } from "./deck";
import { categoryStyle, COLORS, icon, ICONS, lineColor } from "./theme";

/** What the simulator needs from the main app. */
export interface SimHost {
  state: AppState;
  map: L.Map;
  renderer: L.Renderer;
  cellLayer: CellLayer;
  render(): void;
  setStatus(msg: string, error?: boolean): void;
  pick(prompt: string, cb: (p: LatLon) => void): void;
  /** The prompt of the pick in progress, if any. */
  picking(): string | null;
  cancelPick(): void;
  locate(cb: (p: LatLon) => void): void;
  /** Recalculate reachable zones for the current settings, without waiting for places. */
  calculate(): Promise<boolean>;
  /** Change and keep the game settings. */
  update(patch: Partial<AppState["settings"]>): void;
  /** Zoom to some points, with `padM` metres around them, clear of the panels. */
  fit(points: LatLon[], padM: number): void;
  look(p: LatLon, zoom: number): void;
  /** Go from the game to the planner tabs. */
  leave(): void;
  walkOpts(): WalkOptions;
  stationSetKey(): string;
}

type View = Role;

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
  let view: View = sessionStorage.getItem("geo-game-helper:sim-view") === "hider" ? "hider" : "seeker";
  /** Who plays whom in new games: hunt the computer, hide from it, or two people. */
  let newMode: "seek" | "hide" | "two" = "seek";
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
  /** A new game is being set up: timetable, zones. */
  let starting = false;
  /** Game time of the last tick, to check everything passed since. */
  let lastT: number | null = null;
  /**
   * When a window last ran the game, and the game time then. Against the
   * computer time only passes while someone is playing, so a clock left
   * running by a closed, hidden or reloaded page stops there.
   */
  let alive = loadJson<{ id: string; real: number; t: number }>("sim-alive");
  const AWAY_MS = 2000;
  /** The computer seekers, and when to let them try again after a refused move. */
  let seekers = new ComputerSeeker();
  let seekersRestUntil = 0;
  /** Failed lookups for the computer's answer to this question. */
  let photoTries = { qid: "", n: 0 };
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
    // A window showing the planner, or out of sight, isn't running the game.
    if (game && running()) send({ type: "heartbeat", gameId: game.config.id, clientId });
  }, 1500);
  const running = () => app().tab === "play" && !(solo() && document.hidden);
  function isAutomationHost(): boolean {
    if (!running()) return false;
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
    useGameSettings();
    app().tab = "play";
    if (app().feed) await host.calculate();
    rebuild();
    resetPlay(false);
    host.setStatus(msg);
    host.render();
  }

  /** Point the planner at this game's place, day and zones, so that the timetable worked out is the game's. */
  function useGameSettings() {
    const c = game!.config;
    Object.assign(app().settings, {
      size: c.size,
      ruleset: c.ruleset,
      date: `${c.date.slice(0, 4)}-${c.date.slice(4, 6)}-${c.date.slice(6, 8)}`,
      time: formatTime(c.startTime),
      hidingMin: c.hidingMin,
      zoneRadiusM: c.zoneRadiusM,
      origin: c.origin,
      zoneStations: c.zoneStations,
    });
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
        // An answer that may be the Trickster's lie can't rule anything out, nor can one from before a Move.
        if (q.status !== "answered" || !q.question || q.doubtful || q.askedAt < (s.hider.lastMove?.at ?? 0)) continue;
        try {
          const count = () => grid!.zoneAliveFraction().reduce((n, x) => n + (x > 0 ? 1 : 0), 0);
          const before = narrowed.has(q.id) ? 0 : count();
          applyQuestion(grid, { ...q.question, answer: q.answer } as Question, app().sets);
          if (!narrowed.has(q.id)) narrowed.set(q.id, { before, after: count() });
        } catch {
          // Places not loaded in this browser: the answer still shows, the map can't.
        }
      }
    }
    noteMoments();
  }

  /** Game time where the players left off, if nobody has been running the game; null while someone is. */
  function leftOffAt(): number | null {
    if (!s || !game || !solo() || s.clock.paused || Date.now() - s.clock.anchorReal < AWAY_MS) return null;
    const fresh = () => alive?.id === game!.config.id && Date.now() - alive.real < AWAY_MS;
    if (fresh()) return null;
    // Another window may have been running it.
    alive = loadJson<{ id: string; real: number; t: number }>("sim-alive");
    if (fresh()) return null;
    const t = alive?.id === game.config.id ? alive.t : s.clock.anchorGame;
    return Math.min(gameNow(s, Date.now()), Math.max(t, s.clock.anchorGame));
  }
  const now = () => (s ? leftOffAt() ?? gameNow(s, Date.now()) : 0);

  function dispatch(body: ActionBody, by: Action["by"]): string | null {
    if (!game || !s) return "No game running";
    const at = stampAfter(game.actions, Math.max(now(), game.config.startTime));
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

  /** Set the clock going, stopped or to an exact time (never before something that has happened). */
  const setClock = (patch: { speed?: number; paused?: boolean; at?: number; until?: number; held?: boolean }) => {
    if (!s || !game) return;
    const c = s.clock;
    const at = stampAfter(game.actions, patch.at ?? now());
    const a = {
      type: "clock",
      speed: patch.speed ?? c.speed,
      paused: patch.paused ?? c.paused,
      anchorReal: Date.now(),
      until: patch.until,
      held: patch.held,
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

  const seekerContext = (c: BotContext): SeekerContext => ({ tt: c.tt, sets: c.sets, zones: c.zones, stationSet: host.stationSetKey() });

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

  function markHere(who: Role, pos: LatLon) {
    dispatch({ type: "place", who, pos }, who);
  }

  const describeAsked = (q: SimQuestion): string => {
    if (q.status === "vetoed") return `${q.label}: vetoed`;
    if (q.status === "randomized") return `${q.label}: randomized`;
    if (q.status === "travelling") return `${q.label}: seekers are travelling`;
    if (q.status === "void") return `${q.label}: no answer found`;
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
    if (!s || !game || !running()) return;
    const left = leftOffAt();
    if (left !== null) {
      lastT = left;
      setClock({ at: left, speed: 1, paused: false });
    }
    pace();
    const t = now();
    if (solo()) saveJson("sim-alive", (alive = { id: game.config.id, real: Date.now(), t }));
    const from = lastT ?? t;
    lastT = t;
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
          answerWeather(q)
            .then((ok) => ok || giveBack(q))
            .finally(() => (busy = false));
        } else if (q.category === "photo") {
          busy = true;
          answerPhotoForComputer(q).finally(() => (busy = false));
        } else if (!app().placesLoading && placesMissing(q)) giveBack(q);
      }
    }
    // The computer seekers.
    if (hiding() && ctx && t >= seekersRestUntil)
      for (const a of seekers.act(s, game.actions, seekerContext(ctx), t))
        if (dispatch(a, "seeker")) {
          // Never expected: wait a minute and think again.
          seekersRestUntil = t + 60;
          break;
        } else if (a.type === "ask") {
          tab = "main";
          tucked = false;
          host.render();
        } else if (a.type === "travel" && phase(s, t) !== "endgame") {
          // Keep both sides in view as they come and go.
          host.fit([positionOf(s, "hider", t).pos, ...a.trip.legs.flatMap((l) => l.path)], 800);
        }
    // A hider still between zones when the Move time runs out settles at the nearest station.
    if (s.hider.moving && !s.hider.zone && t >= s.hider.moving.until) {
      const z = nearestStation(positionOf(s, "hider", t).pos);
      if (z) dispatch({ type: "moveDone", zone: z }, "system");
    }
    // Lock a human hider's zone when the hiding period ends.
    if (!s.hider.zone && !s.hider.moving && t >= hideEnd(game.config) && game.config.hider === "human") {
      const z = nearestStation(positionOf(s, "hider", hideEnd(game.config)).pos);
      if (z && dispatch({ type: "lockZone", zone: z }, "system") === null && hiding()) {
        goTo = null;
        showHider();
        host.render();
      }
    }
    const ph = phase(s, t);
    const seeker = positionOf(s, "seeker", t);
    const walked = s.seeker.trip && from < s.seeker.trip.arrive ? s.seeker.trip : null;
    if (
      ph === "seeking" &&
      s.hider.zone &&
      ((!seeker.riding && haversine(seeker.pos, s.hider.zone) <= zoneRadiusM(s)) || (walked && passesWithin(walked, s.hider.zone, from, t, zoneRadiusM(s))))
    )
      dispatch({ type: "endgame" }, "system");
    if (ph === "endgame" || ph === "seeking") {
      const hider = positionOf(s, "hider", t).pos;
      const trip = s.seeker.trip;
      // Everywhere walked since the last tick counts, however fast the clock runs.
      const met = trip && from < trip.arrive ? passesWithin(trip, hider, from, t, game.config.foundRadiusM) : null;
      if (met) dispatch({ type: "search", pos: met }, "seeker");
      else if (!seeker.riding && haversine(seeker.pos, hider) <= game.config.foundRadiusM) dispatch({ type: "search", pos: seeker.pos }, "seeker");
      // Against the computer, stopping in the zone is a look around: the answer is how warm you are.
      else if (solo() && ph === "endgame" && trip && t >= trip.arrive && !s.searches.some((x) => x.at >= trip.arrive))
        dispatch({ type: "search", pos: seeker.pos }, "seeker");
      if (s.foundAt !== undefined) return;
    }
    for (const tr of trapsReached(s, t)) if (dispatch({ type: "springTrap", card: tr.card }, "system")) break;
    for (const c of railDue(s, t)) if (dispatch({ type: "railStop", card: c.card }, "system")) break;
    // Re-render the panel when something visible changes on its own.
    const q = openQuestion(s);
    const sig = [ph, hiding() ? Math.round(haversine(seeker.pos, positionOf(s, "hider", t).pos) / (MILE_M / 4)) : "", seeker.line, positionOf(s, "hider", t).line, activeCurses(s, t).length, s.frozenUntil !== undefined && t < s.frozenUntil, q?.id, q?.status, q?.deadline !== undefined && t > q.deadline, s.seeker.trip && t >= s.seeker.trip.arrive, s.hider.trip && t >= s.hider.trip.arrive].join("|");
    if (sig !== lastSig) {
      lastSig = sig;
      host.render();
    }
  }
  // Ten times a second while the clock runs fast, so nothing overshoots.
  let beat = 0;
  setInterval(() => {
    if (s?.clock.until !== undefined || beat++ % 5 === 0) tick();
  }, 100);

  /** The computer can't answer because the places it asks about never loaded. */
  function placesMissing(q: SimQuestion): boolean {
    try {
      if (q.question) computeAnswer(s!, q.question, now(), app().sets);
      return false;
    } catch {
      return true;
    }
  }

  /** The computer's answer couldn't be looked up: try three times, then give the question back. */
  function giveBack(q: SimQuestion, now = false) {
    if (photoTries.qid !== q.id) photoTries = { qid: q.id, n: 0 };
    if (++photoTries.n < 3 && !now) return;
    dispatch({ type: "void", qid: q.id }, "system");
  }

  /** The Fortuna choice for an answer a person sends, used once. */
  function rollIt(): boolean | undefined {
    const on = gambleOn !== null && gambleOn === openQuestion(s!)?.id && game?.config.hider === "human" && activeCurses(s!, now()).some((c) => c.key === FORTUNA);
    gambleOn = null;
    return on || undefined;
  }

  async function answerWeather(q: SimQuestion): Promise<boolean> {
    if (!s || q.question?.type !== "weather") return false;
    const metric = WEATHER_METRICS.find((m) => m.key === (q.question as { metric: string }).metric)!;
    const pos = positionOf(s, "hider", now()).pos;
    try {
      const [v] = await fetchWeather([pos], metric);
      if (!Number.isFinite(v)) throw new Error("no reading");
      const seekerValue = (q.question as { seekerValue: number }).seekerValue;
      dispatch({ type: "answer", qid: q.id, answer: v > seekerValue ? "higher" : "lower", hiderValue: v, gamble: rollIt() }, "hider");
      return true;
    } catch (e) {
      if (game?.config.hider === "human") host.setStatus(`Couldn't get the weather: ${(e as Error).message}`, true);
      return false;
    }
  }

  /**
   * Find a photo that answers a photo question from where the hider is:
   * one matching the prompt from Wikimedia Commons, or failing that any
   * photo nearby. Expert Mode's random location rolls a spot first.
   */
  async function autoPhoto(q: SimQuestion, forComputer: boolean): Promise<{ photo: PhotoAnswer; none?: boolean }> {
    if (!s || !game) return { photo: {} };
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
        return { photo: {
          image,
          note: `${rolled}${who} is a geotagged photo from Wikimedia Commons ${p.matched ? `that matches "${prompt}"` : `(none matched "${prompt}", so the nearest photo)`}, about ${formatDistance(p.distM)} from the hider.`,
          credit: { title: p.title, url: p.page, author: p.author, license: p.license },
        } };
      return { none: !p, photo: { note: p
          ? `${rolled}Couldn't download a photo from near the hider.`
          : `${rolled}There are no geotagged photos near the hider on Wikimedia Commons.` } };
    } catch (e) {
      return { photo: { note: `${rolled}Couldn't fetch a nearby photo (${(e as Error).message}).` } };
    }
  }

  async function answerPhotoForComputer(q: SimQuestion) {
    const { photo, none } = await autoPhoto(q, true);
    if (photo.image) dispatch({ type: "answer", qid: q.id, answer: null, photo }, "hider");
    else giveBack(q, none);
  }

  // -------------------------------------------------------------- start

  async function startGame() {
    const st = app();
    const set = st.settings;
    if (!set.origin) return host.setStatus("Choose where to play first", true);
    if (starting) return;
    // A day that has gone has no timetable to fetch.
    const today = new Date().toLocaleDateString("en-CA");
    if (set.date < today && !(st.feed && !st.feedArea)) host.update({ date: nextWeekday(today) });
    starting = true;
    host.render();
    let ok = false;
    try {
      ok = await host.calculate();
    } catch (e) {
      host.setStatus(`Could not set up the game: ${(e as Error).message}`, true);
    } finally {
      starting = false;
    }
    if (!ok || !zones().length) return host.render();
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
      hider: newMode === "seek" ? "computer" : "human",
      seeker: newMode === "hide" ? "computer" : undefined,
      foundRadiusM: 30,
      walk: host.walkOpts(),
      expansion1: newExpansion || undefined,
      deck: set.ruleset === "expert" && newExpertDeck ? expertDeck().map((c) => c.id) : undefined,
    };
    game = { config, actions: [] };
    setView(newMode === "hide" ? "hider" : "seeker");
    grid = null;
    resetPlay(true);
    save();
    rebuild();
    send({ type: "game", game });
    host.setStatus("");
    host.render();
    fitPossible();
  }

  // -------------------------------------------------------------- start screen

  const CITIES: { name: string; at: LatLon; note?: string }[] = [
    { name: "London", at: { lat: 51.508, lon: -0.1281 } },
    { name: "Manchester", at: { lat: 53.4808, lon: -2.2369 } },
    { name: "Birmingham", at: { lat: 52.4778, lon: -1.8985 } },
    { name: "Leeds", at: { lat: 53.7952, lon: -1.5476 } },
    { name: "Liverpool", at: { lat: 53.4073, lon: -2.9779 } },
    { name: "Newcastle", at: { lat: 54.9686, lon: -1.6174 } },
    { name: "Bristol", at: { lat: 51.4545, lon: -2.5879 } },
    { name: "Sheffield", at: { lat: 53.3783, lon: -1.4622 } },
    { name: "Glasgow", at: { lat: 55.8592, lon: -4.2576 }, note: "Trains only" },
  ];
  const SIZES: { size: GameSize; name: string; blurb: string }[] = [
    { size: "small", name: "Small", blurb: "30 min to hide" },
    { size: "medium", name: "Medium", blurb: "1 hour to hide" },
    { size: "large", name: "Large", blurb: "3 hours to hide" },
  ];

  /** One big choice on the start screen. */
  const tile = (o: { on: boolean; title: string; sub?: string; svg?: string; cls?: string; onclick: () => void; disabled?: boolean }) =>
    el(
      "button",
      { class: `choice ${o.cls ?? ""}${o.on ? " on" : ""}`, "aria-pressed": String(o.on), onclick: o.onclick, disabled: o.disabled },
      o.svg ? icon(o.svg) : null,
      el("strong", {}, o.title),
      o.sub ? el("span", {}, o.sub) : null,
    );

  /** Ten o'clock on the next normal weekday, when plenty is running. */
  const morning = () => ({ date: nextWeekday(new Date().toLocaleDateString("en-CA")), time: "10:00" });

  const sameSpot = (a: LatLon | null, b: LatLon) => !!a && haversine(a, b) < 50;

  function startScreen(): HTMLElement {
    const st = app();
    const set = st.settings;
    const city = CITIES.find((c) => sameSpot(set.origin, c.at));
    const choose = (patch: Partial<AppState["settings"]>) => {
      host.update(patch);
      host.render();
    };
    // The server's timetables cover Great Britain; without them a loaded one is needed.
    const noTimetable = !st.serverTimetables && !st.feed;
    const customStart = !!set.origin && !city;
    const day = new Date(`${set.date}T12:00:00`);
    const when = Number.isNaN(day.getTime()) ? set.date : day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    return el(
      "div",
      { class: "start" },
      noTimetable
        ? el("div", { class: "card banner" }, el("strong", {}, "Load a timetable first"), el("div", { class: "muted" }, "This copy of the app can't fetch timetables by itself. Open Advanced setup below and choose a GTFS zip."))
        : null,
      el("h3", {}, "Where?"),
      st.serverTimetables
        ? el(
            "div",
            { class: "choices three" },
            CITIES.map((c) =>
              tile({ on: c === city, title: c.name, sub: c.note, onclick: () => (host.look(c.at, 11), choose({ origin: c.at, zoneStations: "non-bus", ...morning() })) }),
            ),
          )
        : null,
      el(
        "div",
        { class: "choices two", style: "margin-top:8px" },
        tile({ on: false, title: "Where I am", svg: ICONS.locate, cls: "slim", onclick: () => host.locate((p) => (host.look(p, 12), choose({ origin: p }))) }),
        tile({
          on: customStart,
          title: customStart ? "Your spot" : "Pick on the map",
          svg: ICONS.pin,
          cls: "slim",
          onclick: () => host.pick("Tap the map where the game starts", (p) => choose({ origin: p, ...morning() })),
        }),
      ),
      el("h3", {}, "Who hides?"),
      el(
        "div",
        { class: "choices three" },
        tile({ on: newMode === "hide", title: "You", sub: "The computer hunts you", svg: ICONS.hide, cls: "tall", onclick: () => ((newMode = "hide"), host.render()) }),
        tile({ on: newMode === "seek", title: "Computer", sub: "You hunt it down", svg: ICONS.seek, cls: "tall", onclick: () => ((newMode = "seek"), host.render()) }),
        tile({ on: newMode === "two", title: "A friend", sub: "Two players, two windows", svg: ICONS.people, cls: "tall", onclick: () => ((newMode = "two"), host.render()) }),
      ),
      el("h3", {}, "How big?"),
      el(
        "div",
        { class: "choices three" },
        SIZES.map((z) =>
          tile({
            on: set.size === z.size,
            title: z.name,
            sub: z.blurb,
            onclick: () => choose({ size: z.size, hidingMin: PRESETS[z.size].hidingPeriodMin, zoneRadiusM: PRESETS[z.size].zoneRadiusM }),
          }),
        ),
      ),
      el("h3", {}, "Which cards?"),
      el(
        "div",
        { class: "choices two" },
        tile({ on: set.ruleset === "standard", title: "Home game", svg: ICONS.cards, onclick: () => choose({ ruleset: "standard" }) }),
        tile({ on: set.ruleset === "expert", title: "Expert Mode", sub: "Season 20", svg: ICONS.curse, onclick: () => choose({ ruleset: "expert" }) }),
      ),
      el(
        "label",
        { class: "check" },
        el("input", {
          type: "checkbox",
          checked: newExpansion,
          onchange: (e: Event) => saveJson("expansion1", (newExpansion = (e.target as HTMLInputElement).checked)),
        }),
        el("span", {}, "Shuffle in Expansion Pack Vol. 1 (80 more cards)"),
      ),
      set.ruleset === "expert" ? expertDeckChoice() : null,
      el(
        "div",
        { class: "startbar" },
        el("button", { class: "accent wide big", onclick: () => void startGame(), disabled: !set.origin || noTimetable || starting }, icon(ICONS.go), "Start the game"),
        el("div", { class: "muted", style: "text-align:center" }, set.origin ? `${city?.name ?? "Your spot"}, ${when} at ${set.time}. Change the day in Advanced setup.` : "Choose where to play first."),
      ),
      el(
        "details",
        {},
        el("summary", { class: "muted" }, "Join a game from another device"),
        el("div", { class: "muted" }, "A game started in another tab or window of this browser joins by itself. From another device, paste its game code:"),
        el(
          "textarea",
          { rows: 3, style: "width:100%", placeholder: "HS1:...", "aria-label": "Game code", oninput: (e: Event) => (importText = (e.target as HTMLTextAreaElement).value) },
          importText,
        ),
        el(
          "button",
          {
            onclick: () => {
              try {
                void adopt(decodeGame(importText), "Game loaded from code.");
              } catch (e) {
                host.setStatus((e as Error).message, true);
              }
            },
          },
          "Load game code",
        ),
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

  // -------------------------------------------------------------- pop-ups

  /** Something the seekers should see at once, shown one at a time. */
  type Moment = { k: "answer"; qid: string } | { k: "curse"; card: number; castAt: number } | { k: "endgame" };
  let moments: Moment[] = [];
  /** Shown already, or from before this page opened. */
  let shown = new Set<string>();
  const momentKey = (m: Moment) => (m.k === "answer" ? `a:${m.qid}` : m.k === "curse" ? `c:${m.card}:${m.castAt}` : "endgame");
  /** Zones left before and after each answer. */
  const narrowed = new Map<string, { before: number; after: number }>();
  let introDone = true;
  let resultSeen = false;
  let drawLater = false;
  /** A curse opened from its small card. */
  let openCurse: { card: number; castAt: number } | null = null;
  /** An answered question opened from the Answers tab. */
  let openAnswer: string | null = null;

  function currentMoments(): Moment[] {
    if (!s) return [];
    const out: { at: number; m: Moment }[] = [];
    for (const q of s.questions)
      if (q.status !== "pending" && q.status !== "travelling") out.push({ at: q.answeredAt ?? q.askedAt, m: { k: "answer", qid: q.id } });
    for (const c of s.curses) out.push({ at: c.castAt, m: { k: "curse", card: c.card, castAt: c.castAt } });
    if (s.endgameAt !== undefined) out.push({ at: s.endgameAt, m: { k: "endgame" } });
    return out.sort((a, b) => a.at - b.at).map((x) => x.m);
  }

  /** Queue what just happened for the seekers. On the hider's side it waits until they swap. */
  function noteMoments() {
    for (const m of currentMoments()) {
      const key = momentKey(m);
      if (shown.has(key)) continue;
      shown.add(key);
      if (s!.foundAt === undefined) moments.push(m);
    }
    if (s?.foundAt !== undefined) moments = [];
  }

  /** Start from a clean slate: nothing that already happened pops up. */
  function resetPlay(fresh: boolean) {
    // Alone, there is only one side to play.
    if (solo()) view = hiding() ? "hider" : "seeker";
    seekers = new ComputerSeeker();
    seekersRestUntil = 0;
    moments = [];
    narrowed.clear();
    shown = new Set(fresh ? [] : currentMoments().map(momentKey));
    introDone = !fresh;
    resultSeen = false;
    drawLater = false;
    openAnswer = null;
    openCurse = null;
    goTo = null;
    lastT = null;
    askCategory = "";
    askTemplate = "";
    tab = "main";
    focus = null;
    selected.clear();
    keepSel = new Set();
    banPick = null;
    pickFor = null;
    photoDraft = {};
    photoTries = { qid: "", n: 0 };
  }

  const modalCard = (key: string, title: string, body: (HTMLElement | null)[], close?: () => void, cls = "") =>
    el(
      "div",
      { class: "veil", "data-key": key, onclick: (e: Event) => close && e.target === e.currentTarget && close() },
      el(
        "div",
        { class: `popup ${cls}`, role: "dialog", "aria-modal": "true", "aria-label": title, tabindex: "-1" },
        close ? el("button", { class: "x", "aria-label": "Close", onclick: close }, icon(ICONS.close)) : null,
        body,
      ),
    );

  /** The pop-up on top of the map now, if any. */
  function popup(): HTMLElement | null {
    if (starting)
      return modalCard("loading", "Setting up", [
        el("div", { class: "spinner", "aria-hidden": "true" }),
        el("h2", { class: "head" }, "Setting up your game"),
        el("div", { class: "js-status muted" }, app().status),
        el("div", { class: "muted" }, "The first game in a new area downloads its timetable, a few hundred MB, which can take a few minutes. After that it starts in seconds."),
      ]);
    if (!game || !s) return null;
    const t = now();
    const ph = phase(s, t);
    if (ph === "found" && !resultSeen) return resultPopup();
    if (!introDone && ph === "hiding") return introPopup();
    if (openCurse) {
      const c = openCurse;
      if (s.curses.some((x) => x.card === c.card && x.castAt === c.castAt)) return cursePopup(c.card, c.castAt, () => ((openCurse = null), host.render()), false);
      openCurse = null;
    }
    if (openAnswer) {
      const q = s.questions.find((x) => x.id === openAnswer);
      if (q) return answerPopup(q, () => ((openAnswer = null), host.render()));
      openAnswer = null;
    }
    if (view === "seeker") {
      const m = moments[0];
      if (!m) return null;
      const next = () => {
        moments.shift();
        if (m.k === "answer") fitPossible();
        if (m.k === "endgame") host.fit([positionOf(s!, "seeker", now()).pos], zoneRadiusM(s!) * 1.3);
        host.render();
      };
      if (m.k === "answer") return answerPopup(s.questions.find((q) => q.id === m.qid)!, next);
      if (m.k === "curse") return cursePopup(m.card, m.castAt, next);
      return modalCard("endgame", "Endgame", [
        el("div", { class: "hero-icon", style: `--cat:${COLORS.hider}` }, icon(ICONS.target)),
        el("h2", { class: "head" }, "You're in the hider's zone!"),
        el("p", {}, `They can't leave now. Tap the map to walk around: you win when you get within ${game.config.foundRadiusM} m of them.`),
        solo() ? el("p", {}, "Each time you stop, you'll hear if you're cold, warm, hot or boiling.") : null,
        el("button", { class: "accent wide big", onclick: next }, "Find them"),
      ]);
    }
    if (game.config.hider !== "human") return null;
    if (hiding()) {
      const m = moments.find((x) => x.k === "endgame");
      moments = m ? [m] : [];
      if (m)
        return modalCard("endgame", "Endgame", [
          el("div", { class: "hero-icon", style: `--cat:${COLORS.hider}` }, icon(ICONS.target)),
          el("h2", { class: "head" }, "They're in your zone!"),
          el("p", {}, `You can't move now. They're searching on foot, and get you when they come within ${game.config.foundRadiusM} m.`),
          el("button", { class: "accent wide big", onclick: () => ((moments = []), showHider(400), host.render()) }, "Hold your breath"),
        ]);
    }
    const pickers = banPicker() ?? castPicker() ?? prophetPicker();
    if (pickers) return modalCard("picker", "Choose", [pickers], undefined, "wide");
    if (s.hider.pendingDraws.length && !drawLater) return drawPopup();
    if (focus !== null && s.hider.hand.includes(focus)) return cardPopup(focus);
    return null;
  }

  function introPopup(): HTMLElement {
    const mins = game!.config.hidingMin;
    const steps = (list: [string, string, string][]) =>
      el("div", { class: "steps3" }, list.map(([svg, head, text]) => el("div", {}, icon(svg), el("strong", {}, head), el("span", {}, text))));
    const go = (fn?: () => void) => () => {
      introDone = true;
      fn?.();
      host.render();
    };
    if (hiding())
      return modalCard("intro", "How to play", [
        el("h2", { class: "head" }, "Hide from the computer"),
        steps([
          [ICONS.pin, "Run", `Tap the map to travel. You have ${mins} minutes to hide.`],
          [ICONS.cards, "Answer", "Every answer helps them, but earns you cards."],
          [ICONS.curse, "Survive", "Play curses to slow them down. Last as long as you can."],
        ]),
        el("p", { class: "muted" }, "The clock waits while you decide. It only runs while you travel and while they hunt."),
        el("button", { class: "accent wide big", onclick: go() }, icon(ICONS.go), "Start running"),
      ]);
    if (solo())
      return modalCard("intro", "How to play", [
        el("h2", { class: "head" }, "Find the hider"),
        steps([
          [ICONS.cards, "Ask", "Play question cards. Every answer shrinks the green area."],
          [ICONS.pin, "Travel", "Tap the map to go there on real trains, trams and buses."],
          [ICONS.target, "Find", "Get into their zone, then get close to win."],
        ]),
        el("p", { class: "muted" }, `The hider gets ${mins} minutes to run first. Then every minute counts.`),
        el("button", { class: "accent wide big", onclick: go(startHunt) }, icon(ICONS.skip), "Start the hunt"),
      ]);
    const as = (v: View) =>
      go(() => {
        setView(v);
        setClock({ paused: false });
      });
    return modalCard("intro", "Choose your side", [
      el("h2", { class: "head" }, "Which side are you?"),
      el(
        "div",
        { class: "choices two" },
        tile({ on: false, title: "Hider", sub: `You get ${mins} minutes to run`, svg: ICONS.hide, cls: "tall", onclick: as("hider") }),
        tile({ on: false, title: "Seekers", sub: "You hunt them down", svg: ICONS.seek, cls: "tall", onclick: as("seeker") }),
      ),
      el("p", { class: "muted" }, "Open this page in a second window for the other player, or send them the game code from More. You can swap sides at the top of the screen."),
    ]);
  }

  /** What an answer means, in a sentence. */
  function answerMeaning(q: SimQuestion): string {
    if (q.status === "vetoed") return view === "hider" ? "You gave no answer, and they can't ask it again." : "You get no answer, and you can't ask it again.";
    if (q.status === "randomized") return view === "hider" ? "You swapped it for another question." : "They swapped it for another question, and will answer that instead.";
    if (q.status === "void") return "The app couldn't find an answer online, so it doesn't count. Ask it again or pick another.";
    const yes = isPositive(q.answer);
    const w = questionWords(q);
    const thing = w.big.toLowerCase();
    const qq = q.question;
    // Said to whoever is reading: the hider's own answers come back to them too.
    const me = view === "hider";
    const [hider, is, has, they] = me ? ["You", "are", "Your", "the seekers"] : ["The hider", "is", "The hider's", "you"];
    switch (q.category) {
      case "radar":
        return `${hider} ${is} ${yes ? "within" : "more than"} ${w.big} ${yes ? "of" : "from"} where ${they} asked.`;
      case "thermometer":
        return `${hider} ${is} nearer to where ${they} ${yes ? "finished" : "started"}.`;
      case "measuring":
        return `${hider} ${is} ${yes ? "closer to" : "further from"} ${/^[aeiou]/.test(thing) ? "an" : "a"} ${thing} than ${they} were.`;
      case "matching":
        return q.template.endsWith(":name-length") ? `${has} station name is ${yes ? "the same" : "a different"} length.` : `${has} nearest ${thing} is ${yes ? "the same as" : "different from"} ${me ? "theirs" : "yours"}.`;
      case "transit-line":
        return `${qq?.type === "transit-line" ? qq.routeName : me ? "Their line" : "Your line"} ${yes ? "stops" : "doesn't stop"} at ${me ? "your" : "the hider's"} station.`;
      case "weather":
        return `${has} reading is ${yes ? "higher" : "lower"} than ${me ? "theirs" : "yours"}${qq?.type === "weather" ? ` (${qq.seekerValue})` : ""}.`;
      case "tentacles":
        return q.answer === null ? `${hider} ${me ? "aren't" : "isn't"} in reach of ${me ? "their" : "your"} tentacles.` : `That's the ${thing} ${me ? "you are" : "the hider is"} nearest to.`;
      default:
        return "";
    }
  }

  const answerName = (q: SimQuestion) => {
    const qq = q.question;
    return qq?.type === "tentacles" ? app().sets.get(qq.subject)?.features.find((f) => f.id === q.answer)?.name : undefined;
  };
  const headline = (q: SimQuestion) =>
    q.status === "vetoed" ? "Vetoed!" : q.status === "randomized" ? "Swapped!" : q.status === "void" ? "No answer" : q.category === "photo" ? "Photo in!" : answerWord(q, answerName(q));
  const mood = (q: SimQuestion) => (q.status !== "answered" ? "none" : q.category === "photo" ? "photo" : q.category === "tentacles" ? (q.answer === null ? "no" : "yes") : isPositive(q.answer) ? "yes" : "no");

  function answerPopup(q: SimQuestion, close: () => void): HTMLElement {
    const c = categoryStyle(q.category);
    const w = questionWords(q);
    const n = narrowed.get(q.id);
    return modalCard(
      `answer:${q.id}`,
      `Answer: ${headline(q)}`,
      [
        el("div", { class: "asked", style: `--cat:${c.color}` }, icon(c.icon), el("span", {}, `${c.label}${q.category === "transit-line" ? "" : `: ${w.big}`}`)),
        el("div", { class: `answer ${mood(q)}` }, headline(q)),
        q.photoAnswer ? photoView(q.photoAnswer) : el("p", {}, answerMeaning(q)),
        q.doubtful ? el("p", { class: "muted" }, "Careful: this could be the Trickster's lie, so the map hasn't changed.") : null,
        n && q.status === "answered" && q.category !== "photo" && !q.doubtful
          ? el(
              "div",
              { class: "shrink" },
              el("div", { class: "nums" }, el("span", {}, String(n.before)), icon(ICONS.go), el("strong", {}, String(n.after)), el("span", {}, "places left")),
              el("div", { class: "meter" }, el("i", { style: `width:${n.before ? Math.max(1, (100 * n.after) / n.before) : 0}%` })),
            )
          : null,
        el("button", { class: "primary wide big", onclick: close }, "Got it"),
      ],
      close,
    );
  }

  function cursePopup(card: number, castAt: number, next: () => void, news = true): HTMLElement | null {
    const c = s!.curses.find((x) => x.card === card && x.castAt === castAt);
    if (!c) return (moments.shift(), popup());
    return modalCard(
      `curse:${card}:${castAt}`,
      "You've been cursed",
      [
        news ? el("h2", { class: "head cursed" }, "You've been cursed!") : null,
        curseFace(c),
        curseOf(c).ruling ? el("p", { class: "muted" }, curseOf(c).ruling) : null,
        el("p", { class: "state" }, curseState(c)),
        el("button", { class: "primary wide big", onclick: next }, "Got it"),
      ],
      next,
    );
  }

  /** The card a curse was played with; a Duplicate shows the curse it copied. */
  function curseFace(c: CastCurse, onclick?: () => void): HTMLElement {
    const id = cardType(c.card).key === c.key ? c.card : (s!.discardPile.concat(s!.hider.hand, s!.deck).find((x) => cardType(x).key === c.key) ?? c.card);
    return cardFace(id, { size: game!.config.size, full: !onclick, onclick });
  }

  function drawPopup(): HTMLElement {
    const size = game!.config.size;
    const d = s!.hider.pendingDraws[0];
    for (const c of [...keepSel]) if (!d.cards.includes(c)) keepSel.delete(c);
    const drawKey = d.cards.join(",");
    const flip = !seenDraws.has(drawKey);
    seenDraws.add(drawKey);
    const all = d.keep === d.cards.length;
    const watch = hasPocketwatch(s!);
    return modalCard(
      `draw:${drawKey}`,
      "New cards",
      [
        el("h2", { class: "head" }, all ? `You drew ${d.cards.length === 1 ? "a card" : `${d.cards.length} cards`}` : `Keep ${d.keep === 1 ? "one card" : `${d.keep} cards`}`),
        watch && !all ? el("p", { class: "muted" }, "All the time bonuses you keep count as one (Pocketwatch).") : null,
        el(
          "div",
          { class: "cards big", "data-scroll": "draw" },
          d.cards.map((id) =>
            cardFace(id, {
              size,
              full: true,
              flip,
              selected: keepSel.has(id) || all,
              badge: keepSel.has(id) || all ? "Keep" : undefined,
              onclick: all
                ? undefined
                : () => {
                    if (keepSel.has(id)) keepSel.delete(id);
                    else {
                      // Over the number to keep: the first one tapped gives way (with the Pocketwatch, one that isn't a time bonus).
                      while (keepSel.size && keepSlots(s!, [...keepSel, id]) > d.keep) {
                        const kept = [...keepSel];
                        keepSel.delete((watch ? kept.find((c) => cardType(c).kind !== "time") : undefined) ?? kept[0]);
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
            class: "accent wide big",
            disabled: !all && keepError(s!, [...keepSel]) !== null,
            onclick: () => {
              const keep = all ? d.cards : [...keepSel];
              if (dispatch({ type: "keep", cards: keep }, "hider") === null) ((keepSel = new Set()), host.render());
            },
          },
          all ? "Add to my hand" : keepSel.size ? `Keep ${keepSel.size}` : "Tap a card to keep it",
        ),
        el("button", { class: "link", onclick: () => ((drawLater = true), host.render()) }, "Decide later"),
      ],
      undefined,
      "wide",
    );
  }

  /** A card from the hand, full size, with what playing it needs and the buttons. */
  function cardPopup(id: number): HTMLElement {
    const size = game!.config.size;
    const c = cardType(id);
    const hand = s!.hider.hand;
    for (const x of [...selected]) if (!hand.includes(x) || x === id) selected.delete(x);
    const others = [...selected];
    const needs = playNeeds(id, size, others);
    const onQuestion = c.key === POWERUPS.veto || c.key === POWERUPS.randomize;
    const playable = c.kind === "curse" || c.key === TIME_TRAP || (c.kind === "powerup" && !onQuestion);
    const progress = needs?.progress?.(others);
    const ready = !needs || (others.length >= needs.n && (!progress || progress.done));
    const discardMe = c.curse && costsCards(c.curse.cost) ? hand.find((x) => x !== id && cardType(x).key === DISCARD_ME) : undefined;
    const close = () => {
      focus = null;
      selected.clear();
      host.render();
    };
    const done = () => {
      selected.clear();
      focus = null;
    };
    const play = (payWith?: number) => {
      const dup = c.key === POWERUPS.duplicate;
      const as = dup ? others[0] : undefined;
      const effect = as !== undefined ? cardType(as) : c;
      const discard = payWith !== undefined ? [payWith] : dup ? others.slice(1) : others;
      if (effect.key === "curse-drained-brain") {
        banPick = { card: id, as, discard: payWith !== undefined ? [payWith] : undefined, picks: {} };
        return host.render();
      }
      if (["curse-gilded-inquiry", "curse-empty-mind", CONNOISSEUR].includes(effect.key)) {
        pickFor = { card: id, as, discard, key: effect.key, cards: [], template: "" };
        return host.render();
      }
      if (effect.key === TIME_TRAP) {
        done();
        host.render();
        host.pick("Tap the station to trap", (p) => {
          const zone = nearestStation(p);
          if (zone) dispatch({ type: "play", card: id, as, zone, stops: stationStops(app().feed!, zone.station) }, "hider");
        });
        return;
      }
      const body: ActionBody = dup && payWith === undefined ? { type: "play", card: id, as, discard } : { type: "play", card: id, discard };
      if (dispatch(body, "hider") === null) (done(), host.render());
    };
    const hint =
      c.kind === "time"
        ? "Hold on to it: it counts only while it's in your hand."
        : onQuestion
          ? "Save it for a question: you can play it when the seekers ask one."
          : needs && needs.n > 0
            ? `Choose ${needs.what} (${progress?.text ?? `${Math.min(others.length, needs.n)} of ${needs.n}`})`
            : needs
              ? needs.what
              : c.curse?.cost.kind === "discardHand"
                ? "Casting it discards the rest of your hand."
                : "";
    const pickable = needs && needs.n > 0 ? hand.filter((x) => x !== id && (selected.has(x) || !needs.filter || needs.filter(x))) : [];
    return modalCard(
      `card:${id}`,
      c.name,
      [
        cardFace(id, { size, full: true }),
        hint ? el("p", { class: "state" }, hint) : null,
        hiding() && COMPUTER_IGNORES.has(c.key) ? el("p", { class: "warnline" }, "This one does nothing to the computer. Pay a cost with it, or throw it away.") : null,
        needs && needs.n > 0
          ? pickable.length
            ? el(
                "div",
                { class: "cards", "data-scroll": "pay" },
                pickable.map((x) =>
                  cardFace(x, {
                    size,
                    selected: selected.has(x),
                    badge: selected.has(x) ? (c.key === POWERUPS.duplicate && others[0] === x ? "Copy" : "Pay") : undefined,
                    onclick: () => (selected.has(x) ? selected.delete(x) : selected.add(x), host.render()),
                  }),
                ),
              )
            : el("p", { class: "muted" }, "You have no card that fits yet.")
          : null,
        el(
          "div",
          { class: "row" },
          playable ? el("button", { class: "accent big", disabled: !ready, onclick: () => play() }, c.kind === "curse" ? "Cast it" : c.key === TIME_TRAP ? "Place it" : "Play it") : null,
          discardMe !== undefined ? el("button", { class: "big", onclick: () => play(discardMe) }, "Pay with Discard Me") : null,
          el("button", { class: "big", onclick: () => dispatch({ type: "discard", cards: [id] }, "hider") === null && close() }, "Throw away"),
        ),
      ],
      close,
    );
  }

  function resultPopup(): HTMLElement {
    const hidden = hiddenSeconds(s!, s!.foundAt!);
    const bonus = Math.round(totalBonusMin(s!, s!.foundAt!));
    const parts = [
      curseBonusMin(s!) ? `${Math.round(curseBonusMin(s!))} from curses` : "",
      trapBonusMin(s!) ? `${trapBonusMin(s!)} from Time Traps` : "",
    ].filter(Boolean);
    const size = game!.config.size;
    const hand = s!.hider.hand;
    return modalCard(
      "result",
      "Round over",
      [
        el("h2", { class: "head" }, s!.gaveUp ? (hiding() ? "You win! They gave up." : "The hider wins!") : view === "hider" ? "You've been found!" : "You found them!"),
        s!.hider.zone ? el("p", {}, `${view === "hider" ? "You were" : "They were"} hiding at ${plainName(s!.hider.zone.name)}.`) : null,
        el("div", { class: "bigtime" }, formatDuration(hidden + bonus * 60)),
        el("p", { class: "muted" }, `Hidden for ${formatDuration(hidden)}, plus ${bonus} min of bonuses${parts.length ? ` (${parts.join(", ")})` : ""}. ${s!.questions.filter((q) => q.status !== "void").length} questions asked.`),
        hand.length ? el("strong", {}, view === "hider" ? "Your hand" : "The hider's hand") : null,
        hand.length ? el("div", { class: "cards", "data-scroll": "result" }, hand.map((id) => cardFace(id, { size, rolled: rolledMin(s!, id) }))) : null,
        el(
          "div",
          { class: "row" },
          el("button", { class: "accent big", onclick: () => playAgain() }, "Play again"),
          el("button", { class: "big", onclick: () => ((resultSeen = true), showHider(), host.render()) }, "See the map"),
        ),
      ],
      undefined,
      "wide",
    );
  }

  const showHider = (padM = 800) => s?.hider.zone && host.fit([positionOf(s, "hider", now()).pos, positionOf(s, "seeker", now()).pos], padM);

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

  // -------------------------------------------------------------- the clock

  /** One person against the computer, on either side. */
  const solo = () => game?.config.hider === "computer" || hiding();
  /** The person hides and the computer seeks. */
  const hiding = () => game?.config.seeker === "computer";

  /**
   * Against the computer the clock looks after itself: it stops while a
   * pop-up is open, runs at normal speed while the player thinks, and runs
   * fast while they wait for a train or an answer.
   */
  function pace() {
    if (!solo() || !s || s.foundAt !== undefined || !isAutomationHost()) return;
    if (s.clock.held) return;
    // The computer seekers can't move without the timetable, so time mustn't either.
    if (hiding() && !botContext()) return void (s.clock.paused || setClock({ paused: true }));
    if (popup() || (hiding() && goTo) || (!hiding() && phase(s, now()) === "hiding")) {
      if (!s.clock.paused) setClock({ paused: true });
      return;
    }
    const t = now();
    const running = s.clock.paused ? undefined : s.clock.until;
    if (running !== undefined && t >= running) return setClock({ speed: 1, paused: false, at: running });
    const until = hiding() ? hiderWaitsUntil(s, t, seekers.nextAt(s, t)) : waitingUntil(s, t, BOT_ANSWER_DELAY_S);
    if (hiding()) {
      // Everything waits for the hider: where to go, what to answer, which cards to keep.
      if (until === null) return void (s.clock.paused || setClock({ paused: true }));
      // Already running to something no later than this.
      if (running !== undefined && running <= until) return;
      const seconds = Math.min(12, Math.max(1.5, (until - t) / 120));
      return setClock({ speed: Math.max(1, (until - t) / seconds), paused: false, until });
    }
    if (until === null) {
      if (s.clock.paused || s.clock.speed !== 1) setClock({ speed: 1, paused: false });
      return;
    }
    if (running === until) return;
    // Two seconds for an answer, up to eight for a long journey.
    const seconds = Math.min(8, Math.max(2, (until - t) / 300));
    setClock({ speed: Math.max(1, (until - t) / seconds), paused: false, until });
  }

  /** Jump to the next thing that happens, or five minutes on. */
  function skip() {
    // The computer hider sets off on the first tick: never jump before it has.
    tick();
    if (!s || s.foundAt !== undefined || (hiding() && !botContext())) return;
    const t = now();
    let to = nextEvent(s, t, BOT_ANSWER_DELAY_S, view === "hider") ?? t + 300;
    if (hiding()) {
      const next = hiderWaitsUntil(s, t, seekers.nextAt(s, t));
      // In the head start with nowhere left to go, this is the hider saying they're ready.
      if (next !== null) to = next;
      else if (phase(s, t) !== "hiding" && phase(s, t) !== "moving") return;
    }
    setClock({ at: to, paused: false, speed: solo() ? 1 : undefined });
    tick();
  }

  function startHunt() {
    skip();
    fitPossible();
  }

  const mmss = (sec: number) => {
    const m = Math.max(0, Math.ceil(sec / 60));
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  };

  function clockFace(t: number): HTMLElement[] {
    const ph = phase(s!, t);
    const label =
      ph === "hiding" ? "until the hunt" : ph === "found" ? "hidden in total" : ph === "moving" ? "hider moving" : "hidden so far";
    const time = ph === "hiding" ? mmss(hideEnd(game!.config) - t) : ph === "moving" ? mmss((s!.hider.moving?.until ?? t) - t) : formatDuration(hiddenSeconds(s!, t));
    return [el("strong", {}, time), el("span", {}, `${label} · ${formatTime(t)}`)];
  }

  // -------------------------------------------------------------- top of the screen

  function setView(v: View) {
    view = v;
    sessionStorage.setItem("geo-game-helper:sim-view", v);
    tab = "main";
    goTo = null;
    askCategory = "";
    askTemplate = "";
    focus = null;
    // After a long spell as the hider, only the latest news; the rest is under Answers and Curses.
    moments = moments.slice(-3);
  }

  const zonesLeft = () => {
    const f = grid?.zoneAliveFraction();
    return f ? f.reduce((n, x) => n + (x > 0 ? 1 : 0), 0) : 0;
  };

  function hud(): HTMLElement {
    const c = s!.clock;
    const ph = phase(s!, now());
    const over = ph === "found";
    const n = s!.hider.hand.length;
    const paused = solo() ? !!c.held : c.paused;
    return el(
      "div",
      { class: "hud" },
      el(
        "div",
        { class: `hudclock${paused ? " paused" : ""} ${ph}` },
        el("div", { id: "sim-clock", role: "timer" }, ...clockFace(now())),
        over
          ? null
          : el(
              "button",
              {
                "aria-label": paused ? "Start the clock" : "Pause the clock",
                onclick: () => {
                  if (solo()) setClock({ paused: true, held: !s!.clock.held });
                  else setClock({ paused: !c.paused });
                },
              },
              icon(paused ? ICONS.go : ICONS.pause),
            ),
        over || solo()
          ? null
          : el(
              "button",
              { "aria-label": `Clock speed ${c.speed}x, tap to change`, onclick: () => setClock({ speed: SPEEDS[(SPEEDS.findIndex((x) => x === c.speed) + 1) % SPEEDS.length] }) },
              `${Math.round(c.speed)}x`,
            ),
        over ? null : el("button", { "aria-label": "Skip ahead", title: "Skip to the next thing that happens", onclick: skip }, icon(ICONS.skip)),
      ),
      el(
        "div",
        { class: "hudchips" },
        !solo()
          ? el(
              "div",
              { class: "segmented", role: "group", "aria-label": "Playing as" },
              (["hider", "seeker"] as const).map((v) =>
                el("button", { class: view === v ? "active" : "", "aria-pressed": String(view === v), onclick: () => (setView(v), host.render()) }, v === "hider" ? "Hider" : "Seekers"),
              ),
            )
          : null,
        view === "seeker" && grid && !over && ph !== "endgame"
          ? el("button", { class: "hudchip", title: "Show every place left", onclick: () => fitPossible() }, icon(ICONS.pin), el("strong", {}, String(zonesLeft())), el("span", {}, "places left"))
          : null,
        hiding() && s!.hider.zone && grid && !over && ph !== "endgame"
          ? el("button", { class: "hudchip", title: "The green area is where they think you could be", onclick: () => fitPossible() }, icon(ICONS.seek), el("strong", {}, String(zonesLeft())), el("span", {}, "places on their list"))
          : null,
        view === "seeker" && n && !over
          ? el("div", { class: "hudchip", title: `The hider holds ${n} card${n === 1 ? "" : "s"}` }, el("div", { class: "cards fan", "aria-hidden": "true" }, s!.hider.hand.slice(0, 8).map(() => cardBack())), el("span", {}, `Hider holds ${n}`))
          : null,
      ),
      el("div", { class: `toast js-status${app().error ? " error" : ""}`, role: "status" }, app().status),
    );
  }

  // -------------------------------------------------------------- travelling

  /** Where a tap on the map would take you, waiting for a yes. */
  let goTo: { who: Role; pos: LatLon; name: string; trip: Trip } | null = null;

  const canTravel = (who: Role, t: number): string | null => {
    const ph = phase(s!, t);
    if (ph === "found") return "The round is over.";
    if (who === "seeker") {
      if (ph === "hiding") return "Wait for the hider's head start to end.";
      if (ph === "moving") return "The hider is moving: stay where you are for now.";
      if (s!.frozenUntil !== undefined && t < s!.frozenUntil) return `You're frozen until ${formatTime(s!.frozenUntil)} (Curse of the Long Shot).`;
      return null;
    }
    if (ph === "hiding" || ph === "moving") return null;
    if (ph === "endgame" && !s!.hider.untethered) return "It's the endgame: stay still!";
    return "";
  };

  /** A tap on the map while playing: offer to go there. */
  function mapTap(p: LatLon) {
    if (!game || !s || popup()) return;
    const who: Role = view === "hider" ? "hider" : "seeker";
    const t = now();
    const no = canTravel(who, t);
    if (no) return host.setStatus(no, true);
    if (no === "") {
      // Inside the zone, between questions: the hider can shuffle about freely.
      dispatch({ type: "place", who, pos: p }, who);
      return;
    }
    const tt = app().tt;
    if (!tt) return host.setStatus("The timetable isn't loaded in this window yet.", true);
    // A tap near a station means the station, unless zoomed right in.
    let to = p;
    let name = "";
    const at = host.map.latLngToContainerPoint([p.lat, p.lon]);
    const near = nearestStation(p);
    if (near) {
      const px = host.map.latLngToContainerPoint([near.lat, near.lon]).distanceTo(at);
      // Zoomed out, a tap can't mean a street corner.
      if (phase(s, t) !== "endgame" && (px < 26 || host.map.getZoom() < 12)) {
        to = who === "hider" && hiding() ? spotNear(near) : { lat: near.lat, lon: near.lon };
        name = plainName(near.name);
      } else if (haversine(p, near) < 1500) name = `a spot near ${plainName(near.name)}`;
    }
    const trip = planTrip(tt, positionOf(s, who, t).pos, to, t, game.config.walk);
    if (trip.arrive - t > 4 * 3600) return host.setStatus("You can't get there from here today. Try somewhere nearer.", true);
    goTo = { who, pos: to, name: name || "this spot", trip };
    host.setStatus("");
    host.render();
    if (phase(s, t) !== "endgame") host.fit(trip.legs.flatMap((l) => l.path), 300);
  }

  function go() {
    const g = goTo;
    const tt = app().tt;
    if (!g || !s || !game || !tt) return;
    const trip = planTrip(tt, positionOf(s, g.who, now()).pos, g.pos, now(), game.config.walk);
    if (dispatch({ type: "travel", who: g.who, trip }, g.who) !== null) return;
    goTo = null;
    askCategory = "";
    askTemplate = "";
    if (solo()) pace();
    host.render();
  }

  /** "Finsbury Park Underground Station" as people say it. */
  const plainName = (n: string) => n.replace(/ (Underground|DLR|Rail|Railway|Tram|Metrolink)?\s*(Station|Stop)$/i, "") || n;

  /** A journey as a row of coloured chips: walk, line, line, walk. */
  function journey(trip: Trip, t: number): HTMLElement {
    const legs = trip.legs.filter((l) => l.path[l.path.length - 1].t - l.path[0].t >= 30 || l.mode === "ride");
    return el(
      "ol",
      { class: "journey" },
      legs.map((l) => {
        const a = l.path[0].t;
        const b = l.path[l.path.length - 1].t;
        const line = l.mode === "ride" ? lineColor(l.label, l.route !== undefined ? app().feed?.routes[l.route]?.color : undefined) : null;
        return el(
          "li",
          { class: `${l.mode}${t >= b ? " done" : t >= a ? " now" : ""}`, style: line ? `--line-bg:${line.bg};--line-fg:${line.fg}` : undefined, title: `${formatTime(a)} to ${formatTime(b)}` },
          l.mode === "walk" ? el("b", {}, icon(ICONS.walk), mmss(b - a)) : el("b", {}, l.label),
          l.mode === "ride" ? el("span", {}, `to ${plainName(l.to)}`) : null,
        );
      }),
    );
  }

  function goCard(): HTMLElement {
    const g = goTo!;
    const t = now();
    const wait = g.trip.arrive - t;
    const final = phase(s!, t) === "endgame" && g.who === "seeker";
    const by = phase(s!, t) === "hiding" ? hideEnd(game!.config) : phase(s!, t) === "moving" ? s!.hider.moving!.until : Infinity;
    const late = g.who === "hider" && g.trip.arrive > by;
    return el(
      "div",
      { class: "gocard" },
      el("div", { class: "coach" }, el("div", {}, el("strong", {}, final ? "Look here?" : `Go to ${g.name}?`), el("span", {}, `${mmss(wait)}, arriving ${formatTime(g.trip.arrive)}`))),
      late ? el("div", { class: "warnline" }, "You won't get there before the hunt starts. You'd stop at the nearest station when time runs out.") : null,
      journey(g.trip, -Infinity),
      el(
        "div",
        { class: "row" },
        el("button", { class: "accent big", onclick: go }, icon(ICONS.go), final ? "Look here" : "Go"),
        solo()
          ? null
          : el("button", { class: "big", title: "For playing outdoors: put yourself here at once", onclick: () => ((goTo = null), markHere(g.who, g.pos)) }, icon(ICONS.locate), "I'm here now"),
        el("button", { class: "big", onclick: () => ((goTo = null), host.render()) }, "Cancel"),
      ),
    );
  }

  // -------------------------------------------------------------- the dock

  let tab: "main" | "curses" | "answers" | "more" = "main";
  /** Cards tucked away to see more map. */
  let tucked = false;

  interface Coach {
    title: string;
    sub?: string;
    extra?: HTMLElement | null;
    actions?: (HTMLElement | null)[];
  }
  const big = (label: string, onclick: () => void, o: { svg?: string; plain?: boolean; disabled?: boolean } = {}) =>
    el("button", { class: `big${o.plain ? "" : " accent"}`, onclick, disabled: o.disabled }, o.svg ? icon(o.svg) : null, label);

  function stopHere(who: Role) {
    const pos = positionOf(s!, who, now()).pos;
    markHere(who, pos);
    // Stopping is a look around, as arriving is.
    if (solo() && who === "seeker" && phase(s!, now()) === "endgame") dispatch({ type: "search", pos }, "seeker");
  }

  const travelCoach = (who: Role, t: number): Coach | null => {
    const tr = who === "hider" ? s!.hider : s!.seeker;
    if (!tr.trip || t >= tr.trip.arrive) return null;
    const p = positionOf(s!, who, t);
    return {
      title: p.riding ? `On the ${p.line}` : "On your way",
      sub: `Arriving ${formatTime(tr.trip.arrive)}`,
      extra: journey(tr.trip, t),
      actions: [big("Skip there", skip, { svg: ICONS.skip }), p.riding ? null : big("Stop here", () => stopHere(who), { plain: true })],
    };
  };

  /** The one line that says what to do now, for the seekers. */
  function seekerCoach(t: number): Coach {
    const ph = phase(s!, t);
    const q = openQuestion(s!);
    if (ph === "found") return { title: "Round over", sub: s!.hider.zone ? `${view === "hider" ? "You were" : "The hider was"} at ${plainName(s!.hider.zone.name)}.` : undefined, actions: [big("Play again", playAgain), big("See the result", () => ((resultSeen = false), host.render()), { plain: true })] };
    if (ph === "hiding") return { title: "The hider is running", sub: `You can set off at ${formatTime(hideEnd(game!.config))}.`, actions: [big("Skip to the hunt", startHunt, { svg: ICONS.skip })] };
    if (ph === "moving") return { title: "The hider is moving", sub: "Stay where you are until they settle.", actions: [big("Skip ahead", skip, { svg: ICONS.skip })] };
    if (q?.status === "travelling" && q.question?.type === "thermometer") {
      const d = haversine(q.question.from, positionOf(s!, "seeker", t).pos);
      const need = q.distanceM ?? 0;
      const done = d >= need * 0.98;
      const trip = travelCoach("seeker", t);
      return {
        title: done ? "Far enough!" : `Thermometer: travel ${formatDistance(need)}`,
        sub: done ? "Finish here, or carry on for a sharper answer." : trip ? `${formatDistance(d)} so far` : `${formatDistance(d)} so far. Tap the map to travel.`,
        extra: el("div", { class: "meter" }, el("i", { style: `width:${need ? Math.min(100, (100 * d) / need) : 0}%;background:${categoryStyle("thermometer").color}` })),
        actions: [done ? big("Hotter or colder?", () => dispatch({ type: "thermometerEnd", qid: q.id, to: positionOf(s!, "seeker", now()).pos }, "seeker")) : null, trip ? big("Skip there", skip, { svg: ICONS.skip, plain: done }) : null],
      };
    }
    if (q) return { title: "Waiting for the answer", sub: `${questionWords(q).big} · ${categoryStyle(q.category).label}${!solo() && q.deadline !== undefined ? ` · due by ${formatTime(q.deadline)}` : ""}` };
    const trip = travelCoach("seeker", t);
    if (trip) return trip;
    if (s!.frozenUntil !== undefined && t < s!.frozenUntil) return { title: "You're frozen", sub: `Curse of the Long Shot, until ${formatTime(s!.frozenUntil)}. You can still ask questions.`, actions: [big("Skip ahead", skip, { svg: ICONS.skip, plain: true })] };
    const block = blockingCurse(s!, t, "questions");
    if (block && tab === "main") return { title: "A curse stops you asking", sub: "Do what the card says, then mark it done." };
    const item = chosen();
    if (item) {
      const w = questionWords(item);
      const why = whyNot(item, t);
      const split = previewSplit(item);
      return {
        title: w.big,
        sub: why ?? (split ? `Yes leaves ${split.yes} places, no leaves ${split.no}.` : w.text),
        actions: [big(busy ? "Checking..." : "Ask this", () => void ask(item), { disabled: !!why || busy })],
      };
    }
    if (ph === "endgame") {
      const last = solo() ? s!.searches[s!.searches.length - 1] : undefined;
      const h = last ? heat(last.distM) : null;
      return { title: h ? `${HEAT_LABEL[h]}!` : "They're close!", sub: h ? "Tap the map to look somewhere else." : "Tap the map inside the pink ring to look around.", extra: h ? heatBar(h) : null };
    }
    return { title: askCategory ? `Pick a ${CATEGORY_LABEL[askCategory].toLowerCase()} question` : "Ask a question or tap the map to travel", sub: askCategory ? categoryStyle(askCategory).blurb : undefined };
  }

  function hiderCoach(t: number): Coach {
    const ph = phase(s!, t);
    if (ph === "found") return seekerCoach(t);
    if (s!.hider.pendingDraws.length) return { title: "You have new cards", actions: [big("Choose now", () => ((drawLater = false), host.render()), { svg: ICONS.cards })] };
    if (hiding() && !botContext())
      return {
        title: "Waiting for the timetable",
        sub: "The clock is stopped until it has loaded.",
        actions: [big(loadingTimetable ? "Loading..." : "Load it now", loadTimetable, { disabled: loadingTimetable })],
      };
    // Seen from another tab, or with the cards tucked away.
    if (openQuestion(s!)?.status === "pending")
      return { title: "They've asked you a question", sub: hiding() ? "The clock is waiting for your answer." : undefined, actions: [big("Answer it", () => ((tab = "main"), (tucked = false), host.render()), { svg: ICONS.cards })] };
    const over = s!.hider.hand.length - s!.hider.maxHand;
    if (over > 0) return { title: `Too many cards: lose ${over}`, sub: "Tap a card to play it or throw it away." };
    const trip = travelCoach("hider", t);
    if (trip) return trip;
    if (ph === "hiding") {
      const left = mmss(hideEnd(game!.config) - t);
      const away = haversine(positionOf(s!, "hider", t).pos, game!.config.origin) > zoneRadiusM(s!) * 2;
      return {
        title: hiding() && away ? "Hide here, or keep going?" : "Pick your hiding place",
        sub: `${hiding() ? `${left} left. ` : ""}Tap the map to travel. Green is where you can reach by ${formatTime(hideEnd(game!.config))}.`,
        actions: [
          hiding() && !away ? big("Pick for me", surprise, { svg: ICONS.bolt }) : null,
          !hiding() || away ? big(hiding() ? "Hide here" : "I'm hidden", skip, { svg: hiding() ? ICONS.hide : ICONS.skip, plain: !hiding() }) : null,
        ],
      };
    }
    if (ph === "moving")
      return s!.hider.zone
        ? { title: `Settled at ${plainName(s!.hider.zone.name)}`, sub: `The hunt restarts at ${formatTime(s!.hider.moving!.until)}.`, actions: [big("Skip ahead", skip, { svg: ICONS.skip, plain: true })] }
        : {
            title: "Move to a new hiding place",
            sub: `Tap the map to travel. You have until ${formatTime(s!.hider.moving!.until)}.`,
            actions: [
              big("Settle here", () => {
                const st = nearestStation(positionOf(s!, "hider", now()).pos);
                if (st) dispatch({ type: "moveDone", zone: st }, "hider");
              }),
            ],
          };
    if (ph === "endgame") {
      const last = hiding() ? s!.searches[s!.searches.length - 1] : undefined;
      const h = last ? heat(last.distM) : null;
      return { title: "They're in your zone. Stay still!", sub: h ? `Their last look was ${HEAT_LABEL[h].toLowerCase()}.` : "Play your cards while you can.", extra: h ? heatBar(h) : null };
    }
    const q = openQuestion(s!);
    if (q?.status === "travelling" && !hiding()) return { title: "The seekers are doing a thermometer", sub: "You'll get a question when they stop." };
    if (hiding()) return seekersNews(t);
    return { title: `Hiding at ${s!.hider.zone ? plainName(s!.hider.zone.name) : "your station"}`, sub: "Sit tight. Tap a card to play it, or the map to shift about in your zone." };
  }

  let loadingTimetable = false;
  function loadTimetable() {
    loadingTimetable = true;
    useGameSettings();
    host.render();
    void host
      .calculate()
      .catch((e) => host.setStatus(`Could not load the timetable: ${(e as Error).message}`, true))
      .finally(() => ((loadingTimetable = false), host.render()));
  }

  const heatBar = (h: Heat) => el("div", { class: `heat ${h}` }, el("i"), el("i"), el("i"), el("i"));

  /** What the computer seekers are up to, for the hider watching them. */
  function seekersNews(t: number): Coach {
    const at = positionOf(s!, "seeker", t);
    const trip = s!.seeker.trip && t < s!.seeker.trip.arrive ? s!.seeker.trip : null;
    const home = `You're hiding at ${plainName(s!.hider.zone?.name ?? "your station")}.`;
    // Under that curse the tracker shows the hider to them, not them to the hider.
    if (s!.hider.untethered) return { title: "You can't see the seekers", sub: `They can see you (Curse of the Untethered Spirit). ${home}` };
    const metres = haversine(at.pos, positionOf(s!, "hider", t).pos);
    const far = `They're ${formatDistance(Math.max(MILE_M / 4, Math.round(metres / (MILE_M / 4)) * (MILE_M / 4)))} away.`;
    const thermo = openQuestion(s!)?.status === "travelling";
    if (trip && thermo) return { title: "The seekers are doing a thermometer", sub: `${far} They'll ask if they got hotter or colder.`, extra: journey(trip, t) };
    if (trip) return { title: at.riding ? `The seekers are on the ${at.line}` : "The seekers are on the move", sub: `${far} ${home}`, extra: journey(trip, t) };
    if (s!.frozenUntil !== undefined && t < s!.frozenUntil) return { title: "The seekers are frozen", sub: `Until ${formatTime(s!.frozenUntil)}. ${home}` };
    const busy = blockingCurse(s!, t, "questions") ?? blockingCurse(s!, t, "transit");
    if (busy) return { title: "Your curse is holding them up", sub: `${curseOf(busy).name}. ${far}` };
    const slow = activeCurses(s!, t).find((c) => SLOWS_MIN[c.key]);
    if (slow) return { title: "Your curse is slowing them down", sub: `${curseOf(slow).name}. ${far}` };
    return { title: "The seekers are thinking...", sub: `${far} ${home}` };
  }

  /**
   * A place to stand in a station's zone, off the station itself: the seekers'
   * journeys end there, so a hider on it would be found as they arrive.
   */
  const spotNear = (z: SimZone) => hidingSpot(z, zoneRadiusM(s!), Math.random, (p) => nearestStation(p)?.station === z.station);

  /** Choose a good hiding place for the player: one of the harder ones, at random. */
  function surprise() {
    const ctx = botContext();
    if (!ctx || !s || !game) return;
    const t = now();
    const far = 2 * game.config.zoneRadiusM;
    for (let k = 0; k < 8; k++) {
      const zone = chooseZone(ctx, Math.floor(Math.random() * 2 ** 31), game.config.origin, far);
      if (!zone) return;
      const pos = spotNear(zone);
      const trip = planTrip(ctx.tt, positionOf(s, "hider", t).pos, pos, t, game.config.walk, { toName: plainName(zone.name) });
      if (trip.arrive > hideEnd(game.config)) continue;
      goTo = { who: "hider", pos, name: plainName(zone.name), trip };
      host.render();
      host.fit(trip.legs.flatMap((l) => l.path), 300);
      return;
    }
    host.setStatus("No good place found from here. Tap the map to choose one.", true);
  }

  const coachBar = (c: Coach) =>
    el(
      "div",
      { class: "coach" },
      el("div", { "aria-live": "polite" }, el("strong", {}, c.title), c.sub ? el("span", {}, c.sub) : null, c.extra ?? null),
      c.actions?.some(Boolean) ? el("div", { class: "acts" }, c.actions) : null,
    );

  // ----------------------------------------------- asking

  const menuNow = () => questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey());
  const openToAsk = (t: number) => menuNow().filter((m) => (!s!.asked.includes(m.template) || canAskAgain(s!, t, m)) && !s!.banned.some((b) => b.template === m.template));
  /** The question card picked and not asked yet. */
  const chosen = () => (askTemplate && tab === "main" ? openToAsk(now()).find((m) => m.template === askTemplate) : undefined);
  const whyNot = (m: MenuItem, t: number): string | null =>
    curseBlocksQuestion(s!, t, m) ?? (m.category === "transit-line" && positionOf(s!, "seeker", t).route === undefined ? "Only while you're riding: travel somewhere first." : null);

  /** How a radar would split the places left. */
  function previewSplit(m: MenuItem): { yes: number; no: number } | null {
    const alive = grid?.zoneAliveFraction();
    const pos = positionOf(s!, "seeker", now()).pos;
    const q = m.category === "radar" ? m.make(pos, { id: "preview" }).question : null;
    if (!alive || q?.type !== "radar") return null;
    let yes = 0;
    let no = 0;
    zones().forEach((z, i) => {
      if (!alive[i]) return;
      const d = haversine(z, pos);
      if (d - z.radiusM <= q.radiusM) yes++;
      if (d + z.radiusM > q.radiusM) no++;
    });
    return { yes, no };
  }

  const reward = (c: Category) => {
    const [a, b] = [drawRule(game!.config.ruleset, c, true), drawRule(game!.config.ruleset, c, false)];
    const say = (r: typeof a) => (r.draw === r.keep ? `${r.keep} card${r.keep === 1 ? "" : "s"}` : `${r.keep} of ${r.draw} cards`);
    return a.draw === b.draw ? `Hider gets ${say(a)}` : `Hider gets ${a.keep} of ${a.draw}, or ${b.keep} of ${b.draw} on a no`;
  };

  const row = (key: string, cards: (HTMLElement | null)[], empty = "") =>
    cards.length ? el("div", { class: "cards row1", "data-scroll": key }, cards) : el("div", { class: "empty" }, empty);

  function askCards(): HTMLElement {
    const t = now();
    const block = blockingCurse(s!, t, "questions");
    // The ones in the way first.
    const stops = (c: CastCurse) => Number(!!curseOf(c).blocks.questions);
    if (block) return row("curses", activeCurses(s!, t).sort((a, b) => stops(b) - stops(a)).map((c) => curseWithButtons(c, true)));
    const open = openToAsk(t);
    if (askCategory && !open.some((m) => m.category === askCategory)) askCategory = "";
    if (!askCategory) {
      const cats = [...new Set(open.map((m) => m.category))];
      return row(
        "cats",
        cats.map((c) => {
          const n = open.filter((m) => m.category === c).length;
          return questionFace({
            category: c,
            big: CATEGORY_LABEL[c],
            text: categoryStyle(c).blurb,
            foot: reward(c),
            badge: `${n} left`,
            onclick: () => {
              askCategory = c;
              const only = open.filter((m) => m.category === c);
              askTemplate = only.length === 1 ? only[0].template : "";
              host.render();
            },
          });
        }),
        "No questions left to ask.",
      );
    }
    return row(`ask-${askCategory}`, [
      el("button", { class: "gcard backcard", onclick: () => ((askCategory = ""), (askTemplate = ""), host.render()) }, icon(ICONS.cards), el("strong", {}, "All questions")),
      ...open
        .filter((m) => m.category === askCategory)
        .map((m) => {
          const w = questionWords(m);
          return questionFace({
            category: m.category,
            big: w.big,
            text: w.text,
            selected: m.template === askTemplate,
            onclick: () => {
              askTemplate = m.template === askTemplate ? "" : m.template;
              const d = m.make(positionOf(s!, "seeker", now()).pos, { id: "preview" }).question;
              if (askTemplate && d?.type === "radar") host.fit([d.seeker], d.radiusM);
              host.render();
            },
          });
        }),
    ]);
  }

  // ----------------------------------------------- curses

  function curseState(c: CastCurse): string {
    const info = curseOf(c);
    const plural = (n: number, w: string) => `${n} more ${w}${n === 1 ? "" : "s"}`;
    if (c.endsAt !== undefined) return `Until ${formatTime(c.endsAt)}`;
    if (c.questionsLeft !== undefined) return `For ${plural(c.questionsLeft, "question")}`;
    if (c.answersLeft !== undefined) return `For ${plural(c.answersLeft, "answer")}`;
    if (c.category) return `${CATEGORY_LABEL[c.category as Category]} questions, all round`;
    if (c.disabled) return `No ${(CATEGORY_LABEL[c.disabled as Category] ?? c.disabled).toLowerCase()} questions now`;
    if (info.duration.kind === "restOfRun") return "All round";
    const stops = [info.blocks.questions ? "questions" : "", info.blocks.transit ? "transit" : ""].filter(Boolean);
    return stops.length ? `No ${stops.join(" or ")} until you've done it` : "Until it's done";
  }

  function curseWithButtons(c: CastCurse, forSeeker: boolean): HTMLElement {
    const t = now();
    const info = curseOf(c);
    const live = activeCurses(s!, t).includes(c);
    const by = forSeeker ? "seeker" : "hider";
    const playing = s!.foundAt === undefined;
    const b = info.bonus;
    return el(
      "div",
      { class: `stackcard${live ? "" : " past"}` },
      curseFace(c, () => ((openCurse = { card: c.card, castAt: c.castAt }), host.render())),
      el("div", {},
      el("div", { class: "state" }, live ? curseState(c) : "Done"),
      el("div", { class: "words" }, curseText(info, game!.config.size).text),
      playing && live && forSeeker && info.duration.kind === "untilCleared" ? el("button", { class: "accent", onclick: () => dispatch({ type: "clearCurse", card: c.card }, "seeker") }, "We've done it") : null,
      // On a journey the app counts the stops itself.
      playing && live && !hiding() && c.key === RAIL_TYCOON && !(s!.seeker.trip && t < s!.seeker.trip.arrive)
        ? el("button", { onclick: () => dispatch({ type: "railStop", card: c.card, manual: true }, by) }, "Seekers stopped at a station: hider draws")
        : null,
      playing && live && forSeeker && c.key === "curse-long-shot"
        ? el(
            "button",
            {
              onclick: () =>
                host.pick("Tap the station you think the hider is at", (p) => {
                  const zone = nearestStation(p);
                  if (zone) dispatch({ type: "guessStation", card: c.card, zone }, "seeker");
                }),
            },
            "Guess the station",
          )
        : null,
      // Bonuses can still be claimed after a curse is cleared (the egg can crack later).
      // The computer seekers own up to those themselves.
      playing && b && !c.bonusMin && !hiding() ? el("button", { title: `Gives the hider ${sized(b.min, game!.config.size)} minutes`, onclick: () => dispatch({ type: "curseBonus", card: c.card }, by) }, `${b.when} (+${sized(b.min, game!.config.size)} min)`) : null,
      playing && c.key === "curse-sniper" && !c.used && t >= c.endsAt! ? el("button", { onclick: () => dispatch({ type: "curseBonus", card: c.card }, by) }, "No photo in time: hider draws five") : null,
      ),
    );
  }

  /** Curses worth showing: in force, or with something still to claim. */
  function curseList(): CastCurse[] {
    const t = now();
    const live = activeCurses(s!, t);
    return [
      ...live,
      ...s!.curses.filter((c) => !live.includes(c) && ((curseOf(c).bonus && !c.bonusMin) || (c.key === "curse-sniper" && !c.used && t >= c.endsAt!))),
    ];
  }

  function trapCards(forSeeker: boolean): HTMLElement[] {
    const t = now();
    return s!.traps
      .filter((x) => x.sprungAt === undefined)
      .map((x) =>
        el(
          "div",
          { class: "stackcard" },
          cardFace(x.card, { size: game!.config.size }),
          el("div", {},
          el("div", { class: "state" }, `${x.zone.name}: worth ${trapValue(s!, x, t)} min`),
          s!.foundAt === undefined && !hiding()
            ? el("button", { title: "It also springs by itself on a journey through the station", onclick: () => dispatch({ type: "springTrap", card: x.card }, forSeeker ? "seeker" : "hider") }, forSeeker ? "We went through it" : "They went through it")
            : null,
          ),
        ),
      );
  }

  function curseCards(): HTMLElement {
    const forSeeker = view === "seeker";
    return el(
      "div",
      {},
      s!.banned.length ? el("div", { class: "empty" }, `Banned by Drained Brain: ${s!.banned.map((b) => b.label).join(", ")}`) : null,
      row("curses", [...curseList().map((c) => curseWithButtons(c, forSeeker)), ...trapCards(forSeeker)], forSeeker ? "No curses. Lucky you!" : "No curses in play. Tap one in your hand to cast it."),
    );
  }

  // ----------------------------------------------- answers

  function answerCards(): HTMLElement {
    return row(
      "answers",
      [...s!.questions].reverse().map((q) => {
        const img = safeUrl(q.photoAnswer?.image, true);
        const waiting = q.status === "pending" || q.status === "travelling";
        const w = questionWords(q);
        return questionFace({
          category: q.category,
          big: waiting ? "Waiting..." : q.category === "photo" ? w.big : headline(q),
          text: q.category === "photo" ? (waiting ? w.big : headline(q)) : `${w.big}. ${waiting ? "" : answerMeaning(q)}`,
          art: img ? el("img", { src: img, alt: `The hider's photo: ${w.big}` }) : undefined,
          foot: `Asked ${formatTime(q.askedAt)}`,
          onclick: waiting ? undefined : () => ((openAnswer = q.id), host.render()),
        });
      }),
      view === "seeker" ? "Answers to your questions land here." : "The seekers haven't asked anything yet.",
    );
  }

  // ----------------------------------------------- the hider's side

  function handCards(): HTMLElement {
    const size = game!.config.size;
    const hand = s!.hider.hand;
    return el(
      "div",
      {},
      predictCard(),
      row(
        "hand",
        hand.map((id) => cardFace(id, { size, onclick: () => ((focus = id), selected.clear(), host.render()) })),
        phase(s!, now()) === "hiding" ? "Your cards go here. You earn them by answering questions." : "No cards yet. You draw some each time you answer a question.",
      ),
    );
  }

  /** A question for the hider: the card, the true answer and one big button. */
  function questionForHider(q: SimQuestion): HTMLElement {
    const t = now();
    const hand = s!.hider.hand;
    const w = questionWords(q);
    const face = questionFace({ category: q.category, big: w.big, text: w.text });
    const wrap = (title: string, sub: string | undefined, ...rest: (HTMLElement | null)[]) =>
      el("div", { class: "answering" }, face, el("div", {}, el("div", { class: "asks", style: `--cat:${categoryStyle(q.category).color}` }, q.category === "photo" ? `Photo: ${w.big}` : q.category === "thermometer" ? `We travelled ${w.big}. Are we hotter or colder?` : w.text), el("strong", { class: "ask-title" }, title), sub ? el("div", { class: "muted" }, sub) : null, rest));
    const swap = (card?: number) => {
      const m = randomReplacement(menuNow(), s!.asked, q, Math.random);
      if (!m) return host.setStatus("No other question in that category to swap to", true);
      const from = q.question && "seeker" in q.question ? q.question.seeker : q.question?.type === "thermometer" ? q.question.from : positionOf(s!, "seeker", q.askedAt).pos;
      dispatch({ type: "randomize", qid: q.id, card, replacement: m.make(from, { id: `q${Date.now().toString(36)}${clientId}` }) }, "hider");
    };
    if (q.mustRandomize && canSwap(q)) return wrap("This one must be swapped", "The Curse of the Chasm randomizes it. It costs you no card.", big("Swap the question", () => swap()));

    const late = q.deadline !== undefined && t > q.deadline;
    const due = hiding() ? "Take your time: the clock is waiting for you." : q.deadline === undefined ? undefined : late ? "Your answer is overdue!" : `Answer by ${formatTime(q.deadline)}`;
    const veto = hand.find((c) => cardType(c).key === POWERUPS.veto);
    const rand = hand.find((c) => cardType(c).key === POWERUPS.randomize);
    const canLie = s!.curses.some((c) => c.key === "curse-trickster" && !c.used && tricksterCovers(s!, c, q));
    // Photos earn nothing under the Beholder, so there is nothing to roll for.
    const free = q.category === "photo" && activeCurses(s!, t).some((c) => c.key === BEHOLDER);
    const fortuna =
      !free && activeCurses(s!, t).some((c) => c.key === FORTUNA)
        ? el(
            "label",
            { class: "check" },
            el("input", { type: "checkbox", checked: gambleOn === q.id, onchange: (e: Event) => (gambleOn = (e.target as HTMLInputElement).checked ? q.id : null) }),
            el("span", {}, "Roll for the reward (Fortuna): 4 or more doubles it, 3 or less earns nothing"),
          )
        : null;
    const dodge = el(
      "div",
      { class: "acts" },
      veto !== undefined ? big("Veto it", () => dispatch({ type: "veto", qid: q.id, card: veto }, "hider"), { plain: true, svg: ICONS.bolt }) : null,
      rand !== undefined && canSwap(q) ? big("Randomize it", () => swap(rand), { plain: true, svg: ICONS.bolt }) : null,
    );

    if (q.category === "photo") {
      const pos = positionOf(s!, "hider", t).pos;
      const image = safeUrl(photoDraft.image, true);
      const sendPhoto = (lie?: boolean) => {
        if (dispatch({ type: "answer", qid: q.id, answer: null, photo: { ...photoDraft }, lie, gamble: rollIt() }, "hider") === null) photoDraft = {};
      };
      const find = async () => {
        busy = true;
        host.render();
        try {
          photoDraft = (await autoPhoto(q, false)).photo;
          if (!photoDraft.image) host.setStatus(photoDraft.note ?? "No photo found", true);
        } finally {
          busy = false;
          host.render();
        }
      };
      return wrap(
        "Send them a photo",
        due,
        image ? photoView(photoDraft) : null,
        fortuna,
        el(
          "div",
          { class: "acts" },
          image ? big("Send this photo", () => sendPhoto()) : null,
          image && canLie ? big("Send it as my lie (Trickster)", () => sendPhoto(true), { plain: true }) : null,
          big(busy ? "Looking..." : image ? "Find another" : "Find one for me", () => void find(), { svg: ICONS.camera, plain: !!image, disabled: busy }),
        ),
        filePicker({
          label: "Use my own photo",
          accept: "image/*",
          current: photoDraft.image?.startsWith("data:") ? "Photo ready" : undefined,
          onFiles: async ([f]) => {
            photoDraft = { image: await shrinkImage(f) };
            host.render();
          },
        }),
        el("a", { href: streetViewLink(pos), target: "_blank", rel: "noopener noreferrer" }, "Look around in Street View"),
        dodge,
      );
    }
    if (q.question?.type === "weather")
      return wrap("Check your weather", due, fortuna, big(busy ? "Checking..." : "Check and send", () => ((busy = true), host.render(), void answerWeather(q).finally(() => ((busy = false), host.render()))), { disabled: busy }), dodge);

    let answer: string | null | undefined;
    let err = "";
    try {
      answer = q.question ? computeAnswer(s!, q.question, t, app().sets) : undefined;
    } catch (e) {
      err = e instanceof MissingFeaturesError ? `This window needs the ${e.subject} places first: open the planner from More and load places.` : (e as Error).message;
    }
    if (answer === undefined) return wrap("The seekers ask", due, el("div", { class: "status error" }, err || "This question can't be answered here."), dodge);
    const done = { ...q, answer, status: "answered" as const };
    const lie = canLie ? lieFor(answer) : undefined;
    return wrap(
      `Your answer: ${answerWord(done, answerNameFor(q, answer))}`,
      due,
      fortuna,
      el(
        "div",
        { class: "acts" },
        big("Send it", () => dispatch({ type: "answer", qid: q.id, answer: answer ?? null, gamble: rollIt() }, "hider")),
        lie !== undefined ? big(`Lie: ${lie === null ? "not in reach" : lie} (Trickster)`, () => dispatch({ type: "answer", qid: q.id, answer: lie, lie: true, gamble: rollIt() }, "hider"), { plain: true }) : null,
      ),
      dodge,
    );
  }
  const answerNameFor = (q: SimQuestion, answer: string | null) =>
    q.question?.type === "tentacles" ? app().sets.get(q.question.subject)?.features.find((f) => f.id === answer)?.name : undefined;

  // ----------------------------------------------- everything else

  let giveUpArmed = 0;
  let endArmed = 0;
  /** Two taps within 3 s, instead of a blocking confirm() dialog. */
  function twice(armed: number, ask: string): boolean {
    if (Date.now() - armed < 3000) return true;
    host.setStatus(ask);
    return false;
  }

  function moreMenu(): HTMLElement {
    const t = now();
    const ph = phase(s!, t);
    const who: Role = view === "hider" ? "hider" : "seeker";
    const secret = view === "seeker" && s!.foundAt === undefined;
    const entries = s!.log.filter((e) => e.visible === "all" || !secret).slice(-60).reverse();
    return el(
      "div",
      { class: "more" },
      el(
        "div",
        { class: "card" },
        el("strong", {}, "Cards"),
        el("div", {}, `${s!.deck.length} in the deck, ${s!.discardPile.length} discarded. ${secret ? `The hider holds ${s!.hider.hand.length}.` : s!.hider.maxHand >= NO_HAND_LIMIT ? `Hand: ${s!.hider.hand.length}, no limit.` : `Hand: ${s!.hider.hand.length} of ${s!.hider.maxHand}. Bonus if found now: +${Math.round(totalBonusMin(s!, t))} min.`}`),
      ),
      !solo() && ph !== "found"
        ? el(
            "div",
            { class: "card" },
            el("strong", {}, "Playing outdoors?"),
            el("div", { class: "muted" }, "Set where you are from this device, instead of travelling on the timetable."),
            el("button", { onclick: () => host.locate((pos) => markHere(who, pos)) }, icon(ICONS.locate), "Use my location"),
          )
        : null,
      !solo()
        ? el(
            "div",
            { class: "card" },
            el("strong", {}, "Play with someone else"),
            el("div", { class: "muted" }, "Open this page in a second window and it joins this game live. For another device, send the game code: it's a snapshot, not live, and that device needs the same timetable."),
            copyButton(),
          )
        : null,
      el("details", { class: "card" }, el("summary", {}, "Game log"), el("ul", { class: "legs" }, entries.map((e) => el("li", {}, `${formatTime(e.at)} ${e.text}`)))),
      el(
        "div",
        { class: "acts" },
        who === "seeker" && (ph === "seeking" || ph === "endgame")
          ? big(
              "Give up",
              () => {
                if (twice(giveUpArmed, "Tap Give up again to end the round and see where they were.")) dispatch({ type: "giveUp" }, "seeker");
                else giveUpArmed = Date.now();
              },
              { plain: true, svg: ICONS.flag },
            )
          : null,
        big(
          "End this game",
          () => {
            if (!twice(endArmed, "Tap End this game again to confirm.")) return void (endArmed = Date.now());
            game = null;
            s = null;
            layer.clearLayers();
            save();
            host.setStatus("");
            host.render();
          },
          { plain: true, svg: ICONS.close },
        ),
        solo() ? copyButton() : null,
        big("Open the planner", () => host.leave(), { plain: true, svg: ICONS.gear }),
      ),
    );
  }

  const copyButton = () =>
    el(
      "button",
      {
        class: "big",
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
    );

  function dock(): HTMLElement {
    const t = now();
    const hider = view === "hider";
    const q = openQuestion(s!);
    const asked = hider && !!q && (q.status === "pending" || (!!q.mustRandomize && canSwap(q)));
    const nCurses = curseList().length + s!.traps.filter((x) => x.sprungAt === undefined).length;
    const tabs: { id: typeof tab; label: string; n?: number }[] = [
      { id: "main", label: hider ? (asked ? "Question" : "Cards") : "Ask", n: hider && !asked ? s!.hider.hand.length : undefined },
      { id: "curses", label: "Curses", n: nCurses },
      { id: "answers", label: "Answers", n: s!.questions.length },
      { id: "more", label: "More" },
    ];
    const missing = !hiding() && !zones().length ? el("div", { class: "status error" }, "This window hasn't loaded the timetable for this game yet. Open the planner from More and press Calculate.") : null;
    const waiting = !hider && q?.status === "pending";
    const body = () => {
      if (tab === "curses") return curseCards();
      if (tab === "answers") return answerCards();
      if (tab === "more") return moreMenu();
      if (hider) return el("div", {}, asked ? questionForHider(q!) : null, asked && !s!.hider.hand.length ? null : handCards());
      return waiting || phase(s!, t) === "hiding" || phase(s!, t) === "found" ? answerCards() : askCards();
    };
    const picking = host.picking();
    if (picking) return el("div", { class: "dock brief" }, coachBar({ title: picking, actions: [big("Cancel", () => host.cancelPick(), { plain: true })] }));
    if (goTo) return el("div", { class: "dock" }, goCard());
    // Nothing to do yet but watch the clock.
    if (solo() && !hiding() && phase(s!, t) === "hiding") return el("div", { class: "dock brief" }, coachBar(seekerCoach(t)));
    return el(
      "div",
      { class: `dock${tucked ? " tucked" : ""}` },
      missing,
      asked && tab === "main" && !tucked ? null : coachBar(hider ? hiderCoach(t) : seekerCoach(t)),
      el(
        "div",
        { class: "docktabs" },
        el(
          "div",
          { role: "tablist" },
          tabs.map((x) =>
            el(
              "button",
              { role: "tab", class: tab === x.id && !tucked ? "active" : "", "aria-selected": String(tab === x.id), onclick: () => ((tab = x.id), (tucked = false), host.render()) },
              x.label,
              x.n ? el("i", {}, String(x.n)) : null,
            ),
          ),
        ),
        el("button", { class: "tuck", "aria-expanded": String(!tucked), "aria-label": tucked ? "Show the cards" : "Hide the cards to see the map", onclick: () => ((tucked = !tucked), host.render()) }, icon(tucked ? ICONS.up : ICONS.down)),
      ),
      tucked ? null : el("div", { class: "dockbody" }, body()),
    );
  }

  /** The play screen over the map: top strip, dock of cards, and any pop-up. */
  function screen(): { hud: HTMLElement | null; dock: HTMLElement | null; popup: HTMLElement | null } {
    if (game && !s) rebuild();
    return { hud: game ? hud() : null, dock: game ? dock() : null, popup: popup() };
  }

  /** Zoom to everywhere the hider could still be, and the seekers. */
  function fitPossible() {
    if (!s) return;
    const alive = grid?.zoneAliveFraction();
    const left = zones().filter((_, i) => alive && alive[i] > 0);
    // With many places left, a few far-flung ones shouldn't shrink the rest to dots.
    const cut = left.length > 25 ? Math.floor(left.length * 0.04) : 0;
    const middle = (xs: number[]) => xs.sort((a, b) => a - b).slice(cut, xs.length - cut);
    const [lats, lons] = [middle(left.map((z) => z.lat)), middle(left.map((z) => z.lon))];
    const corners = left.length ? [{ lat: lats[0], lon: lons[0] }, { lat: lats[lats.length - 1], lon: lons[lons.length - 1] }] : [];
    host.fit([...corners, positionOf(s, "seeker", now()).pos], left.length ? zoneRadiusM(s) : 3000);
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
    if (dispatch({ type: "ask", q }, "seeker") === null) ((askCategory = ""), (askTemplate = ""));
    host.render();
  }

  /** Whether the category has another question to swap to. */
  const canSwap = (q: SimQuestion) =>
    !!randomReplacement(questionMenu(game!.config.size, game!.config.ruleset, app().sets, host.stationSetKey()), s!.asked, q, Math.random);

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

  /** A fresh round with the same setup and the same kind of hider. */
  function playAgain() {
    if (!game) return;
    newMode = hiding() ? "hide" : solo() ? "seek" : "two";
    newExpansion = !!game.config.expansion1;
    if (game.config.ruleset === "expert") newExpertDeck = !!game.config.deck;
    game = null;
    s = null;
    focus = null;
    selected.clear();
    keepSel = new Set();
    save();
    void startGame();
  }

  // -------------------------------------------------------------- map

  const HEAT_COLOR = { cold: "#4c9be8", warm: "#f2b01e", hot: "#f76707", boiling: "#e0315b" } as const;

  /**
   * The ring to search in the endgame. The seekers came within a zone's
   * radius of the hider's station, so every zone still possible around that
   * point is inside the ring: one zone gives a tight ring, more a wider one.
   */
  function endgameSpot(): (LatLon & { k: number }) | null {
    if (!s || s.endgameAt === undefined) return null;
    const at = s.endgameFrom!;
    const alive = grid?.zoneAliveFraction();
    const near = zones().filter((z, i) => (!alive || alive[i] > 0) && haversine(z, at) <= zoneRadiusM(s!));
    return near.length === 1 ? { lat: near[0].lat, lon: near[0].lon, k: 1 } : { ...at, k: 2 };
  }

  function drawLayer() {
    layer.clearLayers();
    if (!s || !game || app().tab !== "play") return;
    const t = now();
    const r = host.renderer;
    // The Untethered Spirit reverses the tracker: the seekers see the hider, not the other way round.
    const showHim = view !== "seeker" || s.foundAt !== undefined || s.hider.untethered;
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
      // The hider sees what a question is about while deciding.
      if (!qq || !(q.status === "answered" || (view === "hider" && q.status === "pending"))) continue;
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
      L.circleMarker([x.pos.lat, x.pos.lon], { radius: 8, color: "#fff", weight: 2, fillColor: solo() ? HEAT_COLOR[heat(x.distM)] : COLORS.ink, fillOpacity: 1, renderer: r })
        .bindTooltip(`Searched ${formatTime(x.at)}${solo() ? `: ${HEAT_LABEL[heat(x.distM)].toLowerCase()}` : ""}`)
        .addTo(layer);
    // The endgame: the hider is somewhere within a zone's width of where the seekers came in.
    if (s.endgameAt !== undefined && s.foundAt === undefined && view === "seeker") {
      const z = endgameSpot();
      if (z) L.circle([z.lat, z.lon], { radius: zoneRadiusM(s) * z.k, color: COLORS.hider, weight: 3, dashArray: "4 8", fill: false, renderer: r }).addTo(layer);
    }
    const item = view === "seeker" && !goTo ? chosen() : undefined;
    const pre = item?.category === "radar" ? item.make(positionOf(s, "seeker", t).pos, { id: "preview" }).question : undefined;
    if (pre?.type === "radar")
      L.circle([pre.seeker.lat, pre.seeker.lon], { radius: pre.radiusM, color: categoryStyle("radar").color, weight: 4, fillOpacity: 0.12, renderer: r }).addTo(layer);
    if (goTo) {
      for (const leg of goTo.trip.legs)
        L.polyline(leg.path.map((p) => [p.lat, p.lon] as [number, number]), { color: COLORS.accent, weight: 5, dashArray: leg.mode === "walk" ? "2 9" : undefined, opacity: 0.95, renderer: r }).addTo(layer);
      L.circleMarker([goTo.pos.lat, goTo.pos.lon], { radius: 11, color: "#fff", weight: 4, fillColor: COLORS.accent, fillOpacity: 1, renderer: r }).addTo(layer);
    }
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
    if (showHim) {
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
    host.cellLayer.setGrid(game && (view !== "hider" || hiding() || !s?.hider.zone || s.foundAt !== undefined) ? grid : null);
    drawLayer();
  }

  /** Zones were recalculated (new timetable or settings). */
  function zonesChanged() {
    grid = null;
    rebuild();
  }

  rebuild();
  resetPlay(false);
  /** Places have arrived: answers about them can now narrow the map. */
  function placesChanged() {
    if (s) rebuild();
  }

  return { startScreen, screen, draw, zonesChanged, placesChanged, mapTap, fitPossible, hasGame: () => !!game, isStarting: () => starting };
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


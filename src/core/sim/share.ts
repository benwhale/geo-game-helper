import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";
import { KEY_BY_ID } from "./cards";
import type { Action, SimConfig } from "./game";

/** Everything needed to rebuild a game anywhere. */
export interface SavedGame {
  config: SimConfig;
  actions: Action[];
}

const PREFIX = "HS1:";

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A compact text code for a game (gzip + base64url). */
export function encodeGame(g: SavedGame): string {
  return PREFIX + toBase64Url(gzipSync(strToU8(JSON.stringify(g))));
}

/** Largest game code accepted, and the most it may unpack to. */
const MAX_CODE = 20_000_000;
const MAX_JSON = 60_000_000;

const isNum = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const isPoint = (p: unknown) =>
  !!p && isNum((p as { lat: unknown }).lat) && isNum((p as { lon: unknown }).lon);

/** Check that something looks like a saved game before replaying it. */
export function isSavedGame(g: unknown): g is SavedGame {
  const x = g as SavedGame;
  if (!x || typeof x !== "object" || !x.config || !Array.isArray(x.actions)) return false;
  const c = x.config;
  const configOk =
    typeof c.id === "string" &&
    isNum(c.seed) &&
    ["small", "medium", "large"].includes(c.size) &&
    ["standard", "expert"].includes(c.ruleset) &&
    typeof c.date === "string" &&
    /^\d{8}$/.test(c.date) &&
    isNum(c.startTime) &&
    isNum(c.hidingMin) &&
    isNum(c.zoneRadiusM) &&
    isPoint(c.origin) &&
    ["all", "non-bus"].includes(c.zoneStations) &&
    ["computer", "human"].includes(c.hider) &&
    (c.seeker === undefined || c.seeker === "human" || (c.seeker === "computer" && c.hider === "human")) &&
    isNum(c.foundRadiusM) &&
    !!c.walk &&
    typeof c.walk === "object" &&
    (c.expansion1 === undefined || typeof c.expansion1 === "boolean") &&
    (c.deck === undefined || (Array.isArray(c.deck) && c.deck.every((id) => KEY_BY_ID.has(id)) && new Set(c.deck).size === c.deck.length));
  return (
    configOk &&
    x.actions.every(
      (a) => !!a && typeof a === "object" && typeof a.id === "string" && isNum(a.at) && typeof a.type === "string",
    )
  );
}

export function decodeGame(code: string): SavedGame {
  const s = code.trim();
  if (!s.startsWith(PREFIX)) throw new Error("That isn't a game code");
  if (s.length > MAX_CODE) throw new Error("That game code is too big");
  let g: unknown;
  try {
    const bytes = gunzipSync(fromBase64Url(s.slice(PREFIX.length)));
    if (bytes.length > MAX_JSON) throw new Error("too big");
    g = JSON.parse(strFromU8(bytes));
  } catch {
    throw new Error("That game code is damaged");
  }
  if (!isSavedGame(g)) throw new Error("That game code is damaged");
  return g;
}

/**
 * How two players' browsers exchange a game. The first version ships a
 * BroadcastChannel transport (two tabs or windows on one device); a
 * WebSocket or WebRTC relay can implement the same interface later.
 */
export interface Transport {
  send(msg: SyncMessage): void;
  onMessage(cb: (msg: SyncMessage) => void): void;
  close(): void;
}

export type SyncMessage =
  | { type: "hello"; gameId: string }
  | { type: "game"; game: SavedGame }
  | { type: "action"; gameId: string; action: Action }
  /** Tabs announce themselves so one of them runs the computer hider. */
  | { type: "heartbeat"; gameId: string; clientId: string };

/** Merge actions from another copy of the game, skipping ones already known. */
export function mergeActions(mine: Action[], theirs: Action[]): { actions: Action[]; added: number } {
  const ids = new Set(mine.map((a) => a.id));
  const extra = theirs.filter((a) => !ids.has(a.id));
  return { actions: [...mine, ...extra], added: extra.length };
}

import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";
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

export function decodeGame(code: string): SavedGame {
  const s = code.trim();
  if (!s.startsWith(PREFIX)) throw new Error("That isn't a game code");
  const g = JSON.parse(strFromU8(gunzipSync(fromBase64Url(s.slice(PREFIX.length))))) as SavedGame;
  if (!g?.config?.id || !Array.isArray(g.actions)) throw new Error("That game code is damaged");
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
  | { type: "action"; gameId: string; action: Action };

/** Merge actions from another copy of the game, skipping ones already known. */
export function mergeActions(mine: Action[], theirs: Action[]): { actions: Action[]; added: number } {
  const ids = new Set(mine.map((a) => a.id));
  const extra = theirs.filter((a) => !ids.has(a.id));
  return { actions: [...mine, ...extra], added: extra.length };
}

import type { GameSize } from "../core/game";
import { cardText, POWERUPS, type CardType } from "../core/sim/cards";
import { curseText, sized } from "../core/sim/curses";
import { cardType } from "../core/sim/game";
import { el } from "./dom";
import { icon, ICONS } from "./theme";

/**
 * The hider deck drawn as playing cards: a coloured band and icon for the
 * kind (time bonus, power-up, curse), the name or minutes in big type, and
 * the card text. Tapping a card is the main way to work with the hand.
 */
export const KIND_LABEL = { time: "Time bonus", powerup: "Power-up", curse: "Curse" } as const;
const KIND_ICON = { time: ICONS.hourglass, powerup: ICONS.bolt, curse: ICONS.curse } as const;

export interface CardFaceOptions {
  size: GameSize;
  /** Show the whole text instead of a clamped preview. */
  full?: boolean;
  selected?: boolean;
  /** Small badge in the corner ("Keep", "Pay", "Copy"...). */
  badge?: string;
  /** Flip in when first shown. */
  flip?: boolean;
  dim?: boolean;
  onclick?: () => void;
  label?: string;
}

/** Short title: minutes for a time bonus, the name otherwise. */
export function cardTitle(c: CardType, size: GameSize): string {
  return c.kind === "time" ? `+${c.minutes![size]} min` : c.name.replace(/^Curse of (the )?/i, "");
}

export function cardFace(id: number, o: CardFaceOptions): HTMLElement {
  const c = cardType(id);
  const curse = c.curse ? curseText(c.curse, o.size) : null;
  const body = curse ? curse.text : cardText(c, o.size);
  const cls = ["gcard", c.kind, o.full ? "full" : "", o.selected ? "selected" : "", o.flip ? "flip" : "", o.dim ? "dim" : ""]
    .filter(Boolean)
    .join(" ");
  return el(
    o.onclick ? "button" : "div",
    {
      class: cls,
      type: o.onclick ? "button" : undefined,
      onclick: o.onclick,
      "aria-pressed": o.onclick ? String(!!o.selected) : undefined,
      "aria-label": o.label ?? `${KIND_LABEL[c.kind]}: ${c.kind === "time" ? cardTitle(c, o.size) : c.name}`,
      title: o.full ? undefined : body,
    },
    el("div", { class: "band" }, icon(KIND_ICON[c.kind]), el("span", {}, KIND_LABEL[c.kind])),
    el("div", { class: "title" }, cardTitle(c, o.size)),
    c.kind === "curse" ? el("div", { class: "sub" }, "Curse of the") : null,
    el("div", { class: "text" }, c.kind === "time" ? `Counts if it's in your hand when you're found.` : body),
    curse ? el("div", { class: "cost" }, el("strong", {}, "Cost: "), curse.cost) : null,
    o.badge ? el("span", { class: "badge" }, o.badge) : null,
  );
}

/** The back of a card, for the deck and the seekers' view of the hand. */
export function cardBack(extra = ""): HTMLElement {
  return el("div", { class: `gcard back ${extra}`, "aria-hidden": "true" }, icon(ICONS.cards));
}

/** A pile of card backs with a count, for the draw deck. */
export function pile(label: string, count: number, top?: HTMLElement): HTMLElement {
  return el(
    "div",
    { class: "pile" },
    el(
      "div",
      { class: `stack${count === 0 ? " empty" : ""}` },
      count > 2 ? cardBack("s3") : null,
      count > 1 ? cardBack("s2") : null,
      count > 0 ? (top ?? cardBack("s1")) : el("div", { class: "gcard ghost" }),
    ),
    el("div", { class: "pile-label" }, el("strong", {}, String(count)), ` ${label}`),
  );
}

/**
 * What playing a card needs besides itself: how many other cards to tick
 * and what for. For a Duplicate, the first ticked card is the one it copies.
 */
export function playNeeds(id: number, size: GameSize, others: number[]): { n: number; what: string; filter?: (c: number) => boolean } | null {
  const c = cardType(id);
  if (c.key === POWERUPS.discard1) return { n: 1, what: "the card to discard" };
  if (c.key === POWERUPS.discard2) return { n: 2, what: "the two cards to discard" };
  if (c.key === POWERUPS.duplicate) {
    const copy = others[0] !== undefined ? cardType(others[0]) : null;
    const inner = copy?.curse ? curseNeeds(copy, size) : null;
    // Time bonuses, Veto and Randomize can't be copied mid-round.
    const copyable = (x: number) => {
      const t = cardType(x);
      return t.kind !== "time" && t.key !== POWERUPS.veto && t.key !== POWERUPS.randomize && t.key !== POWERUPS.duplicate;
    };
    return {
      n: 1 + (inner?.n ?? 0),
      what: copy ? `the card to copy${inner ? `, then ${inner.what}` : ""}` : "the card to copy",
      filter: copy ? inner?.filter : copyable,
    };
  }
  if (c.curse) return curseNeeds(c, size);
  return null;
}

function curseNeeds(c: CardType, size: GameSize): { n: number; what: string; filter?: (c: number) => boolean } | null {
  const cost = c.curse!.cost;
  switch (cost.kind) {
    case "discard":
      return { n: cost.n, what: cost.n === 1 ? "one card to pay the cost" : `${cost.n} cards to pay the cost` };
    case "discardPowerup":
      return { n: 1, what: "a power-up to pay the cost", filter: (x) => cardType(x).kind === "powerup" };
    case "discardTimeBonus":
      return { n: 1, what: "a time bonus to pay the cost", filter: (x) => cardType(x).kind === "time" };
    case "seekersAway":
      return { n: 0, what: `(the seekers must be ${sized(cost.miles, size)}+ miles away)` };
    default:
      return null;
  }
}

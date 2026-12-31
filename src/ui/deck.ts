import type { GameSize } from "../core/game";
import { cardText, POWERUPS, type CardType } from "../core/sim/cards";
import { curseText, sized } from "../core/sim/curses";
import { DISCARD_ME, NOTHING } from "../core/sim/expansion1";
import { cardType } from "../core/sim/game";
import { el } from "./dom";
import { categoryStyle, icon, ICONS } from "./theme";

/**
 * The hider deck drawn as playing cards: a coloured band and icon for the
 * kind (time bonus, power-up, curse), the name or minutes in big type, and
 * the card text. Tapping a card is the main way to work with the hand.
 */
export const KIND_LABEL = { time: "Time bonus", powerup: "Power-up", curse: "Curse", special: "Special" } as const;
const KIND_ICON = { time: ICONS.hourglass, powerup: ICONS.bolt, curse: ICONS.curse, special: ICONS.cards } as const;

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
  /** What a Random Time Bonus rolled, once the round is over. */
  rolled?: number;
  onclick?: () => void;
  label?: string;
}

/** Short title: minutes for a time bonus, the name otherwise. */
export function cardTitle(c: CardType, size: GameSize, rolled?: number): string {
  if (c.dice) return rolled !== undefined ? `+${rolled} min` : `+${sized(c.dice[0], size)} to ${sized(c.dice[c.dice.length - 1], size)} min`;
  if (c.percent) return `+${c.percent}%`;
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
      "aria-label": o.label ?? `${KIND_LABEL[c.kind]}: ${c.kind === "time" ? cardTitle(c, o.size, o.rolled) : c.name}`,
      title: o.full ? undefined : body,
    },
    el("div", { class: "band" }, icon(KIND_ICON[c.kind]), el("span", {}, KIND_LABEL[c.kind])),
    c.kind === "time" ? null : el("div", { class: "art" }, icon(KIND_ICON[c.kind])),
    c.kind === "curse" ? el("div", { class: "sub" }, "Curse of the") : null,
    el("div", { class: "title" }, cardTitle(c, o.size, o.rolled)),
    el("div", { class: "text" }, c.kind === "time" && !c.dice ? `Counts if it's in your hand when you're found.` : body),
    curse ? el("div", { class: "cost" }, el("strong", {}, "Cost: "), curse.cost) : null,
    o.full && c.draft ? el("div", { class: "muted", style: "padding:0 10px 10px" }, `Draft card. ${c.draft}`) : null,
    o.badge ? el("span", { class: "badge" }, o.badge) : null,
  );
}

/** The back of a card, for the deck and the seekers' view of the hand. */
export function cardBack(extra = ""): HTMLElement {
  return el("div", { class: `gcard back ${extra}`, "aria-hidden": "true" }, icon(ICONS.cards));
}

export interface QuestionFaceOptions {
  category: string;
  /** The few words in big type: "5 mi", "Museum". */
  big: string;
  text: string;
  /** Small line at the bottom, such as what the hider earns. */
  foot?: string;
  selected?: boolean;
  disabled?: boolean;
  badge?: string;
  /** Drawn in place of the category icon (a photo, an answer). */
  art?: HTMLElement;
  onclick?: () => void;
}

/** A question drawn as a playing card in its category's colour. */
export function questionFace(o: QuestionFaceOptions): HTMLElement {
  const st = categoryStyle(o.category);
  return el(
    o.onclick ? "button" : "div",
    {
      class: `gcard question${o.selected ? " selected" : ""}`,
      style: `--kind:${st.color}`,
      type: o.onclick ? "button" : undefined,
      onclick: o.onclick,
      disabled: o.disabled,
      "aria-pressed": o.onclick && o.selected !== undefined ? String(o.selected) : undefined,
      "aria-label": `${st.label}: ${o.big}. ${o.text}`,
    },
    el("div", { class: "band" }, icon(st.icon), o.big === st.label ? null : el("span", {}, st.label)),
    el("div", { class: "art" }, o.art ?? icon(st.icon)),
    el("div", { class: `title${o.big.length > 14 ? " long" : Math.max(...o.big.split(" ").map((x) => x.length)) > 9 ? " mid" : ""}` }, o.big),
    el("div", { class: "text" }, o.text),
    o.foot ? el("div", { class: "foot" }, o.foot) : null,
    o.badge ? el("span", { class: "badge" }, o.badge) : null,
  );
}

const DISTANCE = /[\d¼½¾.]+ (?:mi|km|m|ft)\b/;

/** The big words and the sentence for a question on the menu, or one already asked. */
export function questionWords(q: { category: string; template: string; label: string }): { big: string; text: string } {
  const [, ...rest] = q.label.split(": ");
  const said = rest.join(": ") || q.label;
  const text = said.charAt(0).toUpperCase() + said.slice(1);
  switch (q.category) {
    case "radar":
      return { big: DISTANCE.exec(q.label)?.[0] ?? "Radar", text };
    case "thermometer":
      return { big: DISTANCE.exec(q.label)?.[0] ?? "Thermometer", text: "We travel this far. Are we hotter or colder?" };
    case "photo":
      return { big: text, text: "Send us a photo of it." };
    case "transit-line":
      return { big: "This line", text };
    case "weather":
      return { big: cap(/your (.+) higher/.exec(q.label)?.[1] ?? "Weather"), text };
    default: {
      if (q.template.endsWith(":name-length")) return { big: "Station name", text };
      const subject = /nearest (.+?) the same|(?:from|to or further from) an? (.+?)\?|which (.+?) are/.exec(q.label);
      return { big: cap(subject?.[1] ?? subject?.[2] ?? subject?.[3] ?? "Question"), text };
    }
  }
}
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

/** An answer in a word or two, and whether it is a "yes". */
export function answerWord(q: { category: string; answer?: string | null }, name?: string): string {
  if (q.category === "tentacles") return q.answer === null || q.answer === undefined ? "Not in reach" : (name ?? String(q.answer));
  return cap(String(q.answer ?? ""));
}

/**
 * What playing a card needs besides itself: how many other cards to tick
 * and what for. For a Duplicate, the first ticked card is the one it copies.
 */
export interface PlayNeeds {
  n: number;
  what: string;
  /** Cards that can be ticked. */
  filter?: (c: number) => boolean;
  /** When a count isn't enough to tell (minutes): how far the ticked cards get. */
  progress?: (others: number[]) => { done: boolean; text: string };
}

export function playNeeds(id: number, size: GameSize, others: number[]): PlayNeeds | null {
  const c = cardType(id);
  if (c.key === POWERUPS.discard1) return { n: 1, what: "the card to discard" };
  if (c.key === POWERUPS.discard2) return { n: 2, what: "the two cards to discard" };
  if (c.key === POWERUPS.discard3) return { n: 3, what: "the three cards to discard" };
  if (c.key === POWERUPS.duplicate) {
    const copy = others[0] !== undefined ? cardType(others[0]) : null;
    const inner = copy?.curse ? curseNeeds(copy, size) : null;
    // Time bonuses, Veto and Randomize can't be copied mid-round.
    const copyable = (x: number) => {
      const t = cardType(x);
      return t.kind !== "time" && t.key !== DISCARD_ME && t.key !== NOTHING && t.key !== POWERUPS.veto && t.key !== POWERUPS.randomize && t.key !== POWERUPS.duplicate;
    };
    return {
      n: 1 + (inner?.n ?? 0),
      what: copy ? `the card to copy${inner ? `, then ${inner.what}` : ""}` : "the card to copy",
      filter: copy ? inner?.filter : copyable,
      progress: inner?.progress && ((o) => inner.progress!(o.slice(1))),
    };
  }
  if (c.curse) return curseNeeds(c, size);
  return null;
}

const canPay = (x: number) => cardType(x).key !== NOTHING;
const minutesOf = (x: number, size: GameSize) => cardType(x).minutes?.[size] ?? 0;

function curseNeeds(c: CardType, size: GameSize): PlayNeeds | null {
  const cost = c.curse!.cost;
  switch (cost.kind) {
    case "discard":
      return { n: cost.n, what: cost.n === 1 ? "one card to pay the cost" : `${cost.n} cards to pay the cost`, filter: canPay };
    case "discardPowerup":
      return { n: 1, what: "a power-up to pay the cost", filter: (x) => cardType(x).kind === "powerup" && !(cost.notMove && cardType(x).key === POWERUPS.move) };
    case "discardTimeBonus":
      return { n: cost.n ?? 1, what: cost.n ? `${cost.n} time bonuses to pay the cost` : "a time bonus to pay the cost", filter: (x) => cardType(x).kind === "time" };
    case "discardCurse":
      return { n: cost.n, what: cost.n === 1 ? "another curse to pay the cost" : `${cost.n} other curses to pay the cost`, filter: (x) => cardType(x).kind === "curse" };
    case "discardCard":
      return { n: cost.n, what: cost.n === 1 ? "the card the cost names" : `the ${cost.n} cards the cost names`, filter: (x) => cardType(x).key === cost.key };
    case "discardMinutes": {
      const need = sized(cost.min, size);
      return {
        n: 1,
        what: `time bonuses worth ${need} minutes or more`,
        filter: (x) => minutesOf(x, size) > 0,
        progress: (o) => {
          const sum = o.reduce((a, x) => a + minutesOf(x, size), 0);
          return { done: sum >= need, text: `${sum} of ${need} min` };
        },
      };
    }
    case "seekersWithin":
      return { n: 0, what: `(the seekers must be within ${sized(cost.miles, size)} miles)` };
    case "seekersAway":
      return { n: 0, what: `(the seekers must be ${sized(cost.miles, size)}+ miles away)` };
    case "discardRandom":
      return { n: 0, what: "One other card from your hand is discarded at random." };
    case "discardNonTime":
      return { n: 0, what: "Casting it discards everything in your hand except time bonuses." };
    case "handSize":
      return { n: 0, what: "Casting it lowers your hand limit by one for the rest of the round." };
    default:
      return null;
  }
}

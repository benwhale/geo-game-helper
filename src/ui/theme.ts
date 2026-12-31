import type { Category } from "../core/sim/cards";

/**
 * Visual theme: colours and icons shared by the panel and the map.
 * Icons are simple original line drawings on a 24 x 24 grid.
 */

export const COLORS = {
  ink: "#14213d",
  accent: "#ff6b2c",
  /** Area the hider could still be in. */
  possible: "#0f9d8f",
  seeker: "#2f6fed",
  hider: "#e0315b",
  muted: "#64708a",
  white: "#ffffff",
};

export interface CategoryStyle {
  label: string;
  /** One line on what the question asks. */
  blurb: string;
  color: string;
  icon: string;
}

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const CATEGORIES: Record<Category, CategoryStyle> = {
  matching: {
    label: "Matching",
    blurb: "Is your nearest X the same as ours?",
    color: "#3b5bdb",
    icon: svg('<circle cx="8.5" cy="12" r="5.5"/><circle cx="15.5" cy="12" r="5.5"/><path d="M12 9.5v5"/>'),
  },
  measuring: {
    label: "Measuring",
    blurb: "Are you closer to X than we are?",
    color: "#2b9348",
    icon: svg('<rect x="2.5" y="8" width="19" height="8" rx="1.5"/><path d="M6.5 8v3M10 8v4.5M13.5 8v3M17 8v4.5"/>'),
  },
  radar: {
    label: "Radar",
    blurb: "Are you within a distance of us?",
    color: "#f76707",
    icon: svg('<circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2"/>'),
  },
  thermometer: {
    label: "Thermometer",
    blurb: "After we travel, are we hotter or colder?",
    color: "#d6336c",
    icon: svg('<path d="M10 4.5a2 2 0 0 1 4 0v9.3a4 4 0 1 1-4 0z"/><path d="M12 10v6"/>'),
  },
  tentacles: {
    label: "Tentacles",
    blurb: "Which nearby X are you closest to?",
    color: "#7048e8",
    icon: svg('<circle cx="12" cy="7" r="3.5"/><path d="M9.5 9.8C8 13 4.5 13 4 17.5M12 10.5c0 3.5-2 5.5-1 9M14.5 9.8c1.5 3.2 5 3.2 5.5 7.7"/>'),
  },
  photo: {
    label: "Photo",
    blurb: "Send us a picture of something.",
    color: "#1c7ed6",
    icon: svg('<path d="M3.5 8.5a2 2 0 0 1 2-2h2l1.5-2h6l1.5 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/>'),
  },
  weather: {
    label: "Weather",
    blurb: "Is your reading higher than ours?",
    color: "#0c8599",
    icon: svg('<path d="M8 4v1.5M3.8 8.3l1.1 1M12.2 8.3l-1.1 1"/><path d="M5.2 12.3A3.2 3.2 0 1 1 11 9.5"/><path d="M8 20h9a3.5 3.5 0 0 0 .3-7 5 5 0 0 0-9.6 1A3 3 0 0 0 8 20z"/>'),
  },
  "transit-line": {
    label: "Transit line",
    blurb: "Does our line stop at your station?",
    color: "#ae3ec9",
    icon: svg('<rect x="5.5" y="3" width="13" height="14" rx="3"/><path d="M5.5 10.5h13"/><circle cx="9" cy="13.8" r=".6" fill="currentColor"/><circle cx="15" cy="13.8" r=".6" fill="currentColor"/><path d="M8.5 20.5 10 17M15.5 20.5 14 17"/>'),
  },
};

export function categoryStyle(c: string): CategoryStyle {
  return CATEGORIES[c as Category] ?? { label: c, blurb: "", color: COLORS.muted, icon: svg('<circle cx="12" cy="12" r="8"/>') };
}

export const ICONS = {
  hide: svg('<path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z"/><path d="M4 20 20 4"/>'),
  seek: svg('<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5.5 5.5"/>'),
  play: svg('<rect x="3" y="6" width="18" height="12" rx="4"/><path d="M7.5 12h3M9 10.5v3"/><circle cx="15.5" cy="11" r=".8" fill="currentColor"/><circle cx="17" cy="13.5" r=".8" fill="currentColor"/>'),
  pin: svg('<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'),
  locate: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  camera: svg('<path d="M3.5 8.5a2 2 0 0 1 2-2h2l1.5-2h6l1.5 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/>'),
  hourglass: svg('<path d="M6.5 3.5h11M6.5 20.5h11"/><path d="M7.5 3.5c0 4.5 4.5 5.5 4.5 8.5s-4.5 4-4.5 8.5M16.5 3.5c0 4.5-4.5 5.5-4.5 8.5s4.5 4 4.5 8.5"/>'),
  bolt: svg('<path d="M13.5 2.5 5 13.5h6l-1 8 8.5-11h-6z"/>'),
  curse: svg('<path d="M12 12a1.6 1.6 0 1 1 1.6-1.6A3.2 3.2 0 0 1 10.4 13.6 4.8 4.8 0 0 1 8.8 8.8 6.4 6.4 0 0 1 15.2 6.4a8 8 0 0 1 0 12.8 9.6 9.6 0 0 1-11.2-6.4"/>'),
  cards: svg('<rect x="3" y="6.5" width="11" height="15" rx="2"/><path d="M7.5 4.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-2"/>'),
  pause: svg('<path d="M8 5v14M16 5v14" stroke-width="3.5"/>'),
  go: svg('<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>'),
  skip: svg('<path d="M4 5.5v13l8-6.5zM12.5 5.5v13l8-6.5z" fill="currentColor"/>'),
  walk: svg('<circle cx="13" cy="4.2" r="1.7" fill="currentColor"/><path d="M12.5 8.5 10.5 14l3 2.5 1 5M10.5 14l-3 7M12.5 8.5 8.5 10l-1 3M12.5 8.5l2.5 3 3 .8"/>'),
  target: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.2"/><circle cx="12" cy="12" r="1" fill="currentColor"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  up: svg('<path d="m6 15 6-6 6 6"/>'),
  people: svg('<circle cx="8.5" cy="8" r="3.2"/><path d="M2.5 19.5c0-4 2.7-6 6-6s6 2 6 6"/><circle cx="16.5" cy="8.8" r="2.6"/><path d="M16.8 13.6c2.8.2 4.7 2.1 4.7 5.4"/>'),
  flag: svg('<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>'),
};

/** The app's mark: a pin hiding inside a dashed search ring. */
export const LOGO = `<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="${COLORS.ink}"/><circle cx="16" cy="16" r="10.5" fill="none" stroke="${COLORS.accent}" stroke-width="2" stroke-dasharray="3.2 2.6"/><path d="M16 23.5s-4.6-4.4-4.6-7.8a4.6 4.6 0 0 1 9.2 0c0 3.4-4.6 7.8-4.6 7.8z" fill="#fff"/><circle cx="16" cy="15.6" r="1.7" fill="${COLORS.ink}"/></svg>`;

/** An element holding trusted, static SVG markup from this module. */
export function icon(markup: string, cls = "icon"): HTMLElement {
  const span = document.createElement("span");
  span.className = cls;
  span.innerHTML = markup;
  return span;
}

/** Colour from green (easy to find) to plum (hard). t in [0, 1]. */
export function difficultyColor(t: number): string {
  const stops = [
    [43, 147, 72],
    [250, 196, 52],
    [247, 103, 7],
    [134, 46, 156],
  ];
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Tube and other London line colours, which the timetables leave out. */
const LINES: Record<string, string> = {
  bakerloo: "#b26300", central: "#dc241f", circle: "#ffd329", district: "#007d32", "hammersmith & city": "#f4a9be",
  jubilee: "#7b868c", metropolitan: "#9b0058", northern: "#000000", piccadilly: "#0019a8", victoria: "#0098d8",
  "waterloo & city": "#93ceba", dlr: "#00afad", "elizabeth line": "#6950a1", "london overground": "#e86a10", tramlink: "#5fb526",
};

/** Background and readable text colour for a line, from its name or the timetable's own colour. */
export function lineColor(label: string, own?: string): { bg: string; fg: string } {
  const key = label.toLowerCase().trim();
  const bg = LINES[key] ?? LINES[key.replace(/ line$/, "")] ?? (own && /^#[0-9a-f]{6}$/i.test(own) && !/^#(fff|000)/i.test(own) ? own : COLORS.seeker);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
  return { bg, fg: (r * 299 + g * 587 + b * 114) / 1000 > 150 ? COLORS.ink : "#ffffff" };
}

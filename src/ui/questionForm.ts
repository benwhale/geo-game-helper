import { effectivePreset, formatDistance } from "../core/game";
import { haversine, MILE_M, type LatLon } from "../core/geo";
import { answerFor, describeQuestion, MissingFeaturesError, tentacleOptions, type Question } from "../core/questions";
import { el, field, options } from "./dom";
import { fetchWeather, thinPoints, WEATHER_METRICS } from "../core/weather";
import type { AppState } from "./main";
import { categoryStyle, icon, ICONS } from "./theme";

export interface FormHelpers {
  pick: (prompt: string, cb: (p: LatLon) => void) => void;
  locate: (cb: (p: LatLon) => void) => void;
  /** Feature set key for the seekers' station in name length questions. */
  stationSet: () => string;
}

type QType = Question["type"];

interface Draft {
  type: QType;
  seeker?: LatLon;
  to?: LatLon;
  hider?: LatLon;
  radiusM: number;
  subject: string;
  route: number;
  metric: string;
  stationSet?: string;
  answer: string;
  result?: string;
}

const drafts: Record<"ask" | "answer", Draft> = {
  ask: { type: "radar", radiusM: 0, subject: "", route: -1, metric: "wind", answer: "yes" },
  answer: { type: "radar", radiusM: 0, subject: "", route: -1, metric: "wind", answer: "yes" },
};

const TYPES: { value: QType; label: string }[] = [
  { value: "radar", label: "Radar (are you within X of me?)" },
  { value: "thermometer", label: "Thermometer (hotter or colder?)" },
  { value: "measuring", label: "Measuring (closer or further from X?)" },
  { value: "matching", label: "Matching (same nearest X?)" },
  { value: "tentacles", label: "Tentacles (which X are you nearest?)" },
  { value: "transit-line", label: "Transit line (does my train stop at your station?)" },
  { value: "weather", label: "Weather (is yours higher than mine?)" },
];

const ANSWERS: Record<Exclude<QType, "tentacles">, string[]> = {
  radar: ["yes", "no"],
  thermometer: ["hotter", "colder"],
  measuring: ["closer", "further"],
  matching: ["yes", "no"],
  "transit-line": ["yes", "no"],
  weather: ["higher", "lower"],
};

/** Build the Question described by a draft, or explain what is missing. */
function toQuestion(d: Draft): Question | string {
  const answer = d.answer;
  switch (d.type) {
    case "radar":
      if (!d.seeker) return "Set the seekers' location";
      return { type: "radar", seeker: d.seeker, radiusM: d.radiusM, answer: answer as "yes" | "no" };
    case "thermometer":
      if (!d.seeker || !d.to) return "Set both the start and end of the thermometer";
      return { type: "thermometer", from: d.seeker, to: d.to, answer: answer as "hotter" | "colder" };
    case "measuring":
      if (!d.seeker) return "Set the seekers' location";
      if (!d.subject) return "Choose what to measure to";
      return { type: "measuring", seeker: d.seeker, subject: d.subject, answer: answer as "closer" | "further" };
    case "matching":
      if (!d.seeker) return "Set the seekers' location";
      if (!d.subject) return "Choose what to match";
      return d.subject === "name-length"
        ? {
            type: "matching",
            seeker: d.seeker,
            subject: "station",
            compare: "name-length",
            stationSet: d.stationSet,
            answer: answer as "yes" | "no",
          }
        : { type: "matching", seeker: d.seeker, subject: d.subject, answer: answer as "yes" | "no" };
    case "tentacles":
      if (!d.seeker) return "Set the seekers' location";
      if (!d.subject) return "Choose a tentacle category";
      return {
        type: "tentacles",
        seeker: d.seeker,
        subject: d.subject,
        radiusM: d.radiusM,
        answer: answer === "" ? null : answer,
      };
    case "weather":
      if (!d.seeker) return "Set the seekers' location";
      // Readings are filled in from live data when the question is applied.
      return {
        type: "weather",
        seeker: d.seeker,
        metric: d.metric,
        seekerValue: NaN,
        samples: [],
        answer: answer as "higher" | "lower",
      };
    case "transit-line":
      if (d.route < 0) return "Choose the line you are on";
      return { type: "transit-line", route: d.route, routeName: "", answer: answer as "yes" | "no" };
  }
}

export function questionForm(
  state: AppState,
  mode: "ask" | "answer",
  onDone: (q: Question | null) => void,
  helpers: FormHelpers,
): HTMLElement {
  const d = drafts[mode];
  d.stationSet = helpers.stationSet();
  const preset = effectivePreset(state.settings.size, state.settings.ruleset);
  const types = TYPES.filter((t) => preset.types.includes(t.value));
  if (!preset.types.includes(d.type)) {
    d.type = "radar";
    d.answer = "yes";
  }
  if (d.type === "radar" && !preset.radarM.includes(d.radiusM)) d.radiusM = preset.radarM[0];
  const container = el("div", { class: "card" });
  const rerender = () => container.replaceWith(questionForm(state, mode, onDone, helpers));
  const fallback = state.lastPoint ?? state.settings.origin ?? undefined;
  d.seeker ??= fallback;
  if (mode === "answer" && state.selected !== null && !d.hider) {
    const z = state.zones[state.selected];
    d.hider = { lat: z.lat, lon: z.lon };
  }

  const point = (label: string, value: LatLon | undefined, set: (p: LatLon) => void) =>
    el(
      "div",
      { class: "pick" },
      icon(ICONS.pin),
      el("code", { title: label }, `${label}: ${value ? `${value.lat.toFixed(5)}, ${value.lon.toFixed(5)}` : "not set"}`),
      el("button", { onclick: () => helpers.pick(`Click the map: ${label.toLowerCase()}`, (p) => (set(p), rerender())) }, "Map"),
      el("button", { title: "Use my location", "aria-label": "Use my location", onclick: () => helpers.locate((p) => (set(p), rerender())) }, icon(ICONS.locate)),
    );

  const select = (label: string, value: string, opts: { value: string; label: string }[], set: (v: string) => void) =>
    field(
      label,
      el(
        "select",
        { onchange: (e: Event) => (set((e.target as HTMLSelectElement).value), rerender()) },
        options(opts, value),
      ),
    );

  const setLabels = (filter: (k: string) => boolean) =>
    [...state.sets.values()]
      .filter((s) => filter(s.key))
      .map((s) => ({ value: s.key, label: `${s.label} (${s.features.length})` }));

  const parts: (HTMLElement | null)[] = [];
  const chooseType = (v: QType) => {
    d.type = v;
    d.subject = "";
    d.answer = v === "tentacles" ? "" : ANSWERS[v as Exclude<QType, "tentacles">][0];
    if (v === "tentacles") d.radiusM = preset.tentacles[0]?.radiusM ?? MILE_M;
    if (v === "radar") d.radiusM = preset.radarM[0];
    d.result = undefined;
    rerender();
  };
  const cat = categoryStyle(d.type);
  container.style.setProperty("--cat", cat.color);
  parts.push(
    el(
      "div",
      { class: "qgrid", role: "radiogroup", "aria-label": "Question type" },
      types.map((t) => {
        const c = categoryStyle(t.value);
        return el(
          "button",
          {
            class: `qtile${t.value === d.type ? " active" : ""}`,
            style: `--cat:${c.color}`,
            role: "radio",
            "aria-checked": String(t.value === d.type),
            title: t.label,
            onclick: () => chooseType(t.value),
          },
          icon(c.icon),
          el("span", { class: "qname" }, c.label),
        );
      }),
    ),
    el("div", { class: "qhead" }, icon(cat.icon), el("div", {}, el("strong", {}, cat.label), el("div", { class: "muted" }, cat.blurb))),
  );

  if (d.type === "thermometer") {
    parts.push(point("Seekers started at", d.seeker, (p) => (d.seeker = p)));
    parts.push(point("Seekers ended at", d.to, (p) => (d.to = p)));
    if (d.seeker && d.to) {
      parts.push(
        el(
          "div",
          { class: "muted" },
          `Travelled ${formatDistance(haversine(d.seeker, d.to))}. Allowed: ${preset.thermometerM.map(formatDistance).join(", ")}.`,
        ),
      );
    }
  } else if (d.type !== "transit-line") {
    parts.push(point("Seekers are at", d.seeker, (p) => (d.seeker = p)));
  }

  if (d.type === "radar") {
    parts.push(
      select(
        "Distance",
        String(d.radiusM),
        preset.radarM.map((m) => ({ value: String(m), label: formatDistance(m) })),
        (v) => (d.radiusM = Number(v)),
      ),
    );
  }
  if (d.type === "measuring") {
    parts.push(
      select(
        "Measure to nearest",
        d.subject,
        [{ value: "", label: "Choose..." }, ...setLabels((k) => !!state.sets.get(k)?.measuring)],
        (v) => (d.subject = v),
      ),
    );
  }
  if (d.type === "matching") {
    parts.push(
      select(
        "Match nearest",
        d.subject,
        [
          { value: "", label: "Choose..." },
          { value: "name-length", label: "Station name length" },
          ...setLabels(
            (k) => !!state.sets.get(k)?.matching && (!preset.matchingSubjects || preset.matchingSubjects.includes(k)),
          ),
        ],
        (v) => (d.subject = v),
      ),
    );
  }
  if (d.type === "tentacles") {
    const radii = [...new Set([MILE_M, 15 * MILE_M, ...preset.tentacles.map((t) => t.radiusM)])];
    parts.push(
      el(
        "div",
        { class: "row" },
        select(
          "Category",
          d.subject,
          [{ value: "", label: "Choose..." }, ...setLabels((k) => !["station", "rail-station"].includes(k))],
          (v) => ((d.subject = v), (d.answer = "")),
        ),
        select(
          "Within",
          String(d.radiusM),
          radii.map((m) => ({ value: String(m), label: formatDistance(m) })),
          (v) => ((d.radiusM = Number(v)), (d.answer = "")),
        ),
      ),
    );
  }
  if (d.type === "weather") {
    parts.push(
      select(
        "Compare",
        d.metric,
        WEATHER_METRICS.map((m) => ({ value: m.key, label: m.label })),
        (v) => (d.metric = v),
      ),
      el("div", { class: "muted" }, `Uses current conditions from Open-Meteo at your spot and across every zone still possible. Tell the hider your reading came from Open-Meteo. Places within ${WEATHER_METRICS.find((m) => m.key === d.metric)?.tolerance}${WEATHER_METRICS.find((m) => m.key === d.metric)?.unit} of your reading are kept either way.`),
    );
  }
  if (d.type === "transit-line") {
    const routes = state.feed?.routes ?? [];
    parts.push(
      select(
        "Line the seekers are riding",
        String(d.route),
        [
          { value: "-1", label: "Choose..." },
          ...routes
            .map((r, i) => ({ value: String(i), label: [r.shortName, r.longName].filter(Boolean).join(" ") || r.id }))
            .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
        ],
        (v) => (d.route = Number(v)),
      ),
    );
  }

  if (mode === "ask") {
    if (d.type === "tentacles") {
      const opts = d.seeker ? tentacleOptions(d.seeker, d.radiusM, state.sets.get(d.subject)) : [];
      parts.push(
        select(
          "Hider's answer",
          d.answer,
          [
            { value: "", label: "Not within reach" },
            ...opts.map((o) => ({ value: o.feature.id, label: `${o.feature.name} (${formatDistance(o.dist)})` })),
          ],
          (v) => (d.answer = v),
        ),
      );
    } else {
      parts.push(
        el(
          "div",
          { class: "field" },
          el("span", {}, "Hider's answer"),
          el(
            "div",
            { class: "segmented", role: "radiogroup" },
            ANSWERS[d.type].map((a) =>
              el(
                "button",
                {
                  class: d.answer === a ? "active" : "",
                  role: "radio",
                  "aria-checked": String(d.answer === a),
                  onclick: (e: Event) => (e.preventDefault(), (d.answer = a), rerender()),
                },
                a,
              ),
            ),
          ),
        ),
      );
    }
    const msg = el("div", { class: "status error" });
    parts.push(
      el(
        "button",
        {
          class: "primary wide",
          onclick: async () => {
            const q = toQuestion(d);
            if (typeof q === "string") return void (msg.textContent = q);
            if (q.type === "weather") {
              const metric = WEATHER_METRICS.find((m) => m.key === q.metric)!;
              const alive = state.grid?.zoneAliveFraction();
              const pts = thinPoints(
                state.zones.filter((_, i) => !alive || alive[i] > 0),
                state.settings.size === "large" ? 8000 : 2000,
              );
              msg.className = "status";
              msg.textContent = `Fetching ${metric.label.toLowerCase()} for ${pts.length + 1} places...`;
              try {
                const values = await fetchWeather([q.seeker, ...pts], metric);
                if (!Number.isFinite(values[0])) throw new Error("No reading for your location");
                q.seekerValue = values[0];
                q.samples = pts.map((p, i) => ({ lat: p.lat, lon: p.lon, v: values[i + 1] }));
              } catch (e) {
                msg.className = "status error";
                return void (msg.textContent = `Weather lookup failed: ${(e as Error).message}`);
              }
            }
            if (q.type === "transit-line") {
              const r = state.feed?.routes[q.route];
              q.routeName = r ? r.shortName || r.longName || r.id : String(q.route);
            }
            d.seeker = undefined;
            d.to = undefined;
            onDone(q);
          },
        },
        "Apply answer",
      ),
      msg,
    );
  } else {
    parts.push(point("I am hiding at", d.hider, (p) => (d.hider = p)));
    parts.push(
      el(
        "button",
        {
          class: "primary wide",
          onclick: async () => {
            const q = toQuestion({ ...d, answer: d.type === "tentacles" ? "" : ANSWERS[d.type][0] });
            if (typeof q === "string") d.result = q;
            else if (!d.hider) d.result = "Set where you are hiding";
            else if (q.type === "weather") {
              const metric = WEATHER_METRICS.find((m) => m.key === q.metric)!;
              try {
                const [mine, theirs] = await fetchWeather([d.hider, q.seeker], metric);
                d.result = `Answer: ${mine > theirs ? "higher" : "lower"} (you ${mine}${metric.unit}, seekers ${theirs}${metric.unit})`;
              } catch (e) {
                d.result = `Weather lookup failed: ${(e as Error).message}`;
              }
            } else {
              try {
                // Station questions are about the zone's own station when one is selected.
                const z = state.selected !== null ? state.zones[state.selected] : undefined;
                const a = answerFor(q, d.hider, state.sets, z?.station);
                if (q.type === "transit-line") {
                  const r = state.feed?.routes[q.route];
                  q.routeName = r ? r.shortName || r.longName || r.id : "";
                }
                const answered = { ...q, answer: a } as Question;
                d.result = `Answer: ${describeQuestion(answered, state.sets, formatDistance).split(": ").slice(1).join(": ")}`;
              } catch (e) {
                d.result = e instanceof MissingFeaturesError ? `Load ${e.subject} places first` : (e as Error).message;
              }
            }
            rerender();
          },
        },
        "Work out my answer",
      ),
      d.result ? el("div", { style: "margin-top:6px;font-weight:600" }, d.result) : null,
    );
  }

  container.append(...parts.filter((p): p is HTMLElement => p !== null));
  return container;
}

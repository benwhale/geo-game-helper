# Design

## Goals (from Ben)

1. Hider: where can I get to on public transport plus walking from my start
   point and time, within the hiding period?
2. Hider: how hard would each of those hiding places be to narrow down?
3. Seeker: show every place the hider could have reached since their start.
4. Seeker: apply question answers and watch the options shrink.

## Shape of the solution

A static web app (Vite + TypeScript + Leaflet) that runs entirely in the
browser. No server, so it can be hosted on GitHub Pages and used on a phone
mid-game.

```
GTFS zip ──► gtfs.ts ──► Timetable (stops, connections for one service day)
                              │
start point + time ──► router.ts (Connection Scan Algorithm + walking)
                              │  earliest arrival at every stop, with journeys
                              ▼
                     hiding zones = stops reached by start + hiding period
                              │
   OSM places (Overpass) ─────┤
                              ▼
          candidates.ts: grid of cells covering all hiding zones
                              │  each question answer = predicate on a cell
                              ▼
                  surviving cells and zones, drawn on the map
                              │
          difficulty.ts: simulate a greedy seeker per zone
```

### Routing

* Connection Scan Algorithm (Dibbelt et al.) over one service day, with
  trips past midnight from the previous day included. It gives the earliest
  arrival at every stop in one pass, which is exactly the hider's question.
* Walking: straight-line distance times a detour factor (default 1.3) at a
  configurable speed (default 4.8 km/h). Used for start to first stop, for
  transfers between nearby stops (up to 500 m by default) and as a final
  "walk-only" option.
* Each stop keeps the leg that reached it, so the hider gets a step-by-step
  journey to any zone.

### Candidate area and questions

The candidate area is a grid of cells (default 75 m) inside the union of all
reachable hiding zones. Every question is a predicate on a point, so all
question types share one mechanism:

* Radar: distance to seeker <= r.
* Thermometer: closer to the second seeker position than the first.
* Measuring: distance to nearest feature compared with the seeker's.
* Matching: nearest feature is the same one as the seeker's nearest
  (places from OSM, or GTFS stations for "station name length" and
  "transit line").
* Tentacles: within r of the seeker and the named place is the nearest of
  those within r of the seeker.

A zone stays a candidate while any of its cells survives.

### Difficulty score

For each reachable zone, simulate a seeker who starts where the hider
started, knows the full candidate set, and greedily asks whichever question
from the configured pool splits the remaining candidates most evenly
(maximum entropy). Answers come from the target zone. The score is the
number of questions needed to get down to that zone (or the number of
zones that can never be told apart). Higher is better for the hider. It is
a heuristic: seekers move, and real seekers are not perfect.

### Data

* GTFS: one or more zips the user picks, merged in the browser (ids are
  prefixed per feed; walking transfers join stops across feeds). Most
  cities publish one (Transitland and the Mobility Database list them).
* UK first: England's buses come from the Bus Open Data Service as GTFS,
  rail from the National Rail CIF timetable converted to GTFS, and Scotland
  and Wales buses from TNDS TransXChange converted to GTFS. These are
  national files, so `npm run trim` streams a zip down to a bounding box
  and date window before it goes near a browser.
* Hiding zones can be limited to non-bus stations, as UK feeds include
  every bus stop.
* Places for matching, measuring and tentacles: fetched live from the
  Overpass API for the current map area, or loaded from a GeoJSON file.

### Simulated games

A game is a config (rules, start, seed) plus an ordered list of actions:
clock changes, travel, questions, answers, cards played. `replay()` folds
the actions into the state, checking each against the rules, so every
browser that has the same actions sees the same game. The deck is shuffled
from the seed, and anything non-deterministic (weather readings, the
replacement question for Randomize, photos) is stored inside the action
that introduced it.

Journeys are stored with every point and time along them, so positions
can be worked out at any game time without the timetable. The game clock
is an anchor (game time at a real time, speed, paused) that is itself an
action, so both players share it.

Sync uses a `Transport` with a BroadcastChannel implementation (tabs on
one device). Actions have unique ids and merge by union, ordered by game
time then id. A WebSocket or WebRTC relay can implement the same
interface for remote play. Secrets are hidden by the UI, not by
cryptography: the log holds the hider's moves, so a determined seeker
could read them in developer tools. The same goes for the title and link of
a computer hider's Commons photo: the UI shows only the author and licence
until the round ends, but the action (and so game codes) still holds them.

### Not in the first version

* Admin division, coastline, border and sea level questions (need polygon
  data; the predicate mechanism supports them once loaded).
* Real walking network routing (OSM). Straight line times detour is used.
* Expert Mode presets, once its exact rules are known.
* Curse tasks themselves (they are real-world challenges; the simulator
  shows the card, enforces the casting cost and the question or transit
  block, and the seekers press Cleared when done). Photo, maze and rock
  tower costs are taken on trust.
* A computer seeker, and a relay server for remote play.

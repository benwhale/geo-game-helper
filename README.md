# geo-game-helper

A browser tool for *Jet Lag: The Game* style Hide + Seek played on public
transport. Give it a GTFS timetable, a start point and a start time, and it
works out:

* **Hider:** every station you can reach by the end of the hiding period
  (public transport plus walking), the journey to get there, how long the
  seekers would take to follow, and how hard each hiding zone is to narrow
  down with questions.
* **Seeker:** every hiding zone the hider could have reached, shrinking as
  you enter the answers to radar, thermometer, measuring, matching, tentacle
  and transit line questions.
* **Hider helper:** the honest answer to a seeker's question for where you
  are hiding.

Everything runs in the browser. Nothing is uploaded anywhere. The last
timetable, settings and questions are kept in the browser so a refresh mid-
game does not lose anything.

## Using it

```sh
npm install
npm run dev      # open the printed URL
npm test
npm run build    # static site in dist/
```

1. Download a GTFS zip for the game area (Transitland or the Mobility
   Database list feeds for most cities and many countries) and load it.
2. Pick the game size, date, start time and start point, then
   **Calculate reachable zones**.
3. Optionally **Load from OpenStreetMap** to fetch museums, parks, hospitals
   and the other places that matching, measuring and tentacle questions use.
   You can also load a GeoJSON file of points with a `category` property
   (`museum`, `park`, `hospital`, ... see `src/core/poi.ts`).
4. Switch between **I'm hiding** and **I'm seeking**.

## How it works

See [docs/design.md](docs/design.md) for the design, and
[docs/research.md](docs/research.md) for notes on the Jet Lag game rules
(including the new Expert Mode season) and other games this could help with.

* `src/core/gtfs.ts`: GTFS parsing, service calendars, frequencies.
* `src/core/router.ts`: Connection Scan Algorithm earliest-arrival routing
  with walking access and transfers, plus journey reconstruction.
* `src/core/candidates.ts`: the candidate area as a grid of cells over all
  hiding zones.
* `src/core/questions.ts`: each question type as a predicate on a point.
* `src/core/difficulty.ts`: a simulated greedy seeker that scores each zone.
* `src/ui/`: the Leaflet map and panels.

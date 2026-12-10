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
   Database list feeds for most cities and many countries, and see UK
   timetables below) and load it. You can load several at once.
2. Pick the game size, date, start time and start point, then
   **Calculate reachable zones**.
3. Optionally **Load from OpenStreetMap** to fetch museums, parks, hospitals
   and the other places that matching, measuring and tentacle questions use.
   You can also load a GeoJSON file of points with a `category` property
   (`museum`, `park`, `hospital`, ... see `src/core/poi.ts`).
4. Switch between **I'm hiding** and **I'm seeking**.

## Playing a simulated game

The **Play a game** tab runs a whole round on the real timetable with a
game clock you can pause, speed up (up to 60x) or skip forward.

* **Against the computer:** it picks one of the harder zones it can reach,
  rides there, hides somewhere in the zone and answers every question
  truthfully about 90 game seconds after you ask. It can't take photos,
  so photo questions get the nearest geotagged photo on Wikimedia Commons.
* **Against a person:** pick "A person" as the hider. Open the page in a
  second tab or window and it joins the same game live; one side plays
  Hider and the other Seekers (or play both yourself with "Both"). The
  hider gets the true answer worked out for them and sends it. For
  photos they can take one or pick a view in Street View and attach it.
* **Travel:** "Travel to..." plans the fastest timetable journey to where
  you click and moves you along it as the clock runs. "I'm here" and
  "GPS" set your position directly, for playing in the real world.
* **Rules:** one question at a time, each asked once, answer deadlines,
  draw and keep per question, a 6-card hand, time bonuses that count only
  when still in hand, Veto, Randomize, Discard/Draw, Draw 1 Expand 1,
  Duplicate and Move. Curses are physical challenges, so casting one shows
  its effect to the seekers and they mark it cleared. The endgame starts
  when the seekers are in the zone and off transit; you find the hider by
  getting within 30 m.
* **Game codes:** "Copy game code" snapshots the whole game as text to
  load on another device.

The game is stored as a list of actions (`src/core/sim/game.ts`) that
every browser replays, so a relay server for over-the-internet play only
has to pass actions along (see `Transport` in `src/core/sim/share.ts`).

## UK timetables

UK games are the priority. Useful sources (check each licence; most are the
Open Government Licence):

| Area | Source | Format |
|---|---|---|
| England buses (and trams that report to it) | [Bus Open Data Service](https://data.bus-data.dft.gov.uk/timetable/download/), updated daily | GTFS download available |
| Great Britain rail | National Rail timetable from the [Rail Data Marketplace](https://raildata.org.uk) / Network Rail | CIF, convert with [UK2GTFS](https://itsleeds.github.io/UK2GTFS/) or [ATOCCIF2GTFS](https://github.com/odileeds/ATOCCIF2GTFS) |
| Scotland and Wales buses | [Traveline National Dataset](https://www.data.gov.uk/dataset/traveline-national-dataset) | TransXChange, convert with UK2GTFS |
| Greater Manchester buses and Metrolink | [TfGM GTFS](https://www.data.gov.uk/dataset/gm-public-transport-schedules-gtfs) | GTFS |
| Historical GB snapshots | [UBDC timetable archive](https://ubdc.ac.uk/news/an-open-access-public-transport-timetable-archive-for-great-britain) | GTFS and TransXChange |

National feeds are far too big for a browser, so trim them to the game
area and dates first. This streams the zip, so multi-gigabyte files are fine:

```sh
# 25 km either side of central London, for a Saturday game
npm run trim -- england_gtfs.zip london.zip --around 51.5074,-0.1278,25 --from 2026-12-12
# or an explicit box: west,south,east,north
npm run trim -- rail_gtfs.zip rail-se.zip --bbox -1.0,51.0,0.8,52.0 --from 2026-12-12 --to 2026-12-13
```

Then load both trimmed zips together (the file picker takes several). Bus
and rail stops near each other are linked by walking transfers. With
tens of thousands of bus stops, you will probably want **Hiding zones can be
at: rail, metro, tram and ferry stations only**, so buses count for getting
around but zones sit at proper stations, as on the show.

Expert Mode weather questions use live readings from
[Open-Meteo](https://open-meteo.com), whose free API is for non-commercial
use. Each location counts towards its rate limits, so readings are thinned
to one per 2 km (8 km in large games).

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
* `src/core/trim.ts`, `scripts/trim-gtfs.ts`: streaming GTFS trimmer.
* `src/core/sim/`: the simulated game: hider deck (`cards.ts`), timetable
  journeys with positions over time (`travel.ts`), the rules as a replayable
  action log (`game.ts`), the question menu (`menu.ts`), the computer hider
  (`bot.ts`) and game codes and sync (`share.ts`).
* `src/ui/`: the Leaflet map and panels (`sim.ts` for the Play tab).

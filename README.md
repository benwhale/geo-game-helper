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

1. **In Great Britain**, when the app is served by its own server (`npm run dev`,
   `npm run phone`, `vite preview` or the Docker setup), you can skip this
   step: set the start point and press Calculate, and the server fetches
   National Rail, the buses, trams and Tube (England), and the places for
   that area (see [Automatic timetables](#automatic-timetables-great-britain)).
   Otherwise, or for buses in Scotland and Wales and other countries,
   download a GTFS zip for the game area
   (Transitland or the Mobility Database list feeds for most cities and
   many countries, and see UK timetables below) and load it. You can load
   several at once.
2. Pick the game size, date, start time and start point, then
   **Calculate reachable zones**.
3. Optionally **Load from OpenStreetMap** to fetch museums, parks, hospitals
   and the other places that matching, measuring and tentacle questions use.
   You can also load a GeoJSON file of points with a `category` property
   (`museum`, `park`, `hospital`, ... see `src/core/poi.ts`).
   Places come from the public Overpass API. If `overpass-api.de` is busy
   or unreachable, the app tries `overpass.private.coffee` and then
   `overpass.kumi.systems` (community-run servers). Every server it asks
   sees the bounding box of the game area, which is roughly where the
   players are.
4. Switch between **I'm hiding** and **I'm seeking**.

### On your phone, served from your computer

Phones only allow location access on HTTPS pages, so the easiest way to use
it during a game is to serve it from your computer over
[Tailscale](https://tailscale.com):

1. Install Tailscale on the computer and the phone, signed in to the same
   account.
2. On the computer, run:

   ```sh
   npm install
   npm run phone
   ```

   This builds the app, serves it with `vite preview`, and puts it behind
   `tailscale serve`, which gives it a real HTTPS certificate on your
   `*.ts.net` name. It prints the URL to open on the phone, such as
   `https://my-pc.tailnet-name.ts.net:8443/`. It uses its own HTTPS port
   (8443) so it can run alongside other apps you serve with Tailscale on
   the usual port 443; set `PHONE_HTTPS_PORT` to pick another one.
3. The first time, Tailscale prints a link to turn on Serve (HTTPS) for your
   tailnet. Open it, approve, and the command carries on.

Press Ctrl+C to stop; that removes this app's Tailscale serve config and
leaves anything else alone. Use
`npm run phone -- --dev` to serve the dev server with live reload instead.
Only devices on your tailnet can reach it; nothing is public.

The phone has its own browser storage, so load the timetable (ideally a
trimmed zip from `npm run trim`) and any places file **on the phone**.
Nothing is shared from the computer's browser.

If the script is killed without a chance to clean up (for example the
window is closed), the serve config can stay on. Check it with
`tailscale serve status` and clear just this app with
`tailscale serve --https=8443 off` (`tailscale serve reset` clears
everything, including other apps).

### Always on, with Docker

To keep it running whenever the computer is on, and pick up new versions
of `main` by itself, run it in Docker (Docker Desktop on Windows or macOS):

```sh
docker compose -f deploy/docker-compose.yml up -d --build
tailscale serve --bg --https=10000 http://127.0.0.1:4173
```

The container clones this repository, builds it and serves it on
`127.0.0.1:4173` (only this computer can reach it directly). Every five
minutes it checks `main` for new commits and rebuilds; if a build fails it
keeps serving the last good one. It restarts with Docker, and Tailscale
remembers the `serve` setting, so after a reboot the app comes back on its
own as long as Docker Desktop starts at login.

Pick any free HTTPS port for `--https` (see `tailscale serve status`) so it
does not clash with other apps you serve. Change `BRANCH` or
`UPDATE_INTERVAL` in `deploy/docker-compose.yml` to follow another branch
or check more or less often. `docker logs geo-game-helper-web-1` shows the
builds. Stop it with `docker compose -f deploy/docker-compose.yml down`.
The container runs as an unprivileged user and installs dependencies with
`--ignore-scripts`, since it builds whatever lands on `main` without a
human step. If you started an earlier version that ran as root, recreate
its volume once with `docker compose -f deploy/docker-compose.yml down -v`
before `up -d --build`.
While it runs, `npm run phone` cannot use port 4173.

## Playing a simulated game

Open the **Play** tab, pick a city (or your own spot), pick who hides, and
press **Start the game**. The app fetches the timetable, works out the hiding
zones and opens the game: the map fills the screen, your cards sit along the
bottom, and one line says what to do now.

* **Ask:** tap a category card, then a question card. A radar shows its circle
  on the map, and how many places a yes or a no would leave, before you ask.
  Answers, photos and curses pop up large, with how far the map shrank.
* **Travel:** tap the map. You see the journey (walks and coloured lines) and
  press Go. Zoomed out, a tap means the nearest station.
* **The clock against the computer** looks after itself: it stops while a
  pop-up is open, runs at normal speed while you think, and runs fast while
  you wait for a train or an answer. The skip button jumps to the next thing
  that happens. Against a person you set the speed.
* **The endgame against the computer:** each time you stop in the zone you
  hear if you are cold, warm, hot or boiling, since you can't look around.
  Walking within 30 m of the hider finds them, however fast the clock runs.
* **Answers the app can't find:** if no photo or weather reading can be
  fetched for the computer, the question is given back and earns it nothing.

* **Hunt the computer:** it picks one of the harder zones it can reach,
  rides there, hides somewhere in the zone and answers every question
  truthfully about 90 game seconds after you ask. It plays its cards too:
  it vetoes or randomizes a question whose "yes" would give a lot away,
  casts a curse at most every 15 game minutes once you've been seeking
  for 10, plays Draw 1, Expand 1 and Discard / Draw, and keeps curses over
  small time bonuses. It never plays Move.
* **Hide from the computer:** pick "You" under "Who hides?". Tap the map to
  travel (or press **Pick for me**), then answer questions and play curses
  while the computer seekers come after you on the real timetable. The green
  area shows where they still think you could be. The clock stops whenever
  you have something to decide. The seekers know only what a person in their
  place would: your answers, where they have been and how warm each search
  was. They ask every kind of question except photos and weather, which they
  can't make use of. A curse with a task holds them up for about as long as
  the task would take, and a few others slow every step; cards that do
  nothing to a computer say so. They give up after 6, 9 or 18 hours (small, medium,
  large). Their thinking is in `src/core/sim/seeker.ts`.
* **Against a person:** pick "A friend" under "Who hides?", then your side. Open
  the page in a second tab or window and it joins the same game live. You can
  swap sides at the top of the screen, to play both yourself. The hider gets
  the true answer worked out for them and sends it.
* **Photos, automatically:** photo questions are answered with a real
  geotagged photo from Wikimedia Commons (which includes the Geograph
  Britain and Ireland collection, so most of the UK is covered). The app
  searches for one matching the prompt ("Train platform", "A tree",
  "Place of worship"...) within the hiding zone, and falls back to the
  nearest photo of anything. The computer hider does this by itself; a
  person hiding virtually presses **Find a photo for me** (or attaches
  their own photo or a Street View screenshot). Expert Mode's random
  location rolls the spot first. Titles and links, which often name the
  place, stay hidden until the round ends.
* **The card deck:** new draws pop up as big cards for you to tap the ones to
  keep, and your hand sits along the bottom. Tap a card to read it in full and
  play, cast or throw it away; when it needs other cards (a Discard, a
  Duplicate, a curse's casting cost) it offers the ones that fit. Seekers see
  how many cards the hider holds, and the whole hand is revealed at the end.
* **Expansion Pack Vol. 1 (optional):** tick "Add Expansion Pack Vol. 1 to
  the deck" before starting a game to shuffle in its 80 cards: 50 more
  curses, bigger and percentage time bonuses, Discard 3 Draw 4, Draw 2
  Expand 2, Time Traps, Discard Me and Nothing. Time Traps go on a station
  you click on the map and spring by themselves when the seekers' journey
  passes through. The simulator works out what it can (costs, dice, vetoes
  and swaps, zone size, frozen seekers, predictions, the one lie) and leaves
  the rest (a photo, push-ups, a queue) to the players. The computer hider
  only casts the curses that make sense without a person. Card text comes
  from players' transcriptions; see `docs/research.md`.
* **Draft Expert deck:** Expert Mode games deal a draft of the Expert deck
  unless you untick it before starting. It has 100 cards in the home game's
  proportions: the twelve Expert curses whose text is known, Random Time
  Bonuses, 45-minute bonuses, no 5-minute ones, and home game cards for the
  rest. Most counts are estimates; "What's in the draft deck" on the start
  screen says which. To add a card as it turns up, see the top of
  `src/core/sim/expert.ts`.
* **Ending:** the round ends when you find the hider, or when the seekers
  press **Give up** (twice, under More). The result shows the
  hider's total time with bonuses and their final hand, and **Play again**
  starts a new round with the same setup.
* **Playing outdoors:** in a game against a person, "I'm here now" (after a
  tap on the map) and "Use my location" (under More) set your position.
* **Rules:** one question at a time, each asked once, answer deadlines,
  draw and keep per question, a 6-card hand, time bonuses that count only
  when still in hand, Veto, Randomize, Discard/Draw, Draw 1 Expand 1,
  Duplicate and Move. All 24 curses carry their real card text,
  casting cost and per-size numbers: the simulator enforces discard and
  dice costs, blocks questions or transit until the seekers mark a curse
  cleared, runs timed curses, Drained Brain bans, Spotty Memory rolls and
  the Overflowing Chalice, and adds curse bonuses (egg cracked, lemon
  dropped) to the hider's time. The endgame starts
  when the seekers are in the zone and off transit; you find the hider by
  getting within 30 m.
* **Game codes:** "Copy game code" snapshots the whole game as text to
  load on another device.

The game is stored as a list of actions (`src/core/sim/game.ts`) that
every browser replays, so a relay server for over-the-internet play only
has to pass actions along (see `Transport` in `src/core/sim/share.ts`).

## Automatic timetables (Great Britain)

Browsers cannot download the Bus Open Data Service feeds themselves: the
site sends no CORS headers and the files are hundreds of megabytes. So
the app's own server does it (`server/timetables.ts`, a Vite plugin, so
it runs wherever the app is served with Vite, including the Docker setup):

1. When you press Calculate, the app asks for the timetables for the
   start point: the BODS region it is in (from the ONS region boundaries
   in `server/regionShapes.ts`), any other region within 3 km (small
   game), 8 km (medium) or 30 km (large) of it, and National Rail. A
   Manchester or London game gets just its own region plus rail, since
   each region's feed already has the buses that cross its boundary.
2. The server downloads each region's GTFS (at most once a day; BODS
   updates daily). A copy up to a week old is used at once while the
   newer one downloads, so only the first game in an area waits. It cuts
   it down to the game day and about 35 km around the start (15 km small,
   100 km large), and caches the result.
3. The app loads those small zips (London: 75 MB instead of 333 MB) and
   then fetches places from OpenStreetMap for the same area.

Measured on a cloud machine: the first London game took about
a minute on the server (most of it cutting the 1.6 GB of stop times), and
later London games are ready in about 8 seconds. Downloads depend on your
connection (London 333 MB, North West 245 MB, South East 420 MB).
Changing the date or moving the start point outside the area fetches
again. Zips you load yourself are never replaced.

The cache lives in `.cache/timetables` or `$TIMETABLE_CACHE` (the Docker
setup keeps it on its volume). Cut-down days are kept to 2 GB in total and
deleted after a week or when their region is downloaded again. Each region
you have played in stays as one full download (300 to 420 MB each) so it
can be cut again without re-downloading. Only one day is cut at a time, so
the server needs about 1 GB of memory at most. Only the app itself can ask
for timetables: requests from other websites are refused.

### National Rail

National Rail comes from [Planar Network's daily GTFS build](https://planarnetwork.github.io/gb-transit/)
of the Rail Delivery Group timetable
(`gtfs-national-rail-only.zip`, about 25 MB, all of Great Britain, three
months ahead). It needs no account or API key. It is the same file
[Transitous](https://transitous.org) uses. It contains data from the Rail
Delivery Group under the Rail Settlement Plan data licence, the DfT under
the Open Government Licence and National Rail Enquiries under the
Knowledgebase licence. Cutting it to a day and area takes about 3 seconds.

To use your own build instead (for example one you convert yourself from
the Rail Data Marketplace "Timetable - Full Refresh" CIF with
[UK2GTFS](https://itsleeds.github.io/UK2GTFS/) or
[dtd2mysql](https://github.com/planarnetwork/dtd2mysql)), set
`RAIL_GTFS_URL` to its address in the server's environment.

Not covered automatically: buses, trams and ferries in Scotland and Wales.
Load those as zips.

## UK timetables

UK games are the priority. Useful sources (check each licence; most are the
Open Government Licence):

| Area | Source | Format |
|---|---|---|
| England buses (and trams that report to it) | [Bus Open Data Service](https://data.bus-data.dft.gov.uk/timetable/download/), updated daily | GTFS download available |
| Great Britain rail | [Planar Network GTFS](https://planarnetwork.github.io/gb-transit/) (fetched automatically), built from the Rail Delivery Group timetable on the [Rail Data Marketplace](https://raildata.org.uk) | GTFS, or CIF to convert with [UK2GTFS](https://itsleeds.github.io/UK2GTFS/) |
| Scotland and Wales buses | [Traveline National Dataset](https://www.data.gov.uk/dataset/traveline-national-dataset) | TransXChange, convert with UK2GTFS |
| Greater Manchester buses and Metrolink | [TfGM GTFS](https://www.data.gov.uk/dataset/gm-public-transport-schedules-gtfs) | GTFS |
| Historical GB snapshots | [UBDC timetable archive](https://ubdc.ac.uk/news/an-open-access-public-transport-timetable-archive-for-great-britain) | GTFS and TransXChange |

BODS regional zips load directly: the app reads them in chunks and keeps
only the game day, so the whole London feed (333 MB zip, 1.6 GB of stop
times) loads in about 30 seconds on a laptop. Regional downloads are at
`https://data.bus-data.dft.gov.uk/timetable/download/gtfs-file/<region>/`
(for example `london`, `north_west`). See [docs/uk-testing.md](docs/uk-testing.md)
for timings on real data.

On a phone, use a zip cut down with `npm run trim` (below): a whole
regional zip is read on the main thread and kept in memory to reload other
dates, which is likely to freeze or crash a mobile browser.

The all-England feed is too big for a browser, so trim it to the game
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
  (`bot.ts`), the clock and search hints (`pace.ts`), and game codes and sync
  (`share.ts`).
* `src/ui/`: the Leaflet map and panels (`sim.ts` for the Play tab).

## Data credits

The app shows these on the map when it uses them:

* Map tiles and places: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
* Bus, tram and Tube timetables: Department for Transport
  [Bus Open Data Service](https://www.bus-data.dft.gov.uk), and stops from
  DfT NaPTAN, both under the
  [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
* National Rail timetable: Rail Delivery Group (Rail Settlement Plan data
  licence) and National Rail Enquiries (Knowledgebase licence), converted
  to GTFS by [Planar Network](https://planarnetwork.github.io/gb-transit/).
* Region boundaries used by the server to pick bus regions: Office for
  National Statistics, OGL v3.0. Contains OS data © Crown copyright and
  database right 2025.

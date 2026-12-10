# Jet Lag: The Game, research notes

Notes on the game designs this tool supports, written December 2026.

## Hide + Seek (seasons 9, 12, 13.5, 16 and 20, plus the home game)

Rules below follow the published home game ("Hide and Seek Transit Game"),
as transcribed at jet-lag-web.pages.dev. The TV seasons use close variants.

### Round structure

| Game size | Typical area | Hiding period | Hiding zone radius | Thermometer distances |
|---|---|---|---|---|
| Small | town, small city, part of a big city | 30 min | 0.25 mi (400 m) | 0.5, 3 mi |
| Medium | major city or metro area | 60 min | 0.25 mi (400 m) | 0.5, 3, 10 mi |
| Large | region or country | 180 min | 0.5 mi (800 m) | 0.5, 3, 10, 50 mi |

* During the hiding period the hider travels by foot or public transport to any
  transit station inside the game map.
* When the hiding period ends, the **hiding zone** is a circle around the
  station the hider is at. The hider can move freely inside it until the endgame.
* Seekers share their location with the hider for the whole round.
* The hider's score is the time until they are found. Best round wins.

**What this means for a tool:** the set of places a hider can be is exactly
"the circles around stations the hider can reach by start time + hiding period".
That is a transit earliest-arrival problem, not a general isochrone.

### Question categories

All answers must be given within 5 minutes (photos 10 or 20 minutes). After
answering, the hider draws cards (curses, time bonuses, powerups).

| Category | Question | Answer | Hider draws | Geometry it implies |
|---|---|---|---|---|
| Matching | "Is your nearest ___ the same as my nearest ___?" | yes/no | 3 keep 1 | Voronoi cell of the seeker's nearest feature (in or out) |
| Measuring | "Compared to me, are you closer to or further from ___?" | closer/further | 3 keep 1 | Inside or outside the band "distance to nearest ___ < seeker's distance" |
| Radar | "Are you within ___ of me?" (0.25, 0.5, 1, 3, 5, 10, 25, 50, 100 mi or any) | yes/no | 2 keep 1 | Disc around seeker, or its complement |
| Thermometer | "After travelling ___, am I hotter or colder?" | hotter/colder | 2 keep 1 | Half plane split by the perpendicular bisector of the seeker's two positions |
| Tentacles | "Within ___ of me, which ___ are you nearest to?" (1 mi in medium/large; 15 mi in large) | a named place, or "not in reach" | 4 keep 2 | Voronoi cell of the named place, clipped to the seeker's disc |
| Photo | Tree, sky, selfie, widest street, tallest structure, train platform... | a photo | 1 keep 1 | Not computable, used by eye |

Matching subjects: commercial airport, transit line, station name length,
street or path, 1st to 4th administrative division, mountain, landmass, park,
amusement park, zoo, aquarium, golf course, museum, movie theatre, hospital,
library, foreign consulate.

Measuring subjects: commercial airport, high-speed rail line, rail station,
international border, 1st and 2nd admin division border, sea level,
body of water, coastline, mountain, park, and the same places of interest
and utilities as matching.

Tentacle subjects: museums, libraries, movie theatres, hospitals (1 mi);
metro lines, zoos, aquariums, amusement parks (15 mi, large only).

### The hider deck

From the card list at jet-lag-web.pages.dev/cards and its rule pages:

* Time bonuses: 25, 15, 10, 3 and 2 cards worth 5, 10, 15, 20 and 30 min
  in large games. Each card prints three values, and the small and medium
  values used here (2/4/6/8/12 and 3/6/9/12/18) are my reading of the
  physical cards, not confirmed from the site. They count only if still
  in hand when the hider is found.
* Powerups: Veto (4), Randomize (4), Discard 1 Draw 2 (4), Discard 2 Draw 3
  (4), Draw 1 Expand 1 (2), Duplicate (2), Move (1).
* 24 curses, one each. Casting costs vary by game size and are printed
  on the cards, which the site doesn't list, so the simulator leaves costs
  to the players. Its curse texts are paraphrases.
* Hand limit 6 (Draw 1 Expand 1 raises it); over the limit, play or discard
  at once. Answers are due within 5 min, photos 10 min (20 in large games).
* Expert Mode's deck isn't known yet; the simulator uses the home game deck
  with Expert Mode's draw rules.

### Hide + Seek: Italy (season 20, "Expert Mode")

Premiered in cinemas on 5 December 2026 and is now airing on Nebula: a
six-day game across Italy. Nebula says Expert Mode "removes the game's most
powerful questions" and adds "new mechanics that punish seekers for making
mistakes".

The question menu shown on screen (screenshot from Ben):

| Category | Options | Hider draws |
|---|---|---|
| Matching | 21 subjects (below) | yes: 2 keep 1, no: 4 keep 2 |
| Radar | ¼, 5, 10, 25, 50 mi | as above |
| Thermometer | 25 mi, 50 mi | as above |
| Weather (new) | 5 icons: temperature, rain, humidity, fan or wind turbine, wind | 2 keep 1 |
| Photo | 21 icons | 1 keep 1 |

Measuring and tentacles are gone. The matching icons read as: admin
divisions 1 to 4, a fifth admin-division icon with a pin, island or beach,
body of water, a roundel (likely metro or transit line), cinema, museum,
station name length, airport, a sphere (unclear: possibly stadium or
globe), zoo, library, a city or buildings icon with a pin, a leaf (likely
nature reserve or forest), train (likely transit line or rail station),
park, golf course and hospital. Icon meanings are my reading of the image,
not confirmed rules.

The tool's **Expert Mode** ruleset uses the radar and thermometer options
above, offers only matching, radar, thermometer and transit line questions,
and leaves measuring and tentacles out of the difficulty simulation.
Admin division, coast and water questions are listed as not modelled yet.

**Weather** (from Ben): each weather question asks whether the hider's
reading is higher than the seekers', for example "is your wind speed higher
than mine?", and the same for humidity. Temperature and rain presumably
work the same way. The tool applies these with live current conditions
from Open-Meteo, sampled at the seekers' spot and across every zone still
possible (about one sample per 2 km, as weather models are coarser than
that). The fan icon's meaning is unconfirmed, so wind gusts is offered as
a guess.

**Photo** questions known so far (from Ben):

* Tallest mountain visible from the train station
* The train station building
* Tallest building, now "over 4 storeys" (or none)
* Largest body of water, split into inland and coastal versions
* Widest street in the zone
* Three buildings visible from the station
* **Random location (new):** the card rolls a direction from the station
  (e.g. SE), a distance from the station (e.g. 200 ft) and a facing
  direction (e.g. SW). The hider panel has a helper that rolls or takes
  these and marks the spot and facing on the map. The range of distances on
  the card isn't known, so the roller uses multiples of 100 ft inside the
  zone.

The menu shows 21 photo icons, so this list is incomplete. Photos can't
narrow the map, so they are listed for reference only.

### Existing community tools

* `taibeled/JetLagHideAndSeek`: web map that applies radar, thermometer,
  matching, measuring and tentacle answers using OSM data. No transit
  reachability.
* `MKuranowski/HSTool` (GPL-3.0): React + Leaflet tool driven by hand-made
  JSON presets of stations and places. No reachability.
* Map Calipers (iOS) and Jet Lag Hide & Seek Mapper (iOS): drawing helpers.

None of them answer "where could the hider actually have got to by public
transport", or score how hard a hiding spot is to find. That is this tool's
gap to fill.

## Other Jet Lag games and how this tool helps

| Season(s) | Game | Core mechanic | How reachability helps |
|---|---|---|---|
| 3, 7, 11, 15 | Tag Eur It | Runners head to destinations, chasers track them by GPS | Runner: which destinations can I reach before the chasers can? Chaser: compare both isochrones to find interception points. |
| 14 | Snake | Snaker traces the longest rail path, blockers block it | Reachable stations within time, rail-only graph |
| 1, 4, 10, 13, 17, 18 | Connect 4, Battle 4 America, Au$tralia, Schengen Showdown, Rail Rush, Stateside Scramble | Claim regions or stations by visiting them | Which claimable places can I reach in the time left, and in what order? |
| 2, 5, 8, 19 | Circumnavigation, Race to the End of the World, Arctic Escape, Japanorama | Point-to-point races with challenges | Fastest route given the current time, and what is reachable around a challenge site |
| 6 | Capture the Flag | Capture fixed objectives, defend your own | Isochrones of both teams around each flag |

## Other geo games the same engine fits

* **Scotland Yard / Mister X style transit chases** (and "Hunted" style
  manhunts): a fugitive's possible area grows from each check-in by the same
  earliest-arrival computation.
* **Tube Challenge and "visit every station" records**: earliest arrival with
  real timetables is the core subroutine.
* **Rogaining and score orienteering on transit**: which control points fit
  in the time budget.
* **Geocaching or location-based games (Ingress, Pokémon Go events)**:
  plan which targets are reachable before a deadline.
* **Home-grown "transit bingo" and station-claiming games** like the ones in
  the Jet Lag claiming seasons.

## Sources

* Rule transcriptions: <https://jet-lag-web.pages.dev/docs/quick_start_guide>,
  <https://jetlag-hide-and-seek.pages.dev/docs/quick_start_guide/hiding_zones>,
  <https://jet-lag.pages.dev/docs/quick_start_guide/round_start>
* Season 20 announcement: <https://press.nebula.tv/nebula-brings-jet-lag-the-game-back-to-the-big-screen-for-season-20-with-international-theatrical-event-across-the-u-s-the-u-k-and-canada/>,
  <https://nebula.tv/jetlag/season/20>
* Season list: <https://en.wikipedia.org/wiki/Jet_Lag:_The_Game>
* Community tools: <https://github.com/taibeled/JetLagHideAndSeek>,
  <https://github.com/MKuranowski/HSTool>

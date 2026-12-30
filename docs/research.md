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

Read from the card images at jet-lag-web.pages.dev/cards (the same fan site
as lifack.ch/cards) and its rule pages on 10 Dec 2026. The full card text and
the structured data the simulator uses are in `src/core/sim/curses.ts` and
`src/core/sim/cards.ts`. 100 cards: 55 time bonuses, 21 powerups, 24 curses
(plus 25 blanks, left out).

* **Time bonuses**, minutes for small / medium / large games (confirmed from
  the card images): 2/3/5 ×25, 4/6/10 ×15, 6/9/15 ×10, 8/12/20 ×3,
  12/18/30 ×2. They count only if still in hand at the end of the round.
* **Powerups** (printed text, shortened):
  * Veto question ×4: play instead of answering; no answer, no reward. The
    question still counts as asked.
  * Randomize question ×4: play instead of answering; a random unasked
    question from the same category is asked instead. The original can be
    asked again.
  * Discard 1, draw 2 ×4 and Discard 2, draw 3 ×4: discard other cards, then
    draw and keep that many.
  * Draw 1, expand 1 ×2: draw one, and hold one more card for the rest of
    the round (7, or 8 with both).
  * Duplicate another card ×2: play as a copy of any card in hand; at the end
    of the round it can copy a time bonus.
  * Move ×1: discard your hand and tell the seekers your station; you get
    **10 / 20 / 60 minutes** to set up a new zone while the seekers freeze and
    your timer pauses. Not in the endgame.
* **Curses**, one each. Casting cost, then effect (S / M / L where the card
  prints three values). Only one curse that stops questions or transit can
  be active at a time.

| Curse | Casting cost | Effect |
|---|---|---|
| Bridge Troll | Seekers at least 1 / 5 / 30 mi away | Next question must be asked from under a bridge |
| Cairn | Build a rock tower | Seekers build a rock tower as tall as yours before asking |
| Distant Cuisine | Be at the restaurant | Seekers eat at a restaurant of a country at least as far away before asking |
| Drained Brain | Discard your hand | Ban three questions in different categories for the rest of the run |
| Egg Partner | Discard two cards | Seekers get an egg before asking; it is a team member; +30 / 45 / 60 min if it cracks or anyone is abandoned. Not in endgame |
| Endless Tumble | Roll a die: 5 or 6, no effect | Seekers roll a die 100 ft and land a 5 or 6 before asking; +10 / 20 / 30 min if they hit someone |
| Gambler's Feet | Roll a die: even, no effect | For 20 / 40 / 60 min seekers roll a die for how many steps they may take |
| Hidden Hangman | Discard 2 cards | Seekers beat you at hangman before asking or boarding transit; clears after 1 / 2 / 3 losses plus 10 min |
| Impressionable Consumer | Seekers' next question is free | Seekers enter a place or buy a product they saw advertised (100 ft+ away) before asking |
| Jammed Door | Discard two cards | For 0.5 / 1 / 3 h seekers roll 2 dice (7+) to go through doorways; retry after 5 / 10 / 15 min |
| Labyrinth | Draw a maze | Spend up to 10 / 20 / 30 min drawing a maze; seekers solve it before asking |
| Lemon Phylactery | Discard a powerup | Each seeker wears a lemon before asking; +30 / 45 / 60 min if one falls off. Not in endgame |
| Luxury Car | A photo of a car | Seekers photograph a more expensive car before asking |
| Mediocre Travel Agent | Destination further from you than they are | Seekers go to a place within 0.25 / 0.25 / 0.5 mi you pick, stay 5 / 5 / 10 min, send 3 photos and bring a souvenir; +30 / 45 / 60 min if it's lost |
| Overflowing Chalice | Discard a card | Next three questions: draw one extra card (keep the same number) |
| Ransom Note | Spell "ransom note" as a ransom note | Next question must be a cut-out ransom note of 5+ words |
| Right Turn | Discard a card | For 20 / 40 / 60 min seekers only turn right at street intersections |
| Spotty Memory | Discard a time bonus | Rest of run: one rolled category is disabled, rerolled after each question |
| The Bird Guide | Film a bird | Film a bird up to 5 / 10 / 15 min; seekers film one as long before asking |
| The Unguided Tourist | Seekers must be outside | Seekers find a Street View spot within 500 ft before asking or using transit |
| The U-Turn | Seekers heading the wrong way | Seekers get off at the next station (if served again within 0.5 / 0.5 / 1 h) |
| Urban Explorer | Discard 2 cards | Rest of run: no questions on transit or in stations |
| Water Weight | Seekers within 1,000 ft of water | Seekers carry 2 L of liquid each for the rest of the run, got before asking; +30 / 30 / 60 min if lost |
| Zoologist | A photo of an animal | Seekers photograph a wild animal of the same class before asking |

* Hand limit 6 (Draw 1 Expand 1 raises it); over the limit, play or discard
  at once. Answers are due within 5 min, photos 10 min (20 in large games).
* What the simulator enforces: discard costs, the Bridge Troll distance,
  dice costs (seeded rolls), the one-blocking-curse rule, question and
  transit blocks until the seekers press Cleared, timed curses expiring,
  Drained Brain bans, Spotty Memory rolls, Urban Explorer (no questions while
  riding), Overflowing Chalice extra draws, the free question, the endgame
  restriction, and curse bonuses (pressed by either side when earned).
  Photo, maze, rock and restaurant costs are left to the players.
* **Expansion Pack Vol. 1** (checked 30 Dec 2026): 95 cards in the box, 80 of
  them playable; the rest are a rules card and 14 curses printed again in
  the other units. In `src/core/sim/expansion1.ts`, an optional deck.
  * Contents: 50 curses; time bonus 20/36/60 min x4; +5% x4; +10% x4;
    Discard 3 Draw 4 x4; Draw 2 Expand 2 x2; Discard Me x2; Nothing x5; Time
    Trap x5 (+4/6/10 min every 15/30/60 min).
  * Curse text and costs: two player transcriptions,
    <https://austins.computer/low-effort/jetlag-expansion-curses.html> and
    <https://github.com/lucacasonato/jetlagapp> (`rules/expansion_deck.md`),
    agree on all 50 except the casting cost of the Seventh Seal ("Discard six
    curses" in the first, none in the second). They may share an origin.
  * The other cards and all counts come from the second one only, and match
    the inventory in <https://github.com/leoherzog/jltg-hide-and-seek>.
  * Rulings: the official <https://rules.jetlagthegame.com/expansion/>.
  * To check against real cards: the Seventh Seal's cost; the 20 / 36 / 60
    time bonus (24 would fit the other bonuses' pattern better than 20); what
    the Untethered Spirit's cost "The tracker is reversed" means (the app
    shows the hider to the seekers and hides the seekers from the hider).
* **Expert Mode deck:** the Expert Mode Expansion Pack (50 cards, an Expert
  investigation book and rulebook) went on sale on the Nebula store on
  25 Nov 2026. No card list is public yet. Two cards are legible in the
  store's product photos:
  * Curse of the Pocketwatch. Cost: reduce your hand size by 1. For the rest
    of the round you may keep as many time bonuses as you like from any draw
    (keeping several counts as one card kept).
  * Curse of the Sandman. Cost: discard everything in your hand other than
    time bonuses. Remove everything other than time bonuses from the deck for
    the rest of the round.
  The photos also show an Expert time bonus of 4 / 6 / 10 min and the Random
  Time Bonus. Season 20 has since shown ten more curses with their full text
  and the Random Time Bonus's values (10 to 60 min, one die).
* **Draft Expert deck** (30 Dec 2026, `src/core/sim/expert.ts`): what Expert
  Mode games deal until the real list is known.
  * Seen on screen or in photos: the text of twelve curses; the Random Time
    Bonus's large-game values.
  * Reported by viewers: 4 Vetoes and 2 Duplicates; no 5-minute bonuses;
    10-minute ones unchanged; 45-minute ones (three held at once); a base
    game Luxury Car.
  * Estimated: that the deck is 100 cards split 55 / 21 / 24 like the home
    game's; every other count; which 12 home game curses stay; small and
    medium values of the Random Time Bonus, the 45-minute bonus and
    Rochambeau's cost (40% and 60% of large, the home game's usual ratio).
  * Left out, text unknown: William Tell, Cha Cha Slide, Hitchhiker, Doorman
    and Open Heart.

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
* Hider deck: card images <https://jet-lag-web.pages.dev/cards> (mirror of
  <https://www.lifack.ch/cards>), rulings
  <https://jet-lag-web.pages.dev/docs/hiding/the_hider_deck/curses>,
  <https://jet-lag-web.pages.dev/docs/hiding/the_hider_deck/powerups>,
  <https://jet-lag-web.pages.dev/docs/hiding/the_hider_deck/time_bonuses>
* Expert Mode Expansion Pack: <https://store.nebula.tv/products/jet-lag-the-game-expert-mode-expansion-pack>
* Community tools: <https://github.com/taibeled/JetLagHideAndSeek>,
  <https://github.com/MKuranowski/HSTool>

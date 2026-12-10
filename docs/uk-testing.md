# Testing on real UK data (December 2026)

Feeds: Bus Open Data Service (BODS) regional GTFS, downloaded 10 Dec 2026,
used whole (not trimmed).

| Feed | Zip | stop_times.txt | Rows | Trips |
|---|---|---|---|---|
| London | 333 MB | 1.6 GB | 19.2 M | 520 k |
| North West (Manchester) | 245 MB | 726 MB | 8.5 M | 207 k |

Both include buses and trams (Metrolink, Tramlink); London also has the
Tube, DLR and a few rail routes. National Rail is not in BODS: see the UK
timetables table in the README.

Places came from Overpass. `overpass-api.de` was unreachable from the test
machine, so the app now tries `overpass.private.coffee` and
`overpass.kumi.systems` as well. (The one-off test download used another
public mirror; the app itself does not.)

## What broke on real data

* **Neither regional zip loaded.** Each file was decoded into one string,
  and Chrome and Node refuse strings over about 512 MB ("Cannot create a
  string longer than 0x1fffffe8 characters"). Only zips cut down with the
  trim script worked.
* **NaPTAN misplaces some parent stations.** Belsize Park tube station's
  parent is at 53.39, -5.23, in the Irish Sea. That put a hiding zone 410 km
  from London, stretched the map, and made one measuring question take 5.5 s.
* **Scoring was slow.** About 19 s to score 8,000 London zones with
  OpenStreetMap places loaded, blocking the page.

## Fixed

* Zip entries are inflated in 1 MB chunks and parsed with a streaming CSV
  reader. Stop times and connections live in typed arrays, and connections
  are sorted with a linear counting sort. shapes.txt (770 MB in the North
  West feed) is skipped.
* The app keeps only trips running on the game day and the night before,
  and reloads from the same zips if the date changes.
* A parent station more than 1 km from the middle of its platforms is moved
  to that middle.
* Scoring looks up each zone's nearest place once per category instead of
  once per simulated question: 19 s to 1.8 s for London.
* Overpass falls back through three servers and remembers which one works.
* Saving the zip for next time no longer holds up the map.

## Timings after the fixes

Monday 14 Dec 2026, 10:00 start from Trafalgar Square or Piccadilly
Gardens, medium game (60 min, ¼ mile zones). Headless Chromium on a cloud
container, full regional zips.

| | London, all stops | London, no buses | Manchester, all stops | Manchester, no buses |
|---|---|---|---|---|
| Load | 32 s | 33 s | 14 s | 15 s |
| JS heap after load | 885 MB | 885 MB | 577 MB | 576 MB |
| Stations | 14,653 | | 23,614 | |
| Zones reachable | 8,052 | 356 | 3,749 | 91 |
| Calculate + score | 1.4 s | 0.9 s | 0.8 s | 0.5 s |

The heap includes the zip itself, which is kept to reload other dates.
Routing is quick: about 10 ms per earliest-arrival query on London's
4.85 million connections for the day.

Journeys look right, for example Trafalgar Square to Rickmansworth by
Bakerloo then Metropolitan line, or to Goodmayes by Bakerloo, Central and
Hammersmith & City then the EL3 bus, all inside the hour.

## Still to do

* Loading blocks the page for the whole read. Native `DecompressionStream`
  inflates London in about a third of the time, but needs the parser to go
  async; a Web Worker would also keep the page responsive.
* With every bus stop as a zone, the difficulty score is about log2 of the
  zone count for every zone (13 questions in London), so it does not tell
  zones apart. It is far more useful with "no buses" zones.
* National Rail is now fetched automatically (see the README). With it, a
  medium game from St Peter's Square at 09:30 on Friday 11 December 2026
  reaches 210 non-bus zones instead of 91, including Bolton (09:53),
  Stockport (09:54), Macclesfield (10:17) and Wigan North Western (10:25).

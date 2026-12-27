# Fyrvakt

You sit in a small boat off the coast at night. Every lighthouse on the horizon is a real one, in its true direction, blinking its own pattern. Sail, and white turns to red as you cross from one sector to the next.

The first version covers the outer Oslofjord, from Stavern to the Koster islands: 303 lights. Not for navigation.

## Run it

1. In this folder, run `python3 -m http.server 8791 --bind 127.0.0.1`.
2. Open http://127.0.0.1:8791/.

It is a static page with no dependencies and no build step. The keys are listed under Help.

## What is where

| Path | What |
|---|---|
| `src/fyr.js` | optics and geometry: range, horizon, sectors, land in the way, rhythm. No DOM |
| `src/main.js` | drawing, chart and controls |
| `data/` | lights and terrain, made by `tools/build_data.py` |
| `tests/` | run with `node --test` |

## Build the data again

Run `python3 -I tools/build_data.py CACHE_FOLDER data`. It downloads what is missing in the cache folder. Delete the cache to get fresh data.

## What is real and what is not

- Positions, colours, sectors, heights, ranges and rhythms come from OpenStreetMap. The land comes from a height model with 90 metre cells, so small skerries are missing.
- The moment each cycle starts is made up.
- Values that are missing in the data are assumed, and the Lights panel says which.
- The brackets in `seamark:light:sequence` are used both ways in the data. The character of the light decides which part is light, see `parse_sequence`.

## Credits

Light data © OpenStreetMap contributors, ODbL. Terrain tiles by Mapzen (Tilezen Joerd); the sources, Kartverket among them, are listed under Help in the app.

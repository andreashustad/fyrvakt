# Fyrvakt

You sit in a small open boat off the Norwegian coast at night. Every light on the horizon is a real one, in its true direction, blinking its own pattern. Sail, and white turns to red as you cross from one sector to the next.

![The view from the boat at night: Struten blinks white and Fulehuk red, with their reflections in the water. A list on the left shows nine lights in sight with their rhythm, distance and bearing. A chart shows the boat.](docs/pictures/lights.png)

Every lighthouse has a signature, such as three white flashes every thirty seconds, and that is how sailors tell them apart in the dark. Few people ashore ever see it.

The first version covers the outer Oslofjord, from Stavern to the Koster islands, with 303 Norwegian and Swedish lights.

**Not for navigation.** The data may be wrong or out of date, and some values are assumed.

## Try it

**Open https://andreashustad.github.io/fyrvakt/ in a browser.** A computer with a keyboard works best.

To run it on your own machine, you need Python 3. There is nothing to install or build.

1. Clone the repository and open a terminal in its folder.
2. Run `python3 -m http.server 8791 --bind 127.0.0.1`.
3. Open http://127.0.0.1:8791/.

| Do this | With |
|---|---|
| Steer | Arrow left and right |
| Go faster or slower | Arrow up and down |
| Look around | Drag |
| Binoculars | B, or scroll |
| Name a light | Click it |
| Show all names, the list, the chart | N, L, M |
| Move the boat | Click open water in the chart |

Turn the visibility down, and the lights disappear one by one, the weakest first.

## How it works

- **Range:** the brightness at your eye follows Allard's law, from the range of the light and the visibility you choose.
- **Horizon:** a light shows only when its height reaches you over the curve of the earth. Your eyes are three metres above the water.
- **Land:** hills and islands hide the lights behind them, and draw the skyline.
- **Sectors:** many lights show white, red or green depending on where you are. The colour changes at the bearing in the data.

## What is real and what is not

- Positions, colours, sectors, heights, ranges and rhythms come from OpenStreetMap. The land comes from a height model with 90 metre cells, so small skerries are missing.
- The moment each cycle starts is made up.
- Where the data lacks a flash length, a height or a range, a value is assumed. The list of lights says which.

## For developers

| Path | What |
|---|---|
| `src/fyr.js` | optics and geometry, without DOM |
| `src/main.js` | drawing, chart and controls |
| `data/` | lights and terrain, ready to use |
| `tools/build_data.py` | makes `data/`, with Python's standard library only |
| `tests/` | run with `node --test`, in Node 22 or newer |

To build the data again, run `python3 -I tools/build_data.py CACHE_FOLDER data`. It downloads what is missing in the cache folder. Delete the cache to get fresh data.

One trap in the data: the brackets in `seamark:light:sequence` are used for light in some places and for darkness in others. The character of the light decides which is which, see `parse_sequence`.

## Licence

Copyright (C) 2026 Andreas Hustad.

The code and the texts are under the [GNU Affero General Public License, version 3](LICENSE). You may use, change and share them. If you share a changed version, or let others use one over a network, you must offer them its source under the same licence.

The files in `data/` come from others and have their own terms. [data/README.md](data/README.md) lists them.

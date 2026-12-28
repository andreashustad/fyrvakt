# Fyrvakt

You sit in a small open boat off the Norwegian coast at night. Every light on the horizon is a real one, in its true direction, blinking its own pattern. Sail, and white turns to red as you cross from one sector to the next.

![The view from the boat at night: Struten blinks white and Fulehuk red, with their reflections in the water. A list on the left shows nine lights in sight with their rhythm, distance and bearing. A chart shows the boat.](docs/pictures/lights.png)

Every lighthouse has a signature, such as three white flashes every thirty seconds, and that is how sailors tell them apart in the dark. Few people ashore ever see it.

The first version covers the outer Oslofjord, from Stavern to the Koster islands, with 303 Norwegian and Swedish lights.

**Not for navigation.** The data may be wrong or out of date, and some values are assumed.

## Try it

**Open https://andreashustad.github.io/fyrvakt/ in a browser**, on a computer or a phone.

To run it on your own machine, you need Python 3. There is nothing to install or build.

1. Clone the repository and open a terminal in its folder.
2. Run `python3 -m http.server 8791 --bind 127.0.0.1`.
3. Open http://127.0.0.1:8791/.

| Do this | With |
|---|---|
| Steer | Arrow left and right |
| Go faster or slower | Arrow up and down |
| Look around, and up | Drag, or Shift and the arrows |
| Binoculars | B, scroll, or pinch |
| Name a light | Click it |
| Show all names, the list, the chart | N, L, M |
| Move the boat | Click open water in the chart |
| Choose another night and hour | Night of, Hour, and Now to come back |
| Hear the sea | Sound |

On a phone, hold Port or Starboard to steer. Time, sound and visibility are behind More.

Turn the visibility down, and the lights disappear one by one, the weakest first.

If it is day in Norway when you open the page, you start at the coming midnight, because by day there are hardly any lights to see.

## How it works

- **Range:** the brightness at your eye follows Allard's law, from the range of the light and the visibility you choose.
- **Horizon:** a light shows only when its height reaches you over the curve of the earth. Your eyes are three metres above the water.
- **Land:** hills and islands hide the lights behind them, and draw the skyline.
- **Sectors:** many lights show white, red or green depending on where you are. The colour changes at the bearing in the data.
- **Sky:** 2080 stars, five planets, the sun and the moon stand where they do at the chosen time and place. The tests compare them with JPL Horizons and the US Naval Observatory: stars and moon are within 0.05 degree.
- **Darkness:** the height of the sun and the moon decide how bright the sky is. A light must be stronger to be seen against a bright sky, by the formula of IALA Recommendation E-200-2.

## What is real and what is not

- There are no clouds, and the haze follows the visibility you choose.
- Positions, colours, sectors, heights, ranges and rhythms come from OpenStreetMap. The land comes from a height model with 90 metre cells, so small skerries are missing.
- The moment each cycle starts is made up.
- Where the data lacks a flash length, a height or a range, a value is assumed. The list of lights says which.

## For developers

| Path | What |
|---|---|
| `src/fyr.js` | optics and geometry, without DOM |
| `src/sky.js` | places and brightness in the sky, without DOM |
| `src/skyview.js` | draws the sky, and its light on the water |
| `src/sound.js` | sea, wind, engine and foghorn, with Web Audio |
| `src/controls.js`, `controls.css` | time, sound and small screens |
| `src/main.js` | drawing, chart and controls |
| `data/` | lights, terrain and sky, ready to use |
| `tools/build_data.py` | makes the lights and the terrain, with Python's standard library only |
| `tools/build_sky.py` | makes the sky, and needs ffmpeg |
| `tests/` | run with `node --test`, in Node 22 or newer |

To build the data again, run `python3 -I tools/build_data.py CACHE_FOLDER data`. It downloads what is missing in the cache folder. Delete the cache to get fresh data.

One trap in the data: the brackets in `seamark:light:sequence` are used for light in some places and for darkness in others. The character of the light decides which is which, see `parse_sequence`.

## Licence

Copyright (C) 2026 Andreas Hustad.

The code and the texts are under the [GNU Affero General Public License, version 3](LICENSE). You may use, change and share them. If you share a changed version, or let others use one over a network, you must offer them its source under the same licence.

The files in `data/` come from others and have their own terms. [data/README.md](data/README.md) lists them.

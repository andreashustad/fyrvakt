# Fyrvakt

You sit in a small open boat off the Norwegian coast at night. Every light on the horizon is a real one, in its true direction, blinking its own pattern. Sail, and white turns to red as you cross from one sector to the next.

![The view from the boat off Lofoten at night: Glåpen shines white and Moskenes red under dark mountains, with their reflections in the water. A list on the left shows seven lights in sight with their rhythm, distance and bearing. A chart shows the boat and the islands down to Røst.](docs/pictures/lights.png)

Every lighthouse has a signature, such as three white flashes every thirty seconds, and that is how sailors tell them apart in the dark. Few people ashore ever see it.

The chart covers the whole Norwegian coast, from the Swedish border to the Russian one, with 7632 lights. 295 of them stand in Sweden, Denmark and Russia. Start at one of 49 places, or search for a lighthouse by name.

**Not for navigation.** The data may be wrong or out of date, and some values are assumed.

## Try it

**Open https://andreashustad.github.io/fyrvakt/ in a browser**, on a computer or a phone.

To run it on your own machine, you need Python 3. There is nothing to install or build.

1. Clone the repository and open a terminal in its folder.
2. Run `python3 -m http.server 8791 --bind 127.0.0.1`.
3. Open http://127.0.0.1:8791/.

Opening `index.html` straight from the disk does not work: the page fetches the chart in pieces as you sail, and browsers do not allow that for files on the disk.

| Do this | With |
|---|---|
| Steer | Arrow left and right |
| Go faster or slower | Arrow up and down |
| Look around, and up | Drag, or Shift and the arrows |
| Binoculars | B, scroll, or pinch |
| Name a light | Click it |
| Show all names, the list, the chart | N, L, M |
| Move the boat | Click open water in the chart |
| Move and zoom the chart | Drag, and scroll or pinch. Boat and Coast bring you back |
| Go to a light by name | Find a light, under the chart |
| Choose another night and hour | Night of, Hour, and Now to come back |
| Hear the sea | Sound |

On a phone, hold Port or Starboard to steer. Time, sound and visibility are behind More.

Turn the visibility down, and the lights disappear one by one, the weakest first.

If it is day in Norway when you open the page, you start at the coming midnight, because by day there are hardly any lights to see.

## How it works

- **Range:** the brightness at your eye follows Allard's law, from the range of the light and the visibility you choose.
- **Horizon:** a light shows only when its height reaches you over the curve of the earth. Your eyes are three metres above the water.
- **Land:** hills and islands hide the lights behind them, and draw the skyline. High mountains are drawn from up to 140 km away.
- **Sectors:** many lights show white, red or green depending on where you are. The colour changes at the bearing in the data.
- **Bearings** follow great circles, as light does. That matters in the far north, where 40 km due east turns the bearing by one degree.
- **The chart** comes in tiles. Those round the boat are fetched before you need them, and dropped when they are far behind.
- **Sky:** 2080 stars, five planets, the sun and the moon stand where they do at the chosen time and place. The tests compare them with JPL Horizons and the US Naval Observatory: stars and moon are within 0.05 degree.
- **Darkness:** the height of the sun and the moon decide how bright the sky is. A light must be stronger to be seen against a bright sky, by the formula of IALA Recommendation E-200-2.
- **Water:** the sound is built from thousands of air bubbles that ring at the pitch their size gives them ([Minnaert's formula](https://gamma.cs.unc.edu/SoundingLiquids/soundingliquids.pdf)), with splashes and a hollow hull. The balance between low and high tones, and how much they flicker, was set by measuring field recordings of calm water from [Tromsø](https://archive.org/details/aporee_65135_75229), [Sveio](https://archive.org/details/aporee_14768_17226), [a boat in Estonia](https://archive.org/details/aporee_6706_8268) and five other places. No recording is played.

## What is real and what is not

- There are no clouds, and the haze follows the visibility you choose.
- Positions, colours, sectors, heights, ranges and rhythms come from OpenStreetMap, and so does the coastline. The heights of the land come from a model in cells of about 76 metres, so cliffs and peaks are a little rounded.
- The moment each cycle starts is made up.
- Where the data lacks a period, a flash length, a height or a range, a value is assumed. The list of lights says which. Ryvingen, Andenes and Utsira are the big ones without a period.
- The boat floats wherever the map has sea. There are no depths, tides, bridges or power lines.

## For developers

| Path | What |
|---|---|
| `src/fyr.js` | optics and geometry, without DOM |
| `src/sky.js` | places and brightness in the sky, without DOM |
| `src/skyview.js` | draws the sky, and its light on the water |
| `src/water.js` | the sounds of water and wind as numbers, without DOM |
| `src/sound.js` | plays them, with engine and foghorn, with Web Audio |
| `src/controls.js`, `controls.css` | time, sound and small screens |
| `src/coast.js` | fetches and drops the tiles round the boat, without DOM |
| `src/chart.js` | the chart |
| `src/places.js` | where you can start |
| `src/main.js` | drawing and steering |
| `data/` | lights, terrain and sky, ready to use |
| `tools/build_data.py` | makes the lights and the terrain, with Python's standard library only |
| `tools/build_sky.py` | makes the sky, and needs ffmpeg |
| `tests/` | run with `node --test`, in Node 22 or newer |

To build the data again, run `python3 -I tools/build_data.py CACHE_FOLDER data`. It downloads what is missing in the cache folder: about 1.7 GB the first time, and more than half of that is the coastline of the world. Delete a file in the cache to get a fresh one. The script reports what it dropped, corrected and assumed.

Traps in the data, all handled in the script:

- The brackets in `seamark:light:sequence` are used for light in some places and for darkness in others, and are missing in some. A comma is a decimal sign in some and a plus sign in others. See `parse_sequence`.
- Andenes and Utsira are mapped only as buildings. Asking for points alone misses them.
- Some lights are mapped twice, and some different lights share a reference number by mistake.
- Some heights have lost their decimal point, such as a light at 625 metres on a skerry.
- The terrain tiles of zoom 10 and less are made from a rough model of the world in places. Lovunden is 623 metres high and 119 there, so the script uses zoom 11.

## Licence

Copyright (C) 2026 Andreas Hustad.

The code and the texts are under the [GNU Affero General Public License, version 3](LICENSE). You may use, change and share them. If you share a changed version, or let others use one over a network, you must offer them its source under the same licence.

The files in `data/` come from others and have their own terms. [data/README.md](data/README.md) lists them.

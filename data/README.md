# The data and its terms

These files are not covered by the licence of the code. `tools/build_data.py` made the lights and the terrain, and `tools/build_sky.py` made the sky.

## figures.js

**The constellations** and their names come from [d3-celestial](https://github.com/ofrohn/d3-celestial) by Olaf Frohn. Its licence is at the end of this page. What was changed: only what rises on the Norwegian coast is kept, and a few names are spelled another way.

**The names of the stars** come from the HYG database, see below.

## sky.js

Two things are packed in this file.

**The stars** down to magnitude 5.5 come from the [HYG database](https://codeberg.org/astronexus/hyg), version 4.4, by David Nash. It is under the [Creative Commons Attribution-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-sa/4.0/), and so is this file. HYG combines the Hipparcos, Yale Bright Star and Gliese catalogues.

What was changed: only stars that can rise on the Norwegian coast are kept, with position, magnitude and colour alone, rounded to fit in six bytes each.

**The glow of the Milky Way** comes from [Deep Star Maps](https://svs.gsfc.nasa.gov/3895) by Ernie Wright, NASA/Goddard Space Flight Center Scientific Visualization Studio. It was drawn from the Bright Star, Tycho-2 and UCAC3 catalogues. NASA material is [generally not under copyright in the United States](https://www.nasa.gov/nasa-brand-center/images-and-media/), and NASA asks to be named as the source.

What was changed: the picture is reduced to the brightness between the stars in cells of two degrees.

## Coverage

The whole Norwegian coast, from the Swedish to the Russian border, up to 45 km (24 nautical miles) from the nearest Norwegian light. Swedish, Danish and Russian lights are there where they can be seen from that water. Svalbard, Jan Mayen, Bjørnøya, lights on lakes and platforms far out are not. The data was fetched on 27 and 28 December 2026.

| File | What | Files | Size |
|---|---|---|---|
| `index.json` | which tiles there are, and how far off their lights can be seen | 1 | 6 kB |
| `fine/` | heights in cells of 76 metres at 60 degrees north, and the coastline in pixels of 19 metres | 1360 | 21.5 MB |
| `coarse/` | the highest point in cells of 305 metres, for land seen from far away | 193 | 3.1 MB |
| `lights/` | 7632 lights with 20,542 sectors, 7337 of the lights Norwegian | 103 | 2.5 MB |
| `overview.bin`, `names.bin` | the whole coast in one picture, and the names, for the chart | 2 | 0.3 MB |

All tiles are pieces of one Web Mercator picture of the world, and neighbours share their edge cells. The `.bin` files are packed with zlib. A height `v` means `(v / 5)` squared metres, and 0 is sea. `src/coast.js` reads them.

1084 lights have at least one assumed value: height 581, flash length 531, range 438, period 36, the strength between the flashes 7, and the width of a leading beam 3.

## Lights: lights/ and names.bin

Contains information from [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, made available under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

These files are a derived database and are under the same licence. If you use them publicly, credit OpenStreetMap, and share your own changes to the data under the ODbL.

What was changed: only lights in the area are kept, floodlights and duplicates are left out, rhythms are turned into lists of light and dark, heights that have lost their decimal point are divided by ten, and missing values are filled in. Whatever is assumed is marked with `as`.

## Water: sound/

**boat.mp3** is a piece of [A boat swaying in the water](https://archive.org/details/aporee_49679_56648), recorded by Marius Paulikas at Šlavantai, Lithuania, with contact microphones on a wooden boat, and published on the sound map radio aporee. It is marked as [public domain](https://creativecommons.org/publicdomain/mark/1.0/) there, as read on 28 December 2026.

What was changed: 90 seconds are kept and made into a loop, the rumble below 90 Hz and the top are taken away, and the strength is evened out.

**swell.mp3** is made by `tools/build_sound.mjs` and holds no recording.

## Land: fine/, coarse/ and overview.bin

**The coastline** also comes from OpenStreetMap, by way of the [land polygons](https://osmdata.openstreetmap.de/data/land-polygons.html) of osmdata.openstreetmap.de. It decides what is sea and what is land in these files, so the ODbL above applies to them too.

**The heights** are made from the [terrain tiles](https://github.com/tilezen/joerd) of Mapzen (Tilezen Joerd). The project asks for these credits for the sources that can apply here:

- Norway terrain data © Kartverket
- ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736
- Europe terrain data produced using Copernicus data and information funded by the European Union, EU-DEM layers
- Global ETOPO1 terrain data: U.S. National Oceanic and Atmospheric Administration
- Global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey

The full list and the terms of each source are in [attribution.md](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) in that project.

## The licence of d3-celestial

Copyright (c) 2015, Olaf Frohn
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

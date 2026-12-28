# The data and its terms

These files are not covered by the licence of the code. `tools/build_data.py` made the lights and the terrain, and `tools/build_sky.py` made the sky.

## sky.js

Two things are packed in this file.

**The stars** down to magnitude 5.5 come from the [HYG database](https://codeberg.org/astronexus/hyg), version 4.4, by David Nash. It is under the [Creative Commons Attribution-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-sa/4.0/), and so is this file. HYG combines the Hipparcos, Yale Bright Star and Gliese catalogues.

What was changed: only stars that can rise on the Norwegian coast are kept, with position, magnitude and colour alone, rounded to fit in six bytes each.

**The glow of the Milky Way** comes from [Deep Star Maps](https://svs.gsfc.nasa.gov/3895) by Ernie Wright, NASA/Goddard Space Flight Center Scientific Visualization Studio. It was drawn from the Bright Star, Tycho-2 and UCAC3 catalogues. NASA material is [generally not under copyright in the United States](https://www.nasa.gov/nasa-brand-center/images-and-media/), and NASA asks to be named as the source.

What was changed: the picture is reduced to the brightness between the stars in cells of two degrees.

## lights.js

Contains information from [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, made available under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

This file is a derived database and is under the same licence. If you use it publicly, credit OpenStreetMap, and share your own changes to the data under the ODbL.

What was changed: only lights in the area are kept, floodlights and duplicates are left out, rhythms are turned into lists of light and dark, and missing values are filled in and marked with `as`.

## terrain.js

Heights in a grid of 90 metres, made from the [terrain tiles](https://github.com/tilezen/joerd) of Mapzen (Tilezen Joerd). The project asks for these credits for the sources that can apply here:

- Norway terrain data © Kartverket
- Europe terrain data produced using Copernicus data and information funded by the European Union, EU-DEM layers
- Global ETOPO1 terrain data: U.S. National Oceanic and Atmospheric Administration
- Global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey

The full list and the terms of each source are in [attribution.md](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) in that project.

# The data and its terms

These files are not covered by the licence of the code. `tools/build_data.py` made them.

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

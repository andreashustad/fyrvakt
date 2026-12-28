#!/usr/bin/env python3
"""Build the sky for Fyrvakt: data/sky.js with the stars and the glow of the Milky Way, and
data/figures.js with the constellations and the names of the brightest stars.

Usage: python3 -I build_sky.py CACHE_DIR OUT_DIR

Sources are downloaded into CACHE_DIR on the first run. Reading the NASA picture
needs ffmpeg; the rest is the standard library.
"""
import base64
import csv
import gzip
import io
import json
import math
import struct
import subprocess
import sys
import urllib.request
import zlib
from pathlib import Path
from statistics import median

STARS_URL = "https://codeberg.org/astronexus/hyg/media/branch/main/data/hyg/CURRENT/hyg_v44.csv.gz"
MILKY_URL = "https://svs.gsfc.nasa.gov/vis/a000000/a003800/a003895/starmap_4k.jpg"

FIGURES_URL = "https://raw.githubusercontent.com/ofrohn/d3-celestial/7e720a3de062059d4c5400a379146a601d9010e0/data/"

FAINTEST = 5.5
NAMED = 2.1  # the faintest star with its name in the sky: a little fainter than Polaris
SOUTH = -34  # below this nothing rises on the Norwegian coast, not even at Lindesnes
CELL = 2     # degrees, for the Milky Way


def fetch(cache, name, url):
    path = cache / name
    if not path.exists():
        req = urllib.request.Request(url, headers={"User-Agent": "sky-data-build/0.1"})
        with urllib.request.urlopen(req, timeout=150) as r:
            path.write_bytes(r.read())
    return path


def stars(cache):
    """Six bytes a star, the brightest first: right ascension and declination
    (J2000), magnitude, and colour as B-V."""
    rows = [r for r in rows_of_stars(cache) if float(r["mag"]) <= FAINTEST]
    rows.sort(key=lambda r: float(r["mag"]))
    packed = b"".join(struct.pack(
        "<HhBb",
        round(float(r["ra"]) / 24 * 65536) % 65536,
        round(float(r["dec"]) / 90 * 32767),
        round((float(r["mag"]) + 2) * 30),
        min(127, round(float(r["ci"] or 0.65) * 50)),  # a handful have no colour: use that of the sun
    ) for r in rows)
    return len(rows), packed


def rows_of_stars(cache):
    text = gzip.decompress(fetch(cache, "hyg_v44.csv.gz", STARS_URL).read_bytes()).decode()
    return [r for r in csv.DictReader(io.StringIO(text)) if r["proper"] != "Sol" and float(r["dec"]) > SOUTH]


# Latin with a j, as in English, and the bears by their own names.
SPELLING = {"Ursa Maior": "Ursa Major", "Canis Maior": "Canis Major", "Bootes": "Boötes"}
ENGLISH = {"Ursa Major": "Great Bear", "Ursa Minor": "Little Bear", "Puppis": "Stern"}


def figures(cache):
    """The constellations as lines from star to star, in degrees of J2000, and names for the brightest stars."""
    lines = json.loads(fetch(cache, "constellations.lines.json", FIGURES_URL + "constellations.lines.json").read_bytes())
    about = json.loads(fetch(cache, "constellations.json", FIGURES_URL + "constellations.json").read_bytes())
    names = {f["id"]: f["properties"] for f in about["features"]}
    found = []
    for f in lines["features"]:
        parts = [[[round(ra % 360, 2), round(dec, 2)] for ra, dec in part] for part in f["geometry"]["coordinates"]]
        # The parts that never rise here are left out, and so are figures with nothing else.
        if max(dec for part in parts for _, dec in part) < SOUTH + 10:
            continue
        latin = names[f["id"]]["la"].replace("\u2005", " ")
        latin = SPELLING.get(latin, latin)
        english = ENGLISH.get(latin, names[f["id"]]["en"].replace("\u2005", " "))
        found.append([latin, "" if english == latin else english, parts])
    named = [[r["proper"], round(float(r["ra"]) * 15, 2), round(float(r["dec"]), 2)]
             for r in rows_of_stars(cache) if r["proper"] and float(r["mag"]) <= NAMED]
    return {"figures": found, "stars": named}


def milky_way(cache):
    """Brightness of the sky between the stars in cells of two degrees.
    The median of a cell leaves out the stars drawn in the picture."""
    picture = fetch(cache, "starmap.jpg", MILKY_URL)
    w, h = 1440, 720
    grey = subprocess.run(["ffmpeg", "-v", "error", "-i", picture, "-vf", f"scale={w}:{h}:flags=area",
                           "-f", "rawvideo", "-pix_fmt", "gray16le", "-"], check=True, capture_output=True).stdout
    px = struct.unpack(f"<{w * h}H", grey)
    side = CELL * w // 360
    cols, rows = 360 // CELL, (90 - SOUTH) // CELL
    cells = []
    for r in range(rows):
        # Near the pole the picture is stretched sideways, so look as much wider there.
        reach = round(side / 2 / math.sin(math.radians((r + 0.5) * CELL)))
        for c in range(cols):
            # In the picture 0 h is in the middle, and right ascension grows to the left.
            mid = w // 2 - c * side - side // 2
            cells.append(median(px[y * w + (x % w)]
                                for y in range(r * side, (r + 1) * side) for x in range(mid - reach, mid + reach)))
    order = sorted(cells)
    dark, bright = order[len(order) // 5], order[-len(order) // 500]
    level = [max(0, min(255, round(255 * (v - dark) / (bright - dark)))) for v in cells]
    return cols, rows, bytes(level)


def main():
    cache, out = Path(sys.argv[1]), Path(sys.argv[2])
    cache.mkdir(parents=True, exist_ok=True)
    count, packed = stars(cache)
    cols, rows, glow = milky_way(cache)
    sky = {"stars": count, "cols": cols, "rows": rows, "cell": CELL,
           "data": base64.b64encode(zlib.compress(packed + glow, 9)).decode()}
    path = out / "sky.js"
    path.write_text(f"window.FYR_SKY={json.dumps(sky, separators=(',', ':'))}\n")
    print(f"{count} stars, Milky Way {cols} x {rows}, {path.stat().st_size} bytes")
    drawn = figures(cache)
    path = out / "figures.js"
    path.write_text(f"window.FYR_FIGURES={json.dumps(drawn, ensure_ascii=False, separators=(',', ':'))}\n")
    print(f"{len(drawn['figures'])} constellations, {len(drawn['stars'])} star names, {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()

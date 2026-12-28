#!/usr/bin/env python3
"""Build the folder data/ for Fyrvakt: lights and terrain for the Norwegian coast.

Usage: python3 -I build_data.py CACHE_DIR OUT_DIR

Lights (OpenStreetMap, via Overpass), the coastline (OpenStreetMap, via
osmdata.openstreetmap.de, 0.9 GB) and height tiles are downloaded into CACHE_DIR
on the first run. Delete a file there to get a fresh one.

All grids are pieces of one Web Mercator picture of the world, so neighbouring
tiles share their edge and nothing has to be fitted together:

  fine     tiles of zoom 10, 256 cells of 76 m (at 60 degrees north), plus a
           mask of land with four times finer pixels
  coarse   tiles of zoom 8, 256 cells of 305 m, for land seen from far away
  lights   tiles of zoom 8
"""
import http.client
import json
import math
import re
import shutil
import struct
import sys
import time
import urllib.parse
import urllib.request
import zipfile
import zlib
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

FINE_Z, COARSE_Z, OVERVIEW_Z = 10, 8, 6
CELLS = 256
MASK = 4  # mask pixels per fine cell, each way
SOUTH, NORTH, WEST, EAST = 57.2, 72.0, 3.0, 35.0  # the box that is searched for land

SAIL_KM = 45    # the boat may go this far from a Norwegian light
FINE_KM = 28    # land further than this from water it can sail only needs coarse cells
SEE_KM = 45     # fine tiles are wanted out to here round the boat
FAR_KM = 140    # high mountains are drawn out to here
EYE_M = 3

OVERPASS = "https://overpass-api.de/api/interpreter"
LAND_URL = "https://osmdata.openstreetmap.de/download/land-polygons-split-4326.zip"
TILE_HOST, TILE_PATH = "s3.amazonaws.com", "/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
HAS_LIGHT = '["seamark:light:character"]', '["seamark:light:1:character"]'
QUERIES = {
    # Points in Norway. Svalbard comes along and is dropped later.
    "lights-norway": 'area["ISO3166-1"="NO"][admin_level=2]->.no;('
                     + "".join(f"node{t}(area.no);" for t in HAS_LIGHT) + ");out;",
    # Lights drawn as buildings, and everything by the Swedish, Danish and Russian border.
    "lights-near": "(" + "".join(
        f"{kind}{t}({box});" for kind, box in (
            ("wr", "57.3,4,71.6,34.5"), ("node", "57.3,8,59.5,12.2"), ("node", "69,30,70.6,34.5"))
        for t in HAS_LIGHT) + ");out center;",
}


def download(url, path, data=None, agent="coast-data-build/0.2", timeout=300):
    part = path.with_suffix(".part")
    req = urllib.request.Request(url, data, {"User-Agent": agent})
    for pause in (5, 20, 60, None):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r, part.open("wb") as f:
                shutil.copyfileobj(r, f)
            break
        except OSError:  # Includes HTTP errors and dropped connections.
            if pause is None:
                raise
            time.sleep(pause)
    part.rename(path)


# ---------- the map picture ----------

def world_x(lon, zoom):
    return (lon + 180) / 360 * 2 ** zoom


def world_y(lat, zoom):
    return (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2 ** zoom


def tile_km(y, zoom):
    """Side of a tile in row y (which may be a fraction)."""
    lat = math.atan(math.sinh(math.pi * (1 - 2 * y / 2 ** zoom)))
    return 40030 * math.cos(lat) / 2 ** zoom


def spread(tiles, km):
    """The fine tiles with any part within km of any of the given tiles, and how far away."""
    best = {}
    for x, y in tiles:
        side = tile_km(y + 0.5, FINE_Z)
        n = math.ceil(km / side) + 1
        for v in range(y - n, y + n + 1):
            for u in range(x - n, x + n + 1):
                d = math.hypot(max(abs(u - x) - 1, 0), max(abs(v - y) - 1, 0)) * side
                if d <= km and d < best.get((u, v), 1e9):
                    best[u, v] = d
    return best


# ---------- coastline ----------

def read_land(cache):
    """Polygons of land that touch the box, as (south, north, rings of lon/lat pairs)."""
    small = cache / "land-box.bin"
    if not small.exists():
        archive = cache / "land.zip"
        if not archive.exists():
            download(LAND_URL, archive)
        with zipfile.ZipFile(archive) as z, small.open("wb") as out:
            name = next(n for n in z.namelist() if n.endswith(".shp"))
            with z.open(name) as f:
                f.read(100)
                while head := f.read(8):
                    body = f.read(struct.unpack(">2i", head)[1] * 2)
                    west, south, east, north = struct.unpack("<4d", body[4:36])
                    if west < EAST and east > WEST and south < NORTH and north > SOUTH:
                        out.write(struct.pack("<i", len(body)) + body)
    raw, pos, land = small.read_bytes(), 0, []
    while pos < len(raw):
        size = struct.unpack_from("<i", raw, pos)[0]
        body = raw[pos + 4:pos + 4 + size]
        _, south, _, north = struct.unpack_from("<4d", body, 4)
        land.append((south, north, body))
        pos += 4 + size
    return land


def mask_row(job):
    """Draw the land of one row of fine tiles. Returns {x: (mask, cells)}.
    mask is one bit per pixel; cells is one hex digit per pixel row and cell,
    already joined over the four pixel rows: '0' means no land in the cell."""
    ty, x0, x1, polygons = job
    size = CELLS * MASK
    width = (x1 - x0) * size
    zoom = FINE_Z + int(math.log2(size))
    left, top = x0 * size, ty * size
    rows = [0] * size
    for body in polygons:
        parts, count = struct.unpack_from("<2i", body, 36)
        starts = struct.unpack_from(f"<{parts}i", body, 44) + (count,)
        flat = struct.unpack_from(f"<{2 * count}d", body, 44 + 4 * parts)
        xs = [(v + 180) / 360 * 2 ** zoom - left for v in flat[::2]]
        ys = [world_y(v, zoom) - top for v in flat[1::2]]
        crossings = defaultdict(list)
        for p in range(parts):
            for i in range(starts[p], starts[p + 1] - 1):
                ya, yb = ys[i], ys[i + 1]
                if ya == yb:
                    continue
                first = max(math.ceil(min(ya, yb) - 0.5), 0)
                last = min(math.ceil(max(ya, yb) - 0.5), size)
                if first < last:
                    slope = (xs[i + 1] - xs[i]) / (yb - ya)
                    at = xs[i] + (first + 0.5 - ya) * slope
                    for r in range(first, last):
                        crossings[r].append(at)
                        at += slope
        drawn = False
        for r, at in crossings.items():
            at.sort()
            for a, b in zip(at[::2], at[1::2]):
                a, b = max(math.ceil(a - 0.5), 0), min(math.ceil(b - 0.5), width)
                if a < b:
                    rows[r] |= ((1 << (b - a)) - 1) << (width - b)
                    drawn = True
        if not drawn and max(xs) - min(xs) < 2 and max(ys) - min(ys) < 2:
            # A skerry smaller than a pixel is still a skerry.
            c, r = math.floor(sum(xs) / len(xs)), math.floor(sum(ys) / len(ys))
            if 0 <= c < width and 0 <= r < size:
                rows[r] |= 1 << (width - 1 - c)
    lines = [r.to_bytes(width // 8, "big") for r in rows]
    joined = [f"{rows[r] | rows[r + 1] | rows[r + 2] | rows[r + 3]:0{width // 4}x}" for r in range(0, size, MASK)]
    out = {}
    for i in range(x1 - x0):
        mask = b"".join(line[i * size // 8:(i + 1) * size // 8] for line in lines)
        if any(mask):
            cells = "".join(line[i * CELLS:(i + 1) * CELLS] for line in joined)
            out[x0 + i] = zlib.compress(mask, 1), zlib.compress(cells.encode(), 1), mask.count(255) == len(mask)
    return ty, out


def draw_land(cache, pool):
    x0, x1 = int(world_x(WEST, FINE_Z)), int(world_x(EAST, FINE_Z)) + 1
    land = read_land(cache)
    print("land polygons", len(land), flush=True)
    jobs = []
    for ty in range(int(world_y(NORTH, FINE_Z)), int(world_y(SOUTH, FINE_Z)) + 1):
        north, south = (math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * v / 2 ** FINE_Z)))) for v in (ty, ty + 1))
        jobs.append((ty, x0, x1, [b for s, n, b in land if s < north and n > south]))
    masks = {(x, ty): v for ty, row in pool.map(mask_row, jobs) for x, v in row.items()}
    box = {(x, ty) for ty, *_ in jobs for x in range(x0, x1)}
    return box, masks


# ---------- heights ----------

def decode_png(raw):
    """Decode an 8-bit RGB or RGBA, non-interlaced PNG to (width, height, channels, bytes)."""
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos, idat, w = 8, b"", 0
    while pos < len(raw):
        size, kind = struct.unpack(">I4s", raw[pos:pos + 8])
        body = raw[pos + 8:pos + 8 + size]
        if kind == b"IHDR":
            w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", body)
            if depth != 8 or ctype not in (2, 6) or interlace or w > 1024 or h > 1024:
                raise ValueError("unsupported PNG")
        elif kind == b"IDAT":
            idat += body
        pos += size + 12
    bpp = 3 if ctype == 2 else 4
    stride = w * bpp
    data = zlib.decompress(idat)
    out, prev = bytearray(), bytearray(stride)
    for y in range(h):
        row = bytearray(data[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        f = data[y * (stride + 1)]
        for i in range(stride):
            a = row[i - bpp] if i >= bpp else 0
            b = prev[i]
            if f == 1:
                row[i] = (row[i] + a) & 255
            elif f == 2:
                row[i] = (row[i] + b) & 255
            elif f == 3:
                row[i] = (row[i] + (a + b) // 2) & 255
            elif f == 4:
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                row[i] = (row[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out += row
        prev = row
    return w, h, bpp, bytes(out)


def heights(folder, z, x, y):
    """Metres above the sea for the 256 by 256 pixels of one source tile."""
    w, h, bpp, px = decode_png((folder / f"{z}-{x}-{y}.png").read_bytes())
    if (w, h) != (CELLS, CELLS):
        raise ValueError("unexpected tile size")
    return [r * 256 + g + b / 256 - 32768 for r, g, b in zip(px[::bpp], px[1::bpp], px[2::bpp])]


def fetch_tiles(folder, wanted):
    folder.mkdir(exist_ok=True)
    missing = [t for t in wanted if not (folder / "{}-{}-{}.png".format(*t)).exists()]
    print("height tiles", len(wanted), "to download", len(missing), Counter(t[0] for t in missing), flush=True)

    def share(tiles):
        """One connection, kept open from tile to tile."""
        line, failures = None, 0
        for z, x, y in tiles:
            path = folder / f"{z}-{x}-{y}.png"
            while not path.exists():
                try:
                    line = line or http.client.HTTPSConnection(TILE_HOST, timeout=60)
                    line.request("GET", TILE_PATH.format(z=z, x=x, y=y), headers={"User-Agent": "terrain-build/0.2"})
                    answer = line.getresponse()
                    body = answer.read()
                    if answer.status != 200:
                        raise OSError(f"{path.name}: {answer.status}")
                    path.write_bytes(body)
                    failures = 0
                except (OSError, http.client.HTTPException):
                    line, failures = None, failures + 1
                    if failures > 5:
                        raise
                    time.sleep(2 ** failures)

    with ThreadPoolExecutor(5) as threads:
        list(threads.map(share, (missing[i::5] for i in range(5))))


def pack_height(metres):
    """One byte for 0 to 2600 metres, with small steps near the sea: 0.6 m at 5 m,
    3 m at 100 m, 9 m at 800 m. 0 is sea. The page reads it as (v / 5) squared."""
    return max(1, min(255, round(5 * math.sqrt(max(metres, 0)))))


def predict(grid, side):
    """Store each cell as the difference from what its neighbours suggest. Packs better."""
    out = bytearray(len(grid))
    for i, v in enumerate(grid):
        a = grid[i - 1] if i % side else 0
        b = grid[i - side] if i >= side else 0
        c = grid[i - side - 1] if i % side and i >= side else 0
        out[i] = (v - max(min(a, b), min(max(a, b), a + b - c))) & 255
    return bytes(out)


def with_edges(tile, x, y):
    """Join a tile with the first column and row of its neighbours: 257 by 257."""
    here, right, below, corner = tile(x, y), tile(x + 1, y), tile(x, y + 1), tile(x + 1, y + 1)
    out = []
    for r in range(CELLS):
        out += here[r * CELLS:(r + 1) * CELLS]
        out.append(right[r * CELLS])
    return out + list(below[:CELLS]) + [corner[0]]


def highest(src, k):
    """The highest of each k by k block of a source tile, row after row."""
    out = []
    for r in range(0, CELLS, k):
        lines = [src[(r + i) * CELLS:(r + i + 1) * CELLS] for i in range(k)]
        out += map(max, *(line[c::k] for line in lines for c in range(k)))
    return out


def quarters(x, y, cells):
    """The source tiles, one zoom level finer, under a fine tile; without those that are all sea."""
    half = CELLS // 2
    for q in range(4):
        i, j = q % 2, q // 2
        if any(cells[r * CELLS + i * half:r * CELLS + (i + 1) * half].strip(b"0") for r in range(j * half, (j + 1) * half)):
            yield i, j, (FINE_Z + 1, 2 * x + i, 2 * y + j)


def fine_tile(job):
    folder, x, y, mask, cells = job
    side = CELLS + 1
    half = CELLS // 2
    def metres(u, v):
        # The source tiles of zoom 10 and less are made from a rough model of the whole
        # world in places: the 623 metres of Lovunden are 119 there. Zoom 11 has them.
        out = [0] * CELLS ** 2
        if (u, v) in cells:
            for i, j, tile in quarters(u, v, zlib.decompress(cells[u, v])):
                top = highest(heights(folder, *tile), 2)
                for r in range(half):
                    at = (j * half + r) * CELLS + i * half
                    out[at:at + half] = top[r * half:(r + 1) * half]
        return out
    land = with_edges(lambda u, v: zlib.decompress(cells[u, v]) if (u, v) in cells else b"0" * CELLS ** 2, x, y)
    grid = bytes(pack_height(m) if c != 48 else 0 for m, c in zip(with_edges(metres, x, y), land))
    bits = zlib.decompress(mask)
    line = CELLS * MASK // 8
    # Each mask row as the difference from the row above.
    delta = bytes(a ^ b for a, b in zip(bits, bytes(line) + bits[:-line]))
    return x, y, zlib.compress(predict(grid, side) + delta, 9), grid


def coarse_tile(job):
    """Highest point in each cell. Land too low to rise over the horizon from any
    water the boat can reach is levelled, which saves a third of the files."""
    folder, x, y, grids, land, near = job
    side = CELLS + 1
    small = CELLS // 4  # coarse cells across a fine tile
    grid = bytearray(side * side)
    # The last column and row come from the neighbours, as in the fine tiles.
    for j in range(5):
        for i in range(5):
            t = x * 4 + i, y * 4 + j
            if t in grids:
                codes = grids[t]
                src = b"".join(codes[r * side:r * side + CELLS] for r in range(CELLS))
                top = highest(src, 4)
            elif t in land:
                cells = zlib.decompress(land[t])
                src = heights(folder, FINE_Z, *t) if t in near else [0] * CELLS ** 2
                top = highest([pack_height(m) if c != 48 else 0 for m, c in zip(src, cells)], 4)
            else:
                continue
            hidden = pack_height((max(near.get(t, FAR_KM) / 3.852 - math.sqrt(EYE_M), 0)) ** 2)
            for r in range(small if j < 4 else 1):
                for c in range(small if i < 4 else 1):
                    v = top[r * small + c]
                    grid[(j * small + r) * side + i * small + c] = v if v > hidden else min(v, 1)
    return x, y, zlib.compress(predict(grid, side), 9)


# ---------- lights ----------

COLOURS = {"white", "red", "green", "yellow"}
MOSTLY_LIT = {"Oc"}
NOT_FOR_SHIPS = {"floodlight", "spotlight", "fog_detector"}
# What the international rules for cardinal marks say when the data has no period.
IALA_PERIOD = {("Q", 3): 10, ("Q", 9): 15, ("Q+LFl", 6): 15, ("VQ", 3): 5, ("VQ", 9): 10, ("VQ+LFl", 6): 10}


def number(text):
    m = re.match(r"\s*(-?\d+(?:[.,]\d+)?)", text or "")
    return float(m[1].replace(",", ".")) if m else None


def flashes(group):
    """'3' -> 3, '2+1' -> 3, None -> None"""
    parts = re.findall(r"\d+", group or "")
    return sum(map(int, parts)) or None


def fetch_lights(cache, problems):
    """Every charted light once, whichever country it stands in."""
    found = {}
    for name, query in QUERIES.items():
        path = cache / f"{name}.json"
        if not path.exists():
            download(OVERPASS, path, urllib.parse.urlencode(
                {"data": f"[out:json][timeout:240];{query}"}).encode())
        for e in json.loads(path.read_text())["elements"]:
            found[e["type"], e["id"]] = {**e, **e.get("center", {})}
    # The same light is sometimes mapped twice: as a point and as a building, or
    # imported again with newer sectors. Points win over buildings, new over old.
    # The same reference is also used for different lights by mistake, so they
    # must stand together too.
    kept = defaultdict(list)
    out = []
    for e in sorted(found.values(), key=lambda e: (e["type"] != "node", -e["id"])):
        ref = e["tags"].get("ref:kystverket")
        close = lambda o: math.hypot(o["lat"] - e["lat"], (o["lon"] - e["lon"]) * math.cos(math.radians(e["lat"]))) < 0.002
        if ref and any(close(o) for o in kept[ref]):
            problems["mapped twice, older one dropped"] += 1
            continue
        kept[ref].append(e)
        out.append(e)
    return out


def sectors_of(tags):
    """Return the sector dicts of one node; un-numbered tags act as defaults."""
    found = {}
    for key, value in tags.items():
        m = re.match(r"seamark:light:(?:(\d+):)?([a-z_]+)$", key)
        if m:
            found.setdefault(int(m[1] or 0), {})[m[2]] = value
    base = found.pop(0, {})
    if not found:
        return [base]
    return [{**base, **found[i]} for i in sorted(found)]


def parse_sequence(seq, character):
    """'(5)+1' -> [[lit, dark], ...]. Brackets are used both ways in the data,
    so the light's character decides which half is light. Without brackets the
    light comes first. A comma is a decimal sign in '0,7+4,3' and a plus sign
    in '1+(1),1+(5)'."""
    seq = re.sub(r"(\d),(\d)", r"\1.\2", (seq or "").replace("),", ")+"))
    parts = re.findall(r"(\()?(\d+(?:\.\d+)?)\)?", seq)
    if len(parts) < 2 or len(parts) % 2:
        return None
    values = [float(p[1]) for p in parts]
    bracketed = [bool(p[0]) for p in parts]
    if any(bracketed):
        if any(bracketed[i] == bracketed[i + 1] for i in range(len(parts) - 1)):
            return None
        inside = sum(v for v, b in zip(values, bracketed) if b)
        outside = sum(values) - inside
        if character in MOSTLY_LIT:
            lit_is_bracket = inside >= outside
        elif character == "Iso":
            lit_is_bracket = bracketed[0]
        else:
            lit_is_bracket = inside < outside
        if bracketed[0] != lit_is_bracket:
            values = values[1:] + values[:1]
    return [[values[i], values[i + 1]] for i in range(0, len(values), 2)]


def synthesise(character, group, period):
    """Pattern from character, group and period when no sequence is tagged.
    The flash length is an assumption and is flagged as such in the output."""
    n = flashes(group) or 1
    if character == "Iso" and period:
        return [[period / 2, period / 2]]
    if character == "Oc" and period:
        dark = min(1.0, period / (3 * n))
        pairs = [[dark, dark] for _ in range(n)]
        pairs[0][0] = period - dark * (2 * n - 1)
        return pairs
    if character in ("Fl", "LFl", "FFl", "AlFl", "Al.Fl") and period:
        lit = min(2.0, period / (3 * n)) if character == "LFl" else min(0.5, period / (4 * n))
        step = min(5.0, period / (n + 1))
        pairs = [[lit, step - lit] for _ in range(n)]
        pairs[-1][1] = period - step * (n - 1) - lit
        return pairs
    if character in ("Q", "VQ", "Q+LFl", "VQ+LFl"):
        step = 0.5 if character.startswith("VQ") else 1.0
        lit = step * 0.4
        if not group and "LFl" not in character:
            return [[lit, step - lit]]
        if not period:
            return None
        pairs = [[lit, step - lit] for _ in range(flashes(group) or 6)]
        if "LFl" in character:
            pairs.append([2.0, 0.0])
        used = sum(a + b for a, b in pairs)
        if used > period:
            return None
        pairs[-1][1] += period - used
        return pairs
    return None


def rhythm(s, character, problems):
    """(period, pattern, assumed values), or None when there is nothing to go by."""
    if character == "F":
        return None, [], []
    period, assumed = number(s.get("period")), []
    pattern = parse_sequence(s.get("sequence"), character)
    total = sum(map(sum, pattern or []))
    if pattern and period and abs(total - period) > 0.11:
        problems["sequence does not add up to period"] += 1
        pattern = None
    group = flashes(s.get("group"))
    if pattern and (character in ("Fl", "Oc") and group and len(pattern) != group
                    or character == "Iso" and abs(pattern[0][0] - pattern[0][1]) > 0.1):
        problems["sequence contradicts the character or group"] += 1
        pattern = None
    if pattern:
        return period or round(total, 2), pattern, assumed
    use = period
    if not period and (character not in ("Q", "VQ") or s.get("group")):
        problems[f"no period ({character})"] += 1
        n = flashes(s.get("group")) or (6 if "LFl" in character else 1)
        use = IALA_PERIOD.get((character, n), {"Iso": 4, "Oc": 6}.get(character, 5 * n))
        assumed.append("period")
    pattern = synthesise(character, s.get("group"), use)
    if character != "Iso":
        assumed.append("flash length")
    if pattern and character == "FFl":
        # Never dark: a steady light with stronger flashes. The data does not say how much stronger.
        pattern[0].append(0.3)
        assumed.append("strength between flashes")
    return (period, pattern, assumed) if pattern else None


def limits(s, problems):
    """(start, end, assumed) of a sector, or None when half of it is missing."""
    start, end = number(s.get("sector_start")), number(s.get("sector_end"))
    line = number(s.get("orientation"))
    if (start is None) != (end is None):
        problems["sector with only one limit"] += 1
        return None
    if start is not None and (start - end) % 360 == 0 and start % 360:
        line, start = start, None  # '23.6 to 23.6': seen on the leading line only
    if start is not None:
        return start % 360, 360.0 if end == 360 else end % 360, []
    if line is not None:
        # Leading light: visible in a narrow beam along its line.
        return (line - 5) % 360, (line + 5) % 360, ["beam width"]
    return 0.0, 360.0, []


def overlap(s, t):
    span = lambda u: (u["b"] - u["a"]) % 360 or 360
    return (t["a"] - s["a"]) % 360 < span(s) - 0.2 or (s["a"] - t["a"]) % 360 < span(t) - 0.2


def reach_km(s):
    """How far off a sector can be seen at best: over the horizon and at 30 nautical miles visibility."""
    horizon = 2.08 * (math.sqrt(s["h"]) + math.sqrt(EYE_M))
    d = horizon
    while d > 0.5 and (s["r"] / d) ** 2 * 0.05 ** (d / 30 - s["r"] / 10) < 1:
        d -= 0.5
    return d * 1.852


def build_lights(elements, ground, problems):
    out = []
    for e in elements:
        tags = e["tags"]
        lights = []
        mast = (tags.get("seamark:landmark:category") in ("windmotor", "mast", "tower")
                or any(s.get("category") in ("air_obstruction", "aero") for s in sectors_of(tags)))
        for s in sectors_of(tags):
            category = s.get("category") or ""
            if category in NOT_FOR_SHIPS or s.get("exhibition") == "fog" or s.get("status") == "occasional":
                problems["not for ships, or not always lit"] += 1
                continue
            character = s.get("character")
            colours = (s.get("colour") or "").split(";")
            if colours[0] not in COLOURS or not character:
                problems["sector without usable colour or character"] += 1
                continue
            if len(colours) > 1 or character.startswith("Al"):
                problems["alternating colours, only one is shown"] += 1
            beat, arc = rhythm(s, character, problems), limits(s, problems)
            if not beat:
                problems[f"no pattern possible ({character})"] += 1
            if not beat or not arc:
                continue
            period, pattern, assumed = beat
            start, end, extra = arc
            assumed += extra
            height, reach = number(s.get("height")), number(s.get("range"))
            high = category in ("air_obstruction", "aero")
            hill = ground(e["lat"], e["lon"])
            if height is None:
                height = round((hill or 0) + 50) if category == "air_obstruction" else 5.0
                assumed.append("height")
            elif not mast and hill is not None and height > hill + 52:
                # A lost decimal point: 625 m on a skerry, 168 m on Kya. No lighthouse
                # here stands more than 49 m above the ground round it.
                problems[f"height divided by ten ({tags.get('seamark:name')}, {height:g} m, ground {hill:.0f} m)"] += 1
                height /= 10
                assumed.append("height")
            if reach is None:
                reach = 3.0
                assumed.append("range")
            sector = {"c": colours[0][0], "ch": character, "g": s.get("group"), "p": period,
                      "pat": [[round(v, 2) for v in pair] for pair in pattern],
                      "h": height, "r": reach, "a": start, "b": end}
            if high:
                sector["k"] = "obstruction" if category == "air_obstruction" else "aero"
            if assumed:
                sector["as"] = assumed
            # Two lights can share one node, such as a main light over a steady red one.
            # Sectors of one light share the rhythm; overlapping ones with another are another light.
            home = next((l for l in lights if not any(
                (t["ch"], t["g"], t["p"]) != (character, sector["g"], period) and overlap(t, sector) for t in l)), None)
            if home is None:
                lights.append(home := [])
            home.append(sector)
        if len(lights) > 1:
            problems["two lights in one node, split"] += 1
        name = tags.get("seamark:name") or tags.get("name") or ""
        for i, sectors in enumerate(lights):
            out.append({"id": -e["id"] if i else e["id"], "lat": round(e["lat"], 6), "lon": round(e["lon"], 6),
                        "n": name, "s": sectors})
    return out


# ---------- all together ----------

def rows(tiles):
    """{(x, y): letter} as {y: [first x, letters]}"""
    out = {}
    for y in sorted({y for _, y in tiles}):
        xs = [x for x, v in tiles if v == y]
        out[y] = [min(xs), "".join(tiles.get((x, y), "-") for x in range(min(xs), max(xs) + 1))]
    return out


def main():
    cache, out = Path(sys.argv[1]), Path(sys.argv[2])
    problems = Counter()
    pool = ProcessPoolExecutor(8)
    raw = fetch_lights(cache, problems)
    norwegian = json.loads((cache / "lights-norway.json").read_text())["elements"]
    box, masks = draw_land(cache, pool)

    # Where the boat may go, and what it can see from there.
    lit = {(int(world_x(e["lon"], FINE_Z)), int(world_y(e["lat"], FINE_Z))) for e in norwegian if e["lat"] < 71.6}
    sail = {t for t in spread(lit, SAIL_KM) if t in box and not (t in masks and masks[t][2])}
    near = spread(sail, FAR_KM)
    fine = {t: "l" for t, d in near.items() if t in masks and d <= FINE_KM}
    fine |= {t: "s" for t, d in near.items() if t in box and t not in masks and d <= SEE_KM}
    fine |= {t: fine[t].upper() for t in sail}
    detailed = sorted(t for t, v in fine.items() if v in "lL")
    coarse = sorted({(x // 4, y // 4) for x, y in near if (x, y) in masks})
    print("tiles: sail", len(sail), "fine", len(detailed), "sea", len(fine) - len(detailed), "coarse", len(coarse), flush=True)

    folder = cache / "tiles"
    edge = lambda ts, has: {(x + i, y + j) for x, y in ts for i in (0, 1) for j in (0, 1) if has(x + i, y + j)}
    overview = [(x, y) for x in range(int(world_x(WEST, OVERVIEW_Z)), int(world_x(EAST, OVERVIEW_Z)) + 1)
                for y in range(int(world_y(NORTH, OVERVIEW_Z)), int(world_y(SOUTH, OVERVIEW_Z)) + 1)]
    fetch_tiles(folder, sorted(
        {q for t in edge(detailed, lambda x, y: (x, y) in masks) for _, _, q in quarters(*t, zlib.decompress(masks[t][1]))}
        | {(FINE_Z, *t) for t in near if t in masks and fine.get(t) not in ("l", "L")}
        | {(OVERVIEW_Z, *t) for t in overview}))

    for name in ("fine", "coarse", "lights"):
        shutil.rmtree(out / name, ignore_errors=True)
        (out / name).mkdir(parents=True)
    grids = {}
    around = lambda x, y: {t: masks[t][1] for i in (0, 1) for j in (0, 1) if (t := (x + i, y + j)) in masks}
    for x, y, packed, grid in pool.map(fine_tile, ((folder, x, y, masks[x, y][0], around(x, y)) for x, y in detailed), chunksize=8):
        (out / "fine" / f"{x}-{y}.bin").write_bytes(packed)
        grids[x, y] = grid
    block = lambda x, y: [(x * 4 + i, y * 4 + j) for i in range(5) for j in range(5)]
    part = lambda of, x, y: {t: of[t] for t in block(x, y) if t in of}
    land = {t: v[1] for t, v in masks.items()}
    for x, y, packed in pool.map(coarse_tile, ((folder, x, y, part(grids, x, y), part(land, x, y), part(near, x, y))
                                               for x, y in coarse)):
        (out / "coarse" / f"{x}-{y}.bin").write_bytes(packed)

    # The whole coast in one small picture for the chart: 16 fine cells to a pixel.
    ox, oy = min(x for x, _ in overview), min(y for _, y in overview)
    cols, lines = [(max(t[i] for t in overview) - (ox, oy)[i] + 1) * CELLS for i in (0, 1)]
    picture = bytearray(cols * lines)
    relief = {t: heights(folder, OVERVIEW_Z, *t) for t in overview}
    for (x, y), (_, cells, _) in masks.items():
        cells = zlib.decompress(cells)
        for r in range(16):
            block_rows = [cells[(r * 16 + k) * CELLS:(r * 16 + k + 1) * CELLS] for k in range(16)]
            for c in range(16):
                if sum(16 - b[c * 16:c * 16 + 16].count(48) for b in block_rows) >= 80:
                    px, py = x * 16 + c, y * 16 + r
                    m = relief[px // CELLS, py // CELLS][py % CELLS * CELLS + px % CELLS]
                    # Sixteen shades are plenty here, and make a file a quarter of the size.
                    picture[(py - oy * CELLS) * cols + px - ox * CELLS] = pack_height(m) & 240 or 1
    (out / "overview.bin").write_bytes(zlib.compress(predict(picture, cols), 9))

    def ground(lat, lon):
        """Highest cell round a place, or None where there is no fine tile."""
        x, y = world_x(lon, FINE_Z), world_y(lat, FINE_Z)
        grid = grids.get((int(x), int(y)))
        if not grid:
            return 0 if (int(x), int(y)) in fine else None
        c, r = int(x % 1 * CELLS), int(y % 1 * CELLS)
        return max((grid[v * (CELLS + 1) + u] / 5) ** 2
                   for v in range(max(r - 3, 0), min(r + 4, CELLS)) for u in range(max(c - 3, 0), min(c + 4, CELLS)))

    away = spread(sail, 100)
    lights = []
    for light in build_lights(raw, ground, problems):
        light["reach"] = max(map(reach_km, light["s"]))
        d = away.get((int(world_x(light["lon"], FINE_Z)), int(world_y(light["lat"], FINE_Z))), 1e9)
        if d < light["reach"]:
            lights.append(light)
        else:
            problems["out of sight from any water here (Svalbard, lakes, far into other countries)"] += 1
    dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    pieces = defaultdict(list)
    for l in lights:
        pieces[int(world_x(l["lon"], COARSE_Z)), int(world_y(l["lat"], COARSE_Z))].append(l)
    reach = [[x, y, math.ceil(max(l["reach"] for l in ls))] for (x, y), ls in sorted(pieces.items())]
    for (x, y), ls in pieces.items():
        (out / "lights" / f"{x}-{y}.json").write_text(dump([{k: v for k, v in l.items() if k != "reach"} for l in ls]))
    names = sorted({(l["n"], round(l["lat"], 4), round(l["lon"], 4), max(s["r"] for s in l["s"]), l["id"])
                    for l in lights if l["n"]}, key=lambda t: (-t[3], t[0]))
    (out / "names.bin").write_bytes(zlib.compress(dump(names).encode(), 9))
    (out / "index.json").write_text(dump({
        "fine": rows(fine), "coarse": rows({t: "L" for t in coarse}), "lights": reach,
        "overview": {"x": ox * CELLS, "y": oy * CELLS, "cols": cols, "rows": lines}}))

    # ---------- report ----------
    sectors = [s for l in lights for s in l["s"]]
    in_norway = {e["id"] for e in norwegian}
    ref = {e["id"] for e in raw if e["tags"].get("ref:kystverket")}
    print("lights", len(lights), "sectors", len(sectors), "Norwegian", sum(abs(l["id"]) in in_norway | ref for l in lights))
    print("lights with an assumed value", sum(any("as" in s for s in l["s"]) for l in lights),
          Counter(a for l in lights for a in {a for s in l["s"] for a in s.get("as", [])}))
    print("strong lights with an assumed period", sorted({(l["n"], s["ch"], s["r"]) for l in lights for s in l["s"]
                                                           if s["r"] >= 8 and "period" in s.get("as", [])}))
    for k, v in problems.most_common():
        print("  ", v, k)
    total = 0
    for name in ("fine", "coarse", "lights", "."):
        sizes = [f.stat().st_size for f in (out / name).iterdir() if f.is_file()]
        total += sum(sizes)
        print(f"{name}: {len(sizes)} files, {sum(sizes) / 1e6:.1f} MB, largest {max(sizes) / 1e3:.0f} kB")
    print(f"all: {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()

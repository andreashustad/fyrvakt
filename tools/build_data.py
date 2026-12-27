#!/usr/bin/env python3
"""Build data/lights.js and data/terrain.js for Fyrvakt.

Usage: python3 -I build_data.py CACHE_DIR OUT_DIR

Lights (OpenStreetMap, via Overpass) and terrain tiles are downloaded into
CACHE_DIR on the first run. Delete the cache to refresh them.
"""
import base64
import json
import math
import re
import struct
import sys
import urllib.parse
import urllib.request
import zlib
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

# Outer Oslofjord. Lights and terrain share the same box.
SOUTH, NORTH, WEST, EAST = 58.70, 59.40, 9.85, 11.35
ZOOM = 10
CELL_M = 90
TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

COLOURS = {"white", "red", "green", "yellow"}
MOSTLY_LIT = {"Oc"}


OVERPASS = "https://overpass-api.de/api/interpreter"


# ---------- lights ----------

def fetch_lights(cache):
    """Every charted light in the box, whichever country it stands in."""
    path = cache / "lights.json"
    if not path.exists():
        query = (f"[out:json][timeout:120][bbox:{SOUTH},{WEST},{NORTH},{EAST}];"
                 '(nwr["seamark:light:character"];nwr["seamark:light:1:character"];);out center;')
        req = urllib.request.Request(OVERPASS, urllib.parse.urlencode({"data": query}).encode(),
                                     {"User-Agent": "lighthouse-data-build/0.1"})
        with urllib.request.urlopen(req, timeout=150) as r:
            path.write_bytes(r.read())
    elements = [{**e, **e.get("center", {})} for e in json.loads(path.read_text())["elements"]]
    # Some lighthouses are mapped twice, as a point and as a building. The point
    # comes from the Kystverket import and is the one kept up to date.
    points = {e["tags"].get("ref:kystverket") for e in elements if e["type"] == "node"} - {None}
    return [e for e in elements
            if e["type"] == "node" or e["tags"].get("ref:kystverket") not in points]


def number(text):
    m = re.match(r"\s*(-?\d+(?:\.\d+)?)", text or "")
    return float(m[1]) if m else None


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
    so the light's character decides which half is light."""
    parts = re.findall(r"(\()?(\d+(?:\.\d+)?)\)?", seq or "")
    if len(parts) < 2 or len(parts) % 2:
        return None
    bracketed = [bool(p[0]) for p in parts]
    if any(bracketed[i] == bracketed[i + 1] for i in range(len(parts) - 1)):
        return None
    values = [float(p[1]) for p in parts]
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
    n = int(number(group) or 1)
    if character == "Iso" and period:
        return [[period / 2, period / 2]]
    if character == "Oc" and period:
        dark = min(1.0, period / (3 * n))
        pairs = [[dark, dark] for _ in range(n)]
        pairs[0][0] = period - dark * (2 * n - 1)
        return pairs
    if character in ("Fl", "LFl") and period:
        lit = 2.0 if character == "LFl" else min(0.5, period / (4 * n))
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
        n = int(number(group) or 6)
        pairs = [[lit, step - lit] for _ in range(n)]
        if "LFl" in character:
            pairs.append([2.0, 0.0])
        used = sum(a + b for a, b in pairs)
        if used > period:
            return None
        pairs[-1][1] += period - used
        return pairs
    return None


def build_lights(elements, problems):
    out = []
    for e in elements:
        if not (SOUTH <= e["lat"] <= NORTH and WEST <= e["lon"] <= EAST):
            continue
        tags = e["tags"]
        name = tags.get("seamark:name") or tags.get("name") or ""
        sectors = []
        for s in sectors_of(tags):
            if s.get("category") == "floodlight":
                continue  # Lights up the beacon itself, not meant for ships.
            character = s.get("character")
            colour =(s.get("colour") or "").split(";")[0]
            if colour not in COLOURS or not character:
                problems["sector without usable colour or character"] += 1
                continue
            period = number(s.get("period"))
            assumed = []
            if character == "F":
                pattern = []
            else:
                pattern = parse_sequence(s.get("sequence"), character)
                if pattern and period and abs(sum(map(sum, pattern)) - period) > 0.11:
                    problems["sequence does not add up to period"] += 1
                    pattern = None
                if not pattern:
                    pattern = synthesise(character, s.get("group"), period)
                    if character != "Iso":
                        assumed.append("flash length")
                if not pattern:
                    problems[f"no pattern possible ({character})"] += 1
                    continue
            height, reach = number(s.get("height")), number(s.get("range"))
            if height is None:
                height = 5.0
                assumed.append("height")
            if reach is None:
                reach = 3.0
                assumed.append("range")
            start, end = number(s.get("sector_start")), number(s.get("sector_end"))
            if start is None or end is None:
                start, end = 0.0, 360.0
                if number(s.get("orientation")) is not None:
                    # Leading light: visible in a narrow beam along its line.
                    o = number(s["orientation"])
                    start, end = (o - 5) % 360, (o + 5) % 360
                    assumed.append("beam width")
            sectors.append({
                "c": colour[0], "ch": character, "g": s.get("group"), "p": period,
                "pat": pattern, "h": height, "r": reach, "a": start, "b": end,
                **({"as": assumed} if assumed else {}),
            })
        if sectors:
            out.append({"id": e["id"], "lat": e["lat"], "lon": e["lon"], "n": name, "s": sectors})
    return out


# ---------- terrain ----------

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


def tile_xy(lat, lon):
    n = 2 ** ZOOM
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def fetch_tile(xy, folder):
    path = folder / f"{ZOOM}-{xy[0]}-{xy[1]}.png"
    if not path.exists():
        url = TILE_URL.format(z=ZOOM, x=xy[0], y=xy[1])
        req = urllib.request.Request(url, headers={"User-Agent": "terrain-build/0.1"})
        with urllib.request.urlopen(req, timeout=60) as r:
            path.write_bytes(r.read())
    return xy, decode_png(path.read_bytes())


def build_terrain(cache):
    folder = cache / "tiles"
    folder.mkdir(exist_ok=True)
    x0, y0 = tile_xy(NORTH, WEST)
    x1, y1 = tile_xy(SOUTH, EAST)
    wanted = [(x, y) for x in range(int(x0), int(x1) + 1) for y in range(int(y0), int(y1) + 1)]
    with ThreadPoolExecutor(6) as pool:
        tiles = dict(pool.map(lambda xy: fetch_tile(xy, folder), wanted))

    mid = math.radians((SOUTH + NORTH) / 2)
    cols = round((EAST - WEST) * 111320 * math.cos(mid) / CELL_M)
    rows = round((NORTH - SOUTH) * 111320 / CELL_M)
    grid = bytearray(cols * rows)
    peak = 0
    for r in range(rows):
        lat = NORTH - (r + 0.5) * (NORTH - SOUTH) / rows
        for c in range(cols):
            lon = WEST + (c + 0.5) * (EAST - WEST) / cols
            x, y = tile_xy(lat, lon)
            w, h, bpp, px = tiles[(int(x), int(y))]
            i = (int((y % 1) * h) * w + int((x % 1) * w)) * bpp
            metres = px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768
            peak = max(peak, metres)
            # One byte per cell, 2 m steps. 0 is sea.
            if metres >= 1:
                grid[r * cols + c] = min(255, max(1, round(metres / 2)))
    return cols, rows, grid, peak


def main():
    cache, out = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    problems = Counter()
    lights = build_lights(fetch_lights(cache), problems)
    dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    (out / "lights.js").write_text(f"window.FYR_LIGHTS={dump(lights)};\n")

    cols, rows, grid, peak = build_terrain(cache)
    meta = {"south": SOUTH, "north": NORTH, "west": WEST, "east": EAST,
            "cols": cols, "rows": rows, "step": 2,
            "data": base64.b64encode(zlib.compress(bytes(grid), 9)).decode()}
    (out / "terrain.js").write_text(f"window.FYR_TERRAIN={dump(meta)};\n")

    sectors = [s for l in lights for s in l["s"]]
    print("lights", len(lights), "sectors", len(sectors))
    print("assumed", Counter(a for s in sectors for a in s.get("as", [])))
    print("problems", dict(problems))
    print("terrain", cols, "x", rows, "peak", round(peak), "m, land share",
          round(sum(1 for v in grid if v) / len(grid), 3))
    for f in ("lights.js", "terrain.js"):
        print(f, (out / f).stat().st_size // 1024, "kB")


if __name__ == "__main__":
    main()

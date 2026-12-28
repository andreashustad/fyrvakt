// Run from the project folder: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import '../src/fyr.js';
import '../src/coast.js';
import '../src/places.js';

const { Fyr, Coast, FYR_PLACES } = globalThis;
const EYE = 3;
const file = (path) => new URL(`../data/${path}`, import.meta.url);
const read = async (path) => {
  const raw = readFileSync(file(path));
  return new Uint8Array(path.endsWith('.bin') ? inflateSync(raw) : raw);
};
const at = async (p) => {
  const coast = await Coast.open(read);
  await coast.near(p);
  return coast;
};
const outline = (boat, terrain, rays = 720) => {
  const work = Fyr.beginSkyline(boat, rays);
  Fyr.growSkyline(work, EYE, terrain, rays);
  return Float32Array.from({ length: rays }, (_, i) => Math.max(...work.bands.map((b) => b[i])));
};
const openSea = { fine: () => 0, coarse: () => 0 };
const lights = readdirSync(file('lights')).flatMap((f) => JSON.parse(readFileSync(file(`lights/${f}`), 'utf8')));
const byName = (n) => lights.find((l) => l.n === n);

test('sector limits, including sectors that cross north', () => {
  for (const [bearing, a, b, want] of [
    [350, 238, 83, true], [10, 238, 83, true], [83, 238, 83, true], [84, 238, 83, false],
    [237, 238, 83, false], [5, 0, 360, true], [200, 7.5, 19.5, false],
  ]) assert.equal(Fyr.inSector(bearing, a, b), want, `${bearing} in ${a}-${b}`);
});

test('a light is exactly at the threshold at its nominal range in 10 nm visibility', () => {
  assert.ok(Math.abs(Fyr.brightness(12, 12 * Fyr.NM, 10) - 1) < 1e-9);
  assert.ok(Fyr.brightness(12, 12 * Fyr.NM, 5) < 1);
  assert.ok(Fyr.brightness(12, 12 * Fyr.NM, 20) > 1);
});

test('bearings and distances agree with 3D vectors, up to 71.5 degrees north', () => {
  // The expected values were worked out with cross products on a sphere, not with these formulas.
  for (const [from, to, nm, bearing, arrival] of [
    [[71.5, 25], [71.5, 26.1], 20.9418, 89.478, 90.522],
    [[71.5, 4], [71.5, 32], 528.3028, 76.697, 103.303],
    [[70.39, 31.25], [69.9, 31.9], 32.2458, 155.44, 156.052],
    [[71.1, 26], [71.1, 25.99], 0.1944, 270.005, 269.995],
    [[57.9, 7], [58.3, 7.6], 30.625, 38.148, 38.657],
  ]) {
    const a = { lat: from[0], lon: from[1] };
    const b = { lat: to[0], lon: to[1] };
    const got = Fyr.bearingDistance(a, b);
    assert.ok(Math.abs(got.dist / Fyr.NM - nm) < 1e-3, `${from} distance ${got.dist / Fyr.NM}`);
    assert.ok(Math.abs(got.bearing - bearing) < 1e-3, `${from} bearing ${got.bearing}`);
    assert.ok(Math.abs(got.arrival - arrival) < 1e-3, `${from} arrival ${got.arrival}`);
    const end = Fyr.move(a, got.bearing, got.dist);
    assert.ok(Fyr.bearingDistance(end, b).dist < 1, `${from} move misses by more than a metre`);
  }
});

test('Færder dips below the horizon where the mariner\'s rule says it does', () => {
  const f = byName('Færder');
  const limit = 2.08 * (Math.sqrt(47) + Math.sqrt(3)); // about 17.9 nm
  for (const [nm, want] of [[limit - 0.1, true], [limit + 0.1, false]]) {
    const boat = Fyr.move(f, 180, nm * Fyr.NM);
    const { dist } = Fyr.bearingDistance(boat, f);
    assert.equal(Fyr.isClear(boat, 3, f, 47, dist, openSea), want, `${nm.toFixed(1)} nm`);
  }
});

test('land blocks a light that open sea would show', async () => {
  const f = byName('Færder');
  const inland = { lat: 59.2, lon: 10.3 };
  const { dist } = Fyr.bearingDistance(inland, f);
  assert.equal(Fyr.isClear(inland, 3, f, 47, dist, openSea), true);
  assert.equal(Fyr.isClear(inland, 3, f, 47, dist, await at(inland)), false);
});

test('the skyline puts a mountain in the direction and at the height it has', async () => {
  // Rays, projection, tiles and source together. The island of Lovunden from 11, 33 and
  // 50 km: in the fine layer, between the layers, and in the coarse layer. Position and
  // height are those of OpenStreetMap. A rough height model makes it 119 metres.
  const top = { lat: 66.36192, lon: 12.32784 };
  const height = 623;
  for (const lon of [12.1, 11.6, 11.2]) {
    const boat = { lat: 66.4, lon };
    const name = `from ${lon} east`;
    const coast = await at(boat);
    const { bearing, dist } = Fyr.bearingDistance(boat, top);
    const line = outline(boat, coast, 3600);
    const near = [...line.entries()].filter(([i]) => Math.abs(Fyr.wrap180(i / 10 - bearing)) < 3);
    const [peak, angle] = near.reduce((a, b) => (b[1] > a[1] ? b : a));
    assert.ok(Math.abs(Fyr.wrap180(peak / 10 - bearing)) < 0.4, `${name} at ${peak / 10}, expected ${bearing.toFixed(1)}`);
    const missing = (Fyr.elevation(height, EYE, dist) - angle) * dist;
    assert.ok(Math.abs(missing) < 0.13 * height, `${name}: ${missing.toFixed(0)} metres off`);
  }
});

test('built patterns match the character of the light', () => {
  for (const l of lights) {
    for (const s of l.s) {
      const lit = s.pat.reduce((n, [on]) => n + on, 0);
      const dark = s.pat.reduce((n, [, off]) => n + off, 0);
      const where = `${l.n} ${l.id} ${Fyr.notation(s)}`;
      if (s.ch === 'F') assert.equal(s.pat.length, 0, where);
      if (s.ch === 'Oc') assert.ok(lit >= dark, where);
      if (s.ch === 'Iso') assert.ok(Math.abs(lit - dark) < 0.11, where);
      // Four lights are tagged as flashing with equal halves.
      if (['Fl', 'LFl', 'FFl', 'Q', 'VQ'].includes(s.ch)) assert.ok(lit <= dark, where);
      assert.equal(s.ch === 'FFl', s.pat[0]?.[2] > 0, `${where}: only fixed and flashing lights are never dark`);
      if (s.p && s.ch !== 'F') assert.ok(Math.abs(lit + dark - s.p) < 0.11, where);
      if (/^\d+$/.test(s.g) && ['Fl', 'Oc'].includes(s.ch)) assert.equal(s.pat.length, Number(s.g), where);
    }
  }
});

test('known traps in the light data come out right', () => {
  const only = (n) => {
    const found = lights.filter((l) => l.n === n);
    assert.equal(found.length, 1, `${n} is there ${found.length} times`);
    return found[0];
  };
  // Mapped only as buildings, so a query for points misses them.
  for (const n of ['Andenes', 'Utsira']) assert.ok(only(n).s[0].r > 10, n);
  // Imported twice.
  assert.ok(only('Stjernsund'));
  // No brackets at all: '5+1'.
  assert.deepEqual(only('Børingan molo').s[0].pat, [[5, 1]]);
  // A group of two, but one flash in the sequence.
  assert.equal(only('Sveskjæret').s[0].pat.length, 2);
  // Commas between the flashes: '0.7+(1.2),0.7+(1.2),0.7+(4.5)'.
  assert.deepEqual(only('Djupskär').s[0].pat, [[0.7, 1.2], [0.7, 1.2], [0.7, 4.5]]);
  // 625 metres above the sea, on a skerry.
  assert.equal(only('Ivarsøysnaget').s[0].h, 62.5);
  assert.ok(only('Ivarsøysnaget').s[0].as.includes('height'));
  // As high, but true: a floating wind turbine.
  assert.equal(only('TetraSpar').s[0].h, 88);
  // The brightest light on the coast has no period in the data.
  assert.ok(only('Ryvingen').s[0].as.includes('period'));
  assert.equal(only('Ryvingen').s[0].p, null);
});

test('every file in the index exists, and no piece is too large to load on the way', async () => {
  const { index } = await Coast.open(read);
  let total = 0;
  const check = (path) => {
    assert.ok(existsSync(file(path)), path);
    const { size } = statSync(file(path));
    assert.ok(size < 300e3, `${path} is ${size}`);
    total += size;
  };
  for (const kind of ['fine', 'coarse']) {
    for (const [y, [x0, letters]] of Object.entries(index[kind])) {
      [...letters].forEach((v, i) => { if ('lL'.includes(v)) check(`${kind}/${x0 + i}-${y}.bin`); });
    }
  }
  for (const [x, y] of index.lights) check(`lights/${x}-${y}.json`);
  assert.ok(total < 40e6, `${total} bytes`);
});

test('every starting place is open water with several lights in sight', async () => {
  for (const p of FYR_PLACES.flatMap(([, places]) => places)) {
    const coast = await at(p);
    assert.equal(coast.at(p), 'sea', p.name);
    const sight = Fyr.lightsInSight(p, EYE, 20, coast.lights, coast);
    assert.ok(sight.length >= 4, `${p.name}: ${sight.length} lights`);
    const ahead = sight.filter((s) => Math.abs(Fyr.wrap180(s.bearing - p.heading)) < 38);
    assert.ok(ahead.length >= 2, `${p.name}: ${ahead.length} lights ahead`);
    // A light in a tile that was not fetched would be missing without a word.
    const all = Fyr.lightsInSight(p, EYE, 30, lights, coast);
    const got = Fyr.lightsInSight(p, EYE, 30, coast.lights, coast);
    assert.equal(got.length, all.length, `${p.name}: a light in sight was not loaded`);
  }
});

test('nothing jumps or vanishes on a voyage across many tiles, and old tiles go', async () => {
  // Round the North Cape at full speed: tiles arrive ahead and are dropped behind.
  const boat = { lat: 71.05, lon: 23.6 };
  const coast = await at(boat);
  const first = [...coast.held.keys()].filter((key) => key.startsWith('fine'));
  let tile = '';
  let crossings = 0;
  let most = 0;
  let before = null;
  for (let km = 0; km < 150; km += 0.5) {
    Object.assign(boat, Fyr.move(boat, km < 45 ? 65 : 95, 500));
    coast.near(boat);
    await new Promise((r) => setImmediate(r)); // The page does not wait either.
    most = Math.max(most, coast.held.size);
    const now = `${Math.floor(Fyr.cellX(boat.lon) / 256)}/${Math.floor(Fyr.cellY(boat.lat) / 256)}`;
    if (now !== tile) {
      tile = now;
      crossings++;
      const fresh = await at(boat);
      const ids = (c) => Fyr.lightsInSight(boat, EYE, 30, c.lights, c).map((s) => s.light.id).sort();
      assert.deepEqual(ids(coast), ids(fresh), `lights at ${km} km`);
      assert.deepEqual(outline(boat, coast), outline(boat, fresh), `skyline at ${km} km`);
      // A metre across the edge of the tile must not move the skyline. One ray in a
      // hundred may slip past a point of land; a seam would move all that cross it.
      const step = Fyr.move(boat, 95, 1);
      const a = outline(boat, coast);
      const b = outline(step, coast);
      const moved = a.filter((v, i) => Math.abs(v - b[i]) > 0.02 * Fyr.RAD).length;
      assert.ok(moved <= a.length / 100, `${moved} rays move at ${km} km`);
    }
    before = now;
  }
  assert.ok(before && crossings >= 8, `${crossings} crossings`);
  assert.deepEqual(first.filter((key) => coast.held.has(key)), [], 'tiles from the start are still in memory');
  assert.ok(most < 100, `${most} tiles in memory`);
});

test('a slow tile that is no longer wanted stays out, and a failed one is fetched again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lofoten = { lat: 67.84, lon: 13.1 };
  const vardo = { lat: 70.348, lon: 31.178 };
  const keys = (coast) => [...coast.held].filter(([, v]) => v.grid || v.lights).map(([k]) => k).sort();
  const ids = (coast) => coast.lights.map((l) => l.id).sort();
  const settle = async () => { for (let i = 0; i < 400; i++) await new Promise((r) => setImmediate(r)); };
  const right = await at(vardo);
  await settle();

  // The boat leaves Lofoten before anything has come, and it all comes later.
  const late = [];
  let slow = false;
  const coast = await Coast.open((path) => (slow ? new Promise((done) => { late.push(() => done(read(path))); }) : read(path)));
  slow = true;
  coast.near(lofoten);
  assert.ok(late.length > 0);
  slow = false;
  const there = coast.near(vardo);
  while (late.length) late.pop()();
  await there;
  await settle();
  assert.deepEqual(ids(coast), ids(right), 'lights of the place it left');
  assert.deepEqual(keys(coast), keys(right), 'tiles of the place it left');

  // No connection at first. It must say so, and go on by itself when the line is back.
  let down = false;
  let asked = 0;
  const lame = await Coast.open(async (path) => { asked++; if (down) throw new Error('no connection'); return read(path); });
  down = true;
  await lame.near(vardo);
  await settle();
  await lame.near(vardo);
  assert.ok(lame.missing > 10, `${lame.missing} pieces are said to be missing`);
  const before = asked;
  for (let i = 0; i < 5; i++) await lame.near(vardo);
  assert.equal(asked, before, 'a tile that just failed is asked for at once');
  down = false;
  t.mock.timers.tick(5000);
  await lame.near(vardo);
  await settle();
  await lame.near(vardo);
  assert.equal(lame.missing, 0);
  assert.deepEqual(keys(lame), keys(right));
});

test('sea outside the covered water is not called land', async () => {
  const coast = await Coast.open(read);
  for (const [name, lat, lon, want] of [
    ['open sea north of Kola', 69.877, 32.764, 'edge'], ['far out in the North Sea', 60, 2, 'edge'],
    ['open sea off Lofoten', 67.84, 13.1, 'sea'], ['the middle of Oslo', 59.93, 10.75, 'land'],
  ]) assert.equal(await coast.look({ lat, lon }), want, name);
  for (const [name, want] of [['Pater Noster', 'outside'], ['Skagen Fyr', 'outside']]) {
    const light = byName(name);
    await coast.near(light);
    assert.equal(coast.viewpoint(light, EYE), want, name);
  }
});

test('neighbouring tiles agree about the cells they share', async () => {
  const coast = await at({ lat: 68.2, lon: 14.6 });
  let compared = 0;
  for (const [key, t] of coast.held) {
    if (!t.grid) continue;
    const right = coast.held.get(`${t.kind}/${t.x + 1}-${t.y}`)?.grid;
    const below = coast.held.get(`${t.kind}/${t.x}-${t.y + 1}`)?.grid;
    for (let k = 0; k <= 256; k++) {
      if (right) assert.equal(t.grid[k * 257 + 256], right[k * 257], `${key}, right, row ${k}`);
      if (below) assert.equal(t.grid[256 * 257 + k], below[k], `${key}, below, column ${k}`);
      compared += Boolean(right) + Boolean(below);
    }
  }
  assert.ok(compared > 10000, `${compared} compared`);
});

test('the land has the heights of the files, up to and over every edge, and none at sea', async () => {
  const coast = await at({ lat: 68.2, lon: 14.6 });
  const metres = (v) => (v / 5) ** 2;
  let land = 0;
  let shore = 0;
  for (const t of coast.held.values()) {
    if (!t.grid) continue;
    const size = t.kind === 'fine' ? 1 : 4;
    const right = coast.held.get(`${t.kind}/${t.x + 1}-${t.y}`)?.grid;
    if (!right) continue;
    // Four cells on each side of the edge, in their middles and halfway between them.
    const cell = (c, r) => (c < 256 ? t.grid[r * 257 + c] : right[r * 257 + c - 256]);
    for (let r = 0; r < 256; r += 3) {
      for (let c = 252; c < 260; c++) {
        for (const [half, want] of [[0, metres(cell(c, r))], [0.5, (metres(cell(c, r)) + metres(cell(c + 1, r))) / 2]]) {
          const x = (t.x * 256 + c + 0.5 + half) * size;
          const y = (t.y * 256 + r + 0.5) * size;
          const got = coast[t.kind](x, y);
          if (t.kind === 'fine' && coast.at({ lat: Fyr.latOf(y + 1e-6), lon: Fyr.lonOf(x + 1e-6) }) !== 'land') {
            assert.equal(got, 0, `land in the sea at ${x}, ${y}`);
            if (want > 0) shore++;
          } else {
            assert.ok(Math.abs(got - want) < 1e-3, `${t.kind} ${t.x}-${t.y}, column ${c + half}, row ${r}: ${got}, not ${want}`);
            if (want > 1) land++;
          }
        }
      }
    }
  }
  assert.ok(land > 5000 && shore > 50, `${land} on land, ${shore} just off the shore`);
});

test('an island in the line of sight hides a light, wherever on the way it stands', () => {
  const boat = { lat: 71, lon: 25 };
  const { lat, lon } = Fyr.move(boat, 89.5, 40000);
  const light = { lat, lon };
  const { bearing, dist } = Fyr.bearingDistance(boat, light);
  const island = (km, height, off = 0) => {
    const p = Fyr.move(Fyr.move(boat, bearing, km * 1000), bearing + 90, off);
    const x = Fyr.cellX(p.lon);
    const y = Fyr.cellY(p.lat);
    const at = (u, v) => (Math.hypot(u - x, v - y) < 4 ? height : 0); // 200 metres each way
    return { fine: at, coarse: at };
  };
  for (const km of [1, 3, 5, 9, 17, 25, 33, 38]) {
    assert.equal(Fyr.isClear(boat, EYE, light, 120, dist, island(km, 200)), false, `island at ${km} km`);
    assert.equal(Fyr.isClear(boat, EYE, light, 120, dist, island(km, 200, 500)), true, `island beside the line at ${km} km`);
    assert.equal(Fyr.isClear(boat, EYE, light, 120, dist, island(km, 1)), true, `skerry at ${km} km`);
  }
});

test('the sector is the one that shines from the lamp, not the bearing from the boat', () => {
  const boat = { lat: 71, lon: 25 };
  const lamp = Fyr.move(boat, 89.4, 40000); // arrives at 90.6
  const { bearing, arrival } = Fyr.bearingDistance(boat, lamp);
  assert.ok(arrival - bearing > 1);
  const sector = (c, a, b) => ({ c, ch: 'F', pat: [], h: 150, r: 20, a, b });
  const light = { ...lamp, id: 1, s: [sector('r', 80, 90), sector('w', 90, 100)] };
  assert.deepEqual(Fyr.lightsInSight(boat, EYE, 30, [light], openSea).map((s) => s.sector.c), ['w']);
});

test('narrow fjords and sounds are open for a small boat', async () => {
  // The same question the boat asks, for every pixel of the coastline on the way.
  let coast;
  const sea = (x, y) => coast.at({ lat: Fyr.latOf((y + 0.5) / 4), lon: Fyr.lonOf((x + 0.5) / 4) }) === 'sea';
  // From inside each fjord out to more open water; there is no other way round.
  for (const [name, from, to] of [
    ['Svinesund to Halden', [59.117, 11.37], [59.09, 11.18]],
    ['Svelvikstrømmen to Drammen', [59.735, 10.24], [59.549, 10.418]],
    ['Brevikstrømmen to Frierfjorden', [59.1, 9.61], [58.995, 9.755]],
    ['Lysefjorden', [59.05, 6.63], [58.93, 6.05]],
    ['Nærøyfjorden to Gudvangen', [60.885, 6.848], [60.985, 7.062]],
    ['Skarnsundet to Steinkjer', [64.0149, 11.4642], [63.75, 11.0]],
    ['Saltstraumen to Fauske', [67.2504, 15.362], [67.24, 14.35]],
    ['Trollfjorden', [68.364, 14.94], [68.35, 15.03]],
    ['Rombaken', [68.4459, 17.6059], [68.43, 17.3]],
  ]) {
    const start = [from, to].map(([lat, lon]) => [Math.floor(Fyr.cellX(lon) * 4), Math.floor(Fyr.cellY(lat) * 4)]);
    coast = await at({ lat: from[0], lon: from[1] });
    assert.ok(sea(...start[0]), `${name}: the inner end is on land`);
    assert.ok(sea(...start[1]), `${name}: the outer end is on land`);
    const id = ([x, y]) => x * 2 ** 21 + y;
    const goal = id(start[1]);
    const seen = new Set([id(start[0])]);
    let edge = [start[0]];
    while (edge.length && !seen.has(goal)) {
      const next = [];
      for (const [x, y] of edge) {
        for (const [u, v] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          const key = id([u, v]);
          if (seen.has(key) || !sea(u, v)) continue;
          seen.add(key);
          next.push([u, v]);
        }
      }
      edge = next;
    }
    assert.ok(seen.has(goal), `${name} is closed`);
  }
});

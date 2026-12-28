// Run from the project folder: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import '../src/fyr.js';
import '../src/coast.js';
import '../src/places.js';
import '../src/sky.js';
import '../src/game.js';

const { Fyr, Coast, Sky, Game, FYR_PLACES } = globalThis;
const file = (path) => new URL(`../data/${path}`, import.meta.url);
const read = async (path) => {
  const raw = readFileSync(file(path));
  return new Uint8Array(path.endsWith('.bin') ? inflateSync(raw) : raw);
};
const script = (path) => JSON.parse(readFileSync(file(path), 'utf8').replace(/^[^=]*=/, ''));
const places = FYR_PLACES.flatMap(([, list]) => list);

// The same row of numbers every time.
function dice(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
}

test('a light is described as in a chart, with the colours of all its sectors', () => {
  const s = (c, ch, g, p) => ({ c, ch, g, p });
  assert.equal(Game.character({ s: [s('g', 'Fl', '2', 30), s('w', 'Fl', '2', 30), s('r', 'Fl', '2', 30)] }), 'Fl(2) WRG 30s');
  assert.equal(Game.character({ s: [s('r', 'F', null, null)] }), 'F R');
  assert.equal(Game.character({ s: [s('w', 'Fl', null, 5), s('r', 'Oc', null, 6)] }), 'Fl W 5s, Oc R 6s');
  const lights = readdirSync(file('lights')).flatMap((f) => JSON.parse(readFileSync(file(`lights/${f}`), 'utf8')));
  assert.equal(Game.character(lights.find((l) => l.n === 'Færder')), 'Fl(3) W 30s');
  for (const l of lights) assert.match(Game.character(l), /^\S+ [WRGY]+/, l.n);
});

test('every night of the game is dark, at every place on the coast', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  for (const [i, p] of places.entries()) {
    const ms = Game.pickNight(p, now, dice(i + 1));
    assert.ok(Sky.at(ms, p.lat, p.lon).sun.geometric < -15, p.name);
    assert.ok(ms > now - 864e5 && ms < now + 367 * 864e5, p.name);
  }
});

test('the game wakes you on open water with lights that can be told apart', async () => {
  const coast = await Coast.open(read);
  const names = JSON.parse(new TextDecoder().decode(await read('names.bin')));
  const north = [];
  for (let i = 1; i <= 6; i++) {
    const p = await Game.findSpot(coast, names, dice(i * 7919));
    assert.ok(p, `round ${i} found nothing`);
    assert.equal(coast.at(p), 'sea');
    assert.ok(Game.telling(Fyr.lightsInSight(p, 3, 20, coast.lights, coast)).length >= 3, `round ${i}`);
    north.push(p.lat);
  }
  assert.ok(Math.max(...north) - Math.min(...north) > 3, `always the same part of the coast: ${north}`);
});

test('the North Star stands as high as the latitude, give or take a degree', () => {
  const [, ra, dec] = script('figures.js').stars.find(([name]) => name === 'Polaris');
  for (const p of places) {
    for (let h = 0; h < 24; h += 3) {
      const { frame } = Sky.at(Date.parse('2027-01-10T00:00:00Z') + h * 36e5, p.lat, p.lon);
      const v = Sky.vector(ra, dec);
      const { alt } = Sky.direction(frame.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]));
      assert.ok(Math.abs(Sky.refracted(alt) - p.lat) < 1, `${p.name}: ${alt} at ${p.lat}`);
    }
  }
});

test('the figures go from star to star, and the names belong to bright stars', () => {
  const packed = script('sky.js');
  const { stars } = Sky.catalogue(packed, new Uint8Array(inflateSync(Buffer.from(packed.data, 'base64'))));
  const { figures, stars: named } = script('figures.js');
  const nearest = (ra, dec, list) => {
    const v = Sky.vector(ra, dec);
    const dots = list.map((s) => s.v[0] * v[0] + s.v[1] * v[1] + s.v[2] * v[2]);
    return Math.acos(Math.min(1, Math.max(...dots))) / Fyr.RAD;
  };
  const corners = figures.flatMap(([, , parts]) => parts.flat()).filter(([, dec]) => dec > -30);
  const loose = corners.filter(([ra, dec]) => nearest(ra, dec, stars) > 0.2);
  assert.ok(corners.length > 400);
  assert.ok(loose.length < corners.length * 0.03, `${loose.length} of ${corners.length} corners without a star: ${JSON.stringify(loose)}`);
  for (const [name, ra, dec] of named) assert.ok(nearest(ra, dec, stars.slice(0, 200)) < 0.05, name);
  assert.ok(['Orion', 'Ursa Major', 'Cassiopeia'].every((n) => figures.some(([name]) => name === n)));
});

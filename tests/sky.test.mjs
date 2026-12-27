// Run from the project folder: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import '../src/sky.js';

const { Sky } = globalThis;
const RAD = Math.PI / 180;
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const packed = JSON.parse(read('../data/sky.js').replace(/^[^=]*=/, ''));
const catalogue = Sky.catalogue(packed, new Uint8Array(inflateSync(Buffer.from(packed.data, 'base64'))));

// Published positions for four places from Færder to Nordkapp, 2025 to 2040, fetched 28 December 2026.
// bodies: JPL Horizons, https://ssd.jpl.nasa.gov/horizons/ (`alt` through the air, `airless` without it).
// stars: [azimuth, altitude without air] from the celestial navigation service of the
// US Naval Observatory, https://aa.usno.navy.mil/data/celnav
const published = JSON.parse(read('positions.json'));

const apart = (a, b) => Math.acos(Math.min(1, Math.sin(a.alt * RAD) * Math.sin(b.alt * RAD)
  + Math.cos(a.alt * RAD) * Math.cos(b.alt * RAD) * Math.cos((a.az - b.az) * RAD))) / RAD;
const turn = (frame, v) => Sky.direction(frame.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]));

test('sun, moon and planets stand where JPL Horizons puts them', () => {
  for (const p of published) {
    const sky = Sky.at(Date.parse(p.time), p.lat, p.lon);
    const mine = { sun: sky.sun, moon: sky.moon };
    for (const planet of sky.planets) mine[planet.name.toLowerCase()] = planet;
    for (const [name, want] of Object.entries(p.bodies)) {
      const where = `${name} ${p.time}`;
      const { az, alt, geometric, mag } = mine[name];
      const off = apart({ az, alt: geometric }, { az: want.az, alt: want.airless });
      assert.ok(off < (name === 'saturn' ? 0.15 : 0.05), `${where}: ${off.toFixed(3)} degrees off`);
      // Low down the air lifts things by up to half a degree.
      if (want.alt > 0) assert.ok(Math.abs(alt - want.alt) < 0.15, `${where}: height ${alt} not ${want.alt}`);
      // A thin crescent of Mercury beside the sun is off by more, and is never seen.
      if (mag !== undefined && want.mag < 3) assert.ok(Math.abs(mag - want.mag) < 0.2, `${where}: magnitude ${mag} not ${want.mag}`);
    }
    assert.ok(Math.abs(sky.moon.lit * 100 - p.bodies.moon.lit) < 1, `moon ${p.time}: ${sky.moon.lit} lit`);
  }
});

test('the navigation stars stand where the Naval Observatory puts them', () => {
  const bright = catalogue.stars.filter((s) => s.mag < 3.3);
  for (const p of published) {
    const { frame } = Sky.at(Date.parse(p.time), p.lat, p.lon);
    const mine = bright.map((s) => turn(frame, s.v));
    assert.ok(Object.keys(p.stars).length > 20);
    for (const [name, [az, alt]] of Object.entries(p.stars)) {
      const off = Math.min(...mine.map((m) => apart(m, { az, alt })));
      assert.ok(off < 0.05, `${name} ${p.time}: ${off.toFixed(3)} degrees off`);
    }
  }
});

test('brightness and colour belong to the right stars', () => {
  // Right ascension, declination, magnitude and B-V from the Yale Bright Star Catalogue,
  // 5th edition, http://tdc-www.harvard.edu/catalogs/bsc5.html
  for (const [name, ra, dec, mag, bv] of [
    ['Sirius', 101.287, -16.716, -1.46, 0], ['Vega', 279.235, 38.784, 0.03, 0], ['Rigel', 78.635, -8.202, 0.12, -0.03],
    ['Aldebaran', 68.98, 16.509, 0.85, 1.54], ['Polaris', 37.953, 89.264, 2.02, 0.6],
  ]) {
    const near = catalogue.stars.filter((s) => apart(Sky.direction([s.v[0], s.v[1], s.v[2]]), { az: ra, alt: dec }) < 0.05);
    assert.ok(near.some((s) => Math.abs(s.mag - mag) < 0.15 && Math.abs(s.bv - bv) < 0.1), `${name}: ${JSON.stringify(near)}`);
  }
});

test('the milky way runs through Cygnus and Cassiopeia, and leaves the galactic pole dark', () => {
  const v = (ra, dec) => [Math.cos(dec * RAD) * Math.cos(ra * RAD), Math.cos(dec * RAD) * Math.sin(ra * RAD), Math.sin(dec * RAD)];
  const glow = (ra, dec) => Sky.milkyWay(catalogue.glow, v(ra, dec));
  const pole = glow(192.86, 27.13);
  for (const [name, ra, dec] of [['Cygnus', 305, 38], ['Cassiopeia', 10, 61], ['Scutum', 281, -7]]) {
    assert.ok(glow(ra, dec) > pole + 0.2, `${name}: ${glow(ra, dec)} against ${pole}`);
  }
});

test('the lit side of the moon faces the sun', () => {
  // After sunset in March 2027 the half moon stands west of south, and the sun has set to its right.
  const evening = Sky.at(Date.parse('2027-03-15T20:30:00Z'), 62.2, 5).moon;
  assert.ok(evening.limb > 30 && evening.limb < 150, `limb at ${evening.limb}`);
  // Before sunrise in November 2031 the waning moon is lit from the left, where the sun will rise.
  const morning = Sky.at(Date.parse('2031-11-03T05:00:00Z'), 71.2, 25.8).moon;
  const sun = Sky.at(Date.parse('2031-11-03T05:00:00Z'), 71.2, 25.8).sun;
  assert.equal(Math.sign(morning.limb), Math.sign((((sun.az - morning.az + 540) % 360) - 180)), `limb at ${morning.limb}`);
});

test('a light needs what IALA says against a bright sky', () => {
  // E-200-2, December 2008: 0.013e-3 lx at 100 cd/m2, 1e-3 lx at 10,000 cd/m2.
  for (const [luminance, lux] of [[100, 0.013e-3], [10000, 1e-3]]) {
    assert.ok(Math.abs((0.242e-6 * Sky.lightThreshold(luminance)) / lux - 1) < 0.03, `${luminance} cd/m2`);
  }
});

test('the sky is as bright as skies are', () => {
  const zenith = { az: 0, alt: 90 };
  const down = { alt: -40, geometric: -40, az: 0, phase: 0 };
  const look = (sun, moon = down, dir = zenith) => Sky.luminance(dir, { sun: { az: 180, alt: sun, geometric: sun }, moon }, 20);
  // From a dark night to noon. The limits are wide: they catch a wrong unit or a lost term.
  for (const [what, value, low, high] of [
    ['moonless night', look(-40), 1e-4, 4e-4],
    ['full moon', look(-40, { az: 180, alt: 40, phase: 0 }), 1e-3, 2e-2],
    ['end of civil twilight', look(-6), 0.1, 2],
    ['noon', look(50), 500, 2e4],
  ]) assert.ok(value > low && value < high, `${what}: ${value} cd/m2`);
  // What can be seen overhead: stars of magnitude 6 on a dark night, not even Venus by day.
  assert.ok(Math.abs(Sky.faintest(look(-40)) - Sky.extinction(20) - 6.2) < 0.4);
  assert.ok(Sky.faintest(look(50)) < -2.5);
  // Dawn must have no step where one model takes over from the other.
  for (let h = -20; h < 20; h += 0.25) {
    assert.ok(look(h + 0.25) >= look(h) * 0.95, `darker at ${h + 0.25} than at ${h}`);
    assert.ok(look(h + 0.25) < look(h) * 2, `jump at ${h}`);
  }
});

test('fog takes the low stars first', () => {
  const lost = (alt, nm) => Sky.extinction(nm) * Sky.airmass(alt);
  assert.ok(lost(90, 20) < 0.3);
  assert.ok(lost(10, 20) > 5 * lost(90, 20));
  assert.ok(lost(30, 1) > 4);
});

test('a visitor by day starts at the coming midnight, a visitor in the dark at once', () => {
  const south = [58.965, 10.64];
  const north = [71.2, 25.8];
  for (const [what, now, place, want] of [
    ['winter noon', '2026-12-28T11:00:00Z', south, '2026-12-28T23:00:00Z'],
    ['winter evening', '2026-12-28T18:00:00Z', south, null],
    ['after midnight', '2026-12-29T02:00:00Z', south, null],
    ['summer noon, in summer time', '2027-07-01T10:00:00Z', south, '2027-07-01T22:00:00Z'],
    ['the day the clocks go forward', '2027-03-28T12:00:00Z', south, '2027-03-28T22:00:00Z'],
    ['the day before they do', '2027-03-27T12:00:00Z', south, '2027-03-27T23:00:00Z'],
    ['midnight sun at noon', '2027-06-21T10:00:00Z', north, '2027-06-21T22:00:00Z'],
    ['midnight sun just after midnight', '2027-06-20T22:30:00Z', north, null],
  ]) {
    const got = Sky.startTime(Date.parse(now), ...place);
    assert.equal(new Date(got).toISOString(), new Date(want ?? now).toISOString(), what);
  }
});

test('a night is named after the day it starts, also when the clocks change', () => {
  for (const [ms, night] of [
    ['2026-12-28T23:30:00Z', '2026-12-28'], ['2026-12-28T10:59:00Z', '2026-12-27'], ['2026-12-28T11:00:00Z', '2026-12-28'],
    ['2027-03-28T09:59:00Z', '2027-03-27'], ['2027-03-28T10:00:00Z', '2027-03-28'], ['2026-10-25T10:59:00Z', '2026-10-24'],
  ]) assert.equal(Sky.nightOf(Date.parse(ms)), night, ms);
});

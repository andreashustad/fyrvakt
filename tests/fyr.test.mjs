// Run from the project folder: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import vm from 'node:vm';
import '../src/fyr.js';

const { Fyr } = globalThis;
const load = (file, name) => {
  const box = { window: {} };
  vm.runInNewContext(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'), box);
  return JSON.parse(JSON.stringify(box.window[name]));
};
const lights = load('lights.js', 'FYR_LIGHTS');
const raw = load('terrain.js', 'FYR_TERRAIN');
const terrain = { ...raw, grid: new Uint8Array(inflateSync(Buffer.from(raw.data, 'base64'))) };
const openSea = { ...terrain, grid: new Uint8Array(terrain.grid.length) };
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

test('Færder dips below the horizon where the mariner\'s rule says it does', () => {
  const f = byName('Færder');
  const limit = 2.08 * (Math.sqrt(47) + Math.sqrt(3)); // about 17.9 nm
  for (const [nm, want] of [[limit - 0.1, true], [limit + 0.1, false]]) {
    const boat = Fyr.move(f, 180, nm * Fyr.NM);
    const { dist } = Fyr.bearingDistance(boat, f);
    assert.equal(Fyr.isClear(boat, 3, f, 47, dist, openSea), want, `${nm.toFixed(1)} nm`);
  }
});

test('land blocks a light that open sea would show', () => {
  const f = byName('Færder');
  const inland = { lat: 59.2, lon: 10.3 };
  const { dist } = Fyr.bearingDistance(inland, f);
  assert.equal(Fyr.isClear(inland, 3, f, 47, dist, openSea), true);
  assert.equal(Fyr.isClear(inland, 3, f, 47, dist, terrain), false);
});

test('built patterns match the character of the light', () => {
  for (const l of lights) {
    for (const s of l.s) {
      const lit = s.pat.reduce((n, [on]) => n + on, 0);
      const dark = s.pat.reduce((n, [, off]) => n + off, 0);
      const where = `${l.n} ${Fyr.notation(s)}`;
      if (s.ch === 'F') assert.equal(s.pat.length, 0, where);
      if (s.ch === 'Oc') assert.ok(lit >= dark, where);
      if (s.ch === 'Iso') assert.equal(lit, dark, where);
      if (['Fl', 'LFl', 'Q', 'VQ'].includes(s.ch)) assert.ok(lit < dark, where);
      if (s.p && s.ch !== 'F') assert.ok(Math.abs(lit + dark - s.p) < 0.11, where);
      if (s.g && ['Fl', 'Oc'].includes(s.ch)) assert.equal(s.pat.length, Number(s.g), where);
    }
  }
});

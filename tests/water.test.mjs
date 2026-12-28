// Run from the project folder: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/water.js';

const { Water } = globalThis;

// Always the same sea: mulberry32.
const source = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// How much the strength of one octave jumps from one 12 ms step to the next, in dB.
function flicker(x, octave) {
  const w = (2 * Math.PI * octave) / Water.RATE;
  const alpha = Math.sin(w) / 2.83;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, energy = 0;
  const levels = [];
  const step = Math.round(0.012 * Water.RATE);
  for (let i = 0; i < x.length; i++) {
    const y = (alpha * (x[i] - x2) + 2 * Math.cos(w) * y1 - (1 - alpha) * y2) / (1 + alpha);
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    energy += y * y;
    if ((i + 1) % step === 0) { levels.push(10 * Math.log10(energy + 1e-14)); energy = 0; }
  }
  const mean = levels.reduce((s, v) => s + v, 0) / levels.length;
  return Math.sqrt(levels.reduce((s, v) => s + (v - mean) ** 2, 0) / levels.length);
}

test('water flickers as real water does, and is no steady hiss', () => {
  const random = source(7);
  const hiss = Float32Array.from({ length: 6 * Water.RATE }, () => random() * 2 - 1);
  assert.ok(flicker(hiss, 1000) < 2.5, `hiss: ${flicker(hiss, 1000)}`);
  // Eight field recordings of calm water lie between 2.5 and 11 dB from 500 Hz to 2 kHz, most of them near 5.
  for (const kind of ['sea', 'wash']) {
    const water = Water.withRandom(source(7), () => Water[kind](6));
    for (const octave of [500, 1000, 2000]) {
      const found = flicker(water, octave);
      assert.ok(found > 3 && found < 11, `${kind} at ${octave} Hz: ${found}`);
    }
  }
});

test('every piece of water has the same highest peak, and no gaps in its numbers', () => {
  const water = Water.withRandom(source(3), Water.all);
  for (const [kind, pieces] of Object.entries(water)) {
    for (const piece of pieces) {
      let top = 0;
      for (const v of piece) top = Math.max(top, Math.abs(v));
      assert.ok(piece.every(Number.isFinite), kind);
      assert.ok(Math.abs(top - 0.9) < 1e-3, `${kind}: ${top}`);
    }
  }
});

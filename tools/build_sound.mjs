// Makes the two loops that src/sound.js plays, data/sound/boat.mp3 and data/sound/swell.mp3. Needs ffmpeg.
//
//   node tools/build_sound.mjs RECORDING
//
// RECORDING is the sound file from https://archive.org/details/aporee_49679_56648, see data/README.md.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RATE = 22050;
const OUT = fileURLToPath(new URL('../data/sound/', import.meta.url));
const [recording] = process.argv.slice(2);
if (!recording) {
  console.error('Usage: node tools/build_sound.mjs RECORDING');
  process.exit(2);
}

const ffmpeg = (args, input) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { input, maxBuffer: 1 << 30 });
const raw = ['-ar', String(RATE), '-ac', '2', '-f', 'f32le'];
const samples = (bytes) => new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2); // left, right, left, ...

// The end is faded into the beginning, so that the loop has no seam. Then a little more is added on both sides:
// mp3 puts some silence in front, so the player starts a quarter of a second in, and any whole round is seamless.
function loop(name, sound, seconds, fade) {
  const n = seconds * RATE * 2;
  const over = fade * RATE * 2;
  const round = sound.slice(0, n);
  for (let i = 0; i < over; i++) {
    const w = ((i / over) * Math.PI) / 2;
    round[i] = sound[i] * Math.sin(w) + sound[n + i] * Math.cos(w);
  }
  const more = Math.round(0.5 * RATE) * 2;
  const whole = Float32Array.from({ length: n + 2 * more }, (_, i) => round[(i - more + n) % n]);
  const peak = whole.reduce((top, v) => Math.max(top, Math.abs(v)), 0);
  mkdirSync(OUT, { recursive: true });
  ffmpeg([...raw, '-i', '-', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '56k', `${OUT}${name}.mp3`], Buffer.from(whole.map((v) => (v * 0.8) / peak).buffer));
}

// ---------- the boat: a stretch without birds or voices, without rumble, and with even strength ----------

loop('boat', samples(ffmpeg(['-ss', '72', '-t', '94', '-i', recording,
  '-af', 'highpass=f=90:p=2,highpass=f=90:p=2,lowpass=f=4500:p=1,loudnorm=I=-21:TP=-2', ...raw, '-'])), 90, 2);

// ---------- the swell: smooth noise that comes and goes, with the fizz of small bubbles after each top ----------

const FAST = 44100;
const SECONDS = 36;
const wide = new Float32Array(FAST * SECONDS * 2);

let state = 11; // mulberry32: the same sea every time
function random() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (a, b) => a + random() * (b - a);

function put(at, seconds, pan, value) {
  const from = Math.floor(at * FAST);
  const w = ((pan + 1) * Math.PI) / 4;
  for (let i = 0; i < seconds * FAST; i++) {
    const k = (from + i) * 2;
    const v = value(i / FAST);
    if (k < 0 || k >= wide.length) continue;
    wide[k] += v * Math.cos(w);
    wide[k + 1] += v * Math.sin(w);
  }
}

// Noise between two pitches, that rises for `attack` seconds and then fades.
function spray(at, attack, fade, low, high, loud, pan) {
  const share = (f) => 1 - Math.exp((-2 * Math.PI * f) / FAST);
  let a = 0, b = 0, c = 0, d = 0;
  put(at, attack + fade * 6, pan, (t) => {
    a += share(high) * (random() * 2 - 1 - a);
    b += share(high) * (a - b);
    c += share(low) * (b - c);
    d += share(low) * (b - c - d);
    const rise = Math.min(1, t / attack);
    return (b - c - d) * loud * rise * rise * (3 - 2 * rise) * (t < attack ? 1 : Math.exp((attack - t) / fade));
  });
}

// An air bubble of radius r metres rings at 3 / r Hz (Minnaert), and is gone in some hundredths of a second.
function bubble(at, r, loud, pan) {
  const fade = 0.13 / r + 0.0072 * r ** -1.5;
  put(at, 6 / fade, pan, (t) => loud * Math.min(1, t / 0.0015) * Math.exp(-fade * t) * Math.sin((6 * Math.PI * (t + 0.08 * fade * t * t)) / r));
}

let group = 0.15; // high waves come in groups
for (let t = -6; t < SECONDS;) {
  const length = between(3.6, 5.6);
  group += between(0.1, 0.2);
  const height = (0.5 - 0.5 * Math.cos(2 * Math.PI * group)) * between(0.6, 1);
  const pan = between(-0.5, 0.5);
  const loud = 0.16 + 0.3 * height;
  for (const side of [-0.8, 0.8]) spray(t, length * between(0.4, 0.5), length * 0.3, 380, 1100 + 900 * height, loud, Math.max(-1, Math.min(1, pan * 0.4 + side)));
  spray(t + 0.6 + length * 0.3, length * 0.22, length * 0.24, 1500, 4500, loud * 0.35, pan);
  for (let n = Math.round(260 * (0.3 + height)); n > 0; n--) {
    bubble(t + 1 + length * (0.25 + 0.8 * random() * random()), 0.0008 + 0.0022 * random() ** 2, (0.03 + 0.03 * height) * between(0.1, 1), pan + between(-0.15, 0.15));
  }
  t += length;
}

// Played slower, and so deeper, and without the top: heard from inside the boat.
loop('swell', samples(ffmpeg(['-ar', String(Math.round(FAST * 0.7)), '-ac', '2', '-f', 'f32le', '-i', '-', '-af', 'lowpass=f=900:p=2', ...raw, '-'], Buffer.from(wide.buffer))), 41, 4);

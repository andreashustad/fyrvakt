// The sound of water, worked out as numbers before anything plays. What we hear from water
// is mostly air bubbles that ring for some hundredths of a second, each with its own pitch,
// on top of the splash itself. A steady hiss has neither, and sounds like a bad radio.
//
// Bubbles: Minnaert (1933), van den Doel (2005) and Moss and others (2010), "Sounding Liquids".
// The balance is set after field recordings of calm water, see the README.
(() => {
  const RATE = 32000;
  let random = Math.random;
  const between = (a, b) => a + random() * (b - a);
  const noise = () => random() * 2 - 1;
  const empty = (seconds) => new Float32Array(Math.round(seconds * RATE));

  // One bubble of radius r metres. It rises as it rings, and the pitch rises with it.
  // Whatever runs past the end goes on from the beginning, so that loops have no seam.
  function bubble(out, at, r, loud) {
    const pitch = 3 / r;
    const fade = 0.13 / r + 0.0072 * r ** -1.5;
    const from = Math.floor(at * RATE);
    const n = Math.min(out.length, Math.floor((6 / fade) * RATE));
    const drop = Math.exp(-fade / RATE);
    let level = loud;
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      out[(from + i) % out.length] += level * Math.sin(2 * Math.PI * pitch * (t + 0.05 * fade * t * t));
      level *= drop;
    }
  }

  // Many small bubbles and few large ones. The large ones are louder.
  const SMALL = 0.0011;
  const LARGE = 0.011;
  const radius = () => SMALL * (1 - random() * (1 - (SMALL / LARGE) ** 1.1)) ** (-1 / 1.1);
  const ringing = (r) => (r / 0.004) ** 0.7;

  // Noise with uneven strength: `lumps` times a second it finds a new level.
  function splash(out, at, seconds, { low, high, lumps, loud, shape }) {
    const from = Math.floor(at * RATE);
    const n = Math.floor(seconds * RATE);
    const a = 1 - Math.exp((-2 * Math.PI * high) / RATE);
    const b = 1 - Math.exp((-2 * Math.PI * low) / RATE);
    const every = Math.max(1, Math.floor(RATE / lumps));
    let top = 0, bottom = 0, level = 0.5, target = 0.5;
    for (let i = 0; i < n; i++) {
      if (i % every === 0) target = random() ** 2 * 1.8;
      level += (target - level) * (3 / every);
      top += a * (noise() - top);
      bottom += b * (top - bottom);
      out[(from + i) % out.length] += (top - bottom) * level * loud * shape(i / RATE);
    }
  }
  const burst = (attack, fade) => (t) => (t < attack ? t / attack : Math.exp((attack - t) / fade));

  // The hollow knock of a hull: the air inside rings at a few low pitches when water hits.
  function knock(out, at, loud) {
    for (const pitch of [between(95, 125), between(170, 230), between(290, 380)]) {
      const from = Math.floor(at * RATE);
      const fade = between(18, 30) + pitch / 14;
      const n = Math.floor((6 / fade) * RATE);
      const part = loud * between(0.4, 1);
      for (let i = 0; i < n && from + i < out.length; i++) {
        const t = i / RATE;
        out[from + i] += part * Math.min(1, t / 0.006) * Math.exp(-fade * t) * Math.sin(2 * Math.PI * pitch * t);
      }
    }
  }

  // Bubbles that thin out: `rate` a second at first, `fade` seconds until a third is left.
  function trickle(out, at, seconds, rate, fade, loud) {
    for (let t = 0; t < seconds;) {
      const r = radius();
      bubble(out, at + t, r, loud * ringing(r) * between(0.1, 1) ** 2 * Math.exp(-t / (2 * fade)));
      t -= Math.log(1 - random()) / (rate * Math.exp(-t / fade) + 3);
    }
  }

  function even(out, peak = 0.9) {
    let top = 0;
    for (const v of out) top = Math.max(top, Math.abs(v));
    for (let i = 0; i < out.length; i++) out[i] *= peak / top;
    return out;
  }

  // A wave meets the hull: one to three slaps, then the water that runs off.
  function lap() {
    const out = empty(2.4);
    let at = 0.01;
    for (let hit = 1 + Math.floor(random() * 3); hit > 0; hit--) {
      const loud = between(0.4, 1);
      knock(out, at, 0.2 * loud);
      splash(out, at, 0.9, { low: 220, high: between(700, 1700), lumps: 45, loud: 1.5 * loud, shape: burst(between(0.02, 0.07), between(0.05, 0.15)) });
      trickle(out, at + 0.02, 1.1, 190, 0.2, 0.3 * loud);
      at += between(0.1, 0.4);
    }
    return even(out);
  }

  // Air caught under the boat lets go: a few large bubbles after each other.
  function gurgle() {
    const out = empty(1.8);
    let at = 0.02;
    for (let left = 3 + Math.floor(random() * 6); left > 0 && at < 1.4; left--) {
      bubble(out, at, between(0.007, 0.017), between(0.4, 1));
      trickle(out, at, 0.12, 60, 0.1, 0.12);
      at += between(0.05, 0.22);
    }
    return even(out);
  }

  // Open water around the boat: hundreds of small laps at all distances, and very little else.
  function sea(seconds) {
    const out = empty(seconds);
    splash(out, 0, seconds, { low: 45, high: 260, lumps: 1.5, loud: 0.55, shape: () => 1 });
    for (let t = 0; t < seconds; t += between(0.02, 0.3)) {
      const near = random() ** 3;
      splash(out, t, 1.2, { low: between(80, 300), high: between(400, 1100) + 900 * near, lumps: 30, loud: 0.15 + 0.7 * near, shape: burst(between(0.04, 0.25), between(0.08, 0.3)) });
      trickle(out, t, 0.6, 50, 0.2, 0.02 + 0.11 * near);
    }
    return even(out);
  }

  // Water along the hull when the boat moves: a brook, not a hiss.
  function wash(seconds) {
    const out = empty(seconds);
    splash(out, 0, seconds, { low: 200, high: 900, lumps: 14, loud: 0.7, shape: () => 1 });
    for (let t = 0; t < seconds; t += between(0.05, 0.4)) {
      splash(out, t, 0.7, { low: 250, high: between(700, 1900), lumps: 40, loud: between(0.2, 1), shape: burst(between(0.02, 0.1), between(0.05, 0.2)) });
      trickle(out, t, 0.5, 130, 0.2, between(0.05, 0.2));
    }
    return even(out);
  }

  // Wind over an open boat: low and uneven.
  function wind(seconds) {
    const out = empty(seconds);
    splash(out, 0, seconds, { low: 120, high: 420, lumps: 0.8, loud: 1, shape: () => 1 });
    splash(out, 0, seconds, { low: 180, high: 700, lumps: 5, loud: 0.6, shape: () => 1 });
    return even(out);
  }

  const several = (n, make) => Array.from({ length: n }, make);

  globalThis.Water = {
    RATE,
    lap, gurgle, sea, wash, wind,
    // All that the boat needs. Loops have lengths that do not fit together, and a left and a right side.
    all: () => ({
      laps: several(9, lap),
      gurgles: several(4, gurgle),
      sea: several(2, () => sea(17)),
      wash: several(2, () => wash(7)),
      wind: several(2, () => wind(11)),
    }),
    // For the tests: the same sea every time.
    withRandom(source, make) {
      random = source;
      try { return make(); } finally { random = Math.random; }
    },
  };

  // Run as a worker, this file makes everything once and hands it over.
  if (globalThis.WorkerGlobalScope) {
    const water = Water.all();
    postMessage(water, Object.values(water).flat().map((data) => data.buffer));
  }
})();

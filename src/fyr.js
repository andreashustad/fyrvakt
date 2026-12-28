// Optics and geometry for Fyrvakt. No DOM access, so it runs in Node tests too.
// Angles are radians unless a name says Deg; bearings are degrees true.
(() => {
  const NM = 1852;
  const M_PER_DEG = 60 * NM;
  // Effective earth radius with normal refraction. Gives the mariner's rule
  // distance to horizon = 2.08 nm * sqrt(height in metres).
  const R_EFF = (2.08 * NM) ** 2 / 2;
  const RAD = Math.PI / 180;

  const wrap360 = (d) => ((d % 360) + 360) % 360;
  const wrap180 = (d) => wrap360(d + 180) - 180;

  // Light travels along great circles. In the far north the bearing changes on the
  // way: 40 km due east at 71 degrees turns it by one degree. `bearing` is where the
  // boat looks; `arrival` is the same line's bearing at the other end.
  function bearingDistance(from, to) {
    const a = from.lat * RAD;
    const b = to.lat * RAD;
    const half = ((to.lon - from.lon) * RAD) / 2;
    const s = Math.sin((b - a) / 2);
    const chord = s * s + Math.cos(a) * Math.cos(b) * Math.sin(half) ** 2;
    const east = Math.sin(2 * half);
    // sin(b - a) keeps its precision for a light close by, unlike the textbook form.
    const bend = 2 * Math.sin(half) ** 2;
    const start = Math.atan2(east * Math.cos(b), Math.sin(b - a) + Math.sin(a) * Math.cos(b) * bend);
    const end = Math.atan2(east * Math.cos(a), Math.sin(b - a) - Math.cos(a) * Math.sin(b) * bend);
    return {
      bearing: wrap360(start / RAD),
      arrival: wrap360(end / RAD),
      dist: ((2 * Math.asin(Math.min(1, Math.sqrt(chord)))) / RAD) * M_PER_DEG,
    };
  }

  function move(from, bearingDeg, metres) {
    const a = from.lat * RAD;
    const d = (metres / M_PER_DEG) * RAD;
    const b = bearingDeg * RAD;
    const sin = Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b);
    const lon = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * sin);
    return { lat: Math.asin(sin) / RAD, lon: from.lon + lon / RAD };
  }

  // Sector limits are bearings from the ship towards the light, clockwise.
  function inSector(bearing, start, end) {
    const span = wrap360(end - start);
    return span === 0 || wrap360(bearing - start) <= span;
  }

  // Illuminance at the eye relative to the threshold of sight (1 = barely visible).
  // Allard's law, with intensity derived from the nominal range (defined at 10 nm visibility).
  function brightness(nominalNm, distM, visibilityNm) {
    const d = Math.max(distM / NM, 0.01);
    return (nominalNm / d) ** 2 * 0.05 ** (d / visibilityNm - nominalNm / 10);
  }

  // Elevation angle of a point `height` metres above the sea, over the curved earth.
  const elevation = (height, eye, dist) => (height - eye) / dist - dist / (2 * R_EFF);
  const horizonDip = (eye) => -Math.sqrt((2 * eye) / R_EFF);

  // 1 when lit, 0 when dark, with a short ramp so lamps do not switch like pixels.
  // A few lights are never dark: their first pair has a third number, the steady part.
  function litAt(pattern, t) {
    if (!pattern.length) return 1;
    const steady = pattern[0][2] ?? 0;
    const period = pattern.reduce((sum, [on, off]) => sum + on + off, 0);
    let p = ((t % period) + period) % period;
    for (const [on, off] of pattern) {
      if (p < on) {
        const ramp = Math.min(0.12, on / 3);
        return Math.max(steady, off === 0 ? Math.min(1, p / ramp) : Math.min(1, p / ramp, (on - p) / ramp));
      }
      p -= on + off;
      if (p < 0) return steady;
    }
    return steady;
  }

  // ---------- terrain ----------
  // Positions on the terrain are cells of one Web Mercator picture of the world,
  // 2^18 cells across. The terrain has two layers, each a function (x, y) => metres
  // above the sea: `fine` (76 m cells at 60 degrees north), which returns -1 where it
  // has no data, and `coarse` (four times larger cells, each with its highest point).
  const WORLD = 2 ** 18;
  const cellX = (lon) => ((lon + 180) / 360) * WORLD;
  const cellY = (lat) => (0.5 - Math.atanh(Math.sin(lat * RAD)) / (2 * Math.PI)) * WORLD;
  const latOf = (y) => Math.atan(Math.sinh((0.5 - y / WORLD) * 2 * Math.PI)) / RAD;
  const lonOf = (x) => (x / WORLD) * 360 - 180;

  // Between these distances the skyline glides from the fine layer to the coarse one,
  // so hills do not change shape in one step as the boat gets closer.
  const FINE_M = 28000;
  const COARSE_M = 38000;
  const FAR_M = 140000;
  function heightAt(terrain, x, y, dist) {
    if (dist >= COARSE_M) return terrain.coarse(x, y);
    const fine = terrain.fine(x, y);
    if (fine < 0) return terrain.coarse(x, y);
    if (dist <= FINE_M) return fine;
    const f = (dist - FINE_M) / (COARSE_M - FINE_M);
    return fine * (1 - f) + terrain.coarse(x, y) * f;
  }

  // Steps outwards from the eye, and the great circle through each. The exact position
  // is worked out for every sixteenth step only: the line between them bends less than
  // one cell, and this runs a million times for each new skyline.
  const STEPS = [];
  for (let s = 100; s < FAR_M; s += Math.max(60, s * 0.012)) STEPS.push(s);
  const ANCHOR = 16;
  const ANCHORS = [];
  for (let k = 0; k < STEPS.length + ANCHOR; k += ANCHOR) {
    const d = (STEPS[Math.min(k, STEPS.length - 1)] / M_PER_DEG) * RAD;
    ANCHORS.push([Math.sin(d), Math.cos(d)]);
  }

  // Is the straight line from the eye to the light clear of sea and land?
  // The last stretch is skipped: a lighthouse stands on its own island.
  const OWN_ISLAND_M = 250;
  const OWN_ISLAND_COARSE_M = 1000;
  function isClear(boat, eye, light, height, dist, terrain) {
    const angle = elevation(height, eye, dist);
    const horizonDist = Math.sqrt(2 * R_EFF * eye);
    if (dist > horizonDist && angle < horizonDip(eye)) return false;
    const { bearing } = bearingDistance(boat, light);
    const last = dist - (dist > FINE_M ? OWN_ISLAND_COARSE_M : OWN_ISLAND_M);
    let from = { x: cellX(boat.lon), y: cellY(boat.lat), s: 0 };
    while (from.s < last) {
      const s1 = Math.min(from.s + 4000, dist);
      const p = move(boat, bearing, s1);
      const to = { x: cellX(p.lon), y: cellY(p.lat), s: s1 };
      for (let s = Math.max(from.s, 100); s < Math.min(s1, last); s += Math.max(60, s * 0.006)) {
        const f = (s - from.s) / (s1 - from.s);
        const h = heightAt(terrain, from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f, s);
        if (h > 0 && elevation(h, eye, s) > angle) return false;
      }
      from = to;
    }
    return true;
  }

  // Every light that can be seen from the boat, with the sector it shows.
  function lightsInSight(boat, eye, visibilityNm, lights, terrain) {
    const seen = [];
    for (const light of lights) {
      if (Math.abs(light.lat - boat.lat) > 1) continue;
      const { bearing, arrival, dist } = bearingDistance(boat, light);
      let best = null;
      for (const sector of light.s) {
        // The coloured glass is fixed to the lamp, so the bearing there decides.
        if (!inSector(arrival, sector.a, sector.b)) continue;
        const ratio = brightness(sector.r, dist, visibilityNm);
        if (ratio >= 1 && (!best || ratio > best.ratio)) best = { sector, ratio };
      }
      if (!best || !isClear(boat, eye, light, best.sector.h, dist, terrain)) continue;
      seen.push({ light, bearing, dist, angle: elevation(best.sector.h, eye, dist), ...best });
    }
    return seen.sort((a, b) => b.ratio - a.ratio);
  }

  // Outline of the land all the way round, split by distance so far hills can be drawn paler.
  // A whole one takes longer than a frame, so it can grow some rays at a time.
  const SKYLINE_BANDS = [3000, 10000, Infinity];
  const HIGHEST_M = 2470; // Galdhøpiggen
  const beginSkyline = (boat, rays = 3600) => ({
    boat: { lat: boat.lat, lon: boat.lon }, next: 0, bands: SKYLINE_BANDS.map(() => new Float32Array(rays).fill(-1)),
  });
  function growSkyline(work, eye, terrain, count) {
    const { bands } = work;
    const rays = bands[0].length;
    const sin0 = Math.sin(work.boat.lat * RAD);
    const cos0 = Math.cos(work.boat.lat * RAD);
    const x0 = cellX(work.boat.lon);
    const until = Math.min(rays, work.next + count);
    for (let i = work.next; i < until; i++) {
      const b = (i / rays) * 2 * Math.PI;
      const north = Math.cos(b) * cos0;
      const east = Math.sin(b) * cos0;
      let band = 0;
      let top = -1;
      let x = 0;
      let y = 0;
      let dx = 0;
      let dy = 0;
      for (let k = 0; k < STEPS.length; k++) {
        if (k % ANCHOR === 0) {
          const at = k / ANCHOR;
          const [sa, ca] = ANCHORS[at];
          const [sb, cb] = ANCHORS[at + 1];
          const la = sin0 * ca + north * sa;
          const lb = sin0 * cb + north * sb;
          x = x0 + (Math.atan2(east * sa, ca - sin0 * la) / (2 * Math.PI)) * WORLD;
          y = (0.5 - Math.atanh(la) / (2 * Math.PI)) * WORLD;
          const s0 = STEPS[k];
          const s1 = STEPS[Math.min(k + ANCHOR, STEPS.length - 1)];
          dx = (x0 + (Math.atan2(east * sb, cb - sin0 * lb) / (2 * Math.PI)) * WORLD - x) / (s1 - s0 || 1);
          dy = ((0.5 - Math.atanh(lb) / (2 * Math.PI)) * WORLD - y) / (s1 - s0 || 1);
        }
        const s = STEPS[k];
        if (HIGHEST_M / s < top) break; // Whatever is further out is hidden.
        const along = s - STEPS[k - (k % ANCHOR)];
        while (s > SKYLINE_BANDS[band]) band++;
        const h = heightAt(terrain, x + dx * along, y + dy * along, s);
        if (h <= 0) continue;
        const a = elevation(h, eye, s);
        if (a > bands[band][i]) bands[band][i] = a;
        if (a > top) top = a;
      }
    }
    work.next = until;
    return until === rays;
  }

  // Chart notation, for example "Fl(3) W 30s".
  function notation(sector) {
    const group = sector.g ? `(${sector.g})` : '';
    const period = sector.p ? ` ${sector.p}s` : '';
    return `${sector.ch}${group} ${sector.c.toUpperCase()}${period}`;
  }

  globalThis.Fyr = {
    NM, RAD, WORLD, FAR_M, COARSE_M, wrap360, wrap180, bearingDistance, move, inSector, brightness, elevation,
    horizonDip, litAt, cellX, cellY, latOf, lonOf, heightAt, isClear, lightsInSight, beginSkyline, growSkyline, notation,
  };
})();

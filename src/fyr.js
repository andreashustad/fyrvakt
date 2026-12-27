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

  function bearingDistance(from, to) {
    const cos = Math.cos(((from.lat + to.lat) / 2) * RAD);
    const dx = (to.lon - from.lon) * M_PER_DEG * cos;
    const dy = (to.lat - from.lat) * M_PER_DEG;
    return { bearing: wrap360(Math.atan2(dx, dy) / RAD), dist: Math.hypot(dx, dy) };
  }

  function move(from, bearingDeg, metres) {
    const lat = from.lat + (metres * Math.cos(bearingDeg * RAD)) / M_PER_DEG;
    const cos = Math.cos(((from.lat + lat) / 2) * RAD);
    return { lat, lon: from.lon + (metres * Math.sin(bearingDeg * RAD)) / (M_PER_DEG * cos) };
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
  function litAt(pattern, t) {
    if (!pattern.length) return 1;
    const period = pattern.reduce((sum, [on, off]) => sum + on + off, 0);
    let p = ((t % period) + period) % period;
    for (const [on, off] of pattern) {
      if (p < on) {
        const ramp = Math.min(0.12, on / 3);
        return off === 0 ? Math.min(1, p / ramp) : Math.min(1, p / ramp, (on - p) / ramp);
      }
      p -= on + off;
      if (p < 0) return 0;
    }
    return 0;
  }

  // Terrain: grid of metres above sea, row 0 in the north.
  function heightAt(terrain, lat, lon) {
    const { cols, rows, grid, step } = terrain;
    const x = ((lon - terrain.west) / (terrain.east - terrain.west)) * cols - 0.5;
    const y = ((terrain.north - lat) / (terrain.north - terrain.south)) * rows - 0.5;
    const c = Math.floor(x);
    const r = Math.floor(y);
    if (c < 0 || r < 0 || c >= cols - 1 || r >= rows - 1) return 0;
    const fx = x - c;
    const fy = y - r;
    const i = r * cols + c;
    return step * ((grid[i] * (1 - fx) + grid[i + 1] * fx) * (1 - fy)
      + (grid[i + cols] * (1 - fx) + grid[i + cols + 1] * fx) * fy);
  }

  // Is the straight line from the eye to the light clear of sea and land?
  // The last stretch is skipped: a lighthouse stands on its own island.
  const OWN_ISLAND_M = 250;
  function isClear(boat, eye, light, height, dist, terrain) {
    const angle = elevation(height, eye, dist);
    const horizonDist = Math.sqrt(2 * R_EFF * eye);
    if (dist > horizonDist && angle < horizonDip(eye)) return false;
    for (let s = 100; s < dist - OWN_ISLAND_M; s += Math.max(60, s * 0.006)) {
      const f = s / dist;
      const h = heightAt(terrain, boat.lat + (light.lat - boat.lat) * f, boat.lon + (light.lon - boat.lon) * f);
      if (h > 0 && elevation(h, eye, s) > angle) return false;
    }
    return true;
  }

  // Every light that can be seen from the boat, with the sector it shows.
  function lightsInSight(boat, eye, visibilityNm, lights, terrain) {
    const seen = [];
    for (const light of lights) {
      const { bearing, dist } = bearingDistance(boat, light);
      let best = null;
      for (const sector of light.s) {
        if (!inSector(bearing, sector.a, sector.b)) continue;
        const ratio = brightness(sector.r, dist, visibilityNm);
        if (ratio >= 1 && (!best || ratio > best.ratio)) best = { sector, ratio };
      }
      if (!best || !isClear(boat, eye, light, best.sector.h, dist, terrain)) continue;
      seen.push({ light, bearing, dist, angle: elevation(best.sector.h, eye, dist), ...best });
    }
    return seen.sort((a, b) => b.ratio - a.ratio);
  }

  // Outline of the land all the way round, split by distance so far hills can be drawn paler.
  const SKYLINE_BANDS = [3000, 10000, Infinity];
  function skyline(boat, eye, terrain, rays = 3600) {
    const bands = SKYLINE_BANDS.map(() => new Float32Array(rays).fill(-1));
    const cos0 = Math.cos(boat.lat * RAD);
    const sin0 = Math.sin(boat.lat * RAD);
    for (let i = 0; i < rays; i++) {
      const b = (i / rays) * 2 * Math.PI;
      const north = Math.cos(b) / M_PER_DEG;
      const east = Math.sin(b) / M_PER_DEG;
      let band = 0;
      for (let s = 100; s < 60000; s += Math.max(60, s * 0.012)) {
        while (s > SKYLINE_BANDS[band]) band++;
        const dLat = s * north;
        const h = heightAt(terrain, boat.lat + dLat, boat.lon + (s * east) / (cos0 - sin0 * (dLat / 2) * RAD));
        if (h <= 0) continue;
        const a = elevation(h, eye, s);
        if (a > bands[band][i]) bands[band][i] = a;
      }
    }
    return bands;
  }

  // Chart notation, for example "Fl(3) W 30s".
  function notation(sector) {
    const group = sector.g ? `(${sector.g})` : '';
    const period = sector.p ? ` ${sector.p}s` : '';
    return `${sector.ch}${group} ${sector.c.toUpperCase()}${period}`;
  }

  globalThis.Fyr = {
    NM, RAD, wrap360, wrap180, bearingDistance, move, inSector, brightness, elevation,
    horizonDip, litAt, heightAt, isClear, lightsInSight, skyline, notation,
  };
})();

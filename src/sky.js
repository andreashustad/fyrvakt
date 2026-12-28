// The real sky for Fyrvakt: where things are, how bright the sky is, and what the
// eye can pick out against it. No DOM access, so it runs in Node tests too.
//
// Angles are degrees unless a name says otherwise. Directions are azimuth (true,
// clockwise from north) and altitude. Times are milliseconds since 1970, UTC.
(() => {
  const RAD = Math.PI / 180;
  const sin = (d) => Math.sin(d * RAD);
  const cos = (d) => Math.cos(d * RAD);
  const wrap = (d) => ((d % 360) + 360) % 360;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- time ----------

  const J2000 = Date.UTC(2000, 0, 1, 12);
  const days = (ms) => (ms - J2000) / 864e5;
  // The planets follow an even clock that runs about 70 s ahead of ours in these decades.
  const centuries = (ms) => (days(ms) + 70 / 86400) / 36525;

  const NORWAY = 'Europe/Oslo';
  const hourInNorway = new Intl.DateTimeFormat('en-GB', { timeZone: NORWAY, hour: '2-digit', hourCycle: 'h23' });
  const dateInNorway = new Intl.DateTimeFormat('en-CA', { timeZone: NORWAY, year: 'numeric', month: '2-digit', day: '2-digit' });

  // Noon by Norwegian clocks on a date such as '2026-12-28'. Noon is never skipped or
  // repeated when the clocks change, so it is a safe place to count from.
  function noon(date) {
    const utc = Date.parse(`${date}T12:00:00Z`);
    return utc - (Number(hourInNorway.format(utc)) - 12) * 36e5;
  }

  // A night runs from noon to noon and is named after the day it starts.
  function nightOf(ms) {
    const today = dateInNorway.format(ms);
    return ms >= noon(today) ? today : dateInNorway.format(noon(today) - 864e5);
  }

  // The coming midnight by Norwegian clocks, which change later in the night.
  const midnight = (ms) => noon(dateInNorway.format(ms)) + 12 * 36e5;

  // What a visitor sees first. By day the lights are drowned in daylight, so we start at the
  // coming midnight. We stay at the present moment when it is dark enough (the sun more than
  // 6 degrees down, the end of civil twilight), and also when midnight would be no darker,
  // as on a summer night in the north.
  function startTime(now, lat, lon) {
    const sunNow = sunAltitude(now, lat, lon);
    if (sunNow < -6) return now;
    const later = midnight(now);
    return sunAltitude(later, lat, lon) < sunNow - 3 ? later : now;
  }

  // ---------- frames ----------

  const vector = (lon, lat) => [cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat)];
  const apply = (m, [x, y, z]) => m.map((r) => r[0] * x + r[1] * y + r[2] * z);
  const multiply = (a, b) => a.map((r) => [0, 1, 2].map((c) => r[0] * b[0][c] + r[1] * b[1][c] + r[2] * b[2][c]));
  const tiltX = (e) => [[1, 0, 0], [0, cos(e), -sin(e)], [0, sin(e), cos(e)]]; // ecliptic to equator

  const obliquity = (T) => 23.4392911 - 0.0130042 * T;

  // From the equator of the year 2000 to that of the date (IAU 1976 angles).
  function precession(T) {
    const zeta = (0.6406161 + 0.0000839 * T) * T;
    const z = (0.6406161 + 0.0003041 * T) * T;
    const th = (0.556753 - 0.0001185 * T) * T;
    return [
      [cos(zeta) * cos(th) * cos(z) - sin(zeta) * sin(z), -sin(zeta) * cos(th) * cos(z) - cos(zeta) * sin(z), -sin(th) * cos(z)],
      [cos(zeta) * cos(th) * sin(z) + sin(zeta) * cos(z), -sin(zeta) * cos(th) * sin(z) + cos(zeta) * cos(z), -sin(th) * sin(z)],
      [cos(zeta) * sin(th), -sin(zeta) * sin(th), cos(th)],
    ];
  }

  // From the equator of the date to north, east and up at the boat.
  function horizonFrame(ms, lat, lon) {
    const sidereal = 280.46061837 + 360.98564736629 * days(ms) + lon;
    const c = cos(sidereal);
    const s = sin(sidereal);
    return [
      [-sin(lat) * c, -sin(lat) * s, cos(lat)],
      [-s, c, 0],
      [cos(lat) * c, cos(lat) * s, sin(lat)],
    ];
  }

  function direction([n, e, u]) {
    return { az: wrap(Math.atan2(e, n) / RAD), alt: Math.atan2(u, Math.hypot(n, e)) / RAD };
  }

  // The air lifts everything near the horizon, by half a degree at the horizon itself (Sæmundsson).
  function refracted(alt) {
    if (alt < -2) return alt;
    return alt + 1.02 / 60 / Math.tan((alt + 10.3 / (alt + 5.11)) * RAD);
  }

  // Angle between two directions.
  const between = (a, b) => Math.acos(clamp(sin(a.alt) * sin(b.alt) + cos(a.alt) * cos(b.alt) * cos(a.az - b.az), -1, 1)) / RAD;

  // Which way to turn at `a` to go to `b`: 0 is straight up, 90 is to the right.
  const towards = (a, b) => Math.atan2(
    cos(b.alt) * sin(b.az - a.az),
    cos(a.alt) * sin(b.alt) - sin(a.alt) * cos(b.alt) * cos(b.az - a.az),
  ) / RAD;

  // ---------- sun, moon and planets ----------

  // Meeus, Astronomical Algorithms, chapter 25: good to 0.01 degree.
  function sunLongitude(T) {
    const M = 357.52911 + 35999.05029 * T;
    return 280.46646 + 36000.76983 * T - 0.0057
      + (1.914602 - 0.004817 * T) * sin(M) + 0.019993 * sin(2 * M) + 0.000289 * sin(3 * M);
  }

  function sunAltitude(ms, lat, lon) {
    const T = centuries(ms);
    return direction(apply(multiply(horizonFrame(ms, lat, lon), tiltX(obliquity(T))), vector(sunLongitude(T), 0))).alt;
  }

  // The largest terms of Meeus chapter 47: multiples of D, M, M' and F, then the amplitude.
  // What is left out adds up to a few hundredths of a degree.
  const MOON_LONGITUDE = [
    [0, 0, 1, 0, 6.288774], [2, 0, -1, 0, 1.274027], [2, 0, 0, 0, 0.658314], [0, 0, 2, 0, 0.213618],
    [0, 1, 0, 0, -0.185116], [0, 0, 0, 2, -0.114332], [2, 0, -2, 0, 0.058793], [2, -1, -1, 0, 0.057066],
    [2, 0, 1, 0, 0.053322], [2, -1, 0, 0, 0.045758], [0, 1, -1, 0, -0.040923], [1, 0, 0, 0, -0.03472],
    [0, 1, 1, 0, -0.030383], [2, 0, 0, -2, 0.015327], [0, 0, 1, 2, -0.012528], [0, 0, 1, -2, 0.01098],
  ];
  const MOON_LATITUDE = [
    [0, 0, 0, 1, 5.128122], [0, 0, 1, 1, 0.280602], [0, 0, 1, -1, 0.277693], [2, 0, 0, -1, 0.173237],
    [2, 0, -1, 1, 0.055413], [2, 0, -1, -1, 0.046271], [2, 0, 0, 1, 0.032573], [0, 0, 2, 1, 0.017198],
  ];
  const MOON_DISTANCE = [
    [0, 0, 1, 0, -20905], [2, 0, -1, 0, -3699], [2, 0, 0, 0, -2956], [0, 0, 2, 0, -570], [2, 0, -2, 0, 246],
  ];

  function moonPosition(T) {
    const D = 297.8501921 + 445267.1114034 * T;
    const M = 357.5291092 + 35999.0502909 * T;
    const Mm = 134.9633964 + 477198.8675055 * T;
    const F = 93.272095 + 483202.0175233 * T;
    const sum = (terms, f) => terms.reduce((s, [d, m, mm, ff, a]) => s + a * f(d * D + m * M + mm * Mm + ff * F), 0);
    return {
      lon: 218.3164477 + 481267.88123421 * T + sum(MOON_LONGITUDE, sin),
      lat: sum(MOON_LATITUDE, sin),
      km: 385001 + sum(MOON_DISTANCE, cos),
    };
  }

  // Keplerian elements at J2000 and their change in a century, for 1800 to 2050:
  // a (au), e, I, L, longitude of perihelion, longitude of the node.
  // E. M. Standish, JPL, https://ssd.jpl.nasa.gov/planets/approx_pos.html
  const EARTH = [[1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0],
    [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0]];
  const PLANETS = {
    Mercury: { colour: [235, 215, 195], at: [[0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593],
      [0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081]] },
    Venus: { colour: [255, 250, 232], at: [[0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255],
      [0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418]] },
    Mars: { colour: [255, 165, 110], at: [[1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891],
      [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343]] },
    Jupiter: { colour: [255, 240, 215], at: [[5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909],
      [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106]] },
    Saturn: { colour: [250, 226, 175], at: [[9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448],
      [-0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]] },
  };

  // Place around the sun, in au, on the ecliptic of J2000.
  function orbit([start, rate], T) {
    const [a, e, I, L, peri, node] = start.map((v, i) => v + rate[i] * T);
    const M = (wrap(L - peri + 180) - 180) * RAD;
    let E = M;
    for (let i = 0; i < 8; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    const x = a * (Math.cos(E) - e);
    const y = a * Math.sqrt(1 - e * e) * Math.sin(E);
    const w = peri - node;
    return [
      (cos(w) * cos(node) - sin(w) * sin(node) * cos(I)) * x + (-sin(w) * cos(node) - cos(w) * sin(node) * cos(I)) * y,
      (cos(w) * sin(node) + sin(w) * cos(node) * cos(I)) * x + (-sin(w) * sin(node) + cos(w) * cos(node) * cos(I)) * y,
      sin(w) * sin(I) * x + cos(w) * sin(I) * y,
    ];
  }

  const SATURN_POLE = apply([[1, 0, 0], [0, cos(23.4393), sin(23.4393)], [0, -sin(23.4393), cos(23.4393)]], vector(40.589, 83.537));

  // Meeus chapter 41, the formulas of G. Müller.
  function planetMagnitude(name, r, d, phase, seen) {
    const base = 5 * Math.log10(r * d);
    if (name === 'Mercury') return base - 0.42 + 0.038 * phase - 0.000273 * phase ** 2 + 2e-6 * phase ** 3;
    if (name === 'Venus') return base - 4.4 + 0.0009 * phase + 0.000239 * phase ** 2 - 6.5e-7 * phase ** 3;
    if (name === 'Mars') return base - 1.52 + 0.016 * phase;
    if (name === 'Jupiter') return base - 9.4 + 0.005 * phase;
    const rings = Math.abs(SATURN_POLE.reduce((s, v, i) => s + v * seen[i], 0) / d); // sine of their tilt
    return base - 8.88 + 0.044 * phase - 2.6 * rings + 1.25 * rings ** 2;
  }

  const EARTH_KM = 6371;
  const MOON_KM = 1737.4;

  // Everything that moves, as seen from the boat. `frame` takes directions of J2000,
  // as in the star catalogue, to north, east and up.
  function at(ms, lat, lon) {
    const T = centuries(ms);
    const ofDate = horizonFrame(ms, lat, lon);
    const frame = multiply(ofDate, precession(T));
    const ecliptic = multiply(ofDate, tiltX(obliquity(T)));
    const lifted = (v) => { const d = direction(v); return { ...d, alt: refracted(d.alt), geometric: d.alt }; };

    const sunLon = sunLongitude(T);
    const sun = lifted(apply(ecliptic, vector(sunLon, 0)));

    // The moon is so near that it stands up to a degree lower for us than from the centre of the earth.
    const m = moonPosition(T);
    const seen = apply(ecliptic, vector(m.lon, m.lat)).map((v) => v * m.km);
    seen[2] -= EARTH_KM;
    const moon = lifted(seen);
    const elongation = Math.acos(cos(m.lat) * cos(m.lon - sunLon)) / RAD;
    moon.phase = 180 - elongation - 0.1468 * sin(elongation); // 0 is full, 180 is new
    moon.lit = (1 + cos(moon.phase)) / 2;
    moon.radius = Math.asin(MOON_KM / Math.hypot(...seen)) / RAD;
    moon.limb = towards(moon, sun); // the lit side faces the sun
    moon.axis = towards(moon, direction(apply(ecliptic, [0, 0, 1]))); // its north, within 7 degrees

    const earth = orbit(EARTH, T);
    const ecliptic2000 = multiply(frame, tiltX(obliquity(0)));
    const planets = Object.entries(PLANETS).map(([name, { colour, at: elements }]) => {
      const p = orbit(elements, T);
      const v = p.map((x, i) => x - earth[i]);
      const r = Math.hypot(...p);
      const d = Math.hypot(...v);
      const phase = Math.acos(clamp((r * r + d * d - Math.hypot(...earth) ** 2) / (2 * r * d), -1, 1)) / RAD;
      return { name, colour, mag: planetMagnitude(name, r, d, phase, v), ...lifted(apply(ecliptic2000, v)) };
    });
    return { ms, frame, sun, moon, planets };
  }

  // ---------- the star catalogue ----------

  // `bytes` is the inflated data of data/sky.js, see tools/build_sky.py.
  function catalogue({ stars, cols, rows, cell }, bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const list = [];
    for (let i = 0; i < stars; i++) {
      list.push({
        v: vector((view.getUint16(i * 6, true) / 65536) * 360, (view.getInt16(i * 6 + 2, true) / 32767) * 90),
        mag: view.getUint8(i * 6 + 4) / 30 - 2,
        bv: view.getInt8(i * 6 + 5) / 50,
      });
    }
    return { stars: list, glow: { cols, rows, cell, grid: bytes.subarray(stars * 6) } };
  }

  // Glow of the Milky Way in a direction of J2000, 0 to 1.
  function milkyWay({ cols, rows, cell, grid }, [x, y, z]) {
    const c = wrap(Math.atan2(y, x) / RAD) / cell - 0.5;
    const r = clamp((90 - Math.asin(clamp(z, -1, 1)) / RAD) / cell - 0.5, 0, rows - 1.001);
    const c0 = Math.floor(c);
    const r0 = Math.floor(r);
    const a = (c0 + cols) % cols;
    const b = (a + 1) % cols;
    const f = c - c0;
    const g = r - r0;
    const row = (k) => grid[k * cols + a] * (1 - f) + grid[k * cols + b] * f;
    return (row(r0) * (1 - g) + row(r0 + 1) * g) / 255;
  }

  // Colour of a star from its B-V: blue-white below 0, white near 0.3, yellow like the sun at 0.65, orange above 1.
  const TINTS = [[-0.3, [170, 195, 255]], [0, [205, 220, 255]], [0.35, [245, 245, 255]], [0.65, [255, 243, 226]],
    [1, [255, 219, 180]], [1.5, [255, 190, 130]], [2, [255, 160, 95]]];
  const mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
  // Value between the keyframes of a table [[x, colour], ...].
  function ramp(table, x) {
    if (x <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) {
      const [x1, c1] = table[i];
      const [x0, c0] = table[i - 1];
      if (x < x1) return mix(c0, c1, (x - x0) / (x1 - x0));
    }
    return table.at(-1)[1];
  }
  const starColour = (bv) => ramp(TINTS, bv);

  // ---------- how bright the sky is ----------

  const KM_PER_NM = 1.852;
  const HAZE_HEIGHT = 1.2; // km. Assumed: how thick the hazy layer would be if it were even.

  // Magnitudes lost through one thickness of air, straight up. Clean air takes 0.12. The haze
  // comes from the visibility, which is where 5 % of the light is left (ln 20 = 3.0).
  const extinction = (visibilityNm) => 0.12 + 1.086 * (3 / (visibilityNm * KM_PER_NM)) * HAZE_HEIGHT;

  // Thicknesses of air in the line of sight: 1 overhead, 38 at the horizon (Kasten and Young 1989).
  const airmass = (alt) => { const h = Math.max(alt, 0); return 1 / (sin(h) + 0.50572 * (h + 6.07995) ** -1.6364); };

  // Luminance of the sky in one direction, in cd/m2. The model is that of B. Schaefer,
  // "Astronomy and the limits of vision" (Vistas in Astronomy 36, 1993) and the program
  // VISLIMIT (Sky & Telescope, May 1998), in the visual band: the dark sky itself, moonlight,
  // and twilight or daylight, whichever is less. About 0.0002 overhead on a dark night,
  // 0.02 near a full moon, a few when civil twilight ends, thousands by day.
  const TO_CANDELA = 3.183e-6 / 1.11e-15;
  function luminance(dir, sky, visibilityNm) {
    const k = extinction(visibilityNm);
    const X = airmass(dir.alt);
    const zenith = 90 - Math.max(dir.alt, 0);
    const through = 10 ** (-0.4 * k * X);
    const scatter = (angle, light) => light * (6.2e7 / angle ** 2 + 10 ** (6.15 - angle / 40) + 10 ** 5.36 * (1.06 + cos(angle) ** 2))
      + 440000 * (1 - light);

    let b = 1e-13 * (0.4 + 0.6 / Math.sqrt(1 - 0.96 * sin(zenith) ** 2)) * through;

    const { moon, sun } = sky;
    if (moon.alt > 0) {
      const mag = -12.73 + 0.026 * Math.abs(moon.phase) + 4e-9 * moon.phase ** 4;
      const light = 10 ** (-0.4 * k * airmass(moon.alt));
      // The model has no moonrise: here the moonlight grows until the moon is 20 degrees up.
      const risen = Math.min(1, sin(moon.alt) / sin(20));
      b += risen * 10 ** (-0.4 * (mag + 54.32)) * (1 - through) * scatter(Math.max(between(dir, moon), 2), light);
    }

    const fromSun = Math.max(between(dir, sun), 5);
    // The twilight term goes wild close to the sun, so its glow is level within 20 degrees.
    const twilight = 10 ** (-0.4 * (16.81 - sun.geometric - zenith / (360 * k))) * (100 / Math.max(fromSun, 20)) * (1 - through);
    const daylight = 10 ** (-0.4 * 27.58) * (1 - through) * scatter(fromSun, 10 ** (-0.4 * k * airmass(sun.alt)));
    return (b + Math.min(twilight, daylight)) * TO_CANDELA;
  }

  // ---------- what the eye can pick out ----------

  // How many times brighter a light must be to be seen against a sky of this luminance than
  // against a black one. IALA Recommendation E-200-2 (2008), equation 13: the light needed at
  // the eye is 0.242e-6 lx * (1 + sqrt(0.4 L)) squared. In the dark that is the 2e-7 lx that
  // nominal ranges are defined with, so the ranges in the data hold at night. In daylight,
  // 10,000 cd/m2, a light must be 4000 times stronger.
  const lightThreshold = (L) => (1 + Math.sqrt(0.4 * L)) ** 2;

  // The faintest star the eye can see against a sky of this luminance, before the air dims it.
  // Schaefer again, after Hecht: one set of constants for night vision and one for day vision.
  function faintest(L) {
    const nL = L / 3.183e-6;
    const [c, k] = nL < 1500 ? [10 ** -9.8, 10 ** -1.9] : [10 ** -8.35, 10 ** -5.9];
    return -16.57 - 2.5 * Math.log10(c * (1 + Math.sqrt(k * nL)) ** 2);
  }

  globalThis.Sky = {
    vector, at, noon, nightOf, midnight, startTime, NORWAY, catalogue, milkyWay, starColour, ramp,
    refracted, direction, extinction, airmass, luminance, lightThreshold, faintest,
  };
})();

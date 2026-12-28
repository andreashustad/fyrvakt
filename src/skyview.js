// Draws the sky of src/sky.js on the view from the boat. src/main.js calls it.
//
// The view is a Mercator projection: bearings are evenly spaced, as on the compass above,
// and the figures of the stars keep their shape however high they stand.
(() => {
  const RAD = Math.PI / 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const mercator = (alt) => Math.log(Math.tan((45 + Math.min(alt, 88) / 2) * RAD)) / RAD;
  const wrap180 = (d) => (((d + 180) % 360) + 360) % 360 - 180;
  const css = ([r, g, b], a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;
  const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

  // Colours by the height of the sun. The steps in between are mixed.
  const table = (rows) => rows.map(([alt, ...colours]) => [alt, colours.flatMap(hex)]);
  // sky high up, sky at 8 degrees, sky at the horizon
  const SKY = table([
    [-18, '#04060c', '#0a101b', '#152031'],
    [-12, '#070d1a', '#101b2e', '#22324a'],
    [-6, '#142540', '#29405e', '#566a80'],
    [0, '#32506f', '#587590', '#93969a'],
    [10, '#3d6890', '#6b8fad', '#a5b7c2'],
  ]);
  // water at the horizon, a little nearer, and at the boat
  const SEA = table([
    [-18, '#0d1622', '#080e17', '#020409'],
    [-12, '#152131', '#0d1623', '#04070e'],
    [-6, '#324354', '#1f2f40', '#0b1520'],
    [0, '#62747f', '#3f5565', '#182a38'],
    [10, '#7b93a1', '#4d6a7e', '#1e3a4e'],
  ]);
  // land within 3 km, within 10 km, and beyond
  const LAND = table([
    [-18, '#04070c', '#080d15', '#0d1520'],
    [-12, '#060a11', '#0b121d', '#131e2d'],
    [-6, '#0d161e', '#182531', '#2c3d4e'],
    [0, '#1d2a2e', '#31434d', '#566a78'],
    [10, '#26363a', '#3f545e', '#6c8595'],
  ]);
  // the glow above the sun: colour, and strength in percent
  const GLOW = [[-18, [70, 60, 80, 0]], [-12, [120, 80, 70, 30]], [-6, [225, 130, 75, 62]], [0, [255, 175, 105, 75]],
    [8, [255, 235, 200, 40]], [25, [255, 245, 225, 25]]];
  const MOONLIT = [[7, 11, 20], [10, 15, 26], [13, 18, 28]]; // added to the night sky under a full moon

  let catalogue;
  let sky;
  let seeing = 20; // visibility in nautical miles
  let up = []; // the stars that can be seen now
  let figures = []; // the constellations, as lines between directions of J2000
  let drawn = []; // those that are up, where they stand now
  let bright = 0; // 0 at night, 1 by day
  let moonlight = 0; // 0 to 1, how much the moon lights up sky and sea

  async function load() {
    const packed = Uint8Array.from(atob(FYR_SKY.data), (c) => c.charCodeAt(0));
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'));
    catalogue = Sky.catalogue(FYR_SKY, new Uint8Array(await new Response(stream).arrayBuffer()));
    figures = FYR_FIGURES.figures.map(([name, english, parts]) => ({ name, english, parts: parts.map((p) => p.map(([ra, dec]) => Sky.vector(ra, dec))) }));
    for (const [name, ra, dec] of FYR_FIGURES.stars) {
      const v = Sky.vector(ra, dec);
      const near = (s) => s.v[0] * v[0] + s.v[1] * v[1] + s.v[2] * v[2];
      // The catalogue starts with the brightest, and all of these are among them.
      catalogue.stars.slice(0, 200).reduce((a, b) => (near(b) > near(a) ? b : a)).name = name;
    }
  }

  function update(ms, { lat, lon }, visibilityNm) {
    sky = Sky.at(ms, lat, lon);
    seeing = visibilityNm;
    const k = Sky.extinction(seeing);
    const see = (dir, mag, more) => {
      const air = Sky.airmass(dir.alt);
      const margin = Sky.faintest(Sky.luminance(dir, sky, seeing)) - mag - k * air;
      return margin > 0 && { az: dir.az, alt: dir.alt, y: mercator(dir.alt), margin, twinkle: Math.min(0.5, 0.035 * air), ...more };
    };
    up = [];
    const [N, E, U] = sky.frame;
    const turned = ([x, y, z]) => [N, E, U].map((r) => r[0] * x + r[1] * y + r[2] * z);
    catalogue.stars.forEach((s, i) => {
      const [x, y, z] = s.v;
      if (U[0] * x + U[1] * y + U[2] * z < -0.02) return;
      const d = Sky.direction(turned(s.v));
      const seen = see({ az: d.az, alt: Sky.refracted(d.alt) }, s.mag, { i, colour: css(s.colour ??= Sky.starColour(s.bv)), name: s.name });
      if (seen) up.push(seen);
    });
    for (const p of sky.planets) {
      const seen = p.alt > -0.5 && see(p, p.mag, { i: 0, colour: css(p.colour), name: p.name });
      if (seen) up.push({ ...seen, twinkle: 0 }); // discs, so they shine steadily
    }
    drawn = figures.map((f) => {
      const sum = [0, 0, 0];
      const parts = f.parts.map((p) => p.map((v) => {
        const t = turned(v);
        t.forEach((x, i) => { sum[i] += x; });
        const d = Sky.direction(t);
        const alt = Sky.refracted(d.alt);
        return { az: d.az, alt, y: mercator(Math.max(alt, -5)) };
      }));
      const middle = Sky.direction(sum);
      return { ...f, parts, az: middle.az, alt: middle.alt, y: mercator(middle.alt) };
    }).filter((f) => f.parts.some((p) => p.some((d) => d.alt > 0)));
    bright = clamp((sky.sun.geometric + 12) / 14, 0, 1);
    moonlight = sky.moon.alt > 0 ? shine(sky.moon, -12.7 + 0.026 * sky.moon.phase) * sky.moon.lit ** 1.5 * Math.min(1, Math.sin(sky.moon.alt * RAD) * 3) : 0;
    drawMilkyWay(ms, lat, lon, k);
    drawMoonFace();
  }

  // How much of the moon or the sun comes through the haze, 0 to 1.
  const shine = (body, mag) => clamp((-2 - mag - Sky.extinction(seeing) * Sky.airmass(body.alt)) / 8, 0, 1);

  // The horizon is the hardest place to see a light against, and that is where they are.
  const threshold = (bearing) => Sky.lightThreshold(Sky.luminance({ az: bearing, alt: 1 }, sky, seeing));

  const three = (rows) => {
    const c = Sky.ramp(rows, sky.sun.geometric);
    return [c.slice(0, 3), c.slice(3, 6), c.slice(6, 9)];
  };

  // ---------- the milky way: one picture of the whole sky, a pixel for 2 degrees ----------

  const STEP = 2;
  const milky = new OffscreenCanvas(360 / STEP, 58);
  let milkyKey = '';

  function drawMilkyWay(ms, lat, lon, k) {
    const key = [Math.round(ms / 6e4), lat.toFixed(1), lon.toFixed(1), seeing].join();
    if (key === milkyKey) return;
    milkyKey = key;
    const { width: w, height: h } = milky;
    const g = milky.getContext('2d');
    const img = g.createImageData(w, h);
    const [N, E, U] = sky.frame;
    for (let r = 0; r < h; r++) {
      const alt = 2 * Math.atan(Math.exp((h - r - 0.5) * STEP * RAD)) / RAD - 90;
      const through = 10 ** (-0.4 * k * Sky.airmass(alt));
      const c = Math.cos(alt * RAD);
      const u = Math.sin(alt * RAD);
      let contrast = 0;
      for (let x = 0; x < w; x++) {
        const az = (x + 0.5) * STEP;
        // The glow is as faint as the darkest sky, so any other light in the sky hides it.
        if (x % 8 === 0) contrast = through / (1 + Sky.luminance({ az: az + 4 * STEP, alt }, sky, seeing) / 4e-4);
        const n = c * Math.cos(az * RAD);
        const e = c * Math.sin(az * RAD);
        const v = [0, 1, 2].map((i) => N[i] * n + E[i] * e + U[i] * u);
        const glow = 0.36 * contrast * Sky.milkyWay(catalogue.glow, v) ** 1.2;
        img.data.set([172 * glow, 184 * glow, 214 * glow, 255], (r * w + x) * 4);
      }
    }
    g.putImageData(img, 0, 0);
  }

  // ---------- the face of the moon ----------

  // The seas that show to the naked eye: latitude, longitude, diameter in km.
  // From the Gazetteer of Planetary Nomenclature, USGS and IAU.
  const SEAS = [
    [20.7, -56.7, 2592], [34.7, -14.9, 1146], [27.3, 18.4, 674], [8.4, 30.8, 876], [16.2, 59.1, 556], [-7.8, 53.7, 840],
    [-15.2, 34.6, 339], [-20.6, -17.3, 715], [-24.5, -38.6, 420], [7.8, -30.6, 512], [-10.5, -22.3, 350], [13.2, 4.1, 242],
  ];
  const FACE = 192;
  const face = new OffscreenCanvas(FACE, FACE);
  let faceKey = '';

  // Drawn with the lit side up. Turned the right way when it is put on the sky.
  function drawMoonFace() {
    const { phase, axis, limb } = sky.moon;
    const key = [phase, axis - limb].map((v) => Math.round(v)).join();
    if (key === faceKey) return;
    faceKey = key;
    const turn = (axis - limb) * RAD;
    const seas = SEAS.map(([lat, lon, km]) => {
      const x = Math.cos(lat * RAD) * Math.sin(lon * RAD);
      const y = Math.sin(lat * RAD);
      return { x: x * Math.cos(turn) + y * Math.sin(turn), y: y * Math.cos(turn) - x * Math.sin(turn),
        z: Math.cos(lat * RAD) * Math.cos(lon * RAD), r: km / 2 / 1737, dark: km > 2000 ? 0.16 : 0.3 };
    });
    const g = face.getContext('2d');
    const img = g.createImageData(FACE, FACE);
    const R = FACE / 2 - 1;
    for (let j = 0; j < FACE; j++) {
      for (let i = 0; i < FACE; i++) {
        const x = (i + 0.5 - FACE / 2) / R;
        const y = (FACE / 2 - j - 0.5) / R;
        const r = Math.hypot(x, y);
        if (r > 1 + 1 / R) continue;
        const z = Math.sqrt(Math.max(0, 1 - r * r));
        const day = y * Math.sin(phase * RAD) + z * Math.cos(phase * RAD); // height of the sun there
        let tone = clamp(day * 6, 0, 1) * (0.72 + 0.28 * Math.sqrt(Math.max(day, 0)));
        // The shores of the real seas are ragged. Here they are blurred, and run into each other.
        const ragged = 1 + 0.12 * Math.sin(x * 11 + y * 5) + 0.1 * Math.sin(y * 17 - x * 7);
        let clear = 1;
        for (const s of seas) {
          const away = (Math.acos(clamp(x * s.x + y * s.y + z * s.z, -1, 1)) / s.r) * ragged;
          clear *= 1 - s.dark * clamp((1.3 - away) * 1.5, 0, 1);
        }
        tone = Math.max(tone * Math.max(clear, 0.66), 0.05); // the last is light from the earth
        const edge = clamp((1 - r) * R + 0.5, 0, 1);
        img.data.set([250, 244, 228, 255 * tone * edge], (j * FACE + i) * 4);
      }
    }
    g.putImageData(img, 0, 0);
  }

  // ---------- drawing, back to front ----------

  // `v` is the view: W, H, facing, fov, pxPerDeg, level, horizon, t and still.
  const across = (v, az) => v.W / 2 + (((az - v.facing + 540) % 360) - 180) * v.pxPerDeg;
  const above = (v, alt) => v.level - mercator(alt) * v.pxPerDeg;

  function ellipse(ctx, x, y, rx, ry, colour, strength) {
    if (strength <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx / 100, ry / 100);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 100);
    for (const [at, a] of [[0, 1], [0.25, 0.6], [0.5, 0.26], [0.75, 0.07], [1, 0]]) g.addColorStop(at, css(colour, a * strength));
    ctx.fillStyle = g;
    ctx.fillRect(-100, -100, 200, 200);
    ctx.restore();
  }

  function sunGlow(ctx, v, share) {
    const [r, g, b, a] = Sky.ramp(GLOW, sky.sun.geometric);
    const h = 9 + clamp(sky.sun.geometric + 12, 0, 20);
    const y = sky.sun.alt > 0 && share === 1 ? above(v, sky.sun.alt) : v.horizon;
    ellipse(ctx, across(v, sky.sun.az), y, 75 * v.pxPerDeg, h * v.pxPerDeg, [r, g, b], (a / 100) * share);
  }

  function back(ctx, v) {
    if (v.horizon <= 0) return;
    const lit = MOONLIT.map((c) => c.map((x) => x * moonlight * (1 - bright)));
    const [high, mid, low] = three(SKY).map((c, i) => c.map((x, j) => x + lit[i][j]));
    const top = above(v, 30);
    const g = ctx.createLinearGradient(0, top, 0, v.horizon);
    g.addColorStop(0, css(high));
    g.addColorStop(clamp((above(v, 8) - top) / (v.horizon - top), 0, 1), css(mid));
    g.addColorStop(1, css(low));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, v.W, v.horizon + 1);
    sunGlow(ctx, v, 1);

    const wide = 360 * v.pxPerDeg;
    const tall = milky.height * STEP * v.pxPerDeg;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'lighter';
    for (let x = v.W / 2 - v.facing * v.pxPerDeg - wide; x < v.W; x += wide) {
      if (x + wide > 0) ctx.drawImage(milky, x, v.level - tall, wide, tall);
    }
    ctx.globalCompositeOperation = 'source-over';
    if (v.figures) drawFigures(ctx, v);
    drawStars(ctx, v);
    drawSun(ctx, v);
    drawMoon(ctx, v);
  }

  // Lines between the stars of a figure, fainter where the air is thick, and gone by day.
  function drawFigures(ctx, v) {
    ctx.lineWidth = 1;
    for (const f of drawn) {
      for (const part of f.parts) {
        for (let i = 1; i < part.length; i++) {
          const a = part[i - 1];
          const b = part[i];
          const high = Math.max(a.alt, b.alt);
          if (high < 0 || high > 86) continue; // straight up is not on this kind of map
          const x = across(v, a.az);
          const dx = wrap180(b.az - a.az) * v.pxPerDeg;
          if (Math.max(x, x + dx) < 0 || Math.min(x, x + dx) > v.W) continue;
          const y = v.level - a.y * v.pxPerDeg;
          const dy = (a.y - b.y) * v.pxPerDeg;
          const gap = Math.min(5 / (Math.hypot(dx, dy) || 1), 0.4); // the stars themselves stay free
          ctx.strokeStyle = css([150, 178, 232], 0.24 * (1 - bright) * clamp(high / 12, 0.2, 1));
          ctx.beginPath();
          ctx.moveTo(x + dx * gap, y + dy * gap);
          ctx.lineTo(x + dx * (1 - gap), y + dy * (1 - gap));
          ctx.stroke();
        }
      }
    }
  }

  function drawStars(ctx, v) {
    const glass = v.fov < 20 ? 2 : 0; // binoculars gather more light
    for (const s of up) {
      const x = across(v, s.az);
      const y = v.level - s.y * v.pxPerDeg;
      if (x < -4 || x > v.W + 4 || y < -4 || y > v.horizon) continue;
      const m = s.margin + glass;
      const flicker = v.still ? 1 : 1 + s.twinkle * Math.sin(v.t * (7 + (s.i % 5)) + s.i) * Math.sin(v.t * 2.3 + s.i * 1.7);
      ctx.fillStyle = s.colour;
      if (m > 3) {
        ctx.globalAlpha = 0.12 * flicker;
        ctx.beginPath();
        ctx.arc(x, y, m * 0.95, 0, 7);
        ctx.fill();
      }
      ctx.globalAlpha = clamp((0.26 + 0.22 * m) * flicker, 0, 1);
      ctx.beginPath();
      ctx.arc(x, y, 0.72 + 0.24 * Math.min(m, 9), 0, 7);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Low in the sky the air takes the blue light first.
  const reddened = (body) => {
    const f = clamp(1 - Sky.airmass(body.alt) / 38, 0, 1) ** 0.7;
    return [255, 165 + 83 * f, 95 + 140 * f];
  };

  function drawSun(ctx, v) {
    const { sun } = sky;
    if (sun.alt < -0.5) return;
    const s = shine(sun, -26.7);
    const x = across(v, sun.az);
    const y = above(v, sun.alt);
    const r = Math.max(0.267 * v.pxPerDeg, 4);
    ellipse(ctx, x, y, r * 14, r * 14, reddened(sun), 0.7 * s);
    ctx.fillStyle = css([255, 250, 235], s);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fill();
  }

  function drawMoon(ctx, v) {
    const { moon } = sky;
    if (moon.alt < -0.5) return;
    const s = shine(moon, -12.7 + 0.026 * moon.phase);
    const x = across(v, moon.az);
    const y = above(v, moon.alt);
    // True size, except on small screens, where it would be a dot.
    const r = Math.max(moon.radius * v.pxPerDeg / Math.cos(Math.min(moon.alt, 80) * RAD), 4.5);
    const haze = clamp(8 / seeing, 0.4, 3);
    ellipse(ctx, x, y, r + 7 * haze * v.pxPerDeg, r + 7 * haze * v.pxPerDeg, reddened(moon), 0.34 * s * moon.lit * (1 - 0.8 * bright));
    if (x < -r || x > v.W + r) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(moon.limb * RAD);
    ctx.globalAlpha = s * (1 - 0.35 * bright);
    ctx.drawImage(face, -r, -r, 2 * r, 2 * r);
    ctx.restore();
  }

  function sea(ctx, v) {
    if (v.horizon >= v.H) return;
    const lit = [0.75, 0.4, 0.1].map((f) => MOONLIT[2].map((x) => x * f * moonlight * (1 - bright)));
    const [far, near, here] = three(SEA).map((c, i) => c.map((x, j) => x + lit[i][j]));
    const g = ctx.createLinearGradient(0, v.horizon, 0, v.horizon + v.H * 0.46);
    g.addColorStop(0, css(far));
    g.addColorStop(0.12, css(near));
    g.addColorStop(1, css(here));
    ctx.fillStyle = g;
    ctx.fillRect(0, v.horizon, v.W, v.H - v.horizon);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, v.horizon, v.W, v.H);
    ctx.clip();
    sunGlow(ctx, v, 0.4);
    ctx.restore();
  }

  // The path of the moon or the sun on the water: thousands of small waves, each a mirror.
  // Straight below the light it is brightest as far down as the light is high, and it
  // reaches the horizon because the waves lean.
  function path(ctx, v, body, colour, strength) {
    const x = across(v, body.az);
    if (strength <= 0 || Math.abs(x - v.W / 2) > v.W) return;
    ctx.fillStyle = css(colour);
    const rows = 46;
    const depth = v.H - v.horizon;
    for (let r = 1; r <= rows; r++) {
      const f = (r / rows) ** 1.9;
      const y = v.horizon + depth * f;
      const down = (depth * f) / v.pxPerDeg;
      const lean = Math.max(0, body.alt - down) / 26;
      const width = (0.5 + body.alt * 0.045 + down * 0.24) * v.pxPerDeg;
      for (let i = 0; i < 7; i++) {
        const n = Math.sin(r * 91.7 + i * 47.3) * 43758.5;
        const spread = (n - Math.floor(n)) * 2 - 1;
        const wave = 0.5 + 0.5 * Math.sin(v.t * (1.1 + (i % 3) * 0.5) + n);
        const half = (1.5 + f * 16) * (0.4 + wave * 0.8);
        ctx.globalAlpha = strength * Math.exp(-lean * lean) * (1 - spread * spread) * (0.12 + 0.5 * wave * wave);
        ctx.fillRect(x + spread * Math.abs(spread) * width - half, y, half * 2, 0.8 + f * 1.8);
      }
    }
    ctx.globalAlpha = 1;
  }

  function glitter(ctx, v) {
    if (v.horizon >= v.H) return;
    const { moon, sun } = sky;
    path(ctx, v, moon, reddened(moon), moonlight * (1 - bright) * 0.8);
    if (sun.alt > 0) path(ctx, v, sun, reddened(sun), 0.7 * shine(sun, -26.7));
  }

  // Dark ground for red text when the sky is too bright to read it against.
  function plate(ctx, x, y, w, h) {
    if (bright < 0.05) return;
    ctx.fillStyle = `rgba(16,6,6,${0.72 * Math.min(1, bright * 1.6)})`;
    ctx.fillRect(x, y, w, h);
  }

  // Names of the planets, the brightest stars and the figures. `picked` is the name of the one that was clicked.
  function labels(ctx, v, picked) {
    const placed = [];
    ctx.textAlign = 'center';
    ctx.font = '12px system-ui, sans-serif';
    const put = (x, y, lines) => {
      const half = Math.max(...lines.map(([text]) => ctx.measureText(text).width)) / 2 + 5;
      const tall = lines.length * 14 + 4;
      if (x < 0 || x > v.W || y < 50 || y > v.horizon + 10) return;
      if (placed.some((p) => Math.abs(p.x - x) < p.half + half && y < p.y + p.tall && p.y < y + tall)) return;
      placed.push({ x, y, half, tall });
      plate(ctx, x - half, y, half * 2, tall);
      lines.forEach(([text, colour], i) => {
        ctx.fillStyle = colour;
        ctx.fillText(text, x, y + 13 + i * 14);
      });
    };
    const spots = up.filter((s) => s.name && (v.figures || s.name === picked)).sort((a, b) => (b.name === picked) - (a.name === picked));
    for (const s of spots) {
      const lines = [[s.name, s.name === picked ? '#ffd9cc' : 'rgba(214,222,242,0.72)']];
      if (s.name === picked) lines.push([`${s.alt.toFixed(1)}° up, bearing ${String(Math.round(s.az) % 360).padStart(3, '0')}°`, '#c9705a']);
      put(across(v, s.az), v.level - s.y * v.pxPerDeg + 7, lines);
    }
    if (!v.figures) return;
    const faint = css([150, 178, 232], 0.62 * (1 - bright));
    for (const f of drawn) {
      if (f.alt < 4 || f.alt > 84 || bright > 0.9) continue;
      put(across(v, f.az), v.level - f.y * v.pxPerDeg - 14, [[f.name, faint], ...(f.english ? [[f.english, css([150, 178, 232], 0.42 * (1 - bright))]] : [])]);
    }
  }

  // The named star or planet at a point of the view, or null.
  function pick(v, x, y) {
    const near = up.filter((s) => s.name)
      .map((s) => ({ s, d: Math.hypot(across(v, s.az) - x, v.level - s.y * v.pxPerDeg - y) }))
      .sort((a, b) => a.d - b.d)[0];
    return near && near.d < 24 ? near.s.name : null;
  }

  // Where a named star stands now, also when haze or daylight hides it.
  function find(name) {
    const star = catalogue.stars.find((s) => s.name === name);
    const d = Sky.direction(sky.frame.map((r) => r[0] * star.v[0] + r[1] * star.v[1] + r[2] * star.v[2]));
    const alt = Sky.refracted(d.alt);
    return { az: d.az, alt, up: mercator(alt), seen: up.some((s) => s.name === name) };
  }

  const POINTS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  function describe() {
    const { sun, moon } = sky;
    const h = sun.geometric;
    const light = h > -0.8 ? 'Daylight' : h > -6 ? 'Bright twilight' : h > -12 ? 'Twilight' : h > -18 ? 'Nearly dark' : 'Dark';
    const where = moon.alt < 0 ? 'The moon is down' : `The moon is ${Math.round(moon.alt)}° up in the ${POINTS[Math.round(moon.az / 45) % 8]}, ${Math.round(moon.lit * 100)} % lit`;
    return `${light}. ${where}.`;
  }

  globalThis.SkyView = {
    load, update, back, sea, glitter, labels, pick, find, plate, threshold, describe,
    get land() { return three(LAND).map((c) => css(c)); },
  };
})();

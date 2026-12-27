(async () => {
  const { NM, RAD, wrap360, wrap180 } = Fyr;
  const $ = (id) => document.getElementById(id);

  const EYE = 3; // metres above the water, standing in a small open boat
  const SPEEDS = [0, 5, 12, 25, 60]; // knots
  const wide = () => (innerWidth < innerHeight ? 50 : 76); // a tall screen shows more sky instead
  const BINOCULARS = 8;
  const MAX_TILT = 90; // on the scale of the view, which is stretched upwards: a height of 67 degrees
  const COLOUR = { w: [255, 238, 205], r: [255, 62, 44], g: [60, 255, 160], y: [255, 205, 60] };
  const COLOUR_NAME = { w: 'white', r: 'red', g: 'green', y: 'yellow' };
  const PLACES = [
    { name: 'South-east of Færder', lat: 58.965, lon: 10.64, heading: 345 },
    { name: 'Off Torbjørnskjær', lat: 58.955, lon: 10.8, heading: 350 },
    { name: 'Outside Svenner', lat: 58.92, lon: 10.2, heading: 330 },
    { name: 'Into the Oslofjord', lat: 59.2, lon: 10.6, heading: 0 },
    { name: 'Hvaler approach', lat: 58.965, lon: 10.93, heading: 20 },
  ];

  const lights = FYR_LIGHTS;
  const terrain = { ...FYR_TERRAIN, grid: await inflate(FYR_TERRAIN.data) };
  await SkyView.load();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  const boat = { lat: 0, lon: 0, heading: 0, speed: 0 };
  let look = 0; // degrees relative to the bow
  let tilt = 0; // how far up
  let fov = wide();
  let visibility = 20;
  let names = false;
  let paused = false;
  let selected = null;
  let sight = [];
  let land = null;
  let landAt = null;
  let sightDue = 0;
  let clock = Date.now() / 1000;
  const held = new Set();

  async function inflate(base64) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Real lights are not synchronised, and their true phase is not published.
  const phase = (light) => (light.id % 9973) / 7.3;

  const isSea = (p) => Fyr.heightAt(terrain, p.lat, p.lon) === 0
    && p.lat > terrain.south + 0.01 && p.lat < terrain.north - 0.01
    && p.lon > terrain.west + 0.02 && p.lon < terrain.east - 0.02;

  function goTo(p) {
    boat.lat = p.lat;
    boat.lon = p.lon;
    if (p.heading !== undefined) {
      boat.heading = p.heading;
      look = 0;
      tilt = 0;
    }
    boat.speed = 0;
    landAt = null;
    sightDue = 0;
    showSpeed();
  }

  // ---------- drawing ----------

  const view = $('view');
  const ctx = view.getContext('2d');
  let W = 0;
  let H = 0;

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = view.clientWidth;
    H = view.clientHeight;
    view.width = Math.round(W * dpr);
    view.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const glow = Object.fromEntries(Object.entries(COLOUR).map(([key, [r, g, b]]) => {
    const c = new OffscreenCanvas(128, 128);
    const g2 = c.getContext('2d');
    const grad = g2.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, `rgba(${r},${g},${b},0.9)`);
    grad.addColorStop(0.08, `rgba(${r},${g},${b},0.42)`);
    grad.addColorStop(0.3, `rgba(${r},${g},${b},0.1)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    g2.fillStyle = grad;
    g2.fillRect(0, 0, 128, 128);
    return [key, c];
  }));

  const noise = (a, b) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  function drawScene(t) {
    const pxPerDeg = W / fov;
    const facing = wrap360(boat.heading + look);
    const seaTime = calm.matches ? 0 : t;
    const bob = calm.matches ? 0 : (Math.sin(t * 0.9) * 0.1 + Math.sin(t * 0.53 + 1) * 0.13) * Math.min(pxPerDeg, 60);
    const level = H * 0.54 + bob + tilt * pxPerDeg;
    const X = (bearing) => W / 2 + wrap180(bearing - facing) * pxPerDeg;
    const Y = (angle) => level - (angle / RAD) * pxPerDeg;
    const horizon = Y(Fyr.horizonDip(EYE));

    const v = { W, H, facing, fov, pxPerDeg, level, horizon, t: seaTime, still: calm.matches };
    SkyView.back(ctx, v);
    drawLand(facing, pxPerDeg, Y, horizon);
    SkyView.sea(ctx, v);
    drawWaves(facing, pxPerDeg, horizon, seaTime);
    SkyView.glitter(ctx, v);

    const shown = [];
    ctx.globalCompositeOperation = 'lighter';
    for (const s of sight) {
      const x = X(s.bearing);
      if (x < -60 || x > W + 60) continue;
      const y = Y(s.angle);
      shown.push({ s, x, y });
      const lit = Fyr.litAt(s.sector.pat, t + phase(s.light));
      if (lit > 0) drawLight(s, x, y, horizon, lit, seaTime);
    }
    ctx.globalCompositeOperation = 'source-over';

    drawBow(X, Y);
    if (fov < 20) drawEyepiece();
    if (names) SkyView.labels(ctx, v);
    drawLabels(shown);
    drawCompass(facing, pxPerDeg);
    return shown;
  }

  function drawLand(facing, pxPerDeg, Y, horizon) {
    if (!land) return;
    const rays = land[0].length;
    const perDeg = rays / 360;
    const shades = SkyView.land;
    for (let band = land.length - 1; band >= 0; band--) {
      const outline = land[band];
      ctx.fillStyle = shades[band];
      ctx.beginPath();
      ctx.moveTo(0, horizon + 1);
      const first = Math.floor((facing - fov / 2) * perDeg) - 1;
      const last = Math.ceil((facing + fov / 2) * perDeg) + 1;
      for (let i = first; i <= last; i++) {
        const a = outline[((i % rays) + rays) % rays];
        const x = W / 2 + (i / perDeg - facing) * pxPerDeg;
        ctx.lineTo(x, Math.min(a === -1 ? horizon + 1 : Y(a), horizon + 1));
      }
      ctx.lineTo(W, horizon + 1);
      ctx.fill();
    }
  }

  function drawWaves(facing, pxPerDeg, horizon, t) {
    if (horizon >= H) return;
    const rows = 30;
    const cell = 2 ** Math.round(Math.log2(fov / 16));
    ctx.lineCap = 'round';
    for (let r = 1; r <= rows; r++) {
      const depth = (r / rows) ** 2.1;
      const y = horizon + (H - horizon) * depth;
      const first = Math.floor((facing - fov / 2) / cell) - 1;
      const last = Math.ceil((facing + fov / 2) / cell) + 1;
      ctx.lineWidth = 0.6 + depth * 2.2;
      for (let k = first; k <= last; k++) {
        const n = noise(wrap360(k * cell), r);
        const swell = Math.sin(t * (0.5 + n * 0.7) + n * 40);
        if (swell < 0) continue;
        const x = W / 2 + ((k + n) * cell - facing) * pxPerDeg;
        const half = (6 + depth * 60) * (0.4 + n) * swell;
        ctx.strokeStyle = `rgba(120,150,190,${(0.03 + 0.05 * n) * swell})`;
        ctx.beginPath();
        ctx.moveTo(x - half, y);
        ctx.quadraticCurveTo(x, y - 1 - depth * 5 * swell, x + half, y);
        ctx.stroke();
      }
    }
  }

  function drawLight(s, x, y, horizon, lit, t) {
    const [r, g, b] = COLOUR[s.sector.c];
    const power = Math.log10(s.ratio); // 0 at the threshold of sight
    const strength = lit * Math.min(1, 0.35 + power * 0.4);
    const size = 9 + power * 24;

    ctx.globalAlpha = strength;
    ctx.drawImage(glow[s.sector.c], x - size, y - size, size * 2, size * 2);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.beginPath();
    ctx.arc(x, y, 0.9 + Math.min(power, 5) * 0.42, 0, 7);
    ctx.fill();

    const top = Math.max(horizon, y) + 2;
    const length = Math.min(H - top, 30 + power * 75);
    const dashes = 8 + Math.round(power * 6);
    for (let j = 1; j <= dashes; j++) {
      const f = j / dashes;
      const shimmer = 0.5 + 0.5 * Math.sin(t * 2.3 + j * 1.9 + s.light.id);
      const half = (1 + f * 7) * (0.5 + shimmer * 0.6);
      const drift = Math.sin(t * 1.3 + j * 2.4 + s.light.id) * f * 5;
      ctx.globalAlpha = strength * (1 - f) * 0.45 * (0.25 + shimmer);
      ctx.fillRect(x + drift - half, top + length * f ** 1.5, half * 2, 1 + f * 1.4);
    }
    ctx.globalAlpha = 1;
  }

  function drawBow(X, Y) {
    if (fov < 20 || Math.abs(wrap180(look)) > 100) return;
    const at = (bearing, down) => [X(boat.heading) + (bearing * W) / fov, Y(-down * RAD)];
    ctx.fillStyle = '#010204';
    ctx.strokeStyle = 'rgba(255,110,80,0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(...at(-34, 40));
    ctx.quadraticCurveTo(...at(-12, 13), ...at(0, 10.5));
    ctx.quadraticCurveTo(...at(12, 13), ...at(34, 40));
    ctx.fill();
    ctx.stroke();
  }

  function drawEyepiece() {
    const r = Math.min(W, H) * 0.47;
    const mask = ctx.createRadialGradient(W / 2, H / 2, r * 0.93, W / 2, H / 2, r * 1.04);
    mask.addColorStop(0, 'rgba(0,0,0,0)');
    mask.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = mask;
    ctx.fillRect(0, 0, W, H);
  }

  function drawLabels(shown) {
    const wanted = shown.filter(({ s }) => names || s.light === selected);
    const placed = [];
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const { s, x, y } of wanted) {
      const title = s.light.n || 'Unnamed light';
      const half = Math.max(ctx.measureText(title).width, 60) / 2 + 6;
      let ly = y - 34;
      while (placed.some((p) => Math.abs(p.x - x) < p.half + half && Math.abs(p.ly - ly) < 32)) ly -= 32;
      if (ly < 70) continue;
      placed.push({ x, ly, half });
      ctx.strokeStyle = 'rgba(255,140,110,0.3)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x, ly + 18);
      ctx.stroke();
      SkyView.plate(ctx, x - half, ly - 14, half * 2, 34);
      ctx.fillStyle = s.light === selected ? '#ffd9cc' : '#ff9b80';
      ctx.fillText(title, x, ly);
      ctx.fillStyle = '#c9705a';
      ctx.fillText(Fyr.notation(s.sector), x, ly + 14);
    }
  }

  function drawCompass(facing, pxPerDeg) {
    SkyView.plate(ctx, 0, 0, W, 38);
    const step = fov > 30 ? 10 : fov > 12 ? 5 : 1;
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = 'rgba(255,120,90,0.45)';
    ctx.fillStyle = '#e08068';
    ctx.lineWidth = 1;
    const cardinal = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
    for (let d = Math.ceil((facing - fov / 2) / step) * step; d <= facing + fov / 2; d += step) {
      const x = W / 2 + (d - facing) * pxPerDeg;
      const deg = wrap360(d);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 7);
      ctx.stroke();
      ctx.fillText(cardinal[deg] ?? String(deg).padStart(3, '0'), x, 21);
    }
    const bow = W / 2 + wrap180(boat.heading - facing) * pxPerDeg;
    ctx.beginPath();
    ctx.moveTo(bow - 5, 28);
    ctx.lineTo(bow + 5, 28);
    ctx.lineTo(bow, 35);
    ctx.fill();
  }

  // ---------- chart ----------

  const chart = $('chart');
  const chartCtx = chart.getContext('2d');
  const chartLand = new OffscreenCanvas(terrain.cols, terrain.rows);
  {
    const c = chartLand.getContext('2d');
    const img = c.createImageData(terrain.cols, terrain.rows);
    terrain.grid.forEach((v, i) => img.data.set(v ? [66 + Math.min(v / 3, 40), 26, 20, 255] : [14, 7, 8, 255], i * 4));
    c.putImageData(img, 0, 0);
  }

  function drawChart() {
    if (chart.hidden) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = chart.clientWidth;
    const h = chart.clientHeight;
    if (chart.width !== Math.round(w * dpr)) {
      chart.width = Math.round(w * dpr);
      chart.height = Math.round(h * dpr);
    }
    chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    chartCtx.drawImage(chartLand, 0, 0, w, h);
    const px = (p) => [((p.lon - terrain.west) / (terrain.east - terrain.west)) * w,
      ((terrain.north - p.lat) / (terrain.north - terrain.south)) * h];
    chartCtx.fillStyle = 'rgba(255,150,120,0.45)';
    for (const l of lights) {
      const [x, y] = px(l);
      chartCtx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
    }
    for (const s of sight) {
      const [x, y] = px(s.light);
      chartCtx.fillStyle = `rgb(${COLOUR[s.sector.c]})`;
      chartCtx.beginPath();
      chartCtx.arc(x, y, s.light === selected ? 4 : 2, 0, 7);
      chartCtx.fill();
    }
    const [bx, by] = px(boat);
    const mid = (boat.heading + look - 90) * RAD;
    const half = (fov / 2) * RAD;
    chartCtx.fillStyle = 'rgba(255,190,160,0.13)';
    chartCtx.beginPath();
    chartCtx.moveTo(bx, by);
    chartCtx.arc(bx, by, w * 0.3, mid - half, mid + half);
    chartCtx.fill();
    chartCtx.save();
    chartCtx.translate(bx, by);
    chartCtx.rotate(boat.heading * RAD);
    chartCtx.fillStyle = '#ffe3d8';
    chartCtx.beginPath();
    chartCtx.moveTo(0, -7);
    chartCtx.lineTo(4, 5);
    chartCtx.lineTo(-4, 5);
    chartCtx.fill();
    chartCtx.restore();
  }

  chart.addEventListener('click', (e) => {
    const p = {
      lat: terrain.north - (e.offsetY / chart.clientHeight) * (terrain.north - terrain.south),
      lon: terrain.west + (e.offsetX / chart.clientWidth) * (terrain.east - terrain.west),
    };
    if (isSea(p)) goTo(p);
    else say('That is land, or the edge of the chart. Pick open water.');
  });

  // ---------- panel ----------

  function sentence(s) {
    const nm = (s.dist / NM).toFixed(1);
    return `${nm} nm, bearing ${String(Math.round(s.bearing) % 360).padStart(3, '0')}°`;
  }

  function strip(pattern, colour) {
    if (!pattern.length) return colour;
    const total = pattern.flat().reduce((a, b) => a + b, 0);
    const stops = [];
    let at = 0;
    for (const [on, off] of pattern) {
      const a = (at / total) * 100;
      const b = ((at + on) / total) * 100;
      const c = ((at + on + off) / total) * 100;
      stops.push(`${colour} ${a}% ${b}%`, `#2a1210 ${b}% ${c}%`);
      at += on + off;
    }
    return `linear-gradient(90deg, ${stops.join(',')})`;
  }

  function fillList() {
    const list = $('lights');
    if ($('panel').hidden) return;
    const focused = document.activeElement?.dataset?.id;
    list.replaceChildren(...sight.map((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = s.light.id;
      b.setAttribute('aria-pressed', String(s.light === selected));
      const name = document.createElement('strong');
      name.textContent = s.light.n || 'Unnamed light';
      const code = document.createElement('span');
      code.textContent = `${Fyr.notation(s.sector)}, showing ${COLOUR_NAME[s.sector.c]}`;
      const where = document.createElement('span');
      where.textContent = sentence(s);
      const bar = document.createElement('i');
      bar.style.background = strip(s.sector.pat, `rgb(${COLOUR[s.sector.c]})`);
      b.append(name, code, where, bar);
      if (s.sector.as) {
        const note = document.createElement('small');
        note.textContent = `Assumed, not in the data: ${s.sector.as.join(', ')}`;
        b.append(note);
      }
      const li = document.createElement('li');
      li.append(b);
      return li;
    }));
    if (focused) list.querySelector(`[data-id="${focused}"]`)?.focus();
    $('count').textContent = `${sight.length} lights in sight`;
  }

  $('lights').addEventListener('click', (e) => {
    const id = Number(e.target.closest('button')?.dataset.id);
    const s = sight.find((v) => v.light.id === id);
    if (!s) return;
    selected = selected === s.light ? null : s.light;
    if (selected) turnTo(s.bearing);
    fillList();
  });

  let sayTimer;
  function say(text, seconds = 5) {
    $('message').textContent = text;
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { $('message').textContent = ''; }, seconds * 1000);
  }

  function showSpeed() {
    $('speed').textContent = `${SPEEDS[boat.speed]} kn`;
  }

  function showPosition() {
    const dm = (v, pad, pos, neg) => {
      const a = Math.abs(v);
      const d = Math.floor(a);
      return `${String(d).padStart(pad, '0')}°${((a - d) * 60).toFixed(2).padStart(5, '0')}′${v < 0 ? neg : pos}`;
    };
    $('position').textContent = `${dm(boat.lat, 2, 'N', 'S')} ${dm(boat.lon, 3, 'E', 'W')}`;
    $('heading').textContent = `${String(Math.round(boat.heading) % 360).padStart(3, '0')}°`;
  }

  // ---------- controls ----------

  function throttle(change) {
    boat.speed = Math.max(0, Math.min(SPEEDS.length - 1, boat.speed + change));
    showSpeed();
  }

  function press(id, on) {
    $(id).setAttribute('aria-pressed', String(on));
    return on;
  }

  const actions = {
    faster: () => throttle(1),
    slower: () => throttle(-1),
    binoculars: () => { fov = press('binoculars', fov > 20) ? BINOCULARS : wide(); },
    names: () => { names = press('names', !names); },
    list: () => { $('panel').hidden = !press('list', $('panel').hidden); fillList(); },
    map: () => { chart.hidden = !press('map', chart.hidden); },
    pause: () => { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; },
    help: () => $('about').showModal(),
  };
  for (const [id, run] of Object.entries(actions)) $(id).addEventListener('click', run);

  const KEYS = { b: 'binoculars', n: 'names', l: 'list', m: 'map', p: 'pause', h: 'help' };
  const STEER = { ArrowLeft: 'port', a: 'port', ArrowRight: 'starboard', d: 'starboard' };
  const THROTTLE = { ArrowUp: 1, w: 1, ArrowDown: -1, s: -1 };
  const LOOK = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }; // with Shift

  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || $('about').open) return;
    if (e.target.matches('select, input')) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.shiftKey && LOOK[key]) held.add(LOOK[key]);
    else if (STEER[key]) held.add(STEER[key]);
    else if (THROTTLE[key]) { if (!e.repeat) throttle(THROTTLE[key]); }
    else if (KEYS[key]) { if (!e.repeat) actions[KEYS[key]](); }
    else return;
    e.preventDefault();
  });
  addEventListener('keyup', (e) => {
    held.delete(STEER[e.key.length === 1 ? e.key.toLowerCase() : e.key]);
    if (e.key === 'Shift') for (const way of Object.values(LOOK)) held.delete(way);
    else held.delete(LOOK[e.key]);
  });
  addEventListener('blur', () => held.clear());

  for (const side of ['port', 'starboard']) {
    const b = $(side);
    b.addEventListener('pointerdown', () => held.add(side));
    for (const end of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(end, () => held.delete(side));
    // Keyboard and assistive tech activation: one nudge per press.
    b.addEventListener('click', (e) => {
      if (e.detail === 0) boat.heading = wrap360(boat.heading + (side === 'port' ? -5 : 5));
    });
  }

  function zoom(degrees) {
    fov = Math.max(4, Math.min(100, degrees));
    press('binoculars', fov < 20);
  }
  const lift = (degrees) => { tilt = Math.max(0, Math.min(MAX_TILT, degrees)); };

  // One finger, or the mouse, looks around. Two fingers zoom.
  const DEAD_ZONE = 14; // pixels: a sideways drag that wavers does not lift the eyes
  const fingers = new Map();
  let drag = null;
  let pinch = null;
  let onScreen = [];
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
  };
  view.addEventListener('pointerdown', (e) => {
    view.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag = fingers.size === 1 ? { x: e.clientX, y: e.clientY, look, tilt, moved: false } : null;
    pinch = fingers.size === 2 ? { fov, spread: spread() } : null;
  });
  view.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) zoom((pinch.fov * pinch.spread) / spread());
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    look = wrap180(drag.look - (dx * fov) / W);
    lift(drag.tilt + (Math.sign(dy) * Math.max(0, Math.abs(dy) - DEAD_ZONE) * fov) / W);
  });
  const letGo = (e) => {
    fingers.delete(e.pointerId);
    pinch = null;
    drag = null;
  };
  view.addEventListener('pointerup', (e) => {
    if (drag && !drag.moved) {
      const near = onScreen
        .map((o) => ({ ...o, d: Math.hypot(o.x - e.offsetX, o.y - e.offsetY) }))
        .sort((a, b) => a.d - b.d)[0];
      selected = near && near.d < 40 ? near.s.light : null;
      fillList();
    }
    letGo(e);
  });
  view.addEventListener('pointercancel', letGo);
  view.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoom(fov * Math.exp(e.deltaY * 0.0012));
  }, { passive: false });

  $('visibility').addEventListener('input', (e) => {
    visibility = Number(e.target.value);
    $('visibilityValue').textContent = `${visibility} nm`;
    sightDue = 0;
  });

  $('place').append(...PLACES.map((p, i) => new Option(p.name, i)));
  $('place').addEventListener('change', (e) => goTo(PLACES[e.target.value]));

  // ---------- loop ----------

  function sail(dt) {
    const turn = (held.has('starboard') ? 1 : 0) - (held.has('port') ? 1 : 0);
    if (turn) boat.heading = wrap360(boat.heading + turn * 22 * dt);
    const glance = (more, less) => ((held.has(more) ? 1 : 0) - (held.has(less) ? 1 : 0)) * fov * 0.5 * dt;
    look = wrap180(look + glance('right', 'left'));
    lift(tilt + glance('up', 'down'));
    if (!boat.speed) return;
    const next = Fyr.move(boat, boat.heading, SPEEDS[boat.speed] * (NM / 3600) * dt);
    if (isSea(next)) Object.assign(boat, next);
    else {
      boat.speed = 0;
      showSpeed();
      say('Shallow water or the edge of the chart. The boat has stopped.');
    }
  }

  function look360() {
    if (!landAt || Fyr.bearingDistance(landAt, boat).dist > 80) {
      land = Fyr.skyline(boat, EYE, terrain);
      landAt = { lat: boat.lat, lon: boat.lon };
    }
    // The ranges hold for a dark night. A brighter sky drowns the weakest lights.
    sight = Fyr.lightsInSight(boat, EYE, visibility, lights, terrain)
      .map((s) => ({ ...s, ratio: s.ratio / SkyView.threshold(s.bearing) }))
      .filter((s) => s.ratio >= 1)
      .sort((a, b) => b.ratio - a.ratio);
    if (selected && !sight.some((s) => s.light === selected)) {
      say(`${selected.n || 'The light'} is out of sight.`);
      selected = null;
    }
    fillList();
    showPosition();
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (!paused) {
      clock += dt;
      sail(dt);
    }
    if (now >= sightDue) {
      Controls.tick(clock, { boat, visibility, paused, speed: SPEEDS[boat.speed] });
      look360();
      sightDue = now + 500;
    }
    onScreen = drawScene(clock);
    drawChart();
    requestAnimationFrame(frame);
  }

  function turnTo(bearing, up = 0) {
    look = wrap180(bearing - boat.heading);
    lift(up);
  }

  let usual = wide();
  addEventListener('resize', () => {
    resize();
    if (fov > 20 && usual !== wide()) fov = wide(); // the phone was turned
    usual = wide();
  });
  resize();
  goTo(PLACES[0]);
  say(Controls.begin(boat, clock, () => { sightDue = 0; }), 12);
  globalThis.fyrvakt = { boat, goTo, get sight() { return sight; }, get eyes() { return { look, tilt, fov }; }, turnTo };
  requestAnimationFrame(frame);
})();

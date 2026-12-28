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
  const PLACES = FYR_PLACES.flatMap(([, places]) => places);

  const coast = await Coast.open(read).catch(() => {
    $('message').textContent = location.protocol === 'file:'
      ? 'This page cannot read its chart straight from the disk. Start it with a web server, as the README shows.'
      : 'The chart did not load. Check the connection, and reload the page.';
  });
  if (!coast) return;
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
  let landVersion = -1;
  let growing = null; // the next skyline, a few rays per frame
  let travelling = false;
  let sightDue = 0;
  let clock = Date.now() / 1000;
  const held = new Set();

  async function read(path) {
    const answer = await fetch(`data/${path}`);
    if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
    const body = path.endsWith('.bin') ? answer.body.pipeThrough(new DecompressionStream('deflate')) : answer.body;
    return new Uint8Array(await new Response(body).arrayBuffer());
  }

  // Real lights are not synchronised, and their true phase is not published.
  const phase = (light) => (light.id % 9973) / 7.3;

  const READING = 'Reading the chart.';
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
    growing = null;
    sightDue = 0;
    showSpeed();
    const slow = setTimeout(() => { if (!$('message').textContent) say(READING, 60); }, 400);
    return coast.near(boat).finally(() => {
      clearTimeout(slow);
      sightDue = 0;
      if ($('message').textContent === READING) say('');
    });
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

  const chartBox = $('chartBox');
  const chart = Chart.create($('chart'), coast, read, async (p) => {
    const what = await coast.look(p).catch(() => 'unknown');
    if (what === 'sea') goTo(p);
    else say({ land: 'That is land. Pick open water.', edge: 'That is outside the water you can sail here.' }[what] ?? NO_CHART);
  });
  const NO_CHART = 'The chart for that water did not load. Check the connection.';

  $('zoomIn').addEventListener('click', () => chart.zoom(1.6));
  $('zoomOut').addEventListener('click', () => chart.zoom(1 / 1.6));
  $('toBoat').addEventListener('click', () => chart.toBoat());
  $('whole').addEventListener('click', () => chart.wholeCoast());
  $('bigger').addEventListener('click', () => {
    press('bigger', chartBox.classList.toggle('big'));
  });

  // Search. Names are fetched the first time the field is used.
  const plain = (s) => s.toLowerCase().replaceAll('ø', 'o').replaceAll('æ', 'ae')
    .normalize('NFD').replace(/\p{M}/gu, '');
  $('find').addEventListener('input', async () => {
    const names = await chart.loadNames().catch(() => null);
    if (!names) {
      say('The names of the lights did not load. Check the connection, and type again in a moment.');
      return;
    }
    const wanted = plain($('find').value.trim());
    // The list is sorted by range, so the big lighthouses come first. Whole names before parts.
    const hits = wanted ? names.filter(([n]) => plain(n).includes(wanted)) : [];
    hits.sort((a, b) => plain(b[0]).startsWith(wanted) - plain(a[0]).startsWith(wanted));
    $('found').replaceChildren(...hits.slice(0, 7).map((hit) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = hit[0];
      const where = document.createElement('span');
      where.textContent = `${hit[1].toFixed(1)}° N ${hit[2].toFixed(1)}° E, ${hit[3]} nm`;
      b.append(where);
      b.addEventListener('click', () => sailTo(hit));
      const li = document.createElement('li');
      li.append(b);
      return li;
    }));
    if (wanted && !hits.length) say('No light with that name.');
  });

  async function sailTo([name, lat, lon, , id]) {
    $('find').value = '';
    $('found').replaceChildren();
    travelling = true;
    say(`Sailing to ${name}.`);
    await coast.near({ lat, lon });
    travelling = false;
    const light = coast.lights.find((l) => l.id === id);
    const spot = light && coast.viewpoint(light, EYE);
    if (!spot?.lat) {
      sightDue = 0; // back to the water round the boat
      say({
        outside: `${name} is outside the water you can sail here. You may see it from afar.`,
        hidden: `No open water with a clear view of ${name}.`,
      }[spot] ?? NO_CHART);
      return;
    }
    goTo(spot);
    chart.toBoat();
    selected = light;
  }

  // ---------- panel ----------

  function sentence(s) {
    const nm = (s.dist / NM).toFixed(1);
    return `${nm} nm, bearing ${String(Math.round(s.bearing) % 360).padStart(3, '0')}°`;
  }

  function strip(pattern, colour) {
    if (!pattern.length) return colour;
    const total = pattern.reduce((sum, [on, off]) => sum + on + off, 0);
    const between = pattern[0][2] ? `color-mix(in srgb, ${colour} 45%, #2a1210)` : '#2a1210'; // never quite dark
    const stops = [];
    let at = 0;
    for (const [on, off] of pattern) {
      const a = (at / total) * 100;
      const b = ((at + on) / total) * 100;
      const c = ((at + on + off) / total) * 100;
      stops.push(`${colour} ${a}% ${b}%`, `${between} ${b}% ${c}%`);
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
      const kind = { obstruction: ', warns aircraft', aero: ', for aircraft' }[s.sector.k] ?? '';
      code.textContent = `${Fyr.notation(s.sector)}, showing ${COLOUR_NAME[s.sector.c]}${kind}`;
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
    map: () => { chartBox.hidden = !press('map', chartBox.hidden); },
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

  $('place').append(...FYR_PLACES.map(([region, places]) => {
    const group = document.createElement('optgroup');
    group.label = region;
    group.append(...places.map((p) => new Option(p.name, PLACES.indexOf(p))));
    return group;
  }));
  $('place').addEventListener('change', (e) => {
    goTo(PLACES[e.target.value]);
    chart.toBoat();
  });

  // ---------- loop ----------

  function sail(dt) {
    const turn = (held.has('starboard') ? 1 : 0) - (held.has('port') ? 1 : 0);
    if (turn) boat.heading = wrap360(boat.heading + turn * 22 * dt);
    const glance = (more, less) => ((held.has(more) ? 1 : 0) - (held.has(less) ? 1 : 0)) * fov * 0.5 * dt;
    look = wrap180(look + glance('right', 'left'));
    lift(tilt + glance('up', 'down'));
    if (!boat.speed) return;
    const next = Fyr.move(boat, boat.heading, SPEEDS[boat.speed] * (NM / 3600) * dt);
    const what = coast.at(next);
    if (what === 'sea') Object.assign(boat, next);
    else {
      boat.speed = 0;
      showSpeed();
      say({ land: 'Shallow water. The boat has stopped.', edge: 'You cannot sail further here. The boat has stopped.' }[what]
        ?? 'The chart ahead has not arrived yet. The boat has stopped.');
    }
  }

  // A new skyline takes longer than a frame, so it grows a little at a time.
  function growLand() {
    if (!growing) {
      if (landAt && landVersion === coast.version && Fyr.bearingDistance(landAt, boat).dist <= 80) return;
      growing = Fyr.beginSkyline(boat);
      growing.version = coast.version;
    }
    const until = performance.now() + (landAt ? 3 : 100);
    let whole;
    do whole = Fyr.growSkyline(growing, EYE, coast, 30); while (!whole && performance.now() < until);
    if (!whole) return;
    land = growing.bands;
    landAt = growing.boat;
    landVersion = growing.version;
    growing = null;
  }

  // Without this a dark horizon could mean a lost connection as well as an empty sea.
  const LOST = 'Parts of the chart did not load, so lights and land may be missing. Trying again every few seconds.';
  let lost = false;
  function tellLost() {
    const now = coast.missing > 0;
    if (now && (!lost || !$('message').textContent)) say(LOST, 3600);
    else if (!now && $('message').textContent === LOST) say('');
    lost = now;
  }

  function look360() {
    coast.near(boat);
    tellLost();
    // The ranges hold for a dark night. A brighter sky drowns the weakest lights.
    sight = Fyr.lightsInSight(boat, EYE, visibility, coast.lights, coast)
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
      if (!travelling) look360();
      sightDue = now + 500;
    }
    if (!travelling) growLand();
    onScreen = drawScene(clock);
    if (!chartBox.hidden) chart.draw(now, { boat, look, fov, sight, selected, colours: COLOUR });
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
  globalThis.fyrvakt = {
    boat, goTo, coast, chart, sailTo, turnTo, get sight() { return sight; }, get eyes() { return { look, tilt, fov }; },
  };
  requestAnimationFrame(frame);
})();

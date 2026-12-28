// The coast in pieces: fetches the lights and terrain round the boat, ahead of need,
// and drops what is far behind. No DOM access: tests hand it a `read` of their own.
(() => {
  const { WORLD, FAR_M, cellX, cellY, RAD } = Fyr;
  const CELLS = 256; // per tile side; files hold one more, shared with the neighbour
  const SIDE = CELLS + 1;
  const MASK = CELLS * 4; // pixels per tile side in the mask of land
  const COARSE = 4; // fine cells per coarse cell
  const METRES = Float32Array.from({ length: 256 }, (_, v) => (v / 5) ** 2);

  // How far out each kind is needed, and how much further it is fetched and kept.
  // At 60 knots the boat takes five minutes to sail 10 km.
  const NEED_KM = { fine: 45, coarse: FAR_M / 1000 };
  const AHEAD_KM = 10;
  const KEEP_KM = 25;
  const AT_ONCE = 12;

  // The files store each cell as the difference from what its neighbours suggest.
  function unpredict(bytes, cols, rows) {
    const grid = new Uint8Array(cols * rows);
    for (let r = 0, i = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++, i++) {
        const a = c ? grid[i - 1] : 0;
        const b = r ? grid[i - cols] : 0;
        const d = c && r ? grid[i - cols - 1] : 0;
        grid[i] = bytes[i] + Math.max(Math.min(a, b), Math.min(Math.max(a, b), a + b - d));
      }
    }
    return grid;
  }

  const DECODE = {
    fine(bytes) {
      const mask = bytes.slice(SIDE * SIDE);
      const line = MASK / 8;
      for (let i = line; i < mask.length; i++) mask[i] ^= mask[i - line];
      return { grid: unpredict(bytes, SIDE, SIDE), mask };
    },
    coarse: (bytes) => ({ grid: unpredict(bytes, SIDE, SIDE) }),
    lights: (bytes) => ({ lights: JSON.parse(new TextDecoder().decode(bytes)) }),
  };

  const isLand = (mask, px, py) => (mask[(py * MASK + px) >> 3] >> (7 - (px & 7))) & 1;

  // read(path) gives a promise of the bytes of a file in data/, unpacked.
  async function open(read) {
    const index = JSON.parse(new TextDecoder().decode(await read('index.json')));
    // '-' not covered, l or L with land, s or S only sea; capitals where the boat may go.
    const letter = (kind, x, y) => {
      const row = index[kind][y];
      return (row && row[1][x - row[0]]) || '-';
    };
    const load = async (kind, x, y) => DECODE[kind](await read(`${kind}/${x}-${y}.${kind === 'lights' ? 'json' : 'bin'}`));

    const have = new Map(); // 'fine/x-y' => tile, or a promise while it is on its way
    let queue = [];
    let running = 0;
    const failed = new Set(); // keys that failed last time, and are tried again
    const coast = { index, lights: [], version: 0, load, letter, missing: 0, held: have };

    // Distance in km from the boat to the closest point of a tile.
    function gap(p, x, y, cells) {
      const cx = cellX(p.lon);
      const cy = cellY(p.lat);
      const dx = Math.max(x * cells - cx, cx - (x + 1) * cells, 0);
      const dy = Math.max(y * cells - cy, cy - (y + 1) * cells, 0);
      return Math.hypot(dx, dy) * (40030 / WORLD) * Math.cos(p.lat * RAD);
    }

    function wanted(p) {
      const list = [];
      for (const [kind, cells] of [['fine', CELLS], ['coarse', CELLS * COARSE]]) {
        const need = NEED_KM[kind];
        const reach = (need + AHEAD_KM) / ((40030 / WORLD) * Math.cos(p.lat * RAD) * 0.96);
        const x0 = Math.floor((cellX(p.lon) - reach) / cells);
        const x1 = Math.floor((cellX(p.lon) + reach) / cells);
        const y0 = Math.floor((cellY(p.lat) - reach) / cells);
        const y1 = Math.floor((cellY(p.lat) + reach) / cells);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if (!/[lL]/.test(letter(kind, x, y))) continue;
            const km = gap(p, x, y, cells);
            if (km < need + AHEAD_KM) list.push({ kind, x, y, cells, km, need });
          }
        }
      }
      for (const [x, y, need] of index.lights) {
        const km = gap(p, x, y, CELLS * COARSE);
        if (km < need + AHEAD_KM) list.push({ kind: 'lights', x, y, cells: CELLS * COARSE, km, need });
      }
      return list;
    }

    function next() {
      while (running < AT_ONCE && queue.length) {
        const job = queue.shift();
        running++;
        load(job.kind, job.x, job.y).then((tile) => {
          if (have.get(job.key) !== job.promise) return; // Dropped while on its way.
          have.set(job.key, { ...tile, ...job });
          failed.delete(job.key);
          if (job.kind === 'lights') gather();
          // Pieces that arrive ahead of need change nothing in sight.
          if (job.km < job.need) coast.version++;
          last.fine.x = last.coarse.x = NaN;
        }, () => {
          failed.add(job.key);
          // Asked for again when the boat next looks round after this.
          setTimeout(() => { if (have.get(job.key) === job.promise) have.delete(job.key); }, 5000);
        }).finally(() => { running--; job.settle(); next(); });
      }
    }

    function gather() {
      coast.lights = [...have.values()].flatMap((t) => t.lights ?? []);
    }

    // Fetch what is needed round p and drop the rest. The promise settles when
    // everything in sight has arrived, or failed.
    coast.near = (p) => {
      const list = wanted(p).sort((a, b) => a.km / a.need - b.km / b.need);
      for (const job of list) {
        job.key = `${job.kind}/${job.x}-${job.y}`;
        const old = have.get(job.key);
        if (old) {
          if (old.job) old.job.km = Math.min(old.job.km, job.km);
          continue;
        }
        job.promise = new Promise((done) => { job.settle = done; });
        job.promise.job = job;
        have.set(job.key, job.promise);
        queue.push(job);
      }
      let dropped = false;
      for (const [key, tile] of have) {
        const t = tile.job ?? tile;
        if (gap(p, t.x, t.y, t.cells) <= t.need + KEEP_KM) continue;
        have.delete(key);
        failed.delete(key);
        queue = queue.filter((q) => { if (q.key === key) q.settle(); return q.key !== key; });
        dropped ||= t.kind === 'lights';
      }
      if (dropped) gather();
      last.fine.x = last.coarse.x = NaN;
      next();
      const needed = list.filter((j) => j.km < j.need);
      // How many pieces of what is in sight could not be fetched. Each call counts again.
      coast.missing = needed.filter((j) => failed.has(j.key)).length;
      return Promise.all(needed.map((j) => have.get(j.key)?.job?.promise));
    };

    // ---------- terrain ----------

    const last = { fine: { x: NaN, y: NaN, tile: null }, coarse: { x: NaN, y: NaN, tile: null } };
    const tileAt = (kind, x, y) => {
      const l = last[kind];
      if (l.x !== x || l.y !== y) {
        const tile = have.get(`${kind}/${x}-${y}`);
        l.tile = tile?.grid ? tile : null;
        l.x = x;
        l.y = y;
        l.none = l.tile ? 0 : /[sS]/.test(kind === 'fine' ? letter(kind, x, y) : 's') ? 0 : -1;
      }
      return l;
    };

    // Metres above the sea between the middles of four cells.
    function sample(kind, x, y) {
      const cx = Math.floor(x - 0.5);
      const cy = Math.floor(y - 0.5);
      const l = tileAt(kind, cx >> 8, cy >> 8);
      if (!l.tile) return l.none;
      const { grid } = l.tile;
      const i = (cy & 255) * SIDE + (cx & 255);
      const fx = x - 0.5 - cx;
      const fy = y - 0.5 - cy;
      return (METRES[grid[i]] * (1 - fx) + METRES[grid[i + 1]] * fx) * (1 - fy)
        + (METRES[grid[i + SIDE]] * (1 - fx) + METRES[grid[i + SIDE + 1]] * fx) * fy;
    }
    // The height cells are wider than many a skerry, and the coastline is sharper than they
    // are: where it has sea there is no land in the way.
    coast.fine = (x, y) => {
      const h = sample('fine', x, y);
      if (h <= 0) return h;
      const tx = Math.floor(x) >> 8;
      const ty = Math.floor(y) >> 8;
      const { x: lx, y: ly, tile } = last.fine;
      const mask = (tx === lx && ty === ly ? tile : have.get(`fine/${tx}-${ty}`))?.mask;
      if (!mask) return letter('fine', tx, ty) === 'l' ? h : 0;
      return isLand(mask, Math.floor((x - tx * CELLS) * 4), Math.floor((y - ty * CELLS) * 4)) ? h : 0;
    };
    coast.coarse = (x, y) => sample('coarse', x / COARSE, y / COARSE);

    // 'sea', 'land', 'edge' of the chart, or 'unknown' while the tile is on its way.
    // Read from the coastline itself in pixels of 19 metres, so narrow sounds stay open.
    const water = (p, mask) => {
      const x = cellX(p.lon);
      const y = cellY(p.lat);
      const tx = Math.floor(x / CELLS);
      const ty = Math.floor(y / CELLS);
      const what = letter('fine', tx, ty);
      if (what === 'S') return 'sea';
      if (what !== 'L' && what !== 'l') return 'edge';
      const m = mask ?? have.get(`fine/${tx}-${ty}`)?.mask;
      if (!m) return 'unknown';
      if (isLand(m, Math.floor((x - tx * CELLS) * 4), Math.floor((y - ty * CELLS) * 4))) return 'land';
      return what === 'L' ? 'sea' : 'edge';
    };
    coast.at = (p) => water(p);

    // The same for a place far away: fetches the one tile it needs.
    coast.look = async (p) => {
      const here = water(p);
      if (here !== 'unknown') return here;
      const { mask } = await load('fine', Math.floor(cellX(p.lon) / CELLS), Math.floor(cellY(p.lat) / CELLS));
      return water(p, mask);
    };

    // A tile for the chart: the boat's own if it has it, or has asked for it.
    coast.tile = async (kind, x, y) => {
      const key = `${kind}/${x}-${y}`;
      if (!have.get(key)?.grid) await have.get(key);
      const t = have.get(key);
      return t?.grid ? t : load(kind, x, y);
    };

    // Open water with a clear view of a light, for someone who searched for it.
    // Its surroundings must be loaded. Without such water: 'outside' when the water round the
    // light is not covered, 'hidden' when land is in the way everywhere.
    coast.viewpoint = (light, eye) => {
      let why = 'outside';
      const strong = light.s.reduce((a, b) => (b.r > a.r ? b : a));
      const span = Fyr.wrap360(strong.b - strong.a) || 360;
      const farthest = Math.min(2.5, strong.r * 0.6);
      for (const nm of [farthest, farthest / 2, farthest / 4, farthest / 8, 0.1]) {
        for (let i = 0; i < 24; i++) {
          // From the middle of the strongest sector, then left and right in turn.
          const bearing = strong.a + span / 2 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (span / 24);
          const p = Fyr.move(light, bearing + 180, nm * Fyr.NM);
          if (water(p) !== 'sea') continue;
          why = 'hidden';
          const { bearing: heading, dist } = Fyr.bearingDistance(p, light);
          if (Fyr.isClear(p, eye, light, strong.h, dist, coast)) return { ...p, heading };
        }
      }
      return why;
    };
    return coast;
  }

  globalThis.Coast = { open, unpredict, isLand, CELLS, SIDE, MASK, COARSE };
})();

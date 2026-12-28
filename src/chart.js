// The chart: the whole coast down to a single sound. Draws, moves and zooms; what a
// click means is up to the page.
(() => {
  const { WORLD, NM, RAD, cellX, cellY, latOf, lonOf } = Fyr;
  const { CELLS, SIDE, MASK, COARSE } = Coast;
  const SEA = [14, 7, 8];
  const land = (v) => [66 + v / 4, 26, 20]; // v is the height byte of the terrain files
  const CLOSEST = 6; // screen pixels per cell
  const KEEP = 48; // pictures of tiles, up to 1 MB each, and always those in view
  const MOST = 100; // fine tiles in one view; with more, the coarse ones do
  const RETRY_MS = 5000;

  function picture(cols, rows, colourAt) {
    const c = new OffscreenCanvas(cols, rows);
    const g = c.getContext('2d');
    const img = g.createImageData(cols, rows);
    for (let y = 0, i = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++, i += 4) {
        const [r, gr, b] = colourAt(x, y);
        img.data[i] = r;
        img.data[i + 1] = gr;
        img.data[i + 2] = b;
        img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  const DRAW = {
    coarse: ({ grid }) => picture(CELLS, CELLS, (x, y) => {
      const v = grid[y * SIDE + x];
      return v ? land(v) : SEA;
    }),
    // Four pixels of coastline to one, mixed, so the shore has soft edges.
    fine: ({ grid, mask }) => picture(CELLS * 2, CELLS * 2, (x, y) => {
      const px = x * 2;
      const py = y * 2;
      const f = (Coast.isLand(mask, px, py) + Coast.isLand(mask, px + 1, py)
        + Coast.isLand(mask, px, py + 1) + Coast.isLand(mask, px + 1, py + 1)) / 4;
      if (!f) return SEA;
      const to = land(grid[(y >> 1) * SIDE + (x >> 1)]);
      return f === 1 ? to : SEA.map((v, i) => v + (to[i] - v) * f);
    }),
  };

  // read is the same as for the coast. onPick({ lat, lon }) is called for a click, and onCarry for each step
  // when the boat is dragged.
  function create(canvas, coast, read, { onPick, onCarry }) {
    const ctx = canvas.getContext('2d');
    const { overview } = coast.index;
    const pictures = new Map();
    const asked = new Set(); // tiles on their way, or just failed
    const inView = new Set();
    let names = [];
    let whole = null;
    let scale = 0.35; // screen pixels per cell
    let x = 0; // the cell in the middle
    let y = 0;
    let follow = true;
    let due = 0;
    let size = null;
    let frame = null; // what to show as soon as the chart is open: { points, share, least }
    let boatAt = null; // the boat on the screen, when it may be seen
    const pieces = new Map(); // tiles of lights with their rhythms, for the game
    let described = [];

    const text = (bytes) => new TextDecoder().decode(bytes);
    // A file that is fetched once, and after a failure not again until a while has passed.
    const single = (path, use) => {
      let asked = null;
      return () => {
        asked ??= read(path).then((b) => { due = 0; return use(b); })
          .catch((e) => { setTimeout(() => { asked = null; }, RETRY_MS); throw e; });
        return asked;
      };
    };
    const loadNames = single('names.bin', (b) => { names = JSON.parse(text(b)); return names; });
    const loadWhole = single('overview.bin', (b) => {
      const grid = Coast.unpredict(b, overview.cols, overview.rows);
      whole = picture(overview.cols, overview.rows, (u, v) => {
        const h = grid[v * overview.cols + u];
        return h ? land(h) : SEA;
      });
    });

    // The scale that shows the whole coast, from Lindesnes to Vardø and the North Cape.
    const COAST = { x0: cellX(3.5), x1: cellX(32.5), y0: cellY(71.7), y1: cellY(57.4) };
    const smallest = (w = canvas.clientWidth, h = canvas.clientHeight) => Math.min(w / (COAST.x1 - COAST.x0), h / (COAST.y1 - COAST.y0));
    const clamp = () => {
      scale = Math.max(smallest(), Math.min(CLOSEST, scale));
      const x0 = overview.x * 16;
      const y0 = overview.y * 16;
      x = Math.max(x0, Math.min(x0 + overview.cols * 16, x));
      y = Math.max(y0, Math.min(y0 + overview.rows * 16, y));
      due = 0;
    };
    function zoom(factor, sx = canvas.clientWidth / 2, sy = canvas.clientHeight / 2) {
      const dx = sx - canvas.clientWidth / 2;
      const dy = sy - canvas.clientHeight / 2;
      const cx = x + dx / scale;
      const cy = y + dy / scale;
      scale *= factor;
      clamp();
      if (!follow) {
        x = cx - dx / scale;
        y = cy - dy / scale;
        clamp();
      }
    }

    // One tile's picture, fetched the first time it is wanted.
    function tile(kind, tx, ty) {
      if (!/[lL]/.test(coast.letter(kind, tx, ty))) return null;
      const key = `${kind}/${tx}-${ty}`;
      inView.add(key);
      const old = pictures.get(key);
      if (old) {
        pictures.delete(key); // Moves it to the end: the first ones are dropped first.
        pictures.set(key, old);
        return old;
      }
      if (asked.has(key)) return null;
      asked.add(key);
      coast.tile(kind, tx, ty).then((t) => {
        pictures.set(key, DRAW[kind](t));
        asked.delete(key);
        due = 0;
      }).catch(() => setTimeout(() => asked.delete(key), RETRY_MS));
      return null;
    }

    // The lights in view with their rhythms, the strongest first. Fetched when the view is small enough.
    const tileCells = CELLS * COARSE;
    function describe(w, h) {
      const near = coast.index.lights.filter(([tx, ty]) => Math.abs((tx + 0.5) * tileCells - x) < w / 2 / scale + tileCells / 2
        && Math.abs((ty + 0.5) * tileCells - y) < h / 2 / scale + tileCells / 2);
      if (near.length > 40) return names;
      for (const [tx, ty] of near) {
        const key = `${tx}-${ty}`;
        if (pieces.has(key)) continue;
        pieces.set(key, null);
        coast.load('lights', tx, ty).then(({ lights }) => {
          pieces.set(key, lights);
          described = [...pieces.values()].flatMap((l) => l ?? [])
            .map((l) => [l.n || '', l.lat, l.lon, Math.max(...l.s.map((s) => s.r)), l.id, Game.character(l)]).sort((a, b) => b[3] - a[3]);
          due = 0;
        }).catch(() => setTimeout(() => pieces.delete(key), RETRY_MS));
      }
      return described;
    }

    function fitFrame(w, h) {
      const xs = frame.points.map((p) => cellX(p.lon));
      const ys = frame.points.map((p) => cellY(p.lat));
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const least = (frame.least * NM) / ((40030e3 / WORLD) * Math.cos(latOf((y0 + y1) / 2) * RAD));
      follow = false;
      x = (x0 + x1) / 2;
      y = (y0 + y1) / 2;
      scale = frame.share * Math.min(w / Math.max(x1 - x0, least), h / Math.max(y1 - y0, least));
      frame = null;
      clamp();
    }

    // Drops the pictures that were used longest ago, but none that this view shows.
    function tidy() {
      for (const key of pictures.keys()) {
        if (pictures.size <= KEEP) return;
        if (!inView.has(key)) pictures.delete(key);
      }
    }

    function drawTiles(kind, cells, w, h) {
      const x0 = Math.floor((x - w / 2 / scale) / cells);
      const x1 = Math.floor((x + w / 2 / scale) / cells);
      const y0 = Math.floor((y - h / 2 / scale) / cells);
      const y1 = Math.floor((y + h / 2 / scale) / cells);
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const p = tile(kind, tx, ty);
          if (!p) continue;
          const size = cells * scale;
          // Half a pixel wider, so no line shows between two tiles.
          ctx.drawImage(p, w / 2 + (tx * cells - x) * scale, h / 2 + (ty * cells - y) * scale, size + 0.5, size + 0.5);
        }
      }
    }

    // now is in milliseconds. The chart changes slowly, so ten times a second is enough.
    function draw(now, { boat, look, fov, sight, selected, colours, hidden, pin, describing }) {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || now < due) return;
      due = now + 100;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        // A bigger chart shows the same water, larger.
        if (size) scale *= smallest(w, h) / smallest(size.w, size.h);
        size = { w, h };
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (frame) fitFrame(w, h);
      const bx = cellX(boat.lon);
      const by = cellY(boat.lat);
      if (follow && !hidden) {
        x = bx;
        y = by;
      }
      const at = (cx, cy) => [w / 2 + (cx - x) * scale, h / 2 + (cy - y) * scale];

      ctx.fillStyle = `rgb(${SEA})`;
      ctx.fillRect(0, 0, w, h);
      loadWhole().catch(() => {});
      if (whole) ctx.drawImage(whole, ...at(overview.x * 16, overview.y * 16), overview.cols * 16 * scale, overview.rows * 16 * scale);
      const fine = scale > 0.3 && (w * h) / (CELLS * scale) ** 2 <= MOST;
      inView.clear();
      if (scale > 0.1 && (scale <= 0.5 || !fine)) drawTiles('coarse', CELLS * COARSE, w, h);
      if (fine) drawTiles('fine', CELLS, w, h);
      tidy();

      // Weak lights show up as you zoom in.
      const least = scale < 0.03 ? 12 : scale < 0.08 ? 8 : scale < 0.2 ? 4 : 0;
      ctx.fillStyle = 'rgba(255,150,120,0.55)';
      const dot = (lat, lon, size) => {
        const [sx, sy] = at(cellX(lon), cellY(lat));
        if (sx > -5 && sy > -5 && sx < w + 5 && sy < h + 5) ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
      };
      if (least > 0 || !follow) {
        loadNames().catch(() => {});
        for (const [, lat, lon, range] of names) {
          if (range < least) break; // Sorted by range.
          dot(lat, lon, range >= 10 ? 2 : 1.4);
        }
      } else for (const l of coast.lights) dot(l.lat, l.lon, 1.4);
      if (!hidden) for (const s of sight) {
        const [sx, sy] = at(cellX(s.light.lon), cellY(s.light.lat));
        ctx.fillStyle = `rgb(${colours[s.sector.c]})`;
        ctx.beginPath();
        ctx.arc(sx, sy, s.light === selected ? 4 : 2, 0, 7);
        ctx.fill();
      }
      if (describing) drawNames(describe(w, h), at, w, h);
      else if (w > 400) drawNames(names, at, w, h);
      if (pin) drawPin(at(cellX(pin.lon), cellY(pin.lat)), hidden ? null : at(bx, by));
      drawScale(w, h);
      boatAt = hidden ? null : at(bx, by);
      if (hidden) return;

      const [px, py] = boatAt;
      const mid = (boat.heading + look - 90) * RAD;
      const half = (fov / 2) * RAD;
      ctx.fillStyle = 'rgba(255,190,160,0.13)';
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.arc(px, py, Math.min(w * 0.3, 90) * Math.min(1, 0.25 + scale * 3), mid - half, mid + half);
      ctx.fill();
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(boat.heading * RAD);
      ctx.fillStyle = '#ffe3d8';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(4, 5);
      ctx.lineTo(-4, 5);
      ctx.fill();
      ctx.restore();
    }

    // Where you think you are, and the way from there to the truth when it is known.
    function drawPin([sx, sy], truth) {
      ctx.strokeStyle = '#ffd9cc';
      ctx.lineWidth = 1.5;
      if (truth) {
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(...truth);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, 7);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.moveTo(sx + dx * 3, sy + dy * 3);
        ctx.lineTo(sx + dx * 12, sy + dy * 12);
      }
      ctx.stroke();
    }

    function drawNames(names, at, w, h) {
      const placed = [];
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      const most = w > 400 ? 40 : 14;
      for (const [name, lat, lon, , , character] of names) {
        if (placed.length > most) break;
        const [sx, sy] = at(cellX(lon), cellY(lat));
        if (sx < 0 || sy < 12 || sx > w - 40 || sy > h - 60) continue;
        const lines = [[name, '#ff9b80'], [character, '#cf7760']].filter(([text]) => text);
        const width = Math.max(...lines.map(([text]) => ctx.measureText(text).width)) + 14;
        const tall = lines.length * 14 + 2;
        if (placed.some((p) => sx < p.x + p.w && sx + width > p.x && sy < p.y + p.tall && p.y < sy + tall)) continue;
        placed.push({ x: sx, y: sy, w: width, tall });
        lines.forEach(([text, colour], i) => {
          ctx.fillStyle = colour;
          ctx.fillText(text, sx + 6, sy + 4 + i * 14);
        });
      }
    }

    function drawScale(w, h) {
      const cellM = (40030e3 / WORLD) * Math.cos(latOf(y) * RAD);
      const nm = [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1].find((n) => ((n * NM) / cellM) * scale < w * 0.35) ?? 0.1;
      const length = ((nm * NM) / cellM) * scale;
      ctx.strokeStyle = '#cf7760';
      ctx.fillStyle = '#ff9b80';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(8.5, h - 12);
      ctx.lineTo(8.5, h - 7.5);
      ctx.lineTo(8.5 + length, h - 7.5);
      ctx.lineTo(8.5 + length, h - 12);
      ctx.stroke();
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`${nm} nm`, 12, h - 12);
    }

    // ---------- moving it ----------

    const fingers = new Map();
    let moved = false;
    let carrying = false; // the boat, not the chart
    const placeAt = (e) => ({
      lat: latOf(y + (e.offsetY - canvas.clientHeight / 2) / scale),
      lon: lonOf(x + (e.offsetX - canvas.clientWidth / 2) / scale),
    });
    const onBoat = (e) => boatAt && Math.hypot(e.offsetX - boatAt[0], e.offsetY - boatAt[1]) < (e.pointerType === 'touch' ? 24 : 12);
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      moved = fingers.size > 0; // Two fingers never mean a click.
      carrying = !moved && onBoat(e);
      fingers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    });
    canvas.addEventListener('pointermove', (e) => {
      const f = fingers.get(e.pointerId);
      if (!f) {
        canvas.style.cursor = onBoat(e) ? 'grab' : '';
        return;
      }
      const dx = e.offsetX - f.x;
      const dy = e.offsetY - f.y;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      follow = false;
      if (carrying) {
        due = 0;
        onCarry(placeAt(e));
        return;
      }
      const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const before = Math.hypot(f.x - other.x, f.y - other.y) || 1;
        zoom(Math.hypot(e.offsetX - other.x, e.offsetY - other.y) / before, other.x, other.y);
      } else {
        x -= dx / scale;
        y -= dy / scale;
        clamp();
      }
      f.x = e.offsetX;
      f.y = e.offsetY;
    });
    canvas.addEventListener('pointerup', (e) => {
      const only = fingers.size === 1;
      if (!fingers.delete(e.pointerId) || moved || !only) return;
      onPick(placeAt(e));
    });
    canvas.addEventListener('pointercancel', (e) => fingers.delete(e.pointerId));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoom(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY);
    }, { passive: false });

    return {
      draw,
      zoom,
      get scale() { return scale; },
      loadNames,
      // Shows these places, in this share of the chart, and at least so many nautical miles.
      fit(points, share, least = 0) { frame = { points, share, least }; due = 0; },
      toBoat() {
        frame = null;
        follow = true;
        scale = Math.max(scale, 0.35);
        due = 0;
      },
      wholeCoast() {
        frame = null;
        follow = false;
        scale = 0;
        x = (COAST.x0 + COAST.x1) / 2;
        y = (COAST.y0 + COAST.y1) / 2;
        clamp();
      },
    };
  }

  globalThis.Chart = { create };
})();

// "Where am I?": you wake up in the boat somewhere on the coast, on a dark night, and find
// the place in the chart from the lights and the stars. src/main.js calls begin() once.
// Everything above begin() is without DOM, for the tests.
(() => {
  const { NM } = Fyr;
  const EYE = 3;
  const CLEAR = 20; // nautical miles of visibility when a spot is chosen
  const STRETCH = 60; // half the side of the chart you get to search on, in nautical miles
  const DARK = -15; // height of the sun

  // How the chart describes a light, for example "Fl(2) WRG 30s". Its sectors share a rhythm.
  function character(light) {
    const rhythms = new Map();
    for (const s of light.s) {
      const key = [s.ch, s.g ? `(${s.g})` : ''].join('');
      const about = rhythms.get(`${key} ${s.p}`) ?? { key, p: s.p, colours: new Set() };
      about.colours.add(s.c);
      rhythms.set(`${key} ${s.p}`, about);
    }
    return [...rhythms.values()]
      .map(({ key, p, colours }) => `${key} ${[...'wrgy'].filter((c) => colours.has(c)).join('').toUpperCase()}${p ? ` ${p}s` : ''}`)
      .join(', ');
  }

  // A moment in the coming year when it is dark there.
  function pickNight(p, now, random = Math.random) {
    for (;;) {
      const ms = Sky.noon(Sky.nightOf(now + random() * 365 * 864e5)) + (5 + random() * 14) * 36e5;
      if (Sky.at(ms, p.lat, p.lon).sun.geometric < DARK) return ms;
    }
  }

  // The lights that can be told from others: they have a name and a rhythm.
  const telling = (sight) => sight.filter((s) => s.light.n && s.sector.p && !s.sector.k);

  // Open water near one of the bigger lights, with enough in sight to work it out. `names` is the list
  // of the chart: [name, lat, lon, range, id]. Null when chance is against us, or the connection.
  async function findSpot(coast, names, random = Math.random) {
    const big = names.filter(([, , , range]) => range >= 6);
    for (let i = 0; i < 40; i++) {
      const [, lat, lon] = big[Math.floor(random() * big.length)];
      const p = Fyr.move({ lat, lon }, random() * 360, (0.7 + random() * 5) * NM);
      if (await coast.look(p).catch(() => 'unknown') !== 'sea') continue;
      await coast.near(p);
      if (coast.missing) continue;
      const sight = Fyr.lightsInSight(p, EYE, CLEAR, coast.lights, coast);
      if (sight.length >= 5 && telling(sight).length >= 3) return { ...p, heading: telling(sight)[0].bearing };
    }
    return null;
  }

  const verdict = (nm) => (nm < 1 ? 'Spot on!' : nm < 5 ? 'Very close.' : nm < 20 ? 'Not bad.'
    : nm < 100 ? 'The right part of the coast, at least.' : 'A long way off.');

  // ---------- the page ----------

  const $ = (id) => document.getElementById(id);
  let app;
  let round = null; // { whole, pin, hints, told, over }
  let busy = false;

  const hiding = () => Boolean(round && !round.over);

  function tell(text) { $('gameText').textContent = text; }

  function show() {
    $('game').hidden = !round;
    document.body.classList.toggle('playing', Boolean(round));
    document.body.classList.toggle('hiding', hiding());
    $('where').setAttribute('aria-pressed', String(Boolean(round)));
    if (!round) return;
    for (const id of ['guess', 'hint', 'giveUp']) $(id).hidden = round.over;
    for (const id of ['again', 'level', 'close']) $(id).hidden = !round.over;
    $('guess').disabled = !round.pin;
    $('level').textContent = round.whole ? 'Easier: a stretch of it' : 'Harder: the whole coast';
  }

  async function start(whole) {
    if (busy) return;
    busy = true;
    app.travel(true);
    app.say('You fall asleep in the boat.', 60);
    try {
      const spot = await findSpot(app.coast, await app.chart.loadNames());
      if (!spot) throw new Error('no spot');
      round = { whole, pin: null, hints: 0, told: new Set(), over: false };
      app.wake(spot, pickNight(spot, Date.now()));
      if (whole) app.chart.wholeCoast();
      else {
        // Somewhere in the chart, and not in the middle.
        const middle = Fyr.move(spot, Math.random() * 360, Math.sqrt(Math.random()) * STRETCH * 0.75 * NM);
        app.chart.fit([Fyr.move(middle, 315, STRETCH * Math.SQRT2 * NM), Fyr.move(middle, 135, STRETCH * Math.SQRT2 * NM)], 1);
      }
      app.say('');
      tell(`You wake up in the boat, somewhere on ${whole ? 'the Norwegian coast' : 'the stretch of coast in the chart'}. Which lights do you see? `
        + 'Click one for its rhythm, find it in the chart, and click the chart where you think you are.');
    } catch (e) {
      console.warn('No game:', e.message);
      app.say('The chart did not load. Check the connection, and try again.');
    }
    app.travel(false);
    busy = false;
    show();
  }

  function pin(p) {
    round.pin = p;
    show();
  }

  // First the latitude, from the star that every sailor knows. Then the lights, the clearest first.
  function hint() {
    round.hints++;
    if (round.hints === 1) {
      const star = SkyView.find('Polaris');
      app.lookAt(star.az, star.up, 'Polaris');
      tell(`The North Star stands ${star.alt.toFixed(1)}° up${star.seen ? '' : ', behind the haze'}. Your latitude is the same, give or take a degree.`);
      return;
    }
    const s = telling(app.sight).find((v) => !round.told.has(v.light));
    if (!s) {
      tell('That is all I can tell you. Click the chart where you think you are.');
      return;
    }
    round.told.add(s.light);
    app.lookAt(s.bearing, 0, null, s.light);
    tell(`The light in ${bearing(s.bearing)} is ${s.light.n}.`);
  }
  const bearing = (d) => `${String(Math.round(d) % 360).padStart(3, '0')}°`;

  function end(gaveUp) {
    round.over = true;
    Controls.openChart();
    // A big light, and not far away.
    const known = (s) => s.sector.r - s.dist / NM;
    const near = telling(app.sight).sort((a, b) => known(b) - known(a))[0];
    const place = near ? `You are off ${near.light.n}.` : 'There you are.';
    if (gaveUp) {
      round.pin = null;
      tell(place);
      app.chart.fit([Fyr.move(app.boat, 315, 12 * NM), Fyr.move(app.boat, 135, 12 * NM)], 1);
    } else {
      const nm = Fyr.bearingDistance(app.boat, round.pin).dist / NM;
      const help = round.hints ? `, with ${round.hints === 1 ? 'one hint' : `${round.hints} hints`}` : ', without a hint';
      tell(`${verdict(nm)} ${nm < 10 ? nm.toFixed(1) : Math.round(nm)} nautical miles off${help}. ${place}`);
      app.chart.fit([app.boat, round.pin], 0.6, 6);
    }
    show();
  }

  function leave() {
    round = null;
    show();
  }

  globalThis.Game = {
    character, pickNight, findSpot, telling, verdict,
    get hiding() { return hiding(); }, // must the page keep names and places to itself?
    get playing() { return Boolean(round); },
    get pin() { return round?.pin ?? null; },
    get told() { return round?.told; },
    place: pin,
    leave,
    begin(theApp) {
      app = theApp;
      $('where').addEventListener('click', () => { if (!round) start(false); });
      $('guess').addEventListener('click', () => end(false));
      $('giveUp').addEventListener('click', () => end(true));
      $('hint').addEventListener('click', hint);
      $('again').addEventListener('click', () => start(round.whole));
      $('level').addEventListener('click', () => start(!round.whole));
      $('close').addEventListener('click', leave);
    },
  };
})();

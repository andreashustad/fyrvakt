// The sound around the boat, played with Web Audio: water against a wooden hull, a soft swell,
// an engine, and a distant foghorn when it is thick. The water is two loops from data/sound,
// see tools/build_sound.mjs. Nothing is fetched or played until the visitor turns it on.
(() => {
  const between = (a, b) => a + Math.random() * (b - a);
  // Seconds in one round of each loop. The files hold a little more, so that a round can start anywhere near the
  // front: how much silence an mp3 begins with differs. The lengths do not fit together, so nothing seems to repeat.
  const ROUND = { boat: 90, swell: 41 };
  const INTO = 0.25;
  const SWELL = 0.17; // soft, far below the water at the hull

  // Builds the instruments in an audio context. `play(t, state)` is called now and then and
  // plans the sounds of the next moments, so it also works in an OfflineAudioContext.
  function orchestra(ctx, water) {
    const master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    // Only for the rare peak: as it comes from the browser it would press every wave flat.
    limiter.threshold.value = -6;
    limiter.knee.value = 4;
    master.gain.value = 0;
    master.connect(limiter).connect(ctx.destination);

    const gain = (value, to = master) => { const g = ctx.createGain(); g.gain.value = value; g.connect(to); return g; };
    const filter = (type, frequency, q, to) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = frequency;
      f.Q.value = q;
      f.connect(to);
      return f;
    };
    const loop = (name) => {
      const s = ctx.createBufferSource();
      const g = gain(0);
      s.buffer = water[name];
      s.loop = true;
      s.loopStart = INTO;
      s.loopEnd = INTO + ROUND[name];
      s.connect(g);
      s.start(0, INTO + Math.random() * ROUND[name]);
      return { rate: s.playbackRate, loud: g.gain };
    };
    const boat = loop('boat');
    const swell = loop('swell');

    // A small diesel: a low tone that thumps.
    const engine = gain(0);
    const engineTone = filter('lowpass', 160, 0.7, engine);
    const thump = gain(0.6, engineTone);
    const hum = ctx.createOscillator();
    const knock = ctx.createOscillator();
    const depth = gain(0.4, thump.gain);
    hum.type = 'sawtooth';
    knock.type = 'triangle';
    hum.connect(thump);
    knock.connect(depth);
    hum.start();
    knock.start();

    // Far away over water: the horn comes with a long, dull echo.
    const far = ctx.createConvolver();
    const echo = ctx.createBuffer(2, 3.5 * ctx.sampleRate, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const data = echo.getChannelData(c);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp((-4.5 * i) / data.length);
    }
    far.buffer = echo;
    const horn = gain(0.5);
    far.connect(filter('lowpass', 500, 0.3, horn));

    // Four seconds of low tone that sags at the end, as compressed air runs out.
    function blow(t) {
      const g = gain(0, far);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.1, t + 0.5);
      g.gain.setValueAtTime(0.1, t + 3.4);
      g.gain.linearRampToValueAtTime(0, t + 4);
      const f = filter('lowpass', 420, 0.5, g);
      for (const pitch of [123, 124.2]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(pitch, 0);
        o.frequency.setValueAtTime(pitch, t + 3.3);
        o.frequency.linearRampToValueAtTime(pitch * 0.82, t + 4);
        o.connect(f);
        o.start(t);
        o.stop(t + 4);
      }
    }

    let nextHorn = null;

    function play(t, { speed, visibility }) {
      // Under way the waves meet the hull faster, and more water rushes by.
      const pace = Math.min(speed, 40) / 40;
      boat.loud.setTargetAtTime(1.2 + 0.5 * pace, t, 1.5);
      boat.rate.setTargetAtTime(1 + 0.35 * pace, t, 1.5);
      swell.loud.setTargetAtTime(SWELL * (1 + 3 * pace), t, 1.5);
      swell.rate.setTargetAtTime(1 + 0.5 * pace, t, 1.5);
      // Foghorns start when it is thick, here from 3 nautical miles.
      if (visibility > 3) nextHorn = null;
      else if (nextHorn === null) nextHorn = t + between(4, 12);
      else if (t >= nextHorn) {
        blow(t + 0.05);
        nextHorn = t + between(40, 75);
      }
      const running = speed > 0 ? 1 : 0;
      const pitch = 27 + speed * 0.75;
      engine.gain.setTargetAtTime(running * (0.1 + speed * 0.0008), t, running ? 0.8 : 0.5);
      engineTone.frequency.setTargetAtTime(230 + speed * 4, t, 1);
      hum.frequency.setTargetAtTime(pitch, t, 1.1);
      knock.frequency.setTargetAtTime(pitch / 4, t, 1.1);
    }
    return { play, master };
  }

  let ctx = null;
  let band = null;
  let on = false;
  let volume = 0.6;
  let paused = false;
  let resting = 0;

  async function fetchLoop(name) {
    const r = await fetch(`data/sound/${name}.mp3`);
    if (!r.ok) throw new Error(`${name}.mp3: ${r.status}`);
    return ctx.decodeAudioData(await r.arrayBuffer());
  }

  // Fade before stopping: a cut in the middle of a wave would click.
  function apply() {
    if (!ctx) return;
    const sounding = on && !paused && !document.hidden;
    clearTimeout(resting);
    if (sounding) ctx.resume();
    if (!band) return; // still on its way
    band.master.gain.setTargetAtTime(sounding ? volume ** 2 * 1.3 : 0, ctx.currentTime, sounding ? 0.4 : 0.06);
    if (!sounding) resting = setTimeout(() => ctx.suspend(), 400);
  }

  globalThis.document?.addEventListener('visibilitychange', apply);

  globalThis.Sound = {
    orchestra,
    get on() { return on; },
    get state() { return ctx?.state ?? 'none'; },
    // Must be called from a click or a key press: browsers allow no sound before that.
    // Fails when the water cannot be fetched. Then the sound is off, and the next try starts afresh.
    async turn(value) {
      on = value;
      if (!on || ctx) { apply(); return; }
      ctx = new AudioContext({ latencyHint: 'playback' });
      apply();
      try {
        const [boat, swell] = await Promise.all(Object.keys(ROUND).map(fetchLoop));
        band = orchestra(ctx, { boat, swell });
        apply();
      } catch (e) {
        on = false;
        ctx.close();
        ctx = null;
        throw e;
      }
    },
    setVolume(value) { volume = value; apply(); },
    tick(state) {
      if (state.paused !== paused) { paused = state.paused; apply(); }
      if (band && ctx.state === 'running') band.play(ctx.currentTime, state);
    },
  };
})();

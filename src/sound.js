// The sound around the boat, played with Web Audio: sea, small waves against the hull,
// wind, a soft engine, and a distant foghorn when it is thick. The water itself is made in
// water.js. Nothing plays until the visitor turns it on.
(() => {
  const between = (a, b) => a + Math.random() * (b - a);
  const AHEAD = 1.5; // seconds planned at a time; play() comes twice a second

  // Builds the instruments in an audio context. `play(t, state)` is called now and then and
  // plans the sounds of the next moments, so it also works in an OfflineAudioContext.
  function orchestra(ctx, water = Water.all()) {
    const master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    // Only for the rare peak: as it comes from the browser it would press every wave flat.
    limiter.threshold.value = -6;
    limiter.knee.value = 4;
    master.gain.value = 0;
    master.connect(limiter).connect(ctx.destination);

    const recording = (...sides) => {
      const buffer = ctx.createBuffer(sides.length, sides[0].length, Water.RATE);
      sides.forEach((data, side) => buffer.copyToChannel(data, side));
      return buffer;
    };
    const laps = water.laps.map((data) => recording(data));
    const gurgles = water.gurgles.map((data) => recording(data));

    const gain = (value, to = master) => { const g = ctx.createGain(); g.gain.value = value; g.connect(to); return g; };
    const filter = (type, frequency, q, to) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = frequency;
      f.Q.value = q;
      f.connect(to);
      return f;
    };
    const loop = (buffer, to) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.loop = true;
      s.connect(to);
      s.start(0, Math.random() * buffer.duration);
    };

    const sea = gain(0.3);
    const seaTone = filter('lowpass', 2500, 0.3, sea); // a wave that comes near sounds brighter
    loop(recording(...water.sea), seaTone);
    const wash = gain(0); // water along the hull, when the boat moves
    const surge = gain(0.4, wash); // it rushes when the bow meets a wave
    loop(recording(...water.wash), surge);
    const wind = gain(0.03);
    loop(recording(...water.wind), wind);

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

    // Any of the recordings, a little higher or lower each time, from one place around the boat.
    function once(buffers, t, loud, pan) {
      const s = ctx.createBufferSource();
      const side = ctx.createStereoPanner();
      s.buffer = buffers[Math.floor(Math.random() * buffers.length)];
      s.playbackRate.value = between(0.8, 1.2);
      side.pan.value = pan;
      side.connect(master);
      s.connect(gain(loud, side));
      s.start(t);
      s.onended = () => side.disconnect();
    }

    // One wave passes: the sea swells and falls, and a high wave slaps the hull on its way.
    function wave(t, height, length) {
      sea.gain.setTargetAtTime(0.5 + 1.1 * height, t, length * 0.22);
      sea.gain.setTargetAtTime(0.45, t + length * 0.5, length * 0.25);
      seaTone.frequency.setTargetAtTime(1900 + 2400 * height, t, length * 0.22);
      seaTone.frequency.setTargetAtTime(1900, t + length * 0.5, length * 0.3);
      surge.gain.setTargetAtTime(0.3 + height, t, length * 0.1);
      surge.gain.setTargetAtTime(0.25, t + length * 0.4, length * 0.2);
      const from = Math.random() < 0.5 ? -1 : 1;
      if (Math.random() < 0.35 + height) once(laps, t + length * between(0.1, 0.35), 0.3 + 1.6 * height ** 1.5, from * between(0.2, 0.7));
      if (Math.random() < height * 0.7) once(laps, t + length * between(0.4, 0.7), 0.2 + 0.9 * height, -from * between(0, 0.6));
      if (Math.random() < 0.18) once(gurgles, t + length * between(0.4, 0.9), between(0.08, 0.3), between(-0.4, 0.4));
    }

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

    let nextWave = 0;
    let nextGust = 0;
    let nextHorn = null;
    // Waves come in groups: some high ones after each other, then a calm.
    let group = Math.random();

    function play(t, { speed, visibility }) {
      if (nextWave < t) nextWave = t + 0.05;
      while (nextWave < t + AHEAD) {
        const length = between(2.2, 4) / (1 + speed / 25);
        group += between(0.1, 0.22);
        wave(nextWave, (0.5 - 0.5 * Math.cos(2 * Math.PI * group)) * between(0.5, 1), length);
        nextWave += length;
      }
      if (t >= nextGust) {
        wind.gain.setTargetAtTime(between(0.03, 0.16), t, 3.5);
        nextGust = t + between(5, 12);
      }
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
      wash.gain.setTargetAtTime(Math.min(speed, 40) * 0.035, t, 1.5);
    }
    return { play, master };
  }

  let ctx = null;
  let band = null;
  let on = false;
  let volume = 0.6;
  let paused = false;
  let resting = 0;

  // Fade before stopping: a cut in the middle of a wave would click.
  function apply() {
    if (!ctx) return;
    const sounding = on && !paused && !document.hidden;
    clearTimeout(resting);
    if (sounding) ctx.resume();
    if (!band) return; // still being made
    band.master.gain.setTargetAtTime(sounding ? volume ** 2 * 1.3 : 0, ctx.currentTime, sounding ? 0.4 : 0.06);
    if (!sounding) resting = setTimeout(() => ctx.suspend(), 400);
  }

  globalThis.document?.addEventListener('visibilitychange', apply);

  globalThis.Sound = {
    orchestra,
    get on() { return on; },
    get state() { return ctx?.state ?? 'none'; },
    // Must be called from a click or a key press: browsers allow no sound before that.
    turn(value) {
      on = value;
      if (on && !ctx) {
        ctx = new AudioContext({ latencyHint: 'playback' });
        // The water takes a second or two to make, so a worker does it while the picture goes on.
        const maker = new Worker('src/water.js');
        const start = (water) => { maker.terminate(); band = orchestra(ctx, water); apply(); };
        maker.onmessage = ({ data }) => start(data);
        maker.onerror = () => start();
      }
      apply();
    },
    setVolume(value) { volume = value; apply(); },
    tick(state) {
      if (state.paused !== paused) { paused = state.paused; apply(); }
      if (band && ctx.state === 'running') band.play(ctx.currentTime, state);
    },
  };
})();

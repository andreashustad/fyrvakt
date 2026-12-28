// The sound around the boat, made with Web Audio alone: sea, small waves against the hull,
// wind, a soft engine, and a distant foghorn when it is thick. Nothing plays until the
// visitor turns it on.
(() => {
  const between = (a, b) => a + Math.random() * (b - a);

  // Builds the instruments in an audio context. `play(t, state)` is called now and then and
  // plans the sounds of the next moments, so it also works in an OfflineAudioContext.
  function orchestra(ctx) {
    const master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    master.gain.value = 0;
    master.connect(limiter).connect(ctx.destination);

    // Two lengths of noise that do not fit together, so that no loop is heard.
    const noise = (seconds, brown) => {
      const buffer = ctx.createBuffer(1, seconds * ctx.sampleRate, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < data.length; i++) {
        const white = Math.random() * 2 - 1;
        last = brown ? (last + 0.02 * white) / 1.02 : white;
        data[i] = brown ? last * 3.2 : white;
      }
      return buffer;
    };
    const deep = noise(11, true);
    const hiss = noise(7, false);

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
    loop(deep, filter('lowpass', 420, 0.3, sea));
    const wash = gain(0); // water along the hull, when the boat moves
    loop(hiss, filter('bandpass', 900, 0.4, wash));
    const wind = gain(0.03);
    const windTone = filter('bandpass', 420, 0.9, wind);
    loop(hiss, windTone);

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

    // A wave slaps the hull: a burst of noise that falls in tone, and under it a hollow clop.
    function slap(t) {
      const loud = between(0.05, 0.16);
      const length = between(0.5, 1.4);
      const side = ctx.createStereoPanner();
      side.pan.value = between(-0.7, 0.7);
      side.connect(master);
      const g = gain(0, side);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(loud, t + between(0.05, 0.2));
      g.gain.exponentialRampToValueAtTime(0.0005, t + length);
      const f = filter('bandpass', 700, 0.8, g);
      f.frequency.setValueAtTime(between(600, 1100), t);
      f.frequency.exponentialRampToValueAtTime(260, t + length);
      const s = ctx.createBufferSource();
      s.buffer = hiss;
      s.connect(f);
      s.start(t, between(0, 5), length);
      s.onended = () => side.disconnect();
      const o = ctx.createOscillator();
      const og = gain(0, side);
      o.frequency.setValueAtTime(between(105, 150), t);
      o.frequency.exponentialRampToValueAtTime(62, t + 0.22);
      og.gain.setValueAtTime(loud * 0.8, t);
      og.gain.exponentialRampToValueAtTime(0.0005, t + 0.3);
      o.connect(og);
      o.start(t);
      o.stop(t + 0.32);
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

    let nextSlap = 0;
    let nextSwell = 0;
    let nextGust = 0;
    let nextHorn = null;

    function play(t, { speed, visibility }) {
      if (t >= nextSlap) {
        slap(t + 0.05);
        nextSlap = t + between(1.2, 4.5) / (1 + speed / 25);
      }
      if (t >= nextSwell) {
        sea.gain.setTargetAtTime(between(0.2, 0.42), t, 1.8);
        nextSwell = t + between(3, 7);
      }
      if (t >= nextGust) {
        wind.gain.setTargetAtTime(between(0.012, 0.075), t, 3.5);
        windTone.frequency.setTargetAtTime(between(280, 640), t, 4);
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
      wash.gain.setTargetAtTime(Math.min(speed, 60) * 0.0016, t, 1.5);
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
    band.master.gain.setTargetAtTime(sounding ? volume ** 2 * 1.6 : 0, ctx.currentTime, sounding ? 0.4 : 0.06);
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
        band = orchestra(ctx);
      }
      apply();
    },
    setVolume(value) { volume = value; apply(); },
    tick(state) {
      if (state.paused !== paused) { paused = state.paused; apply(); }
      if (ctx?.state === 'running') band.play(ctx.currentTime, state);
    },
  };
})();

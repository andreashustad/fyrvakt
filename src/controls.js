// The controls for time and sound, and the arrangement on small screens.
// src/main.js calls begin() once and tick() twice a second.
(() => {
  const $ = (id) => document.getElementById(id);
  const SMALL = matchMedia('(max-width: 700px), (max-height: 500px)');
  const STEP = 5; // minutes on the hour slider

  const show = (options) => new Intl.DateTimeFormat('en-GB', { timeZone: Sky.NORWAY, hour: '2-digit', minute: '2-digit', ...options });
  const hourAndMinute = show({});
  const full = show({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const short = show({ weekday: 'short', day: 'numeric', month: 'short' });

  // Null when the sky is that of the present moment. Otherwise the chosen time, and what
  // the clock of the page showed then: the night goes on from there at its real speed.
  let chosen = null;
  let changed = () => {};
  let clock = 0;

  const time = () => (chosen ? chosen.ms + (clock - chosen.clock) * 1000 : Date.now());

  function choose(ms) {
    chosen = ms === null ? null : { ms, clock };
    showTime();
    changed();
  }

  function showTime() {
    const ms = time();
    $('timeLabel').textContent = chosen ? 'Chosen time' : 'Time now';
    $('time').textContent = (SMALL.matches ? short : full).format(ms).replace(/,/g, '');
    $('now').setAttribute('aria-pressed', String(!chosen));
    const night = Sky.nightOf(ms);
    if (document.activeElement !== $('night')) $('night').value = night;
    $('hour').value = Math.floor((ms - Sky.noon(night)) / 6e4 / STEP) * STEP;
    $('hour').setAttribute('aria-valuetext', hourAndMinute.format(ms));
    $('hourValue').textContent = hourAndMinute.format(ms);
  }

  function pick() {
    const date = $('night').value;
    // A date being typed passes through the year 0002, and the planets are good to 2050.
    if (!date || !$('night').validity.valid) return;
    choose(Sky.noon(date) + $('hour').value * 6e4);
  }
  $('night').addEventListener('change', pick);
  $('hour').addEventListener('input', pick);
  $('now').addEventListener('click', () => {
    choose(null);
    $('message').textContent = ''; // it may still say that we started at midnight
  });

  // ---------- sound ----------

  const SILENT = 'The sound could not be fetched. Press Sound to try again.';
  function turnSound(on) {
    $('sound').setAttribute('aria-pressed', String(on));
    if ($('message').textContent === SILENT) $('message').textContent = '';
    Sound.turn(on).catch((e) => {
      console.warn('No sound:', e.message);
      $('sound').setAttribute('aria-pressed', 'false');
      $('message').textContent = SILENT;
    });
  }
  // Whoever pulls up the volume wants to hear something. On release, because browsers start sound only after a tap.
  $('volume').addEventListener('change', (e) => { if (Number(e.target.value) > 0) turnSound(true); });
  $('sound').addEventListener('click', () => {
    turnSound(!Sound.on);
  });
  $('volume').addEventListener('input', (e) => Sound.setVolume(e.target.value / 100));
  Sound.setVolume($('volume').value / 100);

  // ---------- small screens: one panel at a time ----------

  const isOpen = (id) => ['aria-pressed', 'aria-expanded'].some((a) => $(id).getAttribute(a) === 'true');

  function toggleMore() {
    $('more').setAttribute('aria-expanded', String(!isOpen('more')));
    $('helm').toggleAttribute('data-open');
  }

  function arrange() {
    $('more').addEventListener('click', toggleMore);
    const panels = ['list', 'map', 'more'];
    for (const id of panels) {
      $(id).addEventListener('click', () => {
        if (!SMALL.matches || !isOpen(id)) return;
        for (const other of panels) if (other !== id && isOpen(other)) $(other).click();
      });
    }
    $('view').addEventListener('pointerdown', () => { if (isOpen('more')) toggleMore(); });
    addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !isOpen('more') || $('about').open) return;
      toggleMore();
      if (SMALL.matches) $('more').focus();
    });
    if (SMALL.matches && isOpen('map')) $('map').click();
  }

  globalThis.Controls = {
    time,
    choose,
    // For the game. A small screen has no room for these and the view, so there the visitor opens them.
    openChart() { if (!isOpen('map')) $('map').click(); },
    openPanels() { for (const id of ['list', 'map']) if (isOpen(id) === SMALL.matches) $(id).click(); },
    // Returns what to tell the visitor, if anything.
    begin(boat, now, onChange) {
      clock = now;
      changed = onChange;
      arrange();
      const start = Sky.startTime(Date.now(), boat.lat, boat.lon);
      if (start <= Date.now()) return '';
      choose(start);
      return `It is day in Norway now, so you start at the coming midnight. Now${SMALL.matches ? ', under More,' : ''} takes you to the present.`;
    },
    tick(now, state) {
      clock = now;
      showTime();
      SkyView.update(time(), state.boat, state.visibility);
      $('skyNow').textContent = SkyView.describe();
      Sound.tick(state);
    },
  };
})();

'use strict';

/* ------------------------------------------------------------------
   Model: how fast do blocks break and money come in, for given levels?
   Uses the same config.js and mountain.js as the game, so it never goes stale.
   ------------------------------------------------------------------ */

// Which mountain: ?map=small, medium or large
useMountain(new URLSearchParams(globalThis.location?.search).get('map'));

const MODEL = (() => {
  const SPLASH_TARGETS = 4;    // of the 8 neighbours, on average this many are still solid rock
  const DRONE_FLIGHT = 0.4;    // flying to the next block costs a drone this many shots (measured over a whole mountain)
  const SEEKER_FLIGHT = 0.7;   // the same for seekers, which fly further because they ignore the way

  const layers = LAYERS.map(l => ({ ...l, count: 0, ores: ORES.map(() => 0) }));
  MOUNTAIN.origin.forEach((o, i) => {
    if (!o) return;
    layers[o - 1].count++;
    if (MOUNTAIN.ore[i]) layers[o - 1].ores[MOUNTAIN.ore[i] - 1]++;
  });
  for (const l of layers) {
    l.oreShare = l.ores.reduce((a, n) => a + n, 0) / l.count;
    // What the layer consists of: plain rock and each ore, with its share
    l.kinds = [{ share: 1 - l.oreShare, hp: l.hp, value: l.value }, ...ORES.map((o, k) => ({ share: l.ores[k] / l.count, hp: l.hp * o.hp, value: l.value * o.value }))].filter(k => k.share);
    l.meanValue = l.kinds.reduce((a, k) => a + k.share * k.value, 0);
    l.totalValue = l.count * l.meanValue;
  }

  const hits = (hp, power) => Math.ceil(hp / power - 1e-9);
  const statsOf = level => Object.fromEntries(UPGRADES.map(u => [u.id, valueOf(u, level[u.id])]));
  const noLevels = () => Object.fromEntries(UPGRADES.map(u => [u.id, 0]));
  const powerOf = S => S.hitDamage * S.toolPower;
  const multOf = (S, players) =>
    S.valueMult * (1 + S.luck * (CONFIG.luckMultiplier - 1)) * (players > 1 ? 1 + S.teamBonus : 1);

  // Average over plain and ore blocks of a layer. rate(hp) = blocks per second.
  const mean = (l, rate) => 1 / l.kinds.reduce((a, k) => a + k.share / rate(k.hp), 0);

  // Blocks per second of one player who never stops
  const playerRate = (S, l) => mean(l, hp => {
    const power = powerOf(S);
    const perHit = 1 / hits(hp, power) + (S.splash ? SPLASH_TARGETS / hits(hp, power * S.splash) : 0);
    return Math.min(S.hitRate * perHit, S.moveSpeed * (S.splash ? 3 : 1)) * Math.max(1, S.laser);   // the laser drill is that much faster
  });
  // Blocks per second of all drones together
  const droneRate = (S, l, flight = DRONE_FLIGHT) => S.droneCount
    ? mean(l, hp => S.droneCount * S.droneSpeed / (hits(hp, powerOf(S) * S.dronePower) + flight)) : 0;

  /* Who works where: players take the layer that pays best per second. Drones take the
     outermost layer that is left. With droneSense that share of them digs pits down to
     the layer that pays best per shot, so it breaks as many blocks in each layer on the way. Returns rates per layer and the income. */
  function work(S, left, { players, pace }) {
    const mult = multOf(S, players), rates = layers.map(() => 0);
    const outer = left.findIndex(n => n > 0);
    const seekers = S.droneCount ? Math.ceil(S.droneSense * S.droneCount - 1e-9) / S.droneCount : 0;
    let best = -1, most = 0;
    layers.forEach((l, i) => {
      const pay = left[i] > 0 ? playerRate(S, l) * l.meanValue : 0;
      if (pay > most) { most = pay; best = i; }
    });
    if (outer < 0) return { rates, income: 0, best, outer };
    rates[best] += players * pace * playerRate(S, layers[best]);
    rates[outer] += (1 - seekers) * droneRate(S, layers[outer]);
    if (seekers) {
      const pay = layers.map((l, i) => left[i] > 0 ? droneRate(S, l, 0) * l.meanValue : 0), deepest = pay.indexOf(Math.max(...pay));
      const pit = layers.map((l, i) => i).filter(i => i <= deepest && left[i] > 0);
      const each = seekers / pit.reduce((a, i) => a + 1 / droneRate(S, layers[i], SEEKER_FLIGHT), 0);
      for (const i of pit) rates[i] += each;
    }
    return { rates, best, outer, income: rates.reduce((a, r, i) => a + r * layers[i].meanValue, 0) * mult };
  }

  /* Plays a whole run. Always buys what pays off fastest: saving up for it plus earning
     it back. Damage often needs several levels until a block takes one hit less, so up
     to 6 levels of the same upgrade count as one purchase.
     Options: players, pace (1 = never stops), level, left, money (to start mid-game). */
  function simulate(options) {
    const level = { ...noLevels(), ...options.level }, left = options.left ? [...options.left] : layers.map(l => l.count);
    const buys = [], samples = [], done = layers.map(() => null);
    let t = 0, money = options.money || 0, guard = 0;

    const choose = now => {
      let best = null, score = Infinity;
      for (const u of UPGRADES) {
        if (level[u.id] >= u.max || (u.needs && level[u.needs[0]] < u.needs[1])) continue;
        const trial = { ...level };
        let cost = 0;
        for (let n = 0; n < 6 && trial[u.id] < u.max; n++) {
          cost += costAt(u, trial[u.id]++);
          const gain = work(statsOf(trial), left, options).income - now;
          if (gain <= now * 1e-6) continue;
          const s = Math.max(0, cost - money) / now + cost / gain;
          if (s < score) { score = s; best = { u, cost: costAt(u, level[u.id]), payback: cost / gain }; }
        }
      }
      return best;
    };

    while (left.some(n => n > 0) && guard++ < 20000) {
      const { rates, income } = work(statsOf(level), left, options);
      const next = choose(income);
      if (next && money >= next.cost) {
        money -= next.cost;
        level[next.u.id]++;
        buys.push({ t, id: next.u.id, level: level[next.u.id], cost: next.cost, payback: next.payback, income });
        continue;
      }
      samples.push({ t, income, left: [...left] });
      let dt = next ? Math.max((next.cost - money) / income, 1e-3) : Infinity;
      rates.forEach((r, i) => { if (r) dt = Math.min(dt, left[i] / r); });
      dt = Math.min(dt, 10);
      t += dt;
      money += income * dt;
      rates.forEach((r, i) => {
        if (!r) return;
        left[i] -= r * dt;
        if (left[i] < 1e-6) { left[i] = 0; done[i] = t; }
      });
    }
    samples.push({ t, income: 0, left: [...left] });
    return { time: t, level, buys, samples, done, money };
  }

  return { SPLASH_TARGETS, DRONE_FLIGHT, SEEKER_FLIGHT, layers, hits, statsOf, noLevels, powerOf, multOf, playerRate, droneRate, work, simulate };
})();

/* ------------------------------------------------------------------
   Page: shows the model. Everything reacts to one state (levels, blocks left, money).
   ------------------------------------------------------------------ */

(() => {
  const $ = id => document.getElementById(id);
  const M = MODEL, total = MOUNTAIN.total;
  const fresh = () => ({ level: M.noLevels(), left: M.layers.map(l => l.count), money: 0 });
  let state = fresh(), run = null;
  const options = { players: 2, pace: 1 };

  const whole = n => Math.round(n).toLocaleString('de-DE');
  const span = t => t < 60 ? num(t, t < 10 ? 1 : 0) + ' s' : clock(t) + ' min';
  const name = id => UPGRADES.find(u => u.id === id).name;
  const sumOf = u => Array.from({ length: u.max }, (_, l) => costAt(u, l)).reduce((a, b) => a + b, 0);

  function row(parent, cells, first = 'td') {
    const tr = document.createElement('tr');
    cells.forEach((c, i) => {
      const td = document.createElement(i ? 'td' : first);
      td.append(c);
      tr.append(td);
    });
    parent.append(tr);
    return tr;
  }

  /* ---------- Saved game of the server ---------- */

  async function readSave() {
    try {
      const d = await (await fetch('save.json')).json();
      if (mapOf(d.map).id !== MOUNTAIN.id) { location.search = `?map=${mapOf(d.map).id}&save`; return null; }   // comes back here
      const s = fresh();
      for (const u of UPGRADES) s.level[u.id] = Math.max(0, Math.min(u.max, d.level[u.id] | 0));
      s.money = +d.money || 0;
      if (d.seed === CONFIG.seed && d.size === total) {
        const gone = atob(d.gone);
        MOUNTAIN.origin.forEach((o, i) => { if (o && gone.charCodeAt(i >> 3) & (1 << (i & 7))) s.left[o - 1]--; });
      }
      return s;
    } catch { return null; }
  }

  /* ---------- Upgrade table ---------- */

  // The formula is read from config.js, so it is always the real one
  const formula = u => u.value.toString().replace(/^l => /, '').replace(/^l && /, '')
    .replace(/\bl\b/g, 'Stufe').replace(/ \*\* /g, ' ^ ').replace(/\*/g, '×').replace(/(\d)\.(\d)/g, '$1,$2');

  const inputs = [];
  function buildUpgrades() {
    let group = null;
    for (const u of UPGRADES) {
      if (u.group !== group) {
        group = u.group;
        const tr = row($('upgradeRows'), [group], 'th');
        tr.className = 'group';
        tr.firstChild.colSpan = 12;
      }
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min: 0, max: u.max, title: `0 bis ${u.max}` });
      input.setAttribute('aria-label', `Stufe ${u.name}`);
      input.addEventListener('change', () => {
        state.level[u.id] = Math.max(0, Math.min(u.max, Math.round(+input.value) || 0));
        update();
      });
      const tr = row($('upgradeRows'), [u.name, input, '', formula(u), u.show(u.value(u.max), u.max), '', '', '',
        short(costAt(u, 0)), u.max > 1 ? '× ' + num(u.growth, 2) : '', short(costAt(u, u.max - 1)), short(sumOf(u))], 'th');
      tr.title = u.info;
      tr.children[3].className = 'left';
      inputs.push({ u, input, tr });
    }
    $('allCosts').textContent = short(UPGRADES.reduce((a, u) => a + sumOf(u), 0));
  }

  function showUpgrades() {
    const now = M.work(M.statsOf(state.level), state.left, options).income;
    for (const { u, input, tr } of inputs) {
      const l = state.level[u.id], max = l >= u.max, cells = tr.children;
      input.value = l;
      cells[2].textContent = u.show(u.value(l), l);
      cells[5].textContent = max ? 'Max' : short(costAt(u, l));
      const gain = max || !now ? 0 : M.work(M.statsOf({ ...state.level, [u.id]: l + 1 }), state.left, options).income - now;
      cells[6].textContent = gain > now * 1e-6 ? '+ ' + num(gain / now * 100) + ' %' : '–';
      cells[7].textContent = gain > now * 1e-6 ? span(costAt(u, l) / gain) : '–';
    }
  }

  /* ---------- Layer table ---------- */

  function showLayers() {
    const S = M.statsOf(state.level), power = M.powerOf(S), mult = M.multOf(S, options.players);
    const pay = M.layers.map(l => M.playerRate(S, l) * options.pace * l.meanValue * mult), most = Math.max(...pay);
    $('layerRows').textContent = '';
    M.layers.forEach((l, i) => {
      const speed = M.playerRate(S, l) * options.pace, drones = M.droneRate(S, l);
      const small = v => num(v, v < 0.1 ? 4 : v < 10 ? 2 : 0);
      const tr = row($('layerRows'), [l.name, whole(state.left[i]), num(l.oreShare * 100) + ' %', whole(l.hp), whole(l.value),
        whole(M.hits(l.hp, power)), small(speed), drones ? small(drones) : '–', short(pay[i]), run.done[i] === null ? '–' : clock(run.done[i])], 'th');
      if (pay[i] === most) tr.children[8].className = 'best';
    });
  }

  /* ---------- Purchase list: equal neighbours are merged ---------- */

  function showBuys() {
    const merged = [];
    for (const b of run.buys) {
      const last = merged[merged.length - 1];
      if (last && last.id === b.id && b.t - last.t < 5) { last.level = b.level; last.cost += b.cost; }
      else merged.push({ ...b, from: b.level });
    }
    $('buyRows').textContent = '';
    for (const b of merged) {
      const tr = row($('buyRows'), [clock(b.t), name(b.id), b.from < b.level ? `${b.from} bis ${b.level}` : String(b.level), short(b.cost), short(b.income), span(b.payback)]);
      tr.children[1].className = 'left';
    }
  }

  /* ---------- Curves ---------- */

  const SVG = 'http://www.w3.org/2000/svg', PAD = { left: 54, right: 10, top: 10, bottom: 24 };
  const plots = [];

  function draw(svg, points, ticks, scale) {
    const w = svg.clientWidth, h = svg.clientHeight, pw = w - PAD.left - PAD.right, ph = h - PAD.top - PAD.bottom;
    const end = run.time || 1, X = t => PAD.left + t / end * pw, Y = v => PAD.top + (1 - scale(v)) * ph;
    svg.textContent = '';
    const add = (tag, attributes, text) => {
      const el = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
      if (text !== undefined) el.textContent = text;
      svg.append(el);
      return el;
    };
    for (const [v, label] of ticks) {
      add('line', { class: 'grid', x1: PAD.left, x2: w - PAD.right, y1: Y(v), y2: Y(v) });
      add('text', { x: PAD.left - 9, y: Y(v) + 4, 'text-anchor': 'end' }, label);
    }
    const step = [10, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 14400].find(s => end / s <= w / 90) || 36000;
    for (let t = 0; t <= end; t += step) add('text', { x: X(t), y: h - 4, 'text-anchor': t ? 'middle' : 'start' }, clock(t));
    add('path', { class: 'curve', d: points.map(([t, v], i) => (i ? 'L' : 'M') + X(t).toFixed(1) + ' ' + Y(v).toFixed(1)).join('') });
    const cross = add('line', { class: 'cross', y1: PAD.top, y2: h - PAD.bottom, visibility: 'hidden' });
    const dot = add('circle', { class: 'dot', r: 5, visibility: 'hidden' });
    plots.push({ X, Y, cross, dot, pw, end });
  }
  const mined = s => 1 - s.left.reduce((a, b) => a + b, 0) / total;

  function showCurves() {
    plots.length = 0;
    const samples = run.samples.filter(s => s.income > 0);
    const lo = Math.floor(Math.log10(Math.min(...samples.map(s => s.income), 1e9))), hi = Math.ceil(Math.log10(Math.max(...samples.map(s => s.income), 1)));
    const from = Number.isFinite(lo) ? lo : 0, to = Math.max(hi, from + 1), decades = [];
    for (let e = from; e <= to; e++) decades.push([10 ** e, short(10 ** e)]);
    draw($('incomePlot'), samples.map(s => [s.t, s.income]), decades, v => (Math.log10(v) - from) / (to - from));
    draw($('progressPlot'), run.samples.map(s => [s.t, mined(s)]), [[0, '0 %'], [0.5, '50 %'], [1, '100 %']], v => v);
  }

  function hover(e) {
    const box = $('plot').getBoundingClientRect(), [a, b] = plots, tip = $('tip');
    const t = (e.clientX - box.left - PAD.left) / a.pw * a.end;
    const s = t < 0 || t > a.end ? null : run.samples.filter(s => s.t <= t && s.income > 0).pop();
    tip.hidden = !s;
    for (const p of plots) for (const el of [p.cross, p.dot]) el.setAttribute('visibility', s ? 'visible' : 'hidden');
    if (!s) return;
    [[a, s.income], [b, mined(s)]].forEach(([p, v]) => {
      p.cross.setAttribute('x1', p.X(s.t));
      p.cross.setAttribute('x2', p.X(s.t));
      p.dot.setAttribute('cx', p.X(s.t));
      p.dot.setAttribute('cy', p.Y(v));
    });
    const bought = run.buys.filter(b => b.t <= s.t).pop();
    tip.textContent = '';
    const value = document.createElement('b');
    value.textContent = short(s.income) + ' pro Sekunde';
    tip.append(value, document.createElement('br'), `${clock(s.t)}, ${num(mined(s) * 100)} % abgetragen`);
    if (bought) tip.append(document.createElement('br'), `zuletzt gekauft: ${name(bought.id)} ${bought.level}`);
    const x = a.X(s.t);
    tip.style.left = (x + tip.offsetWidth + 20 > box.width ? x - tip.offsetWidth - 14 : x + 14) + 'px';
  }
  $('plot').addEventListener('pointermove', hover);
  $('plot').addEventListener('pointerleave', () => hover({ clientX: -1e6 }));

  /* ---------- Formulas ---------- */

  function buildFormulas() {
    const C = CONFIG;
    const lines = [
      ['Schaden pro Schlag', 'Schlagkraft × Werkzeug'],
      ['Schläge pro Block', `Härte ÷ Schaden, aufgerundet. Erz ist härter: ${ORES.map(o => `${o.name} × ${num(o.hp)}`).join(', ')}.`],
      ['Blöcke/s pro Spieler', 'Schlagtempo ÷ Schläge, aber höchstens das Lauftempo'],
      ['mit Flächenschaden', `dazu ${M.SPLASH_TARGETS} × Schlagtempo ÷ Schläge der Nachbarblöcke, aber höchstens 3 × Lauftempo. Im Schnitt sind ${M.SPLASH_TARGETS} der 8 Nachbarn noch da.`],
      ['mit Laserbohrer', 'Blöcke/s × Laserbohrer'],
      ['Blöcke/s der Drohnen', `Anzahl × Drohnentempo ÷ (Schläge + ${num(M.DRONE_FLIGHT)}). Die Schläge zählen mit Schaden × Drohnenkraft, die ${num(M.DRONE_FLIGHT)} ist der Flug zum nächsten Block (mit Zielsuche ${num(M.SEEKER_FLIGHT)}).`],
      ['Geld pro Block', `Wert der Schicht (${ORES.map(o => `${o.name} × ${o.value}`).join(', ')}) × Blockwert × (1 + ${C.luckMultiplier - 1} × Glücksfund) × (1 + Team-Bonus)`],
      ['Preis einer Stufe', 'erster Preis × Faktor ^ Stufe, auf zwei Stellen gerundet'],
      ['Idealer Lauf', 'Spieler arbeiten dort, wo es am meisten Geld gibt. Drohnen tragen von außen nach innen ab, mit Zielsuche graben sie breite Gruben zu den wertvollen Schichten. Zusammen bleibt ihr immer nah genug für den Team-Bonus.'],
      ['Nicht eingerechnet', 'Wege zum Shop und im Berg. Sprunghöhe, Reichweite, Jetpack und Shop überall sparen nur solche Wege, deshalb kauft der ideale Lauf sie nie. Auch der pinke Strahl des Laserbohrers (Stufe 5) und der Orbitalschlag fehlen, weil sie davon abhängen, wie ihr sie einsetzt.'],
    ];
    for (const [term, text] of lines) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = term;
      dd.textContent = text;
      $('formulas').append(dt, dd);
    }
  }

  /* ---------- Controls ---------- */

  function update() {
    run = M.simulate({ ...options, ...state });
    const untouched = state.left.every((n, i) => n === M.layers[i].count) && UPGRADES.every(u => !state.level[u.id]) && !state.money;
    const left = state.left.reduce((a, b) => a + b, 0), spent = run.buys.reduce((a, b) => a + b.cost, 0);
    $('time').textContent = clock(run.time);
    $('summary').textContent = (untouched ? 'So lange dauert der ganze Berg' : `So lange dauern die übrigen ${whole(left)} Blöcke ab diesem Stand`)
      + (options.pace === 1 ? ' bei perfektem Spiel.' : `, wenn ihr ${num(options.pace * 100)} % der Zeit abbaut.`)
      + (left ? ` Dabei gebt ihr ${short(spent)} für ${run.buys.length} Stufen aus, ${short(run.money)} bleiben übrig.` : '');
    $('paceText').textContent = num(options.pace * 100) + ' %';
    for (const b of document.querySelectorAll('#players button')) b.setAttribute('aria-pressed', String(+b.dataset.players === options.players));
    showLayers();
    showUpgrades();
    showBuys();
    showCurves();
  }

  for (const b of document.querySelectorAll('#players button')) {
    b.addEventListener('click', () => { options.players = +b.dataset.players; update(); });
  }
  $('pace').addEventListener('input', () => { options.pace = $('pace').value / 100; update(); });
  $('startNew').addEventListener('click', () => { state = fresh(); update(); });
  $('startMax').addEventListener('click', () => {
    state = fresh();
    for (const u of UPGRADES) state.level[u.id] = u.max;
    update();
  });
  $('startSave').addEventListener('click', async () => { state = await readSave() || state; update(); });
  addEventListener('resize', () => showCurves());

  for (const m of MAPS) {
    const a = document.createElement('a');
    a.href = `?map=${m.id}`;
    a.textContent = m.name;
    if (m.id === MOUNTAIN.id) a.setAttribute('aria-current', 'true');
    $('maps').append(a);
  }

  buildUpgrades();
  buildFormulas();
  update();
  if (new URLSearchParams(location.search).has('save')) $('startSave').click();
})();

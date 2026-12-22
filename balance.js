'use strict';

// Which mountain: ?map=small, medium or large
useMountain(new URLSearchParams(globalThis.location?.search).get('map'));

const MODEL = createModel();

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

  const formula = u => u.kind === 'mul' ? `${num(u.from, 3)} × ${num(u.step, 3)} ^ Stufe` : `${num(u.from, 3)} ${u.step < 0 ? '−' : '+'} ${num(Math.abs(u.step), 3)} × Stufe`;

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
    const S = M.inTeam(M.statsOf(state.level), options.players), power = M.powerOf(S), mult = M.multOf(S);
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
    for (const [term, text] of modelFormulas()) {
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

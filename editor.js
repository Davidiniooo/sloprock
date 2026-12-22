'use strict';

/* Editor for the values of config.js, inside the game (key B). What can be changed is listed in
   tuning.js. Changes stay a draft in this tab until "Übernehmen" sends them to the server, which
   checks them again and then lets every browser load the page anew.
   Next to the values stands what they lead to, calculated by balance-worker.js: once for the
   values that apply now, once for the draft.
   createEditor({ send, copy, players }) is called by game.js. */
function createEditor({ send, copy, players }) {
  const $ = id => document.getElementById(id);
  const KEY = 'sloprock-editor';
  const TABS = [['tree', 'Skilltree'], ['upgrades', 'Upgrades'], ['rock', 'Gestein und Erz'], ['world', 'Berg'], ['weapons', 'Laser und Orbital'], ['play', 'Spieler und Drohnen'], ['display', 'Anzeige'], ['help', 'Formeln']];

  // Survives the reload after a change, also after one by somebody else
  const kept = (() => { try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const state = { draft: {}, tab: 'tree', upgrade: 'hitDamage', players: Math.min(8, Math.max(1, players())), pace: 80, map: null, open: false, sent: false, ...kept };
  const keep = () => { try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch { /* works without */ } };

  const live = f => TUNING.read(f);               // the page runs with the values that apply now
  const get = path => path in state.draft ? state.draft[path] : live(TUNING.fields.get(path));
  for (const [path, v] of Object.entries(state.draft)) if (!TUNING.fields.has(path) || v === live(TUNING.fields.get(path))) delete state.draft[path];   // applied meanwhile
  const changedCount = () => Object.keys(state.draft).length;

  /* ---------- Small helpers ---------- */

  function el(tag, props = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
    }
    e.append(...children.filter(c => c !== null && c !== undefined));
    return e;
  }
  const button = (text, onclick, props = {}) => el('button', { type: 'button', onclick, ...props }, text);
  const setText = (e, t) => { if (e.textContent !== t) e.textContent = t; };
  const whole = n => Math.round(n).toLocaleString('de-DE');
  const plain = v => typeof v === 'number' ? String(+v.toPrecision(12)).replace('.', ',') : v;
  // Accepts 0,5 and 0.5, 1.000.000 and 1M
  function parse(text) {
    const m = /^(-?[\d.,]+(?:e[+-]?\d+)?)\s*([KMBT]?)$/i.exec(text.trim());
    if (!m) return NaN;
    let t = m[1];
    if (t.includes(',') || t.split('.').length > 2) t = t.replace(/\./g, '').replace(',', '.');
    return +(Number(t) * { '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2].toUpperCase()]).toPrecision(15);
  }

  /* ---------- Fields ---------- */

  let inputs = [];         // of the shown tab: { f, input }
  let outputs = [];        // of the shown tab: functions that show the results
  let current = null;      // field that has the focus

  const set = (path, v) => setAll({ [path]: v });
  function setAll(values) {
    for (const [path, v] of Object.entries(values)) if (v === live(TUNING.fields.get(path))) delete state.draft[path]; else state.draft[path] = v;
    keep();
    refresh();
    calculateSoon();
  }
  function mark({ f, input }) {
    const v = get(f.path);
    input.classList.toggle('draft', f.path in state.draft);
    input.classList.toggle('own', v !== f.standard);
  }
  function field(path, props = {}) {
    const f = TUNING.fields.get(path);
    let input;
    if (f.type === 'choice') {
      input = el('select', {}, ...f.choices.map(([id, name]) => el('option', { value: id }, name)));
      input.addEventListener('change', () => (props.set || set)(path, input.value));
    } else if (f.type === 'color' || f.type === 'rgb') {
      input = el('input', { type: 'color' });
      input.addEventListener('input', () => set(path, input.value));
    } else {
      input = el('input', { type: 'text', spellcheck: false, autocomplete: 'off' });
      if (f.type === 'number') input.inputMode = 'decimal';
      input.addEventListener('input', () => {
        const v = TUNING.clean(f, f.type === 'number' ? parse(input.value) : input.value);
        const bad = typeof v === 'string';
        input.classList.toggle('bad', bad);
        explain(bad ? v : null);
        if (!bad) set(path, v[0]);
      });
      input.addEventListener('blur', () => { input.classList.remove('bad'); input.value = plain(get(path)); });
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') input.blur();
        if (f.type !== 'number' || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const v = get(path), unit = f.int ? 1 : 10 ** (Math.floor(Math.log10(Math.abs(v) || 1)) - 1);
        const next = Math.min(f.max, Math.max(f.min, +(v + (e.key === 'ArrowUp' ? unit : -unit)).toPrecision(12)));
        set(path, next);
        input.value = plain(next);
      });
    }
    input.setAttribute('aria-label', props.label || f.label);
    if (props.wide) input.classList.add('wide');
    if (props.className) input.classList.add(props.className);
    input.value = plain(get(path));
    input.addEventListener('focus', () => { current = f; explain(null); showRange(input); if (input.select && f.type === 'number') input.select(); props.focus?.(); });
    input.addEventListener('blur', () => showRange(null));
    inputs.push({ f, input });
    mark(inputs[inputs.length - 1]);
    return input;
  }
  // Small label at the selected value: what is allowed there
  const limits = f => f.type === 'number' ? [f.min, f.max] : null;
  const between = ([low, high]) => {
    // Rounded so that both ends are still allowed
    const cut = (v, up) => { const d = 10 ** (Math.floor(Math.log10(Math.abs(v) || 1)) - 2); return +((up ? Math.ceil : Math.floor)(+(v / d).toPrecision(8)) * d).toPrecision(6); };
    const show = v => Math.abs(v) >= 1e6 ? (v < 0 ? '-' : '') + short(Math.abs(v)) : num(v, 6);
    return `${show(cut(low, true))} bis ${show(cut(high, false))}`;
  };
  let asked = 0;
  function showRange(input) {
    const box = $('tuneRange'), f = input && current, mine = ++asked;
    box.hidden = !f || !['number', 'text'].includes(f.type);
    if (box.hidden) return;
    const unit = f.unit ? ` ${f.unit}` : '', whole = f.int ? ', ohne Komma' : '';
    const place = text => {
      setText(box, text);
      const at = input.getBoundingClientRect(), wide = box.offsetWidth, below = at.bottom + 4 + box.offsetHeight < innerHeight - 60;
      box.style.left = `${Math.max(8, Math.min(innerWidth - wide - 8, at.left))}px`;
      box.style.top = `${below ? at.bottom + 4 : at.top - 4 - box.offsetHeight}px`;
    };
    if (f.type === 'text') { place(`Erlaubt: 1 bis ${f.max} Zeichen`); return; }
    // The other values may leave less room than the limits of the field. The worker finds out how much.
    const { [f.path]: _, ...others } = state.draft, { changes } = TUNING.merge(TUNING.live, others);
    place('Erlaubt: …');
    ask(changes || {}, ({ range }) => {
      if (mine !== asked) return;
      const less = range && (range[0] !== f.min || range[1] !== f.max);
      place(`Erlaubt: ${between(range || limits(f))}${unit}${whole}${less ? ', passend zu den anderen Werten' : ''}`);
    }, { range: f.path, starts: [get(f.path), live(f)] });
  }
  // Line at the bottom: what the selected value means
  function explain(problem) {
    const f = current;
    $('tuneReset').hidden = !f || get(f.path) === f.standard;
    $('tuneHelp').classList.toggle('bad', !!problem);
    if (!f && state.tab === 'tree') { setText($('tuneHelp'), 'Unter jedem Namen: wann ihr es frühestens kaufen könnt und der erste Preis. „ab 5“ heißt: Erst muss das Upgrade davor auf Stufe 5 sein.'); return; }
    if (!f) { setText($('tuneHelp'), 'Klickt einen Wert an, dann steht hier, was er bewirkt. Pfeil hoch und runter ändern ihn schrittweise.'); return; }
    setText($('tuneHelp'), problem || [f.label, f.info, `Standard: ${f.type === 'choice' ? f.choices.find(([id]) => id === f.standard)[1] : plain(f.standard)}`].filter(Boolean).join(' · '));
  }
  // A result. show(r) gets the result for the draft. Bold if it is different from now, which the title tells.
  function out(show, tag = 'td') {
    const e = el(tag, { className: 'out' });
    outputs.push(() => {
      const text = results.draft ? show(results.draft) : '…', before = results.live ? show(results.live) : text;
      setText(e, text);
      e.classList.toggle('moved', text !== before);
      e.title = text !== before ? `jetzt: ${before}` : '';
    });
    return e;
  }

  /* ---------- Calculating ---------- */

  const results = { live: null, draft: null, error: null };
  let worker = null, wanted = 0, liveFor = '', timer = 0, answers = new Map();

  function ask(changes, done, more) {
    if (!worker) {
      worker = new Worker('balance-worker.js');
      worker.onmessage = ({ data }) => { const f = answers.get(data.id); answers.delete(data.id); f?.(data); };
      worker.onerror = () => { results.error = 'Der Rechner ist abgestürzt.'; refresh(); };
    }
    answers.set(++wanted, done);
    worker.postMessage({ id: wanted, changes, map: state.map, players: state.players, pace: state.pace / 100, ...more });
  }
  function calculateSoon() {
    clearTimeout(timer);
    timer = setTimeout(calculate, 180);
    $('tuneRun').classList.add('busy');
  }
  // At most one is on its way, otherwise they would pile up while somebody types
  let busy = false, again = false;
  function calculate() {
    if (busy) { again = true; return; }
    busy = true;
    const options = [state.map, state.players, state.pace].join();
    const finish = ({ result, error }) => {
      busy = false;
      results.error = error || null;
      if (result) results.draft = result;
      if (!changedCount() && result) { results.live = result; liveFor = options; }
      $('tuneRun').classList.toggle('busy', again);
      refresh();
      if (again) { again = false; calculate(); }
    };
    const { changes, error } = TUNING.merge(TUNING.live, state.draft);
    if (error) { finish({ error }); return; }
    if (liveFor !== options && changedCount()) ask(TUNING.live, ({ result }) => { if (result) { results.live = result; liveFor = options; } });
    ask(changes, finish);
  }

  /* ---------- Tables ---------- */

  function table(heads, rows, className = '') {
    return el('div', { className: 'scroll' }, el('table', { className },
      el('thead', {}, el('tr', {}, ...heads.map(h => {
        const [text, title] = Array.isArray(h) ? h : [h, ''];
        return el('th', { scope: 'col', title }, text);
      }))),
      el('tbody', {}, ...rows)));
  }
  const cell = (...children) => el('td', {}, ...children);
  // When level l of an upgrade can be bought at the earliest
  const soonest = (r, id, l) => { const t = r.earliest[id]?.[l - 1]; return t === undefined ? '' : t === null ? 'nie' : clock(t); };
  const upgradeOf = id => ({ ...UPGRADES.find(u => u.id === id), ...Object.fromEntries(['kind', 'from', 'step', 'max', 'cost', 'growth', 'limit'].filter(k => TUNING.fields.has(`UPGRADES.${id}.${k}`)).map(k => [k, get(`UPGRADES.${id}.${k}`)])) });
  const valueText = (u, l) => { const v = upgradeValue(u, l); try { return u.show(v, l); } catch { return num(v); } };
  const sumTo = (u, n) => { let sum = 0; for (let l = 0; l < n; l++) sum += costAt(u, l); return sum; };
  // Results that follow from the draft alone, without the run
  function own(show, tag = 'td') {
    const e = el(tag, { className: 'out' });
    outputs.push(() => setText(e, show()));
    return e;
  }

  /* ---------- Skill tree: order, prices and when what is unlocked ---------- */

  const treeValue = (id, key) => get(`UPGRADES.${id}.${key}`);
  const placeOf = id => [treeValue(id, 'at.0'), treeValue(id, 'at.1')];
  const parentOf = id => treeValue(id, 'needs.0');
  // The upgrades that have to be bought before this one, nearest first
  function before(id) {
    const way = [];
    for (let o = parentOf(id); o && !way.includes(o); o = parentOf(o)) way.push(o);
    return way;
  }
  // On a cell that is taken, the two change places
  function moveTo(id, x, y) {
    const [oldX, oldY] = placeOf(id), there = UPGRADES.find(u => u.id !== id && placeOf(u.id).join() === `${x},${y}`);
    if (x < 0 || y < 0 || x >= TREE.cols || y >= TREE.rows || (x === oldX && y === oldY)) return;
    setAll({ [`UPGRADES.${id}.at.0`]: x, [`UPGRADES.${id}.at.1`]: y, ...(there && { [`UPGRADES.${there.id}.at.0`]: oldX, [`UPGRADES.${there.id}.at.1`]: oldY }) });
  }
  // From now on id is unlocked by parent, '' = open from the start
  function unlockBy(id, parent) {
    if (parent === id || parent === parentOf(id)) return;
    const values = {}, need = (o, by, l) => { values[`UPGRADES.${o}.needs.0`] = by; values[`UPGRADES.${o}.needs.1`] = l; };
    // If the parent came after id until now, it takes over the place of id in the order. Otherwise both would wait for each other.
    if (parent && before(parent).includes(id)) need(parent, parentOf(id), treeValue(id, 'needs.1'));
    need(id, parent, parent ? 1 : 0);
    setAll(values);
  }

  const SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, attributes, ...children) {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
    e.append(...children);
    return e;
  }
  const TILE_Y = 24;   // middle of the symbol in its cell, as in style.css

  function buildTree(page) {
    const lines = svg('svg', { class: 'ways' }), pulled = svg('svg', { class: 'ways over' }), target = el('i', { className: 'target', hidden: true });
    const board = el('div', { id: 'tuneTree' }, lines, target, pulled), nodes = new Map();
    board.style.setProperty('--cols', TREE.cols);
    const pick = id => { if (state.upgrade !== id) { state.upgrade = id; keep(); refresh(); } };
    const cellAt = e => {
      const r = board.getBoundingClientRect(), x = Math.floor((e.clientX - r.left) / r.width * TREE.cols), y = Math.floor((e.clientY - r.top) / r.height * rows);
      return x >= 0 && y >= 0 && x < TREE.cols && y < rows ? [x, y] : null;
    };
    const idAt = cell => cell && UPGRADES.find(u => placeOf(u.id).join() === cell.join())?.id;
    let rows = 1, drag = null, moved = false;   // moved: the click after a drag selects nothing

    for (const { id, icon } of UPGRADES) {
      const name = own(() => treeValue(id, 'name'), 'b'), when = out(r => soonest(r, id, 1), 'span'), price = own(() => short(costAt(upgradeOf(id), 0)), 'span');
      const need = own(() => parentOf(id) ? `ab ${treeValue(id, 'needs.1')}` : '', 'small');
      const dot = el('i', { className: 'dot', title: 'Auf ein anderes Upgrade ziehen: Das wird dann hiervon freigeschaltet' });
      const node = button(svg('svg', { viewBox: '0 0 24 24' }, svg('path', { d: icon })), null, { className: 'step' });
      node.append(need, dot, name, el('span', { className: 'facts' }, when, ' · ', price));
      nodes.set(id, node);
      board.append(node);
      outputs.push(() => {
        const [x, y] = placeOf(id);
        node.style.gridArea = `${y + 1} / ${x + 1}`;
        node.classList.toggle('picked', id === state.upgrade);
        node.classList.toggle('changed', Object.keys(state.draft).some(path => path.startsWith(`UPGRADES.${id}.`)));
        need.title = parentOf(id) ? `Braucht ${treeValue(parentOf(id), 'name')} Stufe ${treeValue(id, 'needs.1')}` : '';
        need.hidden = !parentOf(id);
      });
      for (const type of ['focus', 'click']) node.addEventListener(type, () => { if (!moved) pick(id); });
      node.addEventListener('pointerdown', e => {
        if (e.button) return;
        moved = false;
        const was = state.upgrade === id;
        pick(id);
        if (e.pointerType !== 'mouse' && !was) return;   // a finger that is not on the selected one scrolls
        drag = { id, link: e.target === dot, x: e.clientX, y: e.clientY, on: false };
        node.setPointerCapture(e.pointerId);
      });
      node.addEventListener('pointermove', e => {
        if (!drag || (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5)) return;
        drag.on = moved = true;
        drag.cell = cellAt(e);
        const over = idAt(drag.cell);
        if (drag.link) {
          const r = board.getBoundingClientRect();
          drag.to = [e.clientX - r.left, e.clientY - r.top];
          drawWays();
        } else node.style.transform = `translate(${e.clientX - drag.x}px, ${e.clientY - drag.y}px)`;
        node.classList.toggle('dragged', !drag.link);
        target.hidden = !drag.cell || (drag.link && (!over || over === id));
        if (drag.cell) target.style.gridArea = `${drag.cell[1] + 1} / ${drag.cell[0] + 1}`;
      });
      const drop = e => {
        if (!drag) return;
        const { on, link, cell } = drag, over = idAt(cell);
        drag = null;
        target.hidden = true;
        node.style.transform = '';
        node.classList.remove('dragged');
        if (on && cell && e.type === 'pointerup') { if (!link) moveTo(id, ...cell); else if (over) { unlockBy(over, id); pick(over); } }
        drawWays();
      };
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) node.addEventListener(type, drop);
      node.addEventListener('keydown', e => {
        const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!way) return;
        e.preventDefault();
        moved = false;
        pick(id);
        const [x, y] = placeOf(id);
        moveTo(id, x + way[0], y + way[1]);
      });
    }

    // Arrows from every upgrade to those it unlocks. The way to the selected one is dark.
    function drawWays() {
      const w = board.clientWidth / TREE.cols, h = board.clientHeight / rows;
      if (!w) return;
      for (const s of [lines, pulled]) s.setAttribute('viewBox', `0 0 ${board.clientWidth} ${board.clientHeight}`);
      const middle = id => { const [x, y] = placeOf(id); return [(x + 0.5) * w, y * h + TILE_Y]; };
      const arrow = ([x0, y0], [x1, y1], gap, className, [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2]) => {
        const far = Math.hypot(x1 - mx, y1 - my);
        if (far <= gap) return [];
        const [dx, dy] = [(x1 - mx) / far, (y1 - my) / far], [x, y] = [x1 - dx * gap, y1 - dy * gap];
        return [svg('path', { class: className, d: `M${x0} ${y0}Q${mx} ${my} ${x} ${y}M${x - dx * 7 - dy * 5} ${y - dy * 7 + dx * 5}L${x} ${y}L${x - dx * 7 + dy * 5} ${y - dy * 7 - dx * 5}` })];
      };
      const way = [state.upgrade, ...before(state.upgrade)];
      lines.replaceChildren(...UPGRADES.filter(u => parentOf(u.id)).sort((a, b) => way.includes(a.id) - way.includes(b.id))
        .flatMap(({ id }) => {
          const from = parentOf(id), [x, y] = bendOf(placeOf(from), placeOf(id), UPGRADES.filter(u => u.id !== id && u.id !== from).map(u => placeOf(u.id)));
          return arrow(middle(from), middle(id), 24, way.includes(id) ? 'on' : '', [(x + 0.5) * w, y * h + TILE_Y]);
        }));
      pulled.replaceChildren(...(drag?.link && drag.to ? arrow(middle(drag.id), drag.to, 0, 'on') : []));
    }
    outputs.push(() => {
      rows = Math.min(TREE.rows, Math.max(...UPGRADES.map(u => placeOf(u.id)[1])) + 2);   // one free row to drag to
      board.style.setProperty('--rows', rows);
      drawWays();
    });
    new ResizeObserver(drawWays).observe(board);

    // The selected upgrade below the tree: what it needs, what each level costs and when that is possible
    const bar = el('div', { id: 'tuneStep' });
    let shown = null;
    outputs.push(() => {
      if (shown !== state.upgrade) {
        shown = state.upgrade;
        inputs = inputs.filter(i => !bar.contains(i.input));
        const id = shown, p = `UPGRADES.${id}.`, f = (text, key, props) => el('label', {}, el('span', {}, text), field(p + key, { label: `${treeValue(id, 'name')}, ${text}`, ...props }));
        bar.level = f('ab Stufe', 'needs.1');
        bar.list = el('table');
        bar.replaceChildren(el('div', {}, el('b', {}, treeValue(id, 'name')), f('Braucht', 'needs.0', { set: (_, parent) => unlockBy(id, parent) }), bar.level,
          f('Erster Preis', 'cost'), f('Faktor', 'growth'), f('Stufen', 'max')), el('div', { className: 'scroll' }, bar.list));
      }
      bar.level.hidden = !parentOf(shown);
      const u = upgradeOf(shown), levels = Array.from({ length: u.max }, (_, l) => l + 1);
      const row = (name, show) => el('tr', {}, el('th', { scope: 'row' }, name), ...levels.map(l => el('td', {}, show(l))));
      bar.list.replaceChildren(row('Stufe', String), row('Preis', l => short(costAt(u, l - 1))), row('Frühestens', l => results.draft ? soonest(results.draft, shown, l) : '…'));
    });

    const same = () => !Object.keys({ ...TUNING.live, ...state.draft }).some(path => path.startsWith('UPGRADES.') && get(path) !== TUNING.fields.get(path).standard);
    const write = button('In config.js schreiben', () => submit(true), { id: 'tuneWrite', title: 'Schreibt alle geänderten Upgrades fest in die Datei auf dem Server. Gilt sofort für alle.' });
    outputs.push(() => { write.disabled = same() || !!results.error; });
    page.append(el('div', { id: 'tuneTreeHead' }, el('p', {}, 'Ziehen verschiebt ein Upgrade. Vom Punkt am Symbol auf ein anderes gezogen, schaltet es das andere frei.'),
      button('Als Text kopieren', async () => tell(await copy(treeText()) ? 'Skilltree kopiert' : 'Kopieren hat nicht geklappt.')), write), board, bar);
  }

  /* The whole tree as text, to hand it on. The last line holds all values, not only the changed ones:
     after writing into config.js nothing counts as changed anymore. */
  function treeText() {
    const r = results.draft, time = id => r?.earliest[id]?.[0] ?? Infinity;
    const { changes } = TUNING.merge(TUNING.live, state.draft), own = Object.entries(changes).filter(([path]) => path.startsWith('UPGRADES.'));
    const name = id => id ? treeValue(id, 'name') : 'nichts';
    const all = Object.fromEntries(UPGRADES.map(({ id }) => [id, {}]));
    for (const f of TUNING.fields.values()) {
      const [table, id, key, place] = f.path.split('.');
      if (table !== 'UPGRADES' || (f.type === 'text' && !(f.path in changes))) continue;
      if (place === undefined) all[id][key] = get(f.path); else (all[id][key] ??= [])[place] = get(f.path);
    }
    return ['Sloprock, Skilltree',
      `Annahmen: ${state.players} Spieler, Karte ${MAPS.find(m => m.id === state.map).name}, ${state.pace} % Abbauzeit. Idealer Lauf: ${r ? clock(r.time) : '?'}`, '',
      'Frühestens | Upgrade | Braucht | Preise der Stufen',
      ...UPGRADES.map(u => u.id).sort((a, b) => time(a) - time(b)).map(id => {
        const u = upgradeOf(id), parent = parentOf(id);
        return [r ? soonest(r, id, 1) : '?', `${name(id)} (${id})`, parent ? `${name(parent)} Stufe ${treeValue(id, 'needs.1')}` : 'nichts', Array.from({ length: u.max }, (_, l) => short(costAt(u, l))).join(', ')].join(' | ');
      }), '',
      `Geändert (config.js -> neu): ${own.length || 'nichts'}`,
      ...own.map(([path, v]) => `${path}: ${JSON.stringify(TUNING.fields.get(path).standard)} -> ${JSON.stringify(v)}`), '',
      JSON.stringify(all)].join('\n');
  }

  const VIEWS = {
    tree: buildTree,

    upgrades(page) {
      const rows = [];
      let group = null;
      for (const { id, group: g } of UPGRADES) {
        if (g !== group) { group = g; rows.push(el('tr', { className: 'group' }, el('th', { colSpan: 7 }, g))); }
        const p = `UPGRADES.${id}.`, focus = () => { if (state.upgrade !== id) { state.upgrade = id; keep(); refresh(); } };
        const f = (key, props) => cell(field(p + key, { focus, label: `${upgradeOf(id).name}, ${TUNING.fields.get(p + key).label}`, ...props }));
        const pick = own(() => get(p + 'name'), 'button');
        pick.type = 'button';
        pick.addEventListener('click', focus);
        const tr = el('tr', {}, el('th', { scope: 'row' }, pick), f('from'), f('step'), f('max'), f('cost'), f('growth'), out(r => soonest(r, id, 1)));
        outputs.push(() => tr.classList.toggle('picked', state.upgrade === id));
        rows.push(tr);
      }
      page.append(table(['Upgrade', ['Start', 'Wert auf Stufe 0'], 'Pro Stufe', 'Stufen', 'Erster Preis', ['Faktor', 'So viel mal mehr kostet jede Stufe als die davor'],
        ['Frühestens', 'So bald reicht das Geld für die erste Stufe, mit den Annahmen rechts. Die anderen Stufen stehen unter der Tabelle']], rows, 'dense'));
      const detail = el('div', { id: 'tuneDetail' });
      page.append(detail);
      let shown = null;
      outputs.push(() => {
        if (shown !== state.upgrade) {
          shown = state.upgrade;
          inputs = inputs.filter(i => !detail.contains(i.input));
          const u = UPGRADES.find(o => o.id === shown), p = `UPGRADES.${shown}.`, list = el('tbody');
          const more = ['name', 'info', 'kind', ...(u.limit === undefined ? [] : ['limit'])];
          detail.replaceChildren(el('div', {}, el('h2', {}, u.name), ...more.map(k => line(p + k))),
            el('div', { className: 'scroll levels' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Stufe', 'Wert', 'Preis', 'Frühestens'].map(t => el('th', { scope: 'col' }, t)))), list)));
          detail.levels = list;
        }
        const u = upgradeOf(shown), rows = [];
        for (let l = 0; l <= u.max; l++) {
          rows.push(el('tr', {}, ...[String(l), valueText(u, l), l ? short(costAt(u, l - 1)) : '–', l && results.draft ? soonest(results.draft, shown, l) : '–'].map(t => el('td', {}, t))));
        }
        detail.levels.replaceChildren(...rows);
      });
    },

    rock(page) {
      page.append(el('h2', {}, 'Schichten, von außen nach innen'), table(
        ['Name', 'Farbe', 'Ab Tiefe', 'Härte', 'Wert', 'Blöcke', 'Anteil', 'Davon Erz', ['Wert im Schnitt', 'Pro Block, mit Erz'], ['Wert zusammen', 'Vor allen Multiplikatoren']],
        LAYERS.map((_, i) => {
          const p = `LAYERS.${i}.`, f = key => cell(field(p + key, { label: `${LAYERS[i].name}, ${TUNING.fields.get(p + key).label}`, wide: key === 'name' }));
          return el('tr', {}, f('name'), f('color'), i ? f('depth') : cell('0'), f('hp'), f('value'),
            out(r => whole(r.layers[i].count)), out(r => pct(r.layers[i].count / r.total)), out(r => num(r.layers[i].oreShare * 100) + ' %'), out(r => short(r.layers[i].meanValue)), out(r => short(r.layers[i].totalValue)));
        }), 'dense'));
      page.append(el('h2', {}, 'Erze'), el('p', {}, 'Rund 6,5 % der Blöcke sind Erz. Die Häufigkeit entscheidet, welches: 90 zu 10 heißt, neun von zehn Nestern in dieser Schicht sind das erste Erz. Härte und Wert gelten im Vergleich zum Gestein drumherum.'), table(
        ['Name', 'Farbe', 'Härte ×', 'Wert ×', ...LAYERS.map(l => [l.name, `Häufigkeit in ${l.name}`]), 'Blöcke', ['Wert zusammen', 'Vor allen Multiplikatoren'], ['Anteil am Berg', 'Am Wert des ganzen Bergs']],
        ORES.map((o, i) => {
          const p = `ORES.${i}.`, f = key => cell(field(p + key, { label: `${o.name}, ${TUNING.fields.get(p + key).label}`, wide: key === 'name' }));
          return el('tr', {}, f('name'), f('color'), f('hp'), f('value'), ...o.chance.map((_, k) => f(`chance.${k}`)),
            out(r => whole(r.ores[i].count)), out(r => short(r.ores[i].value)), out(r => num(r.ores[i].value / r.value * 100) + ' %'));
        }), 'dense'));
    },

    world(page) {
      page.append(el('h2', {}, 'Karten'), table(['Name', 'Beschreibung', ['Größe', 'Breite und Höhe im Vergleich zu den Maßen unten'], 'Blöcke', 'Welt'],
        MAPS.map((m, i) => {
          const f = (key, wide, className) => cell(field(`MAPS.${m.id}.${key}`, { className, label: `${m.name}, ${TUNING.fields.get(`MAPS.${m.id}.${key}`).label}`, wide }));
          return el('tr', {}, f('name', true), f('info', true, 'long'), f('scale'), out(r => whole(r.maps[i].blocks)), out(r => `${r.maps[i].W} × ${r.maps[i].H}`));
        })));
      page.append(el('h2', {}, 'Maße'), el('p', {}, 'Ändert sich die Form des Bergs, ist das bisher Abgebaute weg. Geld und Upgrades bleiben.'), list('world', 'CONFIG.'));
    },

    weapons(page) {
      page.append(list('weapons', 'CONFIG.'));
      page.append(el('h2', {}, 'Kraft des Lasers auf der höchsten Stufe'), table(['Taste gehalten', 'Tempo im Vergleich zur Hacke'],
        [0, 1, 2, 3, 4, 5, 7, 10].map((t, i) => el('tr', {}, el('td', {}, `${t} s`), out(r => `× ${num(r.ramp[i][1], 2)}`)))));
      page.append(el('h2', {}, 'Ein Orbitalschlag senkrecht durch den Gipfel, höchste Stufe'), table(['', ''], [
        ['Trifft', r => `${whole(r.strike.blocks)} Blöcke, ${num(r.strike.blocks / r.total * 100)} % des Bergs`],
        ['Geld ohne Multiplikatoren', r => short(r.strike.value)],
      ].map(([name, show]) => el('tr', {}, el('th', { scope: 'row' }, name), out(show)))));
    },

    play(page) {
      page.append(list('play', 'CONFIG.'));
      page.append(el('h2', {}, 'Jetpack, ganz ausgebaut'), table(['', ''], [
        ['Voller Tank reicht für', r => `${num(r.jet.seconds)} s, das sind ${whole(r.jet.reach)} Blöcke`],
        ['Vom Shop zum Gipfel', r => `${whole(r.jet.up)} hoch und ${whole(r.jet.across)} quer`],
        ['Reicht das?', r => r.jet.reach >= r.jet.up + r.jet.across ? 'Ja, auch erst hoch und dann quer' : r.jet.reach >= Math.max(r.jet.up, r.jet.across) ? 'Nur auf dem schrägen, direkten Weg' : 'Nein'],
      ].map(([name, show]) => el('tr', {}, el('th', { scope: 'row' }, name), out(show)))));
    },

    display(page) {
      page.append(list('display', 'CONFIG.', f => f.type === 'number'), el('h2', {}, 'Werkzeuge'), list('display', 'TOOLS.'), el('h2', {}, 'Farben'), list('display', '', f => f.type === 'color' && !f.path.startsWith('TOOLS.')));
    },

    help(page) {
      page.append(el('p', {}, 'So rechnet der ideale Lauf. Er kauft immer, was sich am schnellsten bezahlt macht. Echte Spieler brauchen länger, deshalb gibt es rechts den Regler für die Zeit, in der ihr wirklich abbaut. Zum Vergleichen zweier Einstellungen reicht er gut. „Frühestens“ bei den Upgrades heißt: So bald reicht das Geld, wenn ihr bis dahin gut spielt und dann nur noch dafür spart.'),
        el('dl', {}, ...modelFormulas().flatMap(([term, text]) => [el('dt', {}, term), el('dd', {}, text)])));
    },
  };
  const line = path => {
    const f = TUNING.fields.get(path);
    return el('label', { className: 'line', title: f.info }, el('span', {}, f.label), field(path, { wide: f.type === 'text' }), el('small', {}, f.type === 'number' ? `${between(limits(f))}${f.unit ? ' ' + f.unit : ''}` : ''));
  };
  const list = (tab, start, filter = () => true) => el('div', { className: 'lines' }, ...[...TUNING.fields.values()].filter(f => f.tab === tab && f.path.startsWith(start) && filter(f)).map(f => line(f.path)));

  /* ---------- The ideal run, always visible on the right ---------- */

  const both = (show, r = results) => {
    if (!r.draft) return ['…', ''];
    const now = show(r.draft), before = r.live ? show(r.live) : now;
    return [now, before === now ? '' : before];
  };
  const FACTS = [
    ['Wert des Bergs', r => short(r.value)],
    ['Preis aller Upgrades', () => null],
    ['Käufe', r => `${r.buys}, alle ${num(r.time / Math.max(1, r.buys), 0)} s`],
  ];
  function buildRun() {
    const facts = (rows, id) => {
      const dl = $(id);
      return rows.map(([name, show]) => {
        const now = el('span'), before = el('small');
        dl.append(el('dt', {}, name), el('dd', {}, now, before));
        return [show, now, before];
      });
    };
    const lines = facts(FACTS, 'tuneFacts');
    runParts = () => {
      for (const [show, now, before] of lines) {
        const [a, b] = show === FACTS[1][1] ? pricesOfAll() : both(show);
        setText(now, a);
        setText(before, b && `jetzt ${b}`);
      }
    };
    for (const n of [1, 2, 3, 4, 8]) $('tunePlayers').append(button(String(n), () => { state.players = n; changed(); }, { 'data-n': n }));
    for (const m of MAPS) $('tuneMaps').append(button(m.name, () => { state.map = m.id; changed(); }, { 'data-map': m.id }));
    const changed = () => { keep(); refresh(); calculateSoon(); };
    $('tunePace').addEventListener('input', () => { state.pace = +$('tunePace').value; changed(); });
  }
  let runParts = () => {};
  function pricesOfAll() {
    const now = short(UPGRADES.reduce((a, u) => a + sumTo(upgradeOf(u.id), upgradeOf(u.id).max), 0)), before = short(UPGRADES.reduce((a, u) => a + sumTo(u, u.max), 0));
    return [now, now === before ? '' : before];
  }

  // Income over the run, logarithmic. Dark = draft, pale = now.
  function drawCurve() {
    const c = $('tuneCurve'), dpr = Math.min(2, devicePixelRatio || 1), w = c.clientWidth, h = c.clientHeight, g = c.getContext('2d');
    if (!w) return;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!results.draft) return;
    const runs = [[results.live, '#9fb1be', 'jetzt'], [results.draft, '#16242f', 'Entwurf']].filter(([r]) => r && r.curve.length);
    if (!changedCount()) runs.shift();
    const all = runs.flatMap(([r]) => r.curve), end = Math.max(...runs.map(([r]) => r.time));
    const lo = Math.floor(Math.log10(Math.min(...all.map(p => p[1])))), hi = Math.max(lo + 1, Math.ceil(Math.log10(Math.max(...all.map(p => p[1])))));
    const X = t => 40 + t / end * (w - 48), Y = v => 8 + (1 - (Math.log10(v) - lo) / (hi - lo)) * (h - 30);
    g.font = '12px Bahnschrift, "DIN Alternate", system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    for (let e = lo, every = Math.ceil((hi - lo) / 5); e <= hi; e += every) {
      g.fillStyle = '#cbd7df';
      g.fillRect(40, Math.round(Y(10 ** e)), w - 48, 1);
      g.fillStyle = '#52677a';
      g.fillText(short(10 ** e), 34, Y(10 ** e));
    }
    g.textBaseline = 'alphabetic';
    for (const part of [0, 0.5, 1]) { g.textAlign = ['left', 'center', 'right'][part * 2]; g.fillText(clock(end * part), X(end * part), h - 4); }
    for (const [r, color] of runs) {
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.lineJoin = 'round';
      g.beginPath();
      for (const [t, v] of r.curve) g.lineTo(X(t), Y(v));
      g.stroke();
    }
    $('tuneLegend').hidden = runs.length < 2;
  }

  /* ---------- Showing everything ---------- */

  function refresh() {
    if (!state.open) return;
    for (const i of inputs) {
      mark(i);
      if (i.input !== document.activeElement) i.input.value = plain(get(i.f.path));
    }
    for (const show of outputs) show();
    runParts();
    explain(null);
    const n = changedCount(), [time, before] = both(r => r.finished ? clock(r.time) : 'nie fertig');
    setText($('tuneTime'), time);
    setText($('tuneBefore'), before && `jetzt ${before}`);
    for (const b of $('tunePlayers').children) b.setAttribute('aria-pressed', String(+b.dataset.n === state.players));
    for (const b of $('tuneMaps').children) b.setAttribute('aria-pressed', String(b.dataset.map === state.map));
    for (const b of $('tuneTabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === state.tab));
    $('tunePace').value = state.pace;
    setText($('tunePaceText'), `${state.pace} %`);
    drawCurve();

    // The mountain that is played right now would be a different one
    const mountain = results.live && results.draft && results.live.shape !== results.draft.shape && n > 0;
    setText($('tuneState'), state.message || (results.error ? results.error : n ? `${n} ${n === 1 ? 'Änderung' : 'Änderungen'} im Entwurf${mountain ? '. Der Berg wird neu gebaut, das Abgebaute ist dann weg' : ''}` : Object.keys(TUNING.live).length ? `${Object.keys(TUNING.live).length} ${Object.keys(TUNING.live).length === 1 ? 'Wert weicht' : 'Werte weichen'} von config.js ab` : 'Alle Werte wie in config.js'));
    $('tuneState').classList.toggle('bad', !!results.error);
    $('tuneApply').disabled = !n || !!results.error;
    $('tuneDiscard').disabled = !n;
    $('tuneCopy').hidden = state.tab === 'tree';   // it has its own
    $('tuneCopy').disabled = !n && !Object.keys(TUNING.live).length;
    $('tuneDefaults').disabled = [...TUNING.fields.values()].every(f => get(f.path) === f.standard);
  }
  function showTab(tab) {
    state.tab = tab;
    keep();
    inputs = [];
    outputs = [];
    current = null;
    showRange(null);
    const page = $('tunePage');
    page.textContent = '';
    page.scrollTop = 0;
    VIEWS[tab](page);
    refresh();
  }

  for (const [id, name] of TABS) $('tuneTabs').append(button(name, () => showTab(id), { 'data-tab': id }));
  buildRun();
  $('tunePage').addEventListener('scroll', () => showRange(null), { passive: true });
  const restart = () => { state.message = ''; keep(); showTab(state.tab); calculateSoon(); };
  $('tuneReset').addEventListener('click', () => {
    if (!current) return;
    const { input } = inputs.find(i => i.f === current) || {};
    set(current.path, current.standard);
    if (input) input.value = plain(current.standard);
    explain(null);
  });
  $('tuneDiscard').addEventListener('click', () => { state.draft = {}; restart(); });
  $('tuneDefaults').addEventListener('click', () => {
    state.draft = {};
    for (const f of TUNING.fields.values()) if (live(f) !== f.standard) state.draft[f.path] = f.standard;
    restart();
  });
  // Shows a message for a moment
  let telling = 0;
  function tell(text) {
    state.message = text;
    refresh();
    clearTimeout(telling);
    telling = setTimeout(() => { if (state.message === text) { state.message = ''; refresh(); } }, 5000);
  }
  // file: only the upgrades, straight into config.js. Changes in the other tabs stay a draft.
  function submit(file) {
    const draft = Object.fromEntries(Object.entries(state.draft).filter(([path]) => !file || path.startsWith('UPGRADES.')).map(([path, v]) => [path, v === TUNING.fields.get(path).standard ? null : v]));
    state.sent = file ? 'file' : true;
    state.message = 'Wird übernommen …';
    keep();
    refresh();
    if (!send({ t: 'tune', draft, file })) answer({ error: 'Keine Verbindung zum Server.' });
  }
  $('tuneApply').addEventListener('click', () => submit(false));
  $('tuneCopy').addEventListener('click', async () => {
    const { changes } = TUNING.merge(TUNING.live, state.draft);
    const lines = Object.entries(changes || {}).map(([path, v]) => `${path}: ${JSON.stringify(TUNING.fields.get(path).standard)} -> ${JSON.stringify(v)}`);
    tell(await copy(['Sloprock, geänderte Werte (config.js -> neu)', ...lines].join('\n')) ? 'Änderungen kopiert' : 'Kopieren hat nicht geklappt.');
  });
  $('editor').addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !['INPUT', 'SELECT'].includes(e.target.tagName)) return;
    e.stopPropagation();
    e.target.blur();
  });
  new ResizeObserver(() => { if (state.open) drawCurve(); }).observe($('tuneCurve'));

  // The server did not accept it. If it did, the page is loaded again instead.
  function answer({ error }) {
    state.sent = false;
    keep();
    tell(error);
  }
  return {
    answer,
    get wasOpen() { return state.open; },
    opened() {
      state.open = true;
      state.map = MOUNTAIN.id;
      state.message = '';
      const done = state.sent === 'file' ? 'Steht jetzt in config.js und gilt für alle.' : state.sent && !changedCount() ? 'Übernommen, gilt jetzt für alle.' : '';
      state.sent = false;
      showTab(state.tab);
      if (done) tell(done);
      calculateSoon();
      keep();
    },
    closed() {
      if (!state.open) return;
      state.open = false;
      showRange(null);
      keep();
      worker?.terminate();   // gives the memory back
      worker = null;
      answers = new Map();
      busy = again = false;
      liveFor = '';
      clearTimeout(timer);
    },
  };
}

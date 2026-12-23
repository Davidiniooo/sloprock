'use strict';

/* Display and input. The rules run on the server (server/sim.js): this file sends the
   pressed keys there and draws what comes back. */
(() => {
  const C = CONFIG;
  const PW = 0.7, PH = 0.9, HH = PH / 2;
  // Seconds the picture lags behind the server, so that late messages do not jerk. Adapts to the connection.
  const DELAY_MIN = 0.025, DELAY_MAX = 0.2, DELAY_SPARE = 0.02;
  const TWO_KEY = 'sloprock-two', ID_KEY = 'sloprock-id', NAME_KEYS = ['sloprock-name', 'sloprock-name-2'], COLOR_KEYS = ['sloprock-color', 'sloprock-color-2'];

  // A click with the mouse gives the keys back to the game. With the keyboard the button stays selected.
  function onClick(button, action) {
    button.addEventListener('click', e => {
      action();
      if (e.detail) button.blur();
    });
  }

  /* ---------- Mountain ---------- */

  let peak;                // topmost row with rock in it
  let W, H, hash, origin, ore, snow, totalBlocks;   // the mountain being played, origin = untouched state
  let block;               // 0 = empty, otherwise layer index + 1
  let hurt;                // damage, 0 to PROTOCOL.GONE
  let minedAt;             // for the time-lapse: play time when each block broke, 0 = not yet or unknown
  let minedBlocks = 0;

  function loadMountain(id, own) {
    ({ W, H, hash, origin, ore, snow, total: totalBlocks } = useMountain(id, own));
    peak = Math.floor(origin.findIndex(Boolean) / W);
    block = Uint8Array.from(origin);
    hurt = new Uint8Array(W * H);
    minedAt = new Uint16Array(W * H);
    minedBlocks = 0;
  }
  loadMountain();
  // The server plays on another mountain than this browser shows
  function changeMap(id, own) {
    if (id === MOUNTAIN.id && own === MOUNTAIN.own) return;
    loadMountain(id, own);
    sizeMaps();
    refreshStats();
  }

  function solid(x, y) {
    if (y >= H || x < 0 || x >= W) return true;
    return y >= 0 && block[y * W + x] > 0;
  }

  /* ---------- Progress, money, upgrades: copies of what the server says ---------- */

  const level = {};
  const S = {};            // current value of every upgrade variable
  let money = 0, playTime = 0, rate = 0, won = false, cheat = false;
  let waits = [];          // for each slot the seconds until each of ABILITIES is ready again

  function refreshStats() {
    for (const u of UPGRADES) S[u.id] = valueOf(u, level[u.id]);
  }
  const costOf = u => costAt(u, level[u.id]);
  const canAfford = cost => cheat || money >= cost;
  const unlocked = u => isUnlocked(u, level);
  function buy(u) {
    if (canShop(buyer)) { send({ t: 'buy', p: Math.max(0, players.indexOf(buyer)), id: u.id }); return; }
    $('shopFar').classList.add('nudge');
    setTimeout(() => $('shopFar').classList.remove('nudge'), 350);
  }

  const zeros = () => SOURCES.map(() => 0);
  const makeSeries = () => ({ step: C.historyStep, time: 0, cur: zeros(), rows: [] });
  let income = { recent: makeSeries(), all: makeSeries() }, incomeTime = 0;   // incomeTime = play time it was sent

  /* ---------- Players ---------- */

  // Everybody in the game by slot. "players" are the ones at this browser: one, or two in split screen.
  const makePerson = slot => ({
    slot, color: PLAYERS[Math.max(0, slot)].color, active: false, moved: false,
    x: C.spawnX + 2, y: H - HH, vy: 0, face: 1, aim: [1, 0], target: false, jet: false, fuel: 1, dry: false, swing: 0,
    firing: false, burning: false, held: 0,   // laser drill: key held, hot enough to burn, seconds held
  });
  const people = PLAYERS.map((_, slot) => makePerson(slot));
  const NOBODY = makePerson(-1);         // stands in for the second player while there is none
  let players = [people[0], NOBODY];
  let wantTwo = false;                   // split screen is switched on
  let names = [];                        // chosen name of each slot, null = none
  let colors = [];                       // index in COLORS of each slot, null = nobody there
  function showLooks(m) {
    ({ names, colors } = m);
    people.forEach((p, slot) => {
      const { color, chart } = COLORS[colors[slot] ?? slot];
      p.color = color;
      SOURCES[slot].color = chart;
    });
  }
  const nameOf = slot => names[slot] || `Spieler ${slot + 1}`;
  const two = () => players[1] !== NOBODY;
  const near = (p, q) => p !== q && p.active && q.active && Math.hypot(p.x - q.x, p.y - q.y) <= C.teamRadius;
  const teamActive = () => players.some(p => people.some(q => near(p, q)));

  function setPlaces(slots) {
    players = [people[slots[0]], slots.length > 1 ? people[slots[1]] : NOBODY];
    buyer = players[0];
    if (isOpen('shop')) showWindow(null);
    releaseKeys();
    updatePanel();
  }

  /* ---------- Keys ---------- */

  const KEYMAPS = [
    { KeyA: 'left', KeyD: 'right', KeyW: 'up', KeyS: 'down', Space: 'buy' },
    { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Enter: 'buy', NumpadEnter: 'buy', Numpad0: 'buy' },
  ];
  const TURNKEYS = { KeyQ: 'turnLeft', KeyE: 'turnRight' };   // while aiming
  // Outside the shop the key for buying fires the laser drill
  const KEYTAGS = ['W A S D', '↑ ← ↓ →'];
  const held = [new Set(), new Set()];   // pressed directions per set of keys
  const stickKeys = new Set(), padKeys = new Set();   // the same from the fingers, see "Touch"
  const sentKeys = [0, 0];

  // Alone, both sets of keys move the same player
  const playerOf = set => players[two() ? set : 0];

  function sendKeys() {
    const bits = [[...held[0], ...stickKeys, ...padKeys], [...held[1]]].map(set => set.reduce((sum, k) => sum | PROTOCOL.KEYS[k], 0));
    const wanted = two() ? bits : [bits[0] | bits[1], 0];
    wanted.forEach((k, p) => {
      if (sentKeys[p] === k || !send({ t: 'keys', p, k })) return;
      sentKeys[p] = k;
    });
  }
  function releaseKeys(who) {
    held.forEach((set, i) => { if (!who || playerOf(i) === who) set.clear(); });
    if (!who || playerOf(0) === who) dropPad();
    sendKeys();
  }
  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || ['menu', 'newGame', 'editor'].some(isOpen) || typing()) return;
    if (isOpen('orbital') && TURNKEYS[e.code]) aim.keys.add(TURNKEYS[e.code]);
    KEYMAPS.forEach((keys, i) => {
      const k = keys[e.code], p = playerOf(i);
      if (!k) return;
      setTouch(false);
      if (isOpen('orbital')) {   // the keys aim now
        if (k === 'buy' && e.target.tagName === 'BUTTON') return;
        if (k !== 'buy') aim.keys.add(k);
        else if (!e.repeat) fireOrbital(two() ? i : 0);
        e.preventDefault();
        return;
      }
      // In the shop the buyer's keys move through the skill tree
      if (isOpen('shop') && p === buyer) {
        if (k === 'buy' && e.target.tagName === 'BUTTON') return;   // the button handles it itself
        shopKey(k, e.repeat);
        e.preventDefault();
        return;
      }
      // Fires only on a new press, not while the key is still down from buying or from the chat
      if (k === 'buy' && (S.laser === 0 || e.target.tagName === 'BUTTON' || (e.repeat && !held[i].has('fire')))) return;
      held[i].add(k === 'buy' ? 'fire' : k);
      p.moved = true;
      sendKeys();
      e.preventDefault();
    });
  });
  addEventListener('keyup', e => {
    aim.keys.delete(TURNKEYS[e.code]);
    KEYMAPS.forEach((keys, i) => { aim.keys.delete(keys[e.code]); if (keys[e.code]) held[i].delete(keys[e.code] === 'buy' ? 'fire' : keys[e.code]); });
    sendKeys();
  });
  addEventListener('blur', () => { aim.keys.clear(); releaseKeys(); });

  /* ---------- Touch: a stick for the left thumb, the laser for the right one ----------

     The layout for fingers (class "touch" on the body) comes on phones and tablets, and anywhere else
     with the first touch. The keys for walking switch it off again. */

  let touch = false;
  const STICK = 46, STICK_DEAD = 12;     // px: how far the knob moves, and from where on it counts
  const stick = { id: null, x: 0, y: 0 };

  function setTouch(on) {
    if (touch === on) return;
    touch = on;
    document.body.classList.toggle('touch', on);
    chatInput.placeholder = on ? 'Nachricht an alle' : 'Nachricht an alle, Enter sendet';
    releaseKeys();
    updatePanel();
  }
  addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') setTouch(true);
    if (touch && !$('chatForm').hidden && !$('chat').contains(e.target)) closeChat();   // there is no Esc
  }, true);

  // Diagonal only upwards, for jumping and flying to the side. Downwards one digs either straight or sideways.
  function stickTo(dx, dy) {
    const steep = Math.atan2(Math.abs(dy), Math.abs(dx)) * 180 / Math.PI, on = Math.hypot(dx, dy) >= STICK_DEAD, before = [...stickKeys].join();
    stickKeys.clear();
    if (on && steep < (dy < 0 ? 62 : 48)) stickKeys.add(dx < 0 ? 'left' : 'right');
    if (on && steep >= (dy < 0 ? 28 : 48)) stickKeys.add(dy < 0 ? 'up' : 'down');
    if (stickKeys.size) playerOf(0).moved = true;
    if ([...stickKeys].join() !== before) sendKeys();
    $('stick').firstElementChild.style.transform = `translate(${dx}px, ${dy}px)`;
  }
  // The stick appears where the finger lands and stays there until it is lifted. Only the knob follows, as far as the edge.
  function dragStick(e) {
    if (e.pointerId !== stick.id) return;
    const dx = e.clientX - stick.x, dy = e.clientY - stick.y, far = Math.max(1, Math.hypot(dx, dy) / STICK);
    stickTo(dx / far, dy / far);
  }
  function dropStick() {
    stick.id = null;
    $('stick').classList.remove('held');
    $('stick').style.left = $('stick').style.top = '';
    stickTo(0, 0);
  }
  function dropPad() {
    if (stick.id !== null) dropStick();
    padKeys.clear();
    $('fireButton').classList.remove('held');
  }
  function buildPad() {
    const view = $('view');
    view.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' || !touch || stick.id !== null || Object.keys(WINDOWS).some(isOpen) || e.clientX > innerWidth * 0.6) return;
      Object.assign(stick, { id: e.pointerId, x: e.clientX, y: e.clientY });
      view.setPointerCapture(e.pointerId);
      $('stick').classList.add('held');
      $('stick').style.left = `${stick.x}px`;
      $('stick').style.top = `${stick.y}px`;
      dragStick(e);
    }, true);
    view.addEventListener('pointermove', dragStick);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) view.addEventListener(type, e => { if (e.pointerId === stick.id) dropStick(); });

    const fire = $('fireButton');
    fire.append(icon(upgradeOf('laser').icon));
    const setFire = on => {
      fire.classList.toggle('held', on);
      if (on) { padKeys.add('fire'); playerOf(0).moved = true; } else padKeys.delete('fire');
      sendKeys();
    };
    fire.addEventListener('pointerdown', e => { e.preventDefault(); fire.setPointerCapture(e.pointerId); setFire(true); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) fire.addEventListener(type, () => { if (padKeys.has('fire')) setFire(false); });
    // Browsers make clicks only for the first finger. While that one is on the stick, others press buttons, too.
    let pressed = null, clicked = null;
    addEventListener('pointerdown', e => {
      if (e.pointerType === 'touch' && !e.isPrimary) pressed = { id: e.pointerId, el: e.target.closest('button:not(#pad *, #upBuy)') };
    }, true);
    addEventListener('pointerup', e => {
      if (e.pointerId !== pressed?.id) return;
      const { el } = pressed;
      pressed = null;
      if (!el?.contains(document.elementFromPoint(e.clientX, e.clientY))) return;
      clicked = { el, at: performance.now() };
      el.click();
    }, true);
    addEventListener('click', e => {   // in case a browser does make one
      if (e.isTrusted && clicked?.el.contains(e.target) && performance.now() - clicked.at < 500) { e.stopImmediatePropagation(); e.preventDefault(); }
    }, true);
    // Holding a finger down must not open the menu of the browser
    addEventListener('contextmenu', e => { if (touch && !['INPUT', 'TEXTAREA'].includes(e.target.tagName) && e.target.id !== 'address') e.preventDefault(); });

    // The panels below start where the ones in the corners end
    const measure = new ResizeObserver(() => {
      const { offsetTop: top, offsetHeight: high } = $('mountain'), intro = $('intro');   // the first hint hangs below the panel
      $('stage').style.setProperty('--mountain', `${top + Math.max(high, intro.offsetTop + intro.offsetHeight)}px`);
      $('stage').style.setProperty('--wallet', `${$('wallet').offsetTop + $('wallet').offsetHeight}px`);
    });
    measure.observe($('mountain'));
    measure.observe($('intro'));
    measure.observe($('wallet'));

    // Phones show a lot of browser around the game. iPhones cannot do this, there the button stays away.
    const page = document.documentElement;
    $('fullButton').hidden = !document.fullscreenEnabled;
    $('fullButton').addEventListener('click', () => {
      (document.fullscreenElement ? document.exitFullscreen() : page.requestFullscreen({ navigationUI: 'hide' })).catch(() => { /* not allowed here */ });
      showWindow(null);
    });
    document.addEventListener('fullscreenchange', () => {
      setText($('fullButton'), document.fullscreenElement ? 'Vollbild beenden' : 'Vollbild');
      $('fullButton').setAttribute('aria-pressed', String(!!document.fullscreenElement));
    });
    $('noteButton').addEventListener('click', () => showWindow('notes'));
  }

  /* ---------- Connection ---------- */

  // Kept while the tab is open: after a lost connection one goes on at the same place
  const stored = (store, key) => { try { return store().getItem(key); } catch { return null; } };
  const keep = (store, key, value) => { try { store().setItem(key, value); } catch { /* works without */ } };
  const tab = () => sessionStorage, browser = () => localStorage;
  const myId = stored(tab, ID_KEY) || [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
  keep(tab, ID_KEY, myId);
  wantTwo = stored(browser, TWO_KEY) === '1';

  // The lobby is part of the address: /CODE/. The start page (home.js) shows the ones played last.
  const LOBBY = location.pathname.split('/')[1];
  function rememberLobby() {
    let codes = [];
    try { codes = JSON.parse(stored(browser, LOBBIES_KEY)) || []; } catch { /* starts anew */ }
    keep(browser, LOBBIES_KEY, JSON.stringify([LOBBY, ...codes.filter(c => c !== LOBBY)].slice(0, 30)));
  }

  let heard = 0;           // when the server last said something
  let socket = null, build = null, wasOver = null, address = null;

  function send(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }
  function connect() {
    const ws = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/${LOBBY}/ws`);
    let full = false;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => send({ t: 'join', id: myId, two: wantTwo, names: NAME_KEYS.map(k => stored(browser, k) || ''), colors: COLOR_KEYS.map(k => Number(stored(browser, k) ?? NaN)) });
    ws.onmessage = e => {
      heard = performance.now();
      if (typeof e.data !== 'string') { receive(e.data); return; }
      const m = JSON.parse(e.data);
      if (m.t === 'full') { full = true; showNotice(`Das Spiel ist voll (${m.max} Spieler). Sobald ein Platz frei wird, geht es los.`); }
      else MESSAGES[m.t]?.(m);
    };
    ws.onclose = () => {
      if (!full) showNotice('Keine Verbindung zum Server. Neuer Versuch läuft …');
      setTimeout(connect, 1500);
    };
  }
  // Phones stop pages in the background. The connection is often dead afterwards without anybody noticing.
  document.addEventListener('visibilitychange', () => {
    releaseKeys();
    if (document.hidden) return;
    const back = performance.now(), ws = socket;
    setTimeout(() => {
      if (document.hidden || heard > back || ws !== socket || ws.readyState !== WebSocket.OPEN) return;
      ws.onclose = ws.onmessage = null;
      ws.close();
      connect();
    }, 2500);
  });
  function showNotice(text) {
    $('notice').hidden = !text;
    setText($('notice'), text || '');
  }

  const MESSAGES = {
    hello(m) {
      if (build && build !== m.build) { location.reload(); return; }   // the server was updated
      build = m.build;
      changeMap(m.map, m.seed);
      rebuild.time = Infinity;
      shots = m.shots.map(followShot);
      address = m.address;
      document.body.classList.toggle('public', m.public);
      rememberLobby();
      queue.length = arrivals.length = 0;
      shift = null;
      delay = DELAY_MIN + DELAY_SPARE;
      showLooks(m);
      showVote(null);
      sentKeys.fill(0);
      wasOver = null;
      showNotice(null);
      MESSAGES.state(m.state);
      setPlaces(m.slots);
      showHistory(m.chat);
      restartLag();
      if (m.vote) showVote(m.vote);
      else if (editor.wasOpen && !editorOpen) showWindow('editor');   // the page was loaded again because of new values
    },
    vote(m) { showVote(m.vote); },
    building() { showNotice('Der Berg wird aufgebaut …'); },
    map(m) {
      changeMap(m.map, m.seed);
      rebuild.time = Infinity;
      rebuild.due = m.rebuild;
      sentKeys.fill(0);   // everybody starts anew there, also with the keys
      shots = [];
      finale.time = Infinity;
      showNotice(null);
      restartLag();
    },
    shot(m) { shots.push(followShot(m.shot)); },
    places(m) { sentKeys.fill(0, m.slots.length); setPlaces(m.slots); },
    state(m) {
      Object.assign(level, m.level);
      ({ money, rate, playTime, won, cheat, waits } = m);
      refreshStats();
      if (won !== wasOver) {
        if (won && wasOver === false) startFinale();   // only for those who are there
        if (won) win();
        else { $('win').hidden = true; finale.time = Infinity; if (isOpen('replay')) showWindow(null); }
        wasOver = won;
      }
      updatePanel();
    },
    income(m) {
      income = m.series;
      incomeTime = m.playTime;
      if (isOpen('incomeScreen')) drawIncome();
    },
    replay(m) { startReplay(m); },
    chat(m) { showMessage(m); },
    names(m) { showLooks(m); updatePanel(); showLook(); },
    note(m) { noteSaved(m); },
    notes(m) { noteList = m.list; drawNotes(); },
    notesChanged() { if (isOpen('notesScreen')) send({ t: 'notes' }); },
    stats(m) { answerLag(m); },
    tuning(m) { editor.answer(m); },
    tuned(m) { if (m.build !== build) location.reload(); },   // new values: everything is set up again with them
  };

  /* ---------- Snapshots: played back a moment later, positions in between are interpolated ---------- */

  const queue = [];        // snapshots, queue[0] is the last one already reached
  const arrivals = [];     // of the last second: server clock minus our clock when a snapshot came in
  let fastest = 0;         // the largest of them
  let delay = DELAY_MIN + DELAY_SPARE;   // what this connection needs to run smoothly
  let shift = null;        // what is added to our clock to get the moment that is drawn
  const drones = [];
  let drawnTime = 0;       // moment that is drawn, in the time of the server

  function receive(buffer) {
    if (PROTOCOL.typeOf(buffer) === PROTOCOL.WORLD) { applyWorld(PROTOCOL.decodeWorld(buffer)); return; }
    const s = PROTOCOL.decodeSnapshot(buffer);
    s.time = s.tick / PROTOCOL.TICKS;
    lag.gap = Math.max(lag.gap, performance.now() - lag.heard);
    lag.heard = performance.now();
    /* The fastest message of the last second tells the true difference between the clocks, the
       others were late. The delay covers the latest ones and only slowly gets shorter again.
       Real interruptions are left out, no delay could hide those. */
    arrivals.push(s.time - performance.now() / 1000);
    if (arrivals.length > PROTOCOL.TICKS) arrivals.shift();
    fastest = Math.max(...arrivals);
    const late = fastest - arrivals[arrivals.length - 1];
    delay = clamp(late > DELAY_MAX ? delay : Math.max(delay - 0.0001, late + DELAY_SPARE), DELAY_MIN, DELAY_MAX);
    queue.push(s);
    // Nothing is drawn while the tab is in the background: just keep the mountain up to date
    while (queue.length > 60) reach(queue[1], true);
  }

  // Playback has arrived at snapshot s = queue[1]: drop the one before, apply what happened
  function reach(s, quiet) {
    queue.shift();
    s.started = true;
    apply(s, quiet);
  }
  function apply(s, quiet) {
    for (const p of people) p.active = false;
    for (const q of s.players) Object.assign(people[q.slot], { active: true, face: q.face, aim: q.aim, target: q.target, jet: q.jet, dry: q.dry, fuel: q.fuel, vy: q.vy, firing: q.firing, burning: q.burning });
    while (drones.length < s.drones.length) drones.push({ x: 0, y: 0, tx: -1, ty: -1, fire: 0 });
    drones.length = s.drones.length;
    s.drones.forEach((d, i) => { if (d.shot) Object.assign(drones[i], { tx: d.shotX, ty: d.shotY, fire: 1 }); });
    for (const t of s.strikes) {
      const x = t.i % W, y = t.i / W | 0;
      if (!t.laser) people[t.slot].swing = 1;
      if (quiet) continue;
      if (!t.laser) burst(x + 0.5 - t.dir[0] * 0.5, y + 0.5 - t.dir[1] * 0.5, blockColor(t.i), 2);
      if (t.gain > 0) floats.push({ x: x + 0.5, y: y + 0.2, text: '+' + short(t.gain), color: ore[t.i] ? oreOf(t.i).color : '#ffffff', life: 1, size: 0.5 });
      if (t.luck > 0) floats.push({ x: x + 0.5, y: y - 0.45, text: '+' + short(t.luck), color: GOLD, life: 1.5, size: 0.68 });   // above the other one
    }
    for (const [i, damage] of s.changes) {
      hurt[i] = damage;
      if (damage !== PROTOCOL.GONE || !block[i]) continue;
      if (!quiet) burst(i % W + 0.5, (i / W | 0) + 0.5, blockColor(i), 6);
      block[i] = 0;
      minedBlocks++;
      paintMap(i);
    }
  }
  function applyWorld(state) {
    queue.length = 0;
    hurt.set(state);
    minedBlocks = 0;
    for (let i = 0; i < W * H; i++) {
      block[i] = hurt[i] === PROTOCOL.GONE ? 0 : origin[i];
      if (origin[i] && !block[i]) minedBlocks++;
    }
    bits.length = floats.length = 0;
    paintWholeMap();
    if (rebuild.due) startRebuild();
    updatePanel();
  }

  function playBack(dt) {
    if (!queue.length) return;
    // Changes are spread out: the picture runs slightly slower or faster for a moment instead of jumping
    const goal = fastest - delay;
    if (shift === null || Math.abs(goal - shift) > 0.5) shift = goal;
    else shift += clamp(goal - shift, -0.3 * dt, 0.1 * dt);
    const now = drawnTime = performance.now() / 1000 + shift;
    if (!queue[0].started) { queue[0].started = true; apply(queue[0], false); }
    while (queue.length > 1 && queue[1].time <= now) reach(queue[1], false);
    const [from, to = from] = queue;
    const part = to === from ? 0 : clamp((now - from.time) / (to.time - from.time), 0, 1);
    const move = (o, a, b) => {
      const jump = !b || Math.abs(a.x - b.x) + Math.abs(a.y - b.y) > 5;   // back to the start, not a movement
      o.x = jump ? a.x : lerp(a.x, b.x, part);
      o.y = jump ? a.y : lerp(a.y, b.y, part);
    };
    for (const p of from.players) move(people[p.slot], p, to.players.find(q => q.slot === p.slot));
    from.drones.forEach((d, i) => move(drones[i], d, to.drones[i]));
  }

  function updateLooks(dt) {
    for (const p of people) {
      p.swing = Math.max(0, p.swing - dt * Math.max(5, S.hitRate * 1.2));
      p.held = p.active && p.firing ? p.held + dt : 0;
      if (p.active && p.burning && Math.random() < dt * 25 * beamWidth(p)) {
        const end = beamEnd(p);
        if (end.i >= 0) burst(end.x, end.y, Math.random() < 0.5 ? beamColor() : blockColor(end.i), 1);
      }
      if (p.active && p.jet && Math.random() < dt * 30) {
        bits.push({ x: p.x - p.face * 0.42, y: p.y + 0.4, vx: (Math.random() - 0.5) * 2, vy: 5, color: ORE, life: 0.3 });
      }
    }
    for (const d of drones) d.fire = Math.max(0, d.fire - dt * 6);
  }

  // Each level has its colour. The beam of the highest one also grows with its power.
  const hotLaser = () => level.laser >= C.laserRampLevel;
  const beamColor = () => C.laserColors[clamp(level.laser, 1, C.laserColors.length) - 1];
  const beamWidth = p => !hotLaser() ? 1 : 0.5 + 2 * Math.log(laserPower(p.held) / laserPower(0)) / Math.log(laserPower(Infinity) / laserPower(0));

  // Where the beam of p ends: x, y and the block i it burns, -1 = none, it goes on to the edge of the world
  function beamEnd(p) {
    const [dx, dy] = p.aim;
    let x = Math.floor(p.x) + dx, y = Math.floor(p.y) + dy;
    while (x >= 0 && x < W && y >= -C.skyLimit * 3 && y < H) {
      if (y >= 0 && block[y * W + x]) return { x: dx ? x + (dx < 0 ? 1 : 0) : p.x, y: dy ? y + (dy < 0 ? 1 : 0) : p.y, i: y * W + x };
      x += dx;
      y += dy;
    }
    return { x: dx ? clamp(x, 0, W) : p.x, y: dy ? Math.min(y, H) : p.y, i: -1 };
  }

  /* ---------- Effects ---------- */

  const bits = [], floats = [];

  function burst(x, y, color, n) {
    if (bits.length > 260) return;
    for (let i = 0; i < n; i++) {
      bits.push({ x, y, vx: (Math.random() - 0.5) * 7, vy: -Math.random() * 6, color, life: 0.5 + Math.random() * 0.3 });
    }
  }
  function updateEffects(dt) {
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i];
      b.vy += 24 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      if (b.life <= 0) bits.splice(i, 1);
    }
    for (let i = floats.length - 1; i >= 0; i--) {
      floats[i].y -= dt * 1.4;
      floats[i].life -= dt * 1.3;
      if (floats[i].life <= 0) floats.splice(i, 1);
    }
    if (floats.length > 40) floats.splice(0, floats.length - 40);
  }

  // How far the picture is off right now, in pixels. power: 0 to 1
  const calmMotion = matchMedia('(prefers-reduced-motion: reduce)');
  function quake(power) {
    if (calmMotion.matches || power <= 0) return [0, 0];
    const t = performance.now() / 1000, far = C.quake * dpr * power;
    return [far * (Math.sin(t * 73) * 0.6 + Math.sin(t * 117 + 1) * 0.4), far * (Math.sin(t * 89 + 2) * 0.6 + Math.sin(t * 131) * 0.4)];
  }

  /* ---------- The mountain is gone: all of it becomes "100 %" ----------
     The mountain builds itself up once more, is sucked into one point, and bursts. Its blocks fly
     apart and settle as "100 %", light rock on top and dark rock at the bottom, as in the mountain.
     Then everybody who is there drops in and jumps. Drawn over the whole window. */

  const finale = { time: Infinity, parts: [], rest: 1 };
  const FINALE_PARTS = 1800;                        // about this many squares stand for the mountain
  const BANG = 4.7, SETTLED = 6.3;                  // seconds
  const DIGITS = (() => {
    const one = ['.#.', '##.', '.#.', '.#.', '.#.', '.#.', '###'], zero = ['.##.', '#..#', '#..#', '#..#', '#..#', '#..#', '.##.'];
    const percent = ['##..#', '##..#', '...#.', '..#..', '.#...', '#..##', '#..##'];
    return one.map((line, y) => [line, zero[y], zero[y], '', percent[y]].join('.'));
  })();
  const ease = t => t * t * (3 - 2 * t);
  const phase = (from, to) => clamp((finale.time - from) / (to - from), 0, 1);

  function startFinale() {
    if (calmMotion.matches) return;
    const step = Math.max(1, Math.round(Math.sqrt(totalBlocks / FINALE_PARTS))), parts = [];
    let peak = H;
    for (let x = 0; x < W; x += step) {
      let top = 0;
      while (top < H && !origin[top * W + x]) top++;
      peak = Math.min(peak, top);
      for (let y = H - 1 - (step >> 1); y >= top; y -= step) {
        const i = y * W + x, wait = hash(x, y, 11);
        // rank: from the outer layer to the core, ores anywhere
        parts.push({ x: x + 0.5, y: y + 0.5, color: blockColor(i), wait, turn: hash(x, y, 12), rank: ore[i] ? wait * LAYERS.length : origin[i] - 1 + wait });
      }
    }
    // As many squares per cell of the digits as there are. Those that are left over just fly away.
    const cells = DIGITS.flatMap((line, y) => [...line].map((c, x) => c === '#' && [x, y]).filter(Boolean)), fine = Math.max(1, Math.floor(Math.sqrt(parts.length / cells.length)));
    const goals = cells.flatMap(([x, y]) => Array.from({ length: fine * fine }, (_, k) => [x + (k % fine + 0.5) / fine, y + (Math.floor(k / fine) + 0.5) / fine]));
    goals.sort((a, b) => a[1] - b[1]);
    const chosen = parts.map(p => [p.turn, p]).sort((a, b) => a[0] - b[0]).slice(0, goals.length).map(([, p]) => p).sort((a, b) => a.rank - b.rank);
    chosen.forEach((p, k) => { p.goal = goals[k]; });
    Object.assign(finale, { time: 0, parts, step, peak, fine });
    showWindow(null);
    $('stage').classList.add('finale');
  }
  function updateFinale(dt) {
    finale.time += dt;
    if (finale.time > C.finaleSeconds + 0.6) $('stage').classList.remove('finale');
  }

  function drawFinale() {
    const t = finale.time;
    if (t > C.finaleSeconds + 0.5) return;
    const unit = Math.min(vw, vh), cx = vw / 2, cy = vh * 0.36, ground = vh * 0.78;
    const s = Math.min(vw * 0.72 / W, vh * 0.5 / (H - finale.peak)), ox = cx - W * s / 2, oy = ground - H * s;
    const cell = Math.min(vw * 0.62 / DIGITS[0].length, vh * 0.24 / DIGITS.length), textX = cx - DIGITS[0].length * cell / 2, textY = vh * 0.12;
    const shown = Math.min(phase(0, 0.7), 1 - phase(C.finaleSeconds, C.finaleSeconds + 0.5)), after = t - BANG;
    ctx.save();
    ctx.globalAlpha = shown;
    ctx.fillStyle = '#eef3f6';
    ctx.fillRect(0, 0, vw, vh);
    ctx.translate(...quake(after > 0 ? Math.exp(-after * 3.5) : Math.max(0.6 * (1 - phase(0, 0.7)), 0.5 * phase(2.2, 4.4) ** 2 * (1 - phase(4.45, 4.55)))));

    // The core: grows with every square that arrives, and holds its breath before it bursts
    if (after < 0) {
      const part = phase(2.9, 4.45), r = unit * 0.055 * Math.sqrt(part) * (1 - 0.75 * ease(phase(4.45, BANG)));
      if (part > 0) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * t * 0.9);
        for (const [size, color, alpha] of [[1.7, DIAMOND.color, 0.3], [1, DIAMOND.color, 1], [0.55, '#ffffff', 1]]) {
          ctx.globalAlpha = shown * alpha;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(-r * size, -r * size, 2 * r * size, 2 * r * size, r * size * 0.25);
          ctx.fill();
        }
        ctx.restore();
      }
    } else if (after < 1.4) {
      const ring = after / 1.4;
      ctx.strokeStyle = DIAMOND.color;
      for (const [far, width] of [[1.1, 6], [0.7, 2.5]]) {
        ctx.globalAlpha = shown * (1 - ring) ** 1.5;
        ctx.lineWidth = width * dpr;
        ctx.beginPath();
        ctx.arc(cx, cy, unit * far * (1 - (1 - ring) ** 3), 0, 7);
        ctx.stroke();
      }
    }

    const size = finale.step * s;
    for (const p of finale.parts) {
      let x = ox + p.x * s, y = oy + p.y * s, z = size, alpha = 1;
      if (after < 0) {
        // Falls into place, column by column, and later leaves from the top in a spiral
        const at = 0.3 + 0.8 * p.x / W + 0.2 * p.wait, seen = phase(at, at + 0.35), start = 1.9 + 1.1 * (p.y - finale.peak) / (H - finale.peak) + 0.3 * p.wait, way = phase(start, start + 1.15);
        if (!seen || way >= 1) continue;
        y -= (1 - ease(seen)) * unit * 0.12;
        alpha = seen;
        if (way) {
          const k = way * way, r = Math.hypot(x - cx, y - cy) * (1 - k), a = Math.atan2(y - cy, x - cx) + k * (2.6 + p.turn);
          x = cx + Math.cos(a) * r;
          y = cy + Math.sin(a) * r;
          z *= 1 - 0.75 * k;
        }
      } else {
        const a = p.turn * 911 % 7, out = 1 - Math.exp(-after * 4), far = unit * (0.15 + 0.55 * p.wait) * out;
        x = cx + Math.cos(a) * far * 1.5;
        y = cy + Math.sin(a) * far;
        if (p.goal) {
          const at = BANG + 0.35 + 0.35 * p.wait, k = ease(phase(at, SETTLED - 0.35 + 0.35 * p.wait)), wave = phase(SETTLED + 0.2 + p.goal[0] * 0.03, SETTLED + 0.6 + p.goal[0] * 0.03);
          const goal = cell / finale.fine;
          x = lerp(x, textX + p.goal[0] * cell, k);
          y = lerp(y, textY + p.goal[1] * cell - Math.sin(wave * Math.PI) * cell * 0.45, k);
          z = lerp(size, goal * 0.9, k);
        } else {
          y += after * after * unit * 0.35;
          alpha = 1 - clamp(after / 1.3, 0, 1);
          if (!alpha) continue;
        }
      }
      ctx.globalAlpha = shown * alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(x - z / 2, y - z / 2, z, z);
    }

    drawTeam(shown, unit);
    if (after > 0 && after < 0.5) {
      ctx.globalAlpha = shown * 0.9 * (1 - after / 0.5) ** 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-vw, -vh, 3 * vw, 3 * vh);
    }
    ctx.restore();
  }
  // Everybody drops in below, side by side, and then they jump one after the other
  function drawTeam(shown, unit) {
    const crowd = people.filter(p => p.active), foot = vh * 0.88, w = unit * 0.06, h = w * PH / PW, gap = Math.min(w * 2.6, vw * 0.9 / crowd.length);
    ctx.textAlign = 'center';
    ctx.font = `600 ${Math.round(clamp(gap * 0.15, 10 * dpr, 16 * dpr))}px ${FONT}`;
    crowd.forEach((p, k) => {
      const at = SETTLED - 0.5 + 0.12 * k, fall = phase(at, at + 0.5), since = finale.time - at - 0.5;
      if (!fall) return;
      // Once landed: a small bounce, then a jump every 1.2 seconds
      const beat = since < 0 ? 0 : (since % 1.2) / 0.55, jump = beat < 1 ? Math.sin(beat * Math.PI) * h * (since < 0.55 ? 0.35 : 0.75) : 0;
      const x = vw / 2 + (k - (crowd.length - 1) / 2) * gap, y = foot - jump - (1 - fall * fall) * vh * 0.9, squash = since > 0 && beat > 1 && beat < 1.25 ? 0.88 : 1;
      ctx.globalAlpha = shown;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h * squash, w, h * squash, w * 0.22);
      ctx.fill();
      ctx.fillStyle = INK;
      for (const side of [-1, 1]) ctx.fillRect(x + side * w * 0.17 - w * 0.08, y - h * squash * 0.68, w * 0.16, w * 0.24);
      if (since < 0) return;
      ctx.globalAlpha = shown * Math.min(1, since * 3);
      ctx.fillText(nameOf(p.slot), x, foot + 26 * dpr);
    });
  }

  /* ---------- A new mountain after the end ----------

     It builds itself up from the ground, its blocks fall from the sky. Everybody sees the whole of it
     meanwhile, then the camera goes to the players, who are back at the start. */

  const rebuild = { time: Infinity, due: false, parts: [], landed: 0, step: 1 };   // due = as soon as the new world is here
  const REBUILD_PARTS = 2400, REBUILD_FALL = 0.7;   // squares of step x step blocks, seconds in the air
  const rebuilding = () => rebuild.time < C.rebuildSeconds;

  function startRebuild() {
    showWindow(null);
    Object.assign(rebuild, { time: 0, due: false, parts: [], landed: 0 });
    Object.assign(cam, { far: 1, k: 0, split: false });
    if (calmMotion.matches) return;
    const step = rebuild.step = Math.max(1, Math.round(Math.sqrt(totalBlocks / REBUILD_PARTS))), rise = C.rebuildSeconds - REBUILD_FALL - 0.7;
    for (let y = H - step; y > peak - step; y -= step) for (let x = 0; x < W; x += step) {
      let rock = -1;
      for (let k = step * step - 1; k >= 0 && rock < 0; k--) {
        const i = (y + (k / step | 0)) * W + x + k % step;
        if (x + k % step < W && origin[i]) rock = i;
      }
      if (rock >= 0) rebuild.parts.push({ x, y, color: blockColor(rock), land: 0.2 + REBUILD_FALL + rise * (H - step - y) / (H - peak) + 0.4 * hash(x, y, 13) });
    }
    rebuild.parts.sort((a, b) => a.land - b.land);
    paintAll(mapLayerCtx, () => true);
    paintAll(replayLayerCtx, () => false);   // the finished picture, what has landed is copied from there
  }
  function updateRebuild(dt) {
    if (!rebuilding()) return;
    rebuild.time += dt;
    const { parts, step } = rebuild;
    for (; rebuild.landed < parts.length && parts[rebuild.landed].land <= rebuild.time; rebuild.landed++) {
      const { x, y } = parts[rebuild.landed];
      mapLayerCtx.drawImage(replayLayer, x, y - MAP_TOP, step, step, x, y - MAP_TOP, step, step);
    }
    if (!rebuilding()) paintWholeMap();
  }
  // What is still falling
  function drawRebuild(ox, oy, s) {
    const { parts, step, time } = rebuild;
    for (let n = rebuild.landed; n < parts.length; n++) {
      const p = parts[n], k = 1 - (p.land - time) / REBUILD_FALL;
      if (k <= 0) break;   // the others come later
      ctx.globalAlpha = Math.min(1, k * 3);
      ctx.fillStyle = p.color;
      ctx.fillRect(ox + p.x * s, oy + (p.y - (1 - k * k) * (H - peak) * 0.5) * s, step * s, step * s);
    }
    ctx.globalAlpha = 1;
  }

  /* ---------- Colours ---------- */

  const DIAMOND = ORES[ORES.length - 1];
  const SKY = '#d9e3ea', GHOST = '#c6d3dc', GROUND = '#aebdc9', GROUND_TOP = '#9aacb9';
  const ORE = '#6fe0e4', SEEKER = '#ff3030', GOLD = '#ffd23f', INK = '#16242f';
  const rgb = (c, f) => `rgb(${c.map(v => clamp(Math.round(v * f), 0, 255)).join()})`;
  const SHADES = [0.94, 0.98, 1.02, 1.07];
  const PALETTE = LAYERS.map(l => ({
    fill: SHADES.map(f => rgb(l.color, f)),
    edge: rgb(l.color, 0.84),
    light: rgb(l.color, 1.25),
  }));
  const SNOW = { fill: ['#f1f6f9', '#f5f9fb', '#f9fbfd', '#fdfefe'], edge: '#dbe6ed', light: '#ffffff' };
  const paletteOf = i => snow[i] ? SNOW : PALETTE[origin[i] - 1];
  const oreOf = i => ORES[ore[i] - 1];   // undefined = plain rock
  const blockColor = i => ore[i] ? oreOf(i).color : paletteOf(i).fill[2];

  /* ---------- Camera: one view while both players fit in, otherwise split ---------- */

  const canvas = $('view'), ctx = canvas.getContext('2d', { alpha: false });
  let vw = 1, vh = 1, dpr = 1;
  const cam = { s: 0, x: 0, y: 0, split: false, k: 0, left: 0, flash: 0, own: [{ x: 0, y: 0 }, { x: 0, y: 0 }], ready: false, far: 0, near: 0 };
  let overview = false;    // zoomed out until the whole mountain is visible (key M), one goes on playing meanwhile

  function resize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    vw = canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    vh = canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  }
  new ResizeObserver(resize).observe(canvas);

  // Do not look below the ground. For fingers there is more of it in high windows, the thumbs cover that part.
  const floorCam = (y, s) => Math.min(y, H + (touch ? clamp(vh / s * 0.27, 4, 9) : 4) - vh / s / 2);

  function updateCamera(dt) {
    const [a, b] = players;
    const sMax = clamp(touch ? Math.min(vh / 14, vw / 18) : Math.min(vh / 20, vw / 26), 12 * dpr, 44 * dpr), sMin = sMax * 0.6;
    const far = rebuilding() || overview && !(b.active && isOpen('shop'));   // with two, the shop needs one half and the other one goes on playing
    cam.far = calmMotion.matches ? +far : clamp(cam.far + (far ? dt : -dt) / 0.7, 0, 1);
    cam.near = sMin * 0.9;
    const quick = cam.ready ? 1 - Math.exp(-dt * 7) : 1;
    const slow = cam.ready ? 1 - Math.exp(-dt * 3.5) : 1;
    let mx = a.x, my = a.y, want = sMax;

    if (b.active) {
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      mx = (a.x + b.x) / 2;
      my = (a.y + b.y) / 2;
      const fit = Math.min(vw * 0.55 / Math.max(dx, 1), vh * 0.55 / Math.max(dy, 1));
      const shopping = isOpen('shop');   // always split then: one half for the shop, one to keep playing
      if (far) cam.split = false;
      else if (cam.split) {
        // Merge at once when both fit again. The 4 % gap prevents flickering at the limit.
        if (!shopping && fit > sMin * 1.04) cam.split = false;
      } else if (shopping || fit < sMin) {
        cam.split = true;
        if (!shopping) cam.flash = 1;
        if (cam.k < 0.02) cam.left = a.x <= b.x ? 0 : 1;
      }
      want = cam.split ? sMax * 0.75 : clamp(fit, sMin, sMax);
    } else if (cam.split || cam.k > 0) {   // the second player was removed: at once, there is no other half to move
      cam.split = false;
      cam.k = cam.flash = 0;
      cam.x = cam.own[0].x;
      cam.y = cam.own[0].y;
    }
    cam.s = lerp(cam.s, want, slow);
    cam.x = lerp(cam.x, mx, quick);
    cam.y = lerp(cam.y, floorCam(my - 2, cam.s), quick);
    players.forEach((p, i) => {
      cam.own[i].x = lerp(cam.own[i].x, p.x, quick);
      cam.own[i].y = lerp(cam.own[i].y, floorCam(p.y - 1, cam.s), quick);
    });
    cam.flash = Math.max(0, cam.flash - dt / C.splitFlash);
    cam.k = clamp(cam.k + (cam.split ? dt : -dt) * 2.2, 0, 1);
    cam.ready = true;
  }

  /* What the camera shows on the way to the overview: x, y and s without it become [x, y, s] with it.
     off = how far the middle of a half is from the middle of the window, in pixels. */
  function zoomedOut(x, y, s, off = 0) {
    if (!cam.far) return [x, y, s];
    const top = 54 * dpr, bottom = (touch ? 40 : 70) * dpr, high = H - peak, free = vh - top - bottom;   // for names above, buttons below
    const least = Math.min(s, vw / W, free / high), part = ease(cam.far), now = s * (least / s) ** part;
    const ground = vh - bottom - (free - high * least) / 2;   // where the ground starts in the window
    const farX = W / 2 + off / least, farY = H - (ground - vh / 2) / least;
    const stay = least === s ? 1 - part : (1 / now - 1 / least) / (1 / s - 1 / least);   // like this everything moves in a straight line
    return [farX + (x - farX) * stay, farY + (y - farY) * stay, now];
  }

  /* ---------- Drawing ---------- */

  function render() {
    const s = cam.s;
    if (cam.k <= 0) {
      drawShaken(0, vw, ...zoomedOut(cam.x, cam.y, s));
      drawFinale();
      return;
    }
    const k = ease(cam.k), half = Math.round(vw / 2);
    for (let side = 0; side < 2; side++) {
      const who = side === 0 ? cam.left : 1 - cam.left, own = cam.own[who];
      const off = (side ? 1 : -1) * vw / 4, jointX = cam.x + off / s, width = side ? vw - half : half;
      drawShaken(side * half, width, ...zoomedOut(lerp(jointX, own.x, k), lerp(cam.y, own.y, k), s, off));
      if (cam.flash > 0) drawGlow(side * half, width, players[who].color, cam.flash);
    }
    ctx.globalAlpha = k;
    ctx.fillStyle = '#eef3f6';
    ctx.fillRect(half - 2 * dpr, 0, 4 * dpr, vh);
    ctx.globalAlpha = 1;
    drawFinale();
  }

  /* A view while orbital strikes come down: everybody feels them, the closer the more. Where the beam
     is out of sight, the edge glows on that side. With several of them the one that is felt most counts. */
  function drawShaken(left, width, cx, cy, s) {
    let worst = null;
    for (const o of shots) {
      const power = shotPower(o), sight = width / 2 / s;
      if (!power) continue;
      const { dx, dy } = o.path, off = o.x + dx / dy * (cy - o.y) - cx, near = 1 - 0.6 * clamp((Math.abs(off) - sight) / 150, 0, 1);
      if (!worst || power * near > worst.power * worst.near) worst = { o, power, near, off, sight };
    }
    if (!worst) { drawView(cx, cy, left, width, s); return; }
    const { o, power, near, off, sight } = worst, [qx, qy] = quake(power * near);
    drawView(cx + qx / s, cy + qy / s, left, width, s);
    const hit = o.landed === null ? shotTime(o) - o.charge : drawnTime - o.landed;   // since it started, then since it reached the ground
    if (Math.abs(off) <= sight) drawGlow(left, width, C.orbitalColor, Math.min(1, power * 1.2));
    else {
      const from = off < 0 ? left : left + width, g = ctx.createLinearGradient(from, 0, from + (off < 0 ? 1 : -1) * width * 0.3, 0);
      g.addColorStop(0, C.orbitalColor + 'a0');
      g.addColorStop(1, C.orbitalColor + '00');
      ctx.globalAlpha = Math.max(hit < 0 ? 0.5 * power / 0.2 : 0, power) * near;
      ctx.fillStyle = g;
      ctx.fillRect(left, 0, width, vh);
    }
    if (hit > 0 && hit < 0.4 && !calmMotion.matches) {   // both moments: a flash
      ctx.globalAlpha = 0.6 * near * (1 - hit / 0.4) ** 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(left, 0, width, vh);
    }
    ctx.globalAlpha = 1;
  }

  // Each half glows from its edge in the colour of its player
  function drawGlow(left, width, color, strength) {
    const cx = left + width / 2, cy = vh / 2;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(width, vh) / 2);
    g.addColorStop(0.55, color + '00');
    g.addColorStop(1, color + '58');
    ctx.globalAlpha = ease(strength);   // fades out smoothly
    ctx.fillStyle = g;
    ctx.fillRect(left, 0, width, vh);
    ctx.globalAlpha = 1;
  }

  // A damaged block is drawn smaller, by this many pixels on each side
  const insetOf = (i, s) => hurt[i] ? Math.round(s * (0.05 + 0.2 * hurt[i] / 255)) : 0;

  function drawView(cx, cy, left, width, s) {
    const ox = left + width / 2 - cx * s, oy = vh / 2 - cy * s;
    const X = x => Math.round(ox + x * s), Y = y => Math.round(oy + y * s);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, width, vh);
    ctx.clip();
    ctx.fillStyle = SKY;
    ctx.fillRect(left, 0, width, vh);

    const plain = clamp((cam.near - s) / (cam.near * 0.35), 0, 1);   // 0 = up close, 1 = from far away: no details, but marks that can still be seen
    const x0 = Math.max(0, Math.floor((left - ox) / s)), x1 = Math.min(W - 1, Math.floor((left + width - ox) / s));
    const y0 = Math.max(0, Math.floor(-oy / s)), y1 = Math.min(H - 1, Math.floor((vh - oy) / s));
    const gap = Math.max(1, Math.round(s * 0.04));
    const lip = Math.max(1, Math.round(s * 0.12));

    if (plain < 1) for (let y = y0; y <= y1; y++) {
      const py = Y(y), ph = Y(y + 1) - py;
      // What is behind the blocks first: neighbours of the same colour share one rectangle
      let color = null, from = 0;
      for (let x = x0; x <= x1 + 1; x++) {
        const i = y * W + x, next = x > x1 || !origin[i] ? null : !block[i] || insetOf(i, s) ? GHOST : paletteOf(i).edge;
        if (next === color) continue;
        if (color) {
          ctx.fillStyle = color;
          ctx.fillRect(X(from), py, X(x) - X(from), ph);
        }
        color = next;
        from = x;
      }
      for (let x = x0; x <= x1; x++) {
        const i = y * W + x;
        if (!block[i]) continue;
        const px = X(x), pw = X(x + 1) - px, pal = paletteOf(i), inset = insetOf(i, s);
        ctx.fillStyle = pal.fill[hash(x, y, 9) * 4 | 0];
        ctx.fillRect(px + inset, py + inset, pw - gap - inset * 2, ph - gap - inset * 2);
        if (!inset && !solid(x, y - 1)) {
          ctx.fillStyle = pal.light;
          ctx.fillRect(px, py, pw - gap, lip);
        }
        if (ore[i]) drawOre(oreOf(i), px, py, pw - gap, ph - gap);
      }
    }

    if (plain > 0) {
      ctx.globalAlpha = plain;
      ctx.imageSmoothingEnabled = s < 1;   // a large mountain has more blocks than there are pixels
      ctx.drawImage(mapLayer, ox, oy + MAP_TOP * s, W * s, (H - MAP_TOP) * s);
      ctx.globalAlpha = 1;
    }

    if (rebuilding()) drawRebuild(ox, oy, s);

    const gy = Y(H);
    if (gy < vh) {
      ctx.fillStyle = GROUND;
      ctx.fillRect(left, gy, width, vh - gy);
      ctx.fillStyle = GROUND_TOP;
      ctx.fillRect(left, gy, width, lip);
    }

    if (plain < 1) drawNear(ox, oy, s, (x, y) => x > x0 - 2 && x < x1 + 3 && y > -oy / s - 2 && y < (vh - oy) / s + 2);
    if (plain > 0) drawFarThings(ox, oy, s, plain);
    for (const p of people) if (p.active && p.firing) drawBeam(p, ox, oy, s);
    drawShots(ctx, x => ox + x * s, y => oy + y * s, s);
    if (plain < 1) drawFigures(ox, oy, s);
    if (plain > 0) drawFarPlayers(ox, oy, s, plain);
    ctx.restore();
  }
  // Shop, teams, drones and rubble. seen tells whether a point is in the picture.
  function drawNear(ox, oy, s, seen) {
    drawShop(ox, oy, s);

    for (const a of people) for (const b of people) {
      if (a.slot >= b.slot || !near(a, b)) continue;
      ctx.strokeStyle = 'rgba(255,255,255,.75)';
      ctx.lineWidth = Math.max(1, s * 0.05);
      ctx.setLineDash([s * 0.12, s * 0.22]);
      ctx.beginPath();
      ctx.moveTo(ox + a.x * s, oy + a.y * s);
      ctx.lineTo(ox + b.x * s, oy + b.y * s);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const seekers = seekersOf(S.droneSense, drones.length);   // the same ones as in server/sim.js
    drones.forEach((d, i) => { if (seen(d.x, d.y) || (d.fire > 0 && seen(d.tx, d.ty))) drawDrone(d, i < seekers, ox, oy, s); });
    for (const b of bits) {
      if (!seen(b.x, b.y)) continue;
      const z = s * 0.16 * Math.min(1, b.life * 3);
      ctx.fillStyle = b.color;
      ctx.fillRect(ox + b.x * s - z / 2, oy + b.y * s - z / 2, z, z);
    }
  }
  // Players, and the money that rises from the blocks
  function drawFigures(ox, oy, s) {
    // Our own players last, so that nobody standing in the same place covers them
    for (const p of people) if (p.active && !players.includes(p)) drawPlayer(p, ox, oy, s);
    for (const p of players) if (p.active) drawPlayer(p, ox, oy, s);

    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s * 0.14;
    ctx.strokeStyle = INK;
    ctx.fillStyle = '#ffffff';
    for (const f of floats) {
      ctx.globalAlpha = Math.min(1, f.life * 2);
      ctx.font = `600 ${Math.round(s * f.size)}px ${FONT}`;
      ctx.strokeText(f.text, ox + f.x * s, oy + f.y * s);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, ox + f.x * s, oy + f.y * s);
    }
    ctx.globalAlpha = 1;
  }
  // From far away: marks of the same size on every mountain
  function drawFarThings(ox, oy, s, alpha) {
    const x = ox + C.shopX * s, ground = oy + H * s, k = Math.max(s, 2 * dpr), z = Math.max(0.8 * s, 3 * dpr);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = INK;
    ctx.fillRect(x - 2 * k, ground - 2.5 * k, 4 * k, 2.5 * k);
    ctx.fillRect(x - 3 * k, ground - 3.5 * k, 6 * k, 1.2 * k);
    ctx.textAlign = 'center';
    ctx.font = `600 ${Math.round(15 * dpr)}px ${FONT}`;
    ctx.fillText('Shop', Math.max(x, 22 * dpr), ground + 18 * dpr);   // below, where no player covers it, and not cut off on a large map
    for (const d of drones) ctx.fillRect(ox + d.x * s - z / 2, oy + d.y * s - z / 2, z, z);
    ctx.globalAlpha = 1;
  }
  function drawFarPlayers(ox, oy, s, alpha) {
    // Our own on top
    const crowd = [...people.filter(p => !players.includes(p)), ...players].filter(p => p.active), at = p => [ox + p.x * s, oy + (p.y + HH) * s];
    ctx.globalAlpha = alpha;
    for (const p of crowd) markPlayer(ctx, ...at(p), s, p.color);
    if (crowd.length > 1) labelPlayers(ctx, crowd.map(p => ({ p, x: at(p)[0], foot: at(p)[1] })), s, vw);
    ctx.globalAlpha = 1;
  }

  function drawOre(kind, px, py, w, h) {
    ctx.fillStyle = kind.color;
    ctx.fillRect(px + w * 0.3, py + h * 0.3, w * 0.4, h * 0.4);
  }

  // Stand at the start: 4 blocks wide, on the ground
  function drawShop(ox, oy, s) {
    const box = (x, y, w, h, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(ox + (C.shopX + x) * s, oy + (H - y) * s, w * s, h * s);
    };
    box(-2, 2.5, 4, 2.5, '#eef3f6');
    box(-2, 0.95, 4, 0.95, '#bccbd5');
    box(-1.6, 2.1, 3.2, 1.15, INK);
    [1, 2, 4].forEach((l, i) => box(-1.15 + i * 0.9, 1.45, 0.5, 0.5, PALETTE[l].light));
    box(-1.75, 1.0, 3.5, 0.14, '#52677a');
    box(-2.3, 2.8, 4.6, 0.32, INK);

    const font = k => `600 ${Math.round(s * k)}px ${FONT}`;
    const x = ox + C.shopX * s;
    ctx.textAlign = 'center';
    ctx.fillStyle = INK;
    ctx.font = font(0.62);
    ctx.fillText('Shop', x, oy + (H - 3) * s);
    if (players.some(atShop) && $('shop').hidden && !touch) {
      ctx.beginPath();
      ctx.roundRect(x - s * 0.42, oy + (H - 4.65) * s, s * 0.84, s * 0.84, s * 0.14);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = font(0.52);
      ctx.fillText('E', x, oy + (H - 4.04) * s);
    }
  }

  function drawPlayer(p, ox, oy, s) {
    const x = ox + p.x * s, y = oy + p.y * s;
    // Above the head: at first the keys, later the number of everybody who sits elsewhere
    const mine = players.indexOf(p), tag = mine < 0 ? names[p.slot] || String(p.slot + 1) : p.moved || touch ? '' : KEYTAGS[mine];
    if (tag) {
      ctx.fillStyle = INK;
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.round(s * 0.42)}px ${FONT}`;
      ctx.fillText(tag, x, y - s * (S.jetpack > 0 && p.fuel < 1 ? 1.05 : 0.85));
    }
    ctx.save();
    ctx.translate(x, y);

    // Jetpack on the back, with a cool-coloured flame
    if (S.jetpack > 0) {
      const side = -p.face;
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.roundRect(side * s * 0.42 - s * 0.13, -s * 0.2, s * 0.26, s * 0.5, s * 0.08);
      ctx.fill();
      if (p.jet) {
        const len = s * (0.35 + Math.random() * 0.2);
        ctx.fillStyle = ORE;
        ctx.beginPath();
        ctx.moveTo(side * s * 0.42 - s * 0.11, s * 0.3);
        ctx.lineTo(side * s * 0.42 + s * 0.11, s * 0.3);
        ctx.lineTo(side * s * 0.42, s * 0.3 + len);
        ctx.fill();
      }
    }

    // Body: stretches while jumping, the feet stay on the ground
    const stretch = clamp(Math.abs(p.vy) * 0.008, 0, 0.14);
    const w = PW * s * (1 - stretch), h = PH * s * (1 + stretch), bottom = HH * s;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.roundRect(-w / 2, bottom - h, w, h, s * 0.16);
    ctx.fill();

    // Eyes look where the work is
    const lookX = (p.target ? p.aim[0] : p.face) * s * 0.1, lookY = p.target ? p.aim[1] * s * 0.09 : 0;
    ctx.fillStyle = INK;
    const e = s * 0.11;
    for (const side of [-1, 1]) ctx.fillRect(lookX + side * s * 0.12 - e / 2, -s * 0.14 + lookY - e / 2, e, e * 1.5);

    // Tank gauge above the head while it is not full. Pale = ran dry, refilling.
    if (S.jetpack > 0 && p.fuel < 1) {
      ctx.fillStyle = INK;
      ctx.fillRect(-s * 0.49, -s * 0.94, s * 0.98, s * 0.18);
      ctx.fillStyle = p.dry ? '#8fa3b3' : ORE;
      ctx.fillRect(-s * 0.45, -s * 0.9, s * 0.9 * p.fuel, s * 0.1);
    }

    if (p.firing) {   // the laser drill instead of the tool: a dish that points where it burns
      ctx.rotate(Math.atan2(p.aim[1], p.aim[0]));
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.roundRect(s * 0.18, -s * 0.12, s * 0.2, s * 0.24, s * 0.05);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(s * 0.32, -s * 0.46, s * 0.12, s * 0.92, s * 0.06);
      ctx.fill();
      ctx.restore();
      return;
    }

    // The tool swings around the hand
    const tool = TOOLS[level.toolPower], flip = p.aim[0] < 0 ? -1 : p.aim[0] > 0 ? 1 : p.face;
    const base = p.aim[1] > 0 ? 1.5 : p.aim[1] < 0 ? -0.9 : 0.35;
    ctx.scale(flip, 1);
    ctx.translate(s * 0.2, s * 0.14);
    if (!tool.color) {
      const reach = p.swing * s * 0.28;
      ctx.fillStyle = p.color;
      ctx.strokeStyle = INK;
      ctx.lineWidth = s * 0.05;
      ctx.beginPath();
      ctx.roundRect(Math.abs(p.aim[0]) * reach, p.aim[1] * reach - s * 0.1, s * 0.22, s * 0.22, s * 0.06);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.rotate(base - p.swing * 1.5);
      ctx.lineCap = 'round';
      ctx.strokeStyle = INK;
      ctx.lineWidth = s * 0.09;
      ctx.beginPath();
      ctx.moveTo(-s * 0.08, 0);
      ctx.lineTo(s * 0.56, 0);
      ctx.stroke();
      const head = () => { ctx.beginPath(); ctx.arc(s * 0.16, 0, s * 0.42, -0.75, 0.75); ctx.stroke(); };
      ctx.lineWidth = s * 0.2;
      head();
      ctx.strokeStyle = tool.color;
      ctx.lineWidth = s * 0.11;
      head();
    }
    ctx.restore();
  }

  /* Laser drill, after the Death Star: thin beams meet in a point in front of the player, there
     the thick one starts. While it is still charging, only the thin ones grow. */
  function drawBeam(p, ox, oy, s) {
    const color = beamColor(), wide = beamWidth(p);
    const [dx, dy] = p.aim, end = beamEnd(p), x = p.x + dx * 0.4, y = p.y + 0.05 + dy * 0.4;
    const far = Math.abs((end.x - x) * dx + (end.y - y) * dy), focus = Math.min(0.8, far * 0.6);
    const fx = x + dx * focus, fy = y + dy * focus;
    const line = (x1, y1, x2, y2, width, tone, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = tone;
      ctx.lineWidth = Math.max(width * s, width * 4 * dpr);   // still visible from far away
      ctx.beginPath();
      ctx.moveTo(ox + x1 * s, oy + y1 * s);
      ctx.lineTo(ox + x2 * s, oy + y2 * s);
      ctx.stroke();
    };
    const dot = (cx, cy, r, tone, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = tone;
      ctx.beginPath();
      ctx.arc(ox + cx * s, oy + cy * s, r * s, 0, 7);
      ctx.fill();
    };
    const flicker = (0.9 + Math.random() * 0.2) * wide;
    ctx.save();
    ctx.lineCap = 'round';
    for (const off of [-0.42, -0.16, 0.16, 0.42]) {
      line(x - dy * off, y + dx * off, fx, fy, 0.1, color, 0.45);
      line(x - dy * off, y + dx * off, fx, fy, 0.035, '#ffffff', 0.9);
    }
    dot(fx, fy, 0.2 * flicker, color, 0.6);
    dot(fx, fy, 0.09 * flicker, '#ffffff', 1);
    if (p.burning) {
      if (end.i >= 0) {   // the block glows more, the further it is burned through
        ctx.globalAlpha = 0.25 + 0.55 * hurt[end.i] / 255;
        ctx.fillStyle = color;
        ctx.fillRect(ox + (end.i % W) * s, oy + (end.i / W | 0) * s, s, s);
      }
      const ey = dx ? fy : end.y, ex = dy ? fx : end.x;
      line(fx, fy, ex, ey, 0.42 * flicker, color, 0.28);
      line(fx, fy, ex, ey, 0.22 * flicker, color, 0.9);
      line(fx, fy, ex, ey, 0.09 * wide, '#ffffff', 1);
      if (end.i >= 0) {
        dot(ex, ey, 0.34 * flicker, color, 0.5);
        dot(ex, ey, 0.16 * flicker, '#ffffff', 0.95);
      }
    }
    ctx.restore();
  }

  function drawDrone(d, seeker, ox, oy, s) {
    const x = ox + d.x * s, y = oy + d.y * s;
    if (d.fire > 0 && d.tx >= 0) {   // ends on the side of the block where the drone is
      const dx = d.x - d.tx - 0.5, dy = d.y - d.ty - 0.5, far = Math.max(Math.abs(dx), Math.abs(dy), 0.35);
      ctx.globalAlpha = d.fire;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = s * 0.09;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ox + (d.tx + 0.5 + dx / far * 0.35) * s, oy + (d.ty + 0.5 + dy / far * 0.35) * s);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(x - s * 0.26, y - s * 0.12, s * 0.52, s * 0.24, s * 0.08);
    ctx.fill();
    ctx.fillRect(x - s * 0.4, y - s * 0.2, s * 0.8, s * 0.05);
    ctx.fillStyle = seeker ? SEEKER : ORE;
    ctx.fillRect(x - s * 0.06, y - s * 0.06, s * 0.12, s * 0.12);
  }

  /* ---------- Maps ---------- */

  const MAP_TOP = 4;     // no mountain is higher, see mountainShape
  const map = $('map'), mapCtx = map.getContext('2d');
  // The whole mountain, one pixel per block: for the maps and the overview
  const mapLayer = document.createElement('canvas');
  const mapLayerCtx = mapLayer.getContext('2d');

  function paintBlock(g, i, gone) {
    g.fillStyle = gone ? GHOST : ore[i] ? oreOf(i).color : paletteOf(i).fill[1];
    g.fillRect(i % W, (i / W | 0) - MAP_TOP, 1, 1);
  }
  const paintMap = i => paintBlock(mapLayerCtx, i, !block[i]);
  // The whole mountain at once, pixel by pixel. Block by block a large one would take seconds.
  const pixel = css => {
    const [r, g, b] = css[0] === '#' ? [1, 3, 5].map(at => parseInt(css.slice(at, at + 2), 16)) : css.match(/\d+/g).map(Number);
    return (255 << 24 | b << 16 | g << 8 | r) >>> 0;
  };
  function paintAll(g, isGone) {
    const image = g.createImageData(W, H - MAP_TOP), pixels = new Uint32Array(image.data.buffer), skip = MAP_TOP * W;
    const rock = PALETTE.map(p => pixel(p.fill[1])), ores = ORES.map(o => pixel(o.color)), white = pixel(SNOW.fill[1]), gone = pixel(GHOST);
    for (let i = skip; i < W * H; i++) {
      if (origin[i]) pixels[i - skip] = isGone(i) ? gone : ore[i] ? ores[ore[i] - 1] : snow[i] ? white : rock[origin[i] - 1];
    }
    g.putImageData(image, 0, 0);
  }
  const paintWholeMap = () => paintAll(mapLayerCtx, i => !block[i]);
  // Everything whose size depends on the mountain
  function sizeMaps() {
    for (const c of [map, mapLayer, replayLayer]) { c.width = W; c.height = H - MAP_TOP; }
    mapRows = H - MAP_TOP + 6;
    Object.assign(aim, { x: origin.findIndex(Boolean) % W + 0.5, y: H * 0.6, angle: 0 });   // below the summit
    paintWholeMap();
  }
  // The small map in the corner
  function drawMap() {
    mapCtx.clearRect(0, 0, W, H);
    mapCtx.drawImage(mapLayer, 0, 0);
    mapCtx.fillStyle = INK;
    const shop = W / 52, z = W / 80;   // marker sizes, independent of the mountain size
    mapCtx.fillRect(C.shopX - shop / 2, H - MAP_TOP - shop * 0.75, shop, shop * 0.75);
    for (const d of drones) mapCtx.fillRect(d.x - z / 5, d.y - MAP_TOP - z / 5, z / 2.5, z / 2.5);
    // Our own on top
    for (const p of [...people.filter(q => !players.includes(q)), ...players]) {
      if (!p.active) continue;
      const w = W / 50, h = w * 1.2, x = clamp(p.x - w / 2, 0, W - w), y = p.y + HH - MAP_TOP - h;
      mapCtx.fillStyle = INK;
      mapCtx.fillRect(x - w * 0.14, y - w * 0.14, w * 1.28, h + w * 0.28);
      mapCtx.fillStyle = p.color;
      mapCtx.fillRect(x, y, w, h);
    }
    drawShots(mapCtx, x => x, y => y - MAP_TOP, 1);
  }

  function fitCanvas(c) {
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return [w, h];
  }
  // The mountain on an otherwise empty canvas, with some ground. layer = one pixel per block, its corner goes to ox, oy.
  function drawMountain(g, layer, ox, oy, s) {
    g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    g.imageSmoothingEnabled = s < 1;   // a large mountain has more blocks than there are pixels
    g.drawImage(layer, ox, oy, W * s, (H - MAP_TOP) * s);
    g.fillStyle = GROUND;
    g.fillRect(0, oy + (H - MAP_TOP) * s, g.canvas.width, 6 * s);
  }
  let mapRows = 1;         // including some ground

  const markWidth = s => Math.max(PW * s, 9 * dpr);
  function markPlayer(g, x, foot, s, color) {
    const w = markWidth(s), h = w * 1.25;
    g.beginPath();
    g.roundRect(x - w / 2, foot - h, w, h, w * 0.22);
    g.lineWidth = 2.5 * dpr;
    g.strokeStyle = INK;
    g.stroke();
    g.fillStyle = color;
    g.fill();
  }
  // Dark or white text, whichever is easier to read on that colour
  function inkOn(color) {
    const light = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255).map(v => v <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0.05);
    return light(color) / light(INK) > 1.05 / light(color) ? INK : '#ffffff';
  }
  // Names on a plate in the colour of the player. Where they would cover each other, they are stacked.
  function labelPlayers(g, marks, s, width) {
    const h = 17 * dpr, gap = 2 * dpr, placed = [];
    g.font = `600 ${Math.round(12 * dpr)}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const { p, x, foot } of marks.sort((a, b) => b.foot - a.foot)) {
      const text = names[p.slot] || String(p.slot + 1), w = Math.max(h, g.measureText(text).width + 10 * dpr);
      const left = clamp(x - w / 2, gap, Math.max(gap, width - w - gap));
      let top = foot - markWidth(s) * 1.25 - h - 5 * dpr;
      for (let hit; (hit = placed.find(o => left < o.left + o.w + gap && o.left < left + w + gap && top < o.top + h + gap && o.top < top + h + gap));) top = hit.top - h - gap - 0.01;
      placed.push({ left, top, w });
      g.beginPath();
      g.roundRect(left, top, w, h, 4 * dpr);
      g.lineWidth = 2 * dpr;
      g.strokeStyle = INK;
      g.stroke();
      g.fillStyle = p.color;
      g.fill();
      g.fillStyle = inkOn(p.color);
      g.fillText(text, left + w / 2, top + h / 2 + dpr);
    }
    g.textBaseline = 'alphabetic';
  }
  function buildLayerLegend() {
    const entries = [...LAYERS.map(l => [l.name, rgb(l.color, 1)]), ...ORES.map(o => [o.name, o.color]), ['Abgetragen', GHOST]];
    for (const [name, color] of entries) {
      $('layers').append(el('li', {}, spot(color), name));
    }
  }

  /* ---------- Time-lapse of the whole game ---------- */

  // Where everybody was: one point every trail.step seconds, x and y of every slot, null = not
  // playing. The server sends it on request, together with minedAt.
  let trail = { from: 0, step: 1, points: [] };

  const requestReplay = () => send({ t: 'replay' });

  // Where player k was at play time t, or null
  function trailAt(k, t) {
    const at = (t - trail.from) / trail.step, i = Math.floor(at);
    const a = trail.points[i], b = trail.points[i + 1] || a;
    if (!a || a[k * 2] === null) return null;
    const part = b[k * 2] === null ? 0 : at - i;
    return [lerp(a[k * 2], b[k * 2], part), lerp(a[k * 2 + 1], b[k * 2 + 1], part)];
  }

  const replayMap = $('replayMap'), replayCtx = replayMap.getContext('2d');
  const replayLayer = document.createElement('canvas');
  const replayLayerCtx = replayLayer.getContext('2d');
  const replay = { order: [], end: 0, done: 0, part: 0 };   // order = blocks as they broke, done = already shown

  function startReplay(data) {
    const times = atob(data.times);
    for (let i = 0, k = 0; i < W * H; i++) if (origin[i]) { minedAt[i] = times.charCodeAt(k) | times.charCodeAt(k + 1) << 8; k += 2; }
    trail = data.trail;
    paintAll(replayLayerCtx, i => !block[i] && !minedAt[i]);   // unknown time: missing from the start
    // Sorted by time: count the blocks of each second, then every block knows its place
    const place = new Uint32Array(65537);
    for (let i = 0; i < W * H; i++) if (minedAt[i]) place[minedAt[i] + 1]++;
    for (let t = 1; t < place.length; t++) place[t] += place[t - 1];
    replay.order = new Uint32Array(place[65536]);
    for (let i = 0; i < W * H; i++) if (minedAt[i]) replay.order[place[minedAt[i]]++] = i;
    if (!replay.order.length) return;
    replay.end = minedAt[replay.order[replay.order.length - 1]];
    replay.done = replay.part = 0;
    showWindow('replay');
  }

  /* Half of the speed follows the play time, half the number of blocks. That way
     neither the slow start nor a long break gets boring. */
  function updateReplay(dt) {
    const { order, end } = replay, n = order.length;
    replay.part = Math.min(1, replay.part + dt / C.replaySeconds);
    const due = i => (minedAt[order[i]] / end + (i + 1) / n) / 2;
    while (replay.done < n && due(replay.done) <= replay.part + 1e-9) paintBlock(replayLayerCtx, order[replay.done++], true);

    const before = replay.done ? minedAt[order[replay.done - 1]] : 0, after = replay.done < n ? minedAt[order[replay.done]] : end;
    const t = clamp(end * (2 * replay.part - replay.done / n), before, after);
    const [w, h] = fitCanvas(replayMap), g = replayCtx, s = Math.min(w / W, h / mapRows);
    const ox = Math.round((w - W * s) / 2), oy = Math.round((h - mapRows * s) / 2);
    drawMountain(g, replayLayer, ox, oy, s);
    people.forEach((p, k) => {
      const at = trailAt(k, t);
      if (at) markPlayer(g, ox + at[0] * s, oy + (at[1] + HH - MAP_TOP) * s, s, p.color);
    });

    const gone = totalBlocks - n + replay.done;
    setText($('replayClock'), clock(t));
    setText($('replayShare'), Math.floor(gone / totalBlocks * 100) + ' % abgetragen');
    $('replayBar').style.setProperty('--part', replay.part);
  }
  for (const id of ['replayButton', 'replayAgain']) onClick($(id), requestReplay);

  /* ---------- Shots from the orbit: the orbital strike, aimed on a map (key 1), and the sky beam (key 2) ---------- */

  const aimMap = $('aimMap'), aimCtx = aimMap.getContext('2d');
  const AIM_SKY = 34;                 // rows of sky above the world, there the thin beams meet
  const aim = { x: 0, y: 0, angle: 0, keys: new Set(), hold: 0, fired: false, view: null, counted: '' };

  /* Those burning now, as the server sent them (see fire in server/sim.js), and how far they have got here: each lane
     goes on until there is a block. When that is gone, the server has burnt it. landed = when all were on the ground. */
  let shots = [];
  function followShot(shot) {
    const path = orbitalPath(H, shot.y, shot.angle, shot.width);
    return { ...shot, ...shotTimes(shot.kind), path, landed: null, lanes: shotLanes(MOUNTAIN, shot).map(cells => ({ cells, next: 0, along: path.from })) };
  }
  const shotTime = o => drawnTime - o.tick / PROTOCOL.TICKS;
  const shotFade = o => o.landed === null ? 1 : 1 - clamp((drawnTime - o.landed - o.hold) / o.fade, 0, 1);
  function updateShots(dt) {
    for (const o of shots) {
      const t = shotTime(o) - o.charge, { from, to } = o.path, speed = (to - from) / o.burn;
      if (t < 0) continue;
      for (const lane of o.lanes) {
        while (lane.next < lane.cells.length && !block[lane.cells[lane.next].i]) lane.next++;
        const goal = lane.next < lane.cells.length ? lane.cells[lane.next].along : to;
        lane.along = Math.max(lane.along, Math.min(goal, from + speed * t, lane.along + 3 * speed * dt));
      }
      if (o.landed === null && o.lanes.every(lane => lane.along >= to)) o.landed = drawnTime;
      const { along } = o.lanes[Math.random() * o.lanes.length | 0], x = o.x + o.path.dx * along, y = Math.min(H, o.y + o.path.dy * along);
      // Rubble around the tip, if somebody here can see it
      if (shotFade(o) === 1 && players.some(p => p.active && Math.abs(p.x - x) < 45 && Math.abs(p.y - y) < 30)) burst(x + (Math.random() - 0.5) * o.width, y, GROUND_TOP, o.kind === 'beam' ? 2 : 5);
    }
    shots = shots.filter(o => shotFade(o) > 0);
  }

  const mine = o => players.some(p => p.slot === o.slot);
  const shotOf = (p, kind) => shots.find(o => o.kind === kind && o.slot === p.slot);
  const waitOf = (p, kind) => waits[p.slot]?.[ABILITIES.indexOf(kind)] || 0;
  const isReady = (p, kind) => S[kind] > 0 && p.active && !shotOf(p, kind) && waitOf(p, kind) <= 0 && !won && !rebuilding();
  // For the one or two at this browser
  const readyText = kind => players.filter(p => p.active).map(p => shotOf(p, kind) ? 'feuert' : waitOf(p, kind) > 0 ? `${Math.ceil(waitOf(p, kind))} s` : 'bereit').join(' / ');

  const drawShots = (g, X, Y, s) => { for (const o of shots) drawShot(o, g, X, Y, s); };
  /* After the Death Star: thin beams meet in one point above the mountain, from there the thick
     one shoots down. The sky beam is only a thin one in the colour of its player.
     X and Y turn blocks into pixels, s = pixels per block. */
  function drawShot(o, g, X, Y, s) {
    const { x, y, width: wide, lanes } = o, { dx, dy, from } = o.path, t = shotTime(o), big = o.kind === 'orbital';
    if (t < 0) return;
    const color = big ? C.orbitalColor : people[o.slot].color, charge = o.charge ? Math.min(1, t / o.charge) : 1;
    const fade = shotFade(o), flicker = 0.94 + Math.random() * 0.12;
    const at = (along, side = 0) => [X(x + dx * along + dy * side), Y(y + dy * along - dx * side)];
    const groundAt = side => (H - y + dx * side) / dy;   // how far it is to the ground, on that side of the beam
    const line = (a, b, width, color, alpha) => {
      g.globalAlpha = alpha;
      g.strokeStyle = color;
      g.lineWidth = Math.max(width * s, width * 0.5 * dpr);
      g.beginPath();
      g.moveTo(...a);
      g.lineTo(...b);
      g.stroke();
    };
    const dot = (along, r, color, alpha, side = 0) => {
      g.globalAlpha = alpha;
      g.fillStyle = color;
      g.beginPath();
      g.arc(...at(along, side), Math.max(r * s, r * 0.5 * dpr), 0, 7);
      g.fill();
    };
    // The beam itself: every lane reaches as far as it has burnt its way. part = how much of the width
    const column = (part, color, alpha) => {
      const edge = wide / 2 * part;
      g.globalAlpha = alpha;
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(...at(from, -edge));
      lanes.forEach(({ along }, k) => {
        const a = Math.max(-edge, k - wide / 2), b = Math.min(edge, k + 1 - wide / 2);
        if (a < b) { g.lineTo(...at(along, a)); g.lineTo(...at(along, b)); }
      });
      g.lineTo(...at(from, edge));
      g.fill();
    };
    g.save();
    if (big) for (const side of [-17, -11, -5, 5, 11, 17]) {
      const start = at(from - 26 + Math.abs(side) * 0.3, side), end = at(from), reach = ease(charge);
      const tip = [lerp(start[0], end[0], reach), lerp(start[1], end[1], reach)];
      line(start, tip, 0.9, color, 0.5 * fade);
      line(start, tip, 0.3, '#ffffff', 0.9 * fade);
    }
    if (t > o.charge) {
      // A slanted beam goes on until its whole width is down. What is below the ground must not be seen.
      g.save();
      g.beginPath();
      g.rect(-1e5, -1e5, 2e5, 1e5 + Y(H));
      g.clip();
      const front = lanes.reduce((sum, lane) => sum + lane.along, 0) / lanes.length, below = o.landed === null ? 0 : wide * Math.abs(dx / dy);
      line(at(from), at(front + below), wide * 1.5 * flicker * fade, color, 0.25 * fade);
      if (wide * s < 3 * dpr) line(at(from), at(front), wide * fade, color, 0.85 * fade);
      else {
        column(fade, color, 0.85 * fade);
        column(0.45 * flicker * fade, '#ffffff', fade);
      }
      // Where it eats into the rock it glows
      lanes.forEach(({ along }, k) => {
        const side = k + 0.5 - wide / 2;
        if (along >= groundAt(side)) return;
        dot(along, (big ? 1.5 : 0.8) * flicker, color, 0.35 * fade, side);
        dot(along, (big ? 0.7 : 0.4) * flicker, '#ffffff', 0.9 * fade, side);
      });
      g.restore();
    }
    // On the ground it spreads to both sides
    if (o.landed !== null) for (const [reach, height, tint, alpha] of [[1.5, 0.07, color, 0.5], [1.1, 0.03, '#ffffff', 0.8]]) {
      g.globalAlpha = alpha * fade;
      g.fillStyle = tint;
      g.beginPath();
      g.ellipse(...at(groundAt(0)), wide / dy * reach * ease(clamp((drawnTime - o.landed) / 0.5, 0, 1)) * flicker * s, wide * height * flicker * s, 0, 0, 7);
      g.fill();
    }
    dot(from, wide * (0.2 + 0.55 * charge) * flicker, color, 0.6 * fade * charge);
    dot(from, wide * (0.1 + 0.3 * charge) * flicker, '#ffffff', fade * charge);
    g.restore();
  }

  // How violent an orbital strike is right now: a tremble while it charges, more while it burns, everything once it hits the ground
  function shotPower(o) {
    const t = shotTime(o);
    if (o.kind !== 'orbital' || t < 0) return 0;
    if (t < o.charge) return 0.2 * (t / o.charge) ** 2;
    return o.landed === null ? 0.5 : shotFade(o);
  }

  // p = which of the players at this browser
  function fireOrbital(p) {
    if (isReady(players[p], 'orbital') && send({ t: 'orbital', p, x: aim.x, y: aim.y, angle: aim.angle })) aim.fired = true;
  }
  function fireBeam(p) { if (isReady(players[p], 'beam')) send({ t: 'beam', p }); }
  function updateAim(dt) {
    if (aim.fired && shots.some(o => o.kind === 'orbital' && mine(o) && shotTime(o) > o.charge + 0.6)) {   // seen how it starts, back to the game
      if (isOpen('orbital')) showWindow(null);
      aim.fired = false;
    }
    if (!isOpen('orbital')) { aim.keys.clear(); return; }
    // A short press moves by about a block, holding gets faster
    aim.hold = aim.keys.size ? aim.hold + dt : 0;
    const has = k => aim.keys.has(k) ? 1 : 0, speed = Math.min(W / 3, 15 + 260 * aim.hold ** 2);
    aim.x = clamp(aim.x + (has('right') - has('left')) * speed * dt, 0, W);
    aim.y = clamp(aim.y + (has('down') - has('up')) * speed * dt, 0, H);
    turnAim((has('turnLeft') - has('turnRight')) * Math.min(45, 12 + 60 * aim.hold) * dt);   // positive = it comes from the left
    drawAim();
  }
  function turnAim(by) { aim.angle = clamp(aim.angle + by, -C.orbitalAngle, C.orbitalAngle); }

  function drawAim() {
    const [w, h] = fitCanvas(aimMap), g = aimCtx, rows = H + AIM_SKY + 6, s = Math.min(w / W, h / rows), wide = orbitalWidthOf(level.orbital);
    const middle = Math.round((w - W * s) / 2), sky = Math.round((h - rows * s) / 2) + AIM_SKY * s;
    aim.view = { ox: middle, oy: sky, s };
    const [qx, qy] = quake(Math.max(0, ...shots.map(shotPower)) * 0.6), ox = middle + qx, oy = sky + qy, X = x => ox + x * s, Y = y => oy + y * s;
    drawMountain(g, mapLayer, ox, Y(MAP_TOP), s);
    const { dx, dy, from, to } = orbitalPath(H, aim.y, aim.angle, wide), half = wide / 2, ready = players.some(p => isReady(p, 'orbital'));
    if (!players.some(p => shotOf(p, 'orbital'))) {   // where it would hit
      const at = (along, side) => [X(aim.x + dx * along + dy * side), Y(aim.y + dy * along - dx * side)];
      g.fillStyle = ready ? C.orbitalColor : '#8fa3b3';
      g.globalAlpha = 0.55;
      g.beginPath();
      for (const p of [at(from, -half), at(from, half), at(to, half), at(to, -half)]) g.lineTo(...p);
      g.fill();
      g.globalAlpha = 1;
      g.lineWidth = 2 * dpr;
      for (const [r, color] of [[9, '#ffffff'], [7, INK]]) {
        g.strokeStyle = color;
        g.beginPath();
        g.arc(X(aim.x), Y(aim.y), r * dpr, 0, 7);
        g.stroke();
      }
    }
    g.fillStyle = GROUND;
    g.fillRect(0, Y(H), w, 6 * s);
    for (const p of people) if (p.active) markPlayer(g, X(p.x), Y(p.y + HH), s, p.color);
    drawShots(g, X, Y, s);

    // Many cells on a large mountain: only counted again when something has changed
    const target = [MOUNTAIN.id, aim.x, aim.y, aim.angle, wide, minedBlocks].join();
    if (target !== aim.counted) {
      aim.counted = target;
      const hit = orbitalCells(MOUNTAIN, aim.x, aim.y, aim.angle, wide).reduce((n, { i }) => n + (block[i] ? 1 : 0), 0);
      setText($('aimHits'), `trifft ${whole(hit)} Blöcke`);
    }
    setText($('aimDegrees'), `${num(aim.angle, 0)}°`.replace('-0', '0').replace('-', '−'));
    if (document.activeElement !== $('aimAngle')) $('aimAngle').value = aim.angle;
    setText($('aimState'), !S.orbital ? 'Noch nicht freigeschaltet. Ihr bekommt ihn im Shop.' : won ? 'Der Berg ist weg.' : readyText('orbital'));
    $('aimFire').disabled = !ready;
  }
  const pointAim = e => {
    const { ox, oy, s } = aim.view;
    aim.x = clamp((e.offsetX * dpr - ox) / s, 0, W);
    aim.y = clamp((e.offsetY * dpr - oy) / s, 0, H);
  };
  aimMap.addEventListener('pointerdown', e => { aimMap.setPointerCapture(e.pointerId); pointAim(e); });
  aimMap.addEventListener('pointermove', e => { if (aimMap.hasPointerCapture(e.pointerId)) pointAim(e); });
  aimMap.addEventListener('wheel', e => { e.preventDefault(); turnAim(-Math.sign(e.deltaY) * 2); }, { passive: false });
  $('aimAngle').min = -C.orbitalAngle;
  $('aimAngle').max = C.orbitalAngle;
  $('aimAngle').addEventListener('input', () => { aim.angle = +$('aimAngle').value; });
  $('aimAngle').addEventListener('change', () => $('aimAngle').blur());   // gives the keys back
  onClick($('aimFire'), () => fireOrbital(isReady(players[0], 'orbital') ? 0 : 1));
  onClick($('beamButton'), () => fireBeam(isReady(players[0], 'beam') ? 0 : 1));

  /* ---------- New game: everybody votes for the size of the mountain ----------

     The server runs the vote. While there is one, everybody sees this window and no other. */

  let vote = null;       // votes: map id or null for each slot, end: when the countdown ends on our clock, null = not running
  let voter = 0;         // which of the players at this browser votes with the next click
  function buildMapChoice() {
    for (const m of MAPS) {
      const button = el('button', { type: 'button' }, svg('svg', { 'aria-hidden': 'true' }, svg('path')), el('b', {}, m.name), el('span'), el('span', {}, m.info), el('span', { className: 'votes' }));
      button.dataset.map = m.id;
      button.addEventListener('click', () => {
        send({ t: 'vote', p: voter, map: m.id });
        // With two at this browser it is the other one's turn, if there is no vote from there yet
        if (two() && vote && !vote.votes[players[1 - voter].slot]) voter = 1 - voter;
        updateVote();
      });
      $('mapChoice').append(button);
    }
    drawMapChoice(null);
  }
  // The mountains to choose from, as they look with that seed. All of them at the same scale, so the sizes can be compared.
  $('seedInput').placeholder = C.seed;
  let drawnSeed;
  function drawMapChoice(own) {
    if (own === drawnSeed) return;
    drawnSeed = own;
    const shapes = MAPS.map(m => mountainShape(m, own)), widest = Math.max(...shapes.map(m => m.W)), highest = Math.max(...shapes.map(m => m.H));
    shapes.forEach(({ W: w, H: h, heights }, k) => {
      const [picture, , blocks] = $('mapChoice').children[k].children;
      const path = [...heights].map((top, x) => `L${x + (widest - w) / 2} ${highest - top}`).join('');
      picture.setAttribute('viewBox', `0 0 ${widest} ${highest}`);
      picture.firstChild.setAttribute('d', `M${(widest - w) / 2} ${highest}${path}L${(widest + w) / 2} ${highest}Z`);
      setText(blocks, `${whole(heights.reduce((a, v) => a + v, 0))} Blöcke`);
    });
  }
  const icon = d => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d }));
  // Spot in the colour of a player or of whatever a line of text stands for
  const spot = (color, className = '') => el('i', { className, style: `background: ${color}` });
  // The player as in the game, without anything in the hand
  function figure(color) {
    return svg('svg', { viewBox: '0 0 30 36', class: 'figure', 'aria-hidden': 'true' }, svg('rect', { width: 30, height: 36, rx: 7, fill: color }),
      ...[10, 19].map(x => svg('rect', { x, y: 11, width: 4.5, height: 7, fill: INK })));
  }
  const paint = (figure, color) => { if (figure.firstChild.getAttribute('fill') !== color) figure.firstChild.setAttribute('fill', color); };
  function pencil(label) {
    return el('button', { type: 'button', className: 'pencil', title: label, 'aria-label': label }, icon('M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5zM14.5 6l3 3'));
  }
  // One place per slot. Those at this browser have a pencil next to the name.
  function buildLobby() {
    PLAYERS.forEach(({ color }, slot) => {
      const edit = pencil('Name und Farbe ändern'), li = el('li', {}, figure(color), el('span'), edit, el('small'));
      const mine = () => players.findIndex(p => p.slot === slot);
      edit.addEventListener('click', () => openLook(mine(), li));
      li.addEventListener('click', () => { if (mine() >= 0) { voter = mine(); updateVote(); } });
      $('lobby').append(li);
    });
  }
  function showVote(v) {
    const before = vote;
    vote = v && { votes: v.votes, first: v.first, seed: v.seed, end: v.left === null ? null : performance.now() + v.left };
    if (vote && !before) {
      voter = 0;
      if (!$('chatForm').hidden) closeChat();
      showWindow('newGame');
    } else if (!vote && before) {
      showWindow(null);
    }
    updateVote();
  }
  function updateVote() {
    if (!vote) return;
    const crowd = people.filter(p => p.active || players.includes(p)), missing = crowd.filter(p => !vote.votes[p.slot]);
    if (!two()) voter = 0;
    // In a new lobby this is where everybody meets
    setText($('voteTitle'), vote.first ? `Lobby ${LOBBY}` : 'Neues Spiel');
    setText($('voteInfo'), vote.first ? 'Ladet erst alle ein und stimmt dann ab. Es geht los, sobald alle gewählt haben. Später dazukommen geht auch.' : 'Startet für alle neu. Geld, Upgrades und der jetzige Berg gehen verloren.');
    $('voteInvite').hidden = $('voteLeave').hidden = !vote.first;
    $('voteCancel').hidden = vote.first;
    drawMapChoice(vote.seed);
    if (document.activeElement !== $('seedInput')) $('seedInput').value = vote.seed ?? '';
    [...$('lobby').children].forEach((li, slot) => {
      const [shape, name, edit, state] = li.children, p = players.findIndex(q => q.slot === slot), map = MAPS.find(m => m.id === vote.votes[slot]);
      li.hidden = !crowd.includes(people[slot]);
      li.classList.toggle('turn', two() && p === voter);
      paint(shape, people[slot].color);
      edit.hidden = p < 0;
      setText(name, nameOf(slot));
      setText(state, map ? map.name : two() && p === voter ? 'wählt jetzt' : 'überlegt noch');
    });
    const counts = MAPS.map(m => vote.votes.filter(v => v === m.id).length), most = Math.max(...counts), own = players[voter];
    [...$('mapChoice').children].forEach((el, k) => {
      el.setAttribute('aria-pressed', String(vote.votes[own.slot] === MAPS[k].id));
      const list = vote.votes.map((v, slot) => v === MAPS[k].id ? slot : -1).filter(slot => slot >= 0), row = el.lastChild, state = list.map(slot => slot + people[slot].color).join();
      if (row.dataset.list === state) return;
      row.dataset.list = state;
      row.replaceChildren(...list.map(slot => figure(people[slot].color)), list.length ? `${list.length} ${list.length === 1 ? 'Stimme' : 'Stimmen'}` : '');
    });
    const tie = most > 0 && counts.filter(n => n === most).length > 1;
    const waiting = missing.length === 1 && players.includes(missing[0]) && !two() ? `${touch ? 'Tippt' : 'Klickt'} auf eine Karte, um abzustimmen.`
      : `Noch ${missing.length} ${missing.length === 1 ? 'Stimme fehlt' : 'Stimmen fehlen'}.`;
    const count = $('voteCount'), seconds = vote.end === null ? '' : String(Math.max(1, Math.ceil((vote.end - performance.now()) / 1000)));
    if (count.textContent !== seconds) {
      count.textContent = seconds;
      if (seconds && !calmMotion.matches) count.animate([{ transform: 'scale(1.18)' }, { transform: 'none' }], { duration: 350, easing: 'ease-out' });
    }
    setText($('voteState'), vote.end === null ? waiting : `Es geht los in ${seconds}${tie ? '. Gleichstand, das Los entscheidet' : ''}`);
    $('voteState').classList.toggle('soon', vote.end !== null);
    $('voteStart').hidden = vote.end !== null || !most || !missing.length;
  }
  $('voteStart').addEventListener('click', () => send({ t: 'voteStart' }));
  $('voteCancel').addEventListener('click', () => { if (!send({ t: 'voteCancel' })) showVote(null); });
  for (const id of ['newGameButton', 'winNew', 'replayNew']) $(id).addEventListener('click', () => send({ t: 'voteOpen' }));
  $('winRebuild').addEventListener('click', () => send({ t: 'rebuild', seed: readSeed($('rebuildSeed')) }));
  $('rebuildSeed').addEventListener('keydown', e => { if (e.key === 'Enter') $('winRebuild').click(); });
  $('rebuildSeed').addEventListener('input', () => readSeed($('rebuildSeed')));
  $('seedInput').addEventListener('input', () => send({ t: 'voteSeed', seed: readSeed($('seedInput')) }));
  $('seedInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('seedInput').blur(); });
  // Only digits stay in the field. null = left empty
  function readSeed(input) {
    const digits = input.value.replace(/\D/g, '').slice(0, 6);
    if (input.value !== digits) input.value = digits;
    return digits ? Number(digits) : null;
  }

  /* ---------- Income chart ---------- */

  const chart = $('chart'), chartCtx = chart.getContext('2d');
  const PLOT = { left: 58, right: 6, top: 12, bottom: 26 };
  let range = 'recent', hoverX = null;

  // Round axis steps: 1, 2, 5, 10, 20 ...
  function niceStep(max) {
    const raw = max / 4, p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].find(f => f * p >= raw) * p;
  }

  const cells = [], rowsOf = [], titles = [];
  // Places nobody has played on stay out of the table and the explanation
  const listed = (k, sum) => k >= FROM_DRONES || sum > 0 || people[k].active;
  function buildIncomeTable() {
    [...SOURCES, { name: 'Zusammen' }].forEach(({ name, color }) => {
      const title = el('span', {}, name), sum = el('td'), share = el('td');
      const tr = el('tr', {}, el('th', { scope: 'row' }, color ? spot(color) : null, title), sum, share);
      titles.push(title);
      $('incomeRows').append(tr);
      cells.push([sum, share]);
      rowsOf.push(tr);
    });
  }

  function drawIncome() {
    const series = income[range], rows = series.rows, n = rows.length;
    const sums = SOURCES.map((_, k) => rows.reduce((a, r) => a + r[k], series.cur[k]));
    const total = sums.reduce((a, v) => a + v, 0);
    [...sums, total].forEach((v, k) => {
      setText(cells[k][0], short(v));
      setText(cells[k][1], total ? pct(v / total) : '0 %');
      rowsOf[k].hidden = !listed(k, v);
      if (k < FROM_DRONES) { setText(titles[k], nameOf(k)); titles[k].previousSibling.style.background = SOURCES[k].color; }
    });

    const g = chartCtx;
    fitCanvas(chart);
    const w = chart.clientWidth, h = chart.clientHeight;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    $('chartEmpty').hidden = n > 0;
    $('tip').hidden = true;
    if (!n) return;

    const pw = w - PLOT.left - PLOT.right, ph = h - PLOT.top - PLOT.bottom, base = PLOT.top + ph;
    const peak = Math.max(...rows.map(r => r.reduce((a, v) => a + v, 0))) / series.step || 1;
    const tick = niceStep(peak), top = Math.ceil(peak / tick) * tick;
    const slot = pw / Math.max(n, 24), bar = Math.min(24, slot - 2);
    const end = incomeTime - series.time, startOf = i => end - (n - i) * series.step;
    const hover = hoverX === null ? -1 : Math.floor((hoverX - PLOT.left) / slot);

    g.font = `13px ${FONT}`;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (let v = 0; v <= top + tick / 2; v += tick) {
      const y = Math.round(base - v / top * ph) + 0.5;
      g.fillStyle = '#cbd7df';
      g.fillRect(PLOT.left, y - 0.5, pw, 1);
      g.fillStyle = '#52677a';
      g.fillText(short(v), PLOT.left - 9, y);
    }
    if (hover >= 0 && hover < n) {
      g.fillStyle = '#dfe8ee';
      g.fillRect(PLOT.left + hover * slot, PLOT.top, slot, ph);
    }

    rows.forEach((row, i) => {
      const x = PLOT.left + i * slot + (slot - bar) / 2, sum = row.reduce((a, v) => a + v, 0);
      const full = sum / series.step / top * ph;
      if (full < 0.5) return;
      g.save();
      g.beginPath();
      g.roundRect(x, base - full, bar, full, [Math.min(4, full, bar / 2), Math.min(4, full, bar / 2), 0, 0]);
      g.clip();
      let y = base;
      row.forEach((v, k) => {
        const part = v / series.step / top * ph;
        if (part <= 0) return;
        const gap = y < base && part > 4 ? 2 : 0;
        g.fillStyle = SOURCES[k].color;
        g.fillRect(x, y - part, bar, part - gap);
        y -= part;
      });
      g.restore();
    });

    g.fillStyle = '#52677a';
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const every = Math.max(1, Math.ceil(64 / slot));
    for (let i = 0; i < n && PLOT.left + i * slot + 46 < w; i += every) g.fillText(clock(startOf(i)), PLOT.left + i * slot, h - 6);

    if (hover >= 0 && hover < n) showTip(rows[hover], series.step, startOf(hover), PLOT.left + (hover + 0.5) * slot, w);
  }

  function showTip(row, step, start, x, w) {
    const tip = $('tip');
    tip.textContent = '';
    const line = (value, name, color) => tip.append(el('p', {}, color ? spot(color) : el('i'), el('b', {}, short(value / step) + ' /s'), name));
    tip.append(el('p', {}, `${clock(start)} bis ${clock(start + step)}`));
    for (let k = SOURCES.length - 1; k >= 0; k--) if (k >= FROM_DRONES || row[k] > 0) line(row[k], k < FROM_DRONES ? nameOf(k) : SOURCES[k].name, SOURCES[k].color);
    line(row.reduce((a, v) => a + v, 0), 'Zusammen');
    tip.hidden = false;
    tip.style.left = (x + tip.offsetWidth + 18 > w ? x - tip.offsetWidth - 14 : x + 14) + 'px';
  }

  chart.addEventListener('pointerdown', e => { hoverX = e.offsetX; drawIncome(); });
  chart.addEventListener('pointermove', e => { hoverX = e.offsetX; drawIncome(); });
  chart.addEventListener('pointerleave', () => { hoverX = null; drawIncome(); });
  for (const b of document.querySelectorAll('#ranges button')) {
    onClick(b, () => {
      range = b.dataset.range;
      for (const o of document.querySelectorAll('#ranges button')) o.setAttribute('aria-pressed', String(o === b));
      drawIncome();
    });
  }

  /* ---------- Panels and shop ---------- */

  // The shop is a skill tree: position (at), connections (needs) and icons come from config.js.
  const nodes = [];
  let shown = UPGRADES[0];   // upgrade explained below the tree

  function buildTree() {
    const tree = $('tree');
    // Empty columns and rows at the edges are left out
    const [left, top] = [0, 1].map(k => Math.min(...UPGRADES.map(u => u.at[k])));
    const cols = Math.max(...UPGRADES.map(u => u.at[0])) + 1 - left, lines = Math.max(...UPGRADES.map(u => u.at[1])) + 1 - top;
    tree.style.setProperty('--cols', cols);
    tree.style.setProperty('--rows', lines);
    const links = svg('svg', { class: 'links', viewBox: `0 0 ${cols} ${lines}`, preserveAspectRatio: 'none' });
    tree.append(links);

    for (const u of UPGRADES) {
      const x = u.at[0] - left, y = u.at[1] - top, parent = neededBy(u);
      const bend = parent && bendOf(parent.at, u.at, UPGRADES.filter(o => o !== u && o !== parent).map(o => o.at));
      const link = parent && svg('path', { d: `M${parent.at[0] - left + 0.5} ${parent.at[1] - top + 0.5}Q${bend[0] - left + 0.5} ${bend[1] - top + 0.5} ${x + 0.5} ${y + 0.5}` });
      if (link) links.append(link);

      const cost = el('span', { className: 'cost' });
      const node = el('button', { type: 'button', className: 'node' }, el('span', { className: 'tile' }, icon(u.icon)), el('span', { className: 'name' }, u.name), cost);
      node.style.gridArea = `${y + 1} / ${x + 1}`;
      const show = () => { if (shown !== u) { shown = u; updatePanel(); } };
      node.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') show(); });
      node.addEventListener('focus', show);
      onClick(node, () => {
        shown = u;
        if (!touch) buy(u);   // a finger cannot look first, so there is a button for buying
        updatePanel();
      });
      tree.append(node);
      nodes.push({ u, node, cost, link });
    }
  }

  // Selects the nearest upgrade in that direction. Upgrades connected by a line come first.
  function shopKey(key, repeat) {
    if (key === 'buy') { buy(shown); return; }   // holding the key keeps buying
    if (repeat) return;
    const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[key];
    const linked = u => u.needs[0] === shown.id || shown.needs[0] === u.id;
    let best = null, least = Infinity;
    for (const { u, node } of nodes) {
      const x = u.at[0] - shown.at[0], y = u.at[1] - shown.at[1];
      const ahead = x * dx + y * dy, aside = Math.abs(x * dy) + Math.abs(y * dx);
      if (ahead <= 0 || aside > ahead) continue;
      const way = ahead + 2 * aside - (linked(u) ? 1.5 : 0);
      if (way < least) { least = way; best = { u, node }; }
    }
    if (!best) return;
    document.activeElement.blur();
    shown = best.u;
    best.node.scrollIntoView({ block: 'nearest' });
    updatePanel();
  }

  // Colours and prices in the tree, text below it.
  // Too far from the stand everything can be looked at, but nothing bought.
  function updateTree() {
    const here = canShop(buyer);
    for (const { u, node, cost, link } of nodes) {
      const l = level[u.id], open = unlocked(u), max = l >= u.max, price = costOf(u);
      const ready = open && !max && canAfford(price), can = ready && here;
      setText(cost, max ? 'Max' : open ? short(price) : 'gesperrt');
      node.classList.toggle('can', can);
      node.classList.toggle('ready', ready && !here);
      node.classList.toggle('max', max);
      node.classList.toggle('locked', !open);
      node.classList.toggle('shown', u === shown);
      node.setAttribute('aria-disabled', String(!can));
      node.style.setProperty('--level', (l / u.max).toFixed(3));
      if (link) link.classList.toggle('open', open);
    }
    const u = shown, l = level[u.id], max = l >= u.max, now = u.show(valueOf(u, l), l);
    setText($('upName'), u.name);
    setText($('upLevel'), `Stufe ${l} von ${u.max}`);
    setText($('upInfo'), touch && u.tap ? u.info.replace(/^[^:(]*(\([^)]*\))?: /, `${u.tap}: `) : u.info);
    setText($('upValue'), max ? now : now + ' → ' + u.show(valueOf(u, l + 1), l + 1));
    const need = neededBy(u);
    setText($('upCost'), max ? 'Höchste Stufe' : unlocked(u) ? 'Kostet ' + short(costOf(u)) : `Braucht ${need.name} Stufe ${u.needs[1]}`);
    setText($('upKey'), buyer === players[1] ? 'Enter' : 'Leertaste');
    $('upKey').hidden = !here || max || !unlocked(u) || !canAfford(costOf(u));
    $('upBuy').hidden = max;
    $('upBuy').classList.toggle('can', here && canBuy());
    $('upBuy').setAttribute('aria-disabled', String(!here || !canBuy()));
    $('shopFar').hidden = here;
    if (!here) setText($('shopFar'), `Zu weit weg zum Kaufen. Zum Stand: ${wayToShop(buyer)} Blöcke`);
  }
  // Holding the button keeps buying, like holding the key
  const canBuy = (u = shown) => unlocked(u) && level[u.id] < u.max && canAfford(costOf(u));
  let buying = 0;
  const stopBuying = () => { clearTimeout(buying); buying = 0; };
  function keepBuying(wait) {
    if (!isOpen('shop') || !canBuy()) { stopBuying(); return; }
    buy(shown);
    buying = canShop(buyer) ? setTimeout(keepBuying, wait, 110) : 0;
  }
  $('upBuy').addEventListener('pointerdown', () => { stopBuying(); keepBuying(450); });
  $('upBuy').addEventListener('click', e => { if (e.detail) $('upBuy').blur(); else buy(shown); });
  for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, stopBuying);
  onClick($('maxAll'), () => send({ t: 'maxAll' }));

  const shopDistance = p => Math.hypot(p.x - C.shopX, p.y - H);
  const wayToShop = p => p.x > C.shopX ? `← ${Math.round(shopDistance(p))}` : `${Math.round(shopDistance(p))} →`;
  const atShop = p => p.active && shopDistance(p) <= C.shopRadius;
  // The shop opens anywhere, but buying takes the stand, unless there is "Shop überall".
  const canShop = p => p.active && (S.shopAnywhere > 0 || atShop(p));
  let buyer = players[0];   // is shopping right now (for both), the shop covers this player's half

  // At most one window is open. The game goes on behind all of them.
  const WINDOWS = { shop: 'shopButton', incomeScreen: 'incomeButton', menu: 'menuButton', replay: null, notes: 'notesButton', notesScreen: null, orbital: 'orbitalButton', newGame: null, editor: null };
  const isOpen = id => !$(id).hidden;

  function showWindow(id) {
    if (vote) id = 'newGame';   // stays until the vote is over
    closeLook();
    for (const [win, button] of Object.entries(WINDOWS)) {
      $(win).hidden = win !== id;
      if (button) $(button).setAttribute('aria-expanded', String(win === id));
    }
    if (['menu', 'orbital', 'newGame'].includes(id)) releaseKeys();
    if (id === 'editor') { releaseKeys(); if (!editorOpen) editor.opened(); } else if (editorOpen) editor.closed();
    editorOpen = id === 'editor';
    if (id === 'shop') {
      releaseKeys(buyer);   // the keys belong to the skill tree now
      if (touch) nodes.find(n => n.u === shown).node.scrollIntoView({ block: 'center', inline: 'center' });   // it may be larger than the screen
    }
    if (id === 'incomeScreen') { send({ t: 'income' }); incomeWait = 0; }
    if (id === 'notesScreen') openNotes();
    if (id === 'notes') { releaseKeys(); setText($('noteState'), ''); $('noteText').focus(); }
    else if (document.activeElement === $('noteText')) $('noteText').blur();
    if (id) updatePanel();
  }
  let editorOpen = false;
  const toggleWindow = id => showWindow(isOpen(id) ? null : id);

  // Opens the shop for p, or for the first player if there is no second one.
  function toggleShop(p) {
    const who = p.active ? p : players[0], again = isOpen('shop') && who === buyer;
    buyer = who;
    showWindow(again ? null : 'shop');
  }
  function placeShop() {
    const half = players[1].active, i = players.indexOf(buyer);
    $('shop').classList.toggle('half', half);
    $('shop').classList.toggle('left', half && i === cam.left);
    $('shopWho').hidden = $('shopColor').hidden = !half;
    $('shopMoney').hidden = $('shopClose').hidden = !half && !touch;
    $('shopHead').hidden = !half && !cheat && !touch;
    $('maxAll').hidden = !cheat;
    $('maxAll').disabled = UPGRADES.every(u => level[u.id] >= u.max);
    $('shopColor').style.background = buyer.color;
    setText($('shopExit'), i ? '+' : 'E');
    setText($('shopWho'), `${nameOf(buyer.slot)} kauft ein`);
    setText($('shopMoney'), $('money').textContent);
  }

  for (const [win, button] of Object.entries(WINDOWS)) {
    if (button) onClick($(button), () => {
      if (win === 'shop' && !isOpen(win)) toggleShop(players.find(atShop) || buyer);
      else toggleWindow(win);
    });
  }
  for (const b of document.querySelectorAll('.close')) b.addEventListener('click', () => showWindow(null));
  function showOverview(on) {
    overview = on;
    $('mapButton').setAttribute('aria-pressed', String(on));
    $('legend').hidden = !on;
    if (on) showWindow(null);   // it would cover the mountain
    updatePanel();
  }
  onClick($('mapButton'), () => showOverview(!overview));
  $('mountain').addEventListener('click', e => { if (e.target === map || (touch && !e.target.closest('button'))) showOverview(!overview); });
  $('view').addEventListener('pointerdown', () => showWindow(null));

  addEventListener('keydown', e => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing()) return;
    // Esc closes whatever is open, otherwise it opens the menu
    if (e.code === 'Escape') {
      if (Object.keys(WINDOWS).some(isOpen)) showWindow(null);
      else if (overview) showOverview(false);
      else showWindow('menu');
    }
    if (isOpen('menu') || isOpen('newGame')) return;
    if (e.code === 'KeyB') toggleWindow('editor');
    if (isOpen('editor')) return;
    if (e.code === 'Digit1' || e.code === 'Numpad1') toggleWindow('orbital');
    if (e.code === 'Digit2') fireBeam(0);
    if (e.code === 'Numpad2') fireBeam(two() ? 1 : 0);
    if (e.code === 'KeyE' && !isOpen('orbital')) toggleShop(players[0]);   // there it turns the beam
    if (e.code === 'BracketRight' || e.code === 'NumpadAdd') toggleShop(players[1]);   // the + key on German keyboards
    if (e.code === 'KeyM') showOverview(!overview);
    if (e.code === 'KeyG') toggleWindow('incomeScreen');
    if (e.code === 'KeyT') {
      e.preventDefault();   // otherwise the t ends up in the message
      openChat();
    }
    if (e.code === 'KeyN') {
      e.preventDefault();
      showWindow('notes');
    }
  });
  $('cheatButton').addEventListener('click', () => send({ t: 'cheat', on: !cheat }));
  $('twoButton').addEventListener('click', () => {
    wantTwo = !two();
    keep(browser, TWO_KEY, wantTwo ? '1' : '0');
    send({ t: 'two', on: wantTwo });
  });

  /* ---------- Chat ---------- */

  const chatInput = $('chatInput');
  const typing = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && document.activeElement.type !== 'range' && !document.activeElement.closest('[hidden]');

  function openChat() {
    if (vote) return;
    if (Object.keys(WINDOWS).some(id => id !== 'shop' && isOpen(id))) showWindow(null);   // they would cover it
    releaseKeys();
    $('chatForm').hidden = false;
    $('chatButton').hidden = true;
    $('chat').classList.add('open');
    chatInput.focus();
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
  }
  function closeChat() {
    $('chatForm').hidden = true;
    $('chatButton').hidden = false;
    $('chat').classList.remove('open');
    chatInput.blur();
  }
  function addMessage({ slot, color, name, text }, old) {
    const li = slot === null ? el('li', { className: 'note' }, text) : el('li', {}, spot(COLORS[color ?? slot].color, 'person'), el('b', {}, name), ' ', text);
    // Old messages only show up while the chat is open
    if (old) li.classList.add('old');
    else setTimeout(() => li.classList.add('old'), C.chatSeconds * 1000);
    $('chatLog').append(li);
    while ($('chatLog').children.length > 100) $('chatLog').firstChild.remove();
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
  }
  const showMessage = m => addMessage(m, false);
  function showHistory(messages) {
    $('chatLog').textContent = '';
    for (const m of messages) addMessage(m, true);
  }
  $('chatButton').addEventListener('click', openChat);
  chatInput.maxLength = C.chatLength;
  chatInput.addEventListener('blur', closeChat);
  chatInput.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.code === 'Escape') { e.stopPropagation(); closeChat(); }
  });
  $('chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (text && !send({ t: 'chat', text })) { showMessage({ slot: null, text: 'Keine Verbindung, die Nachricht wurde nicht gesendet.' }); return; }
    chatInput.value = '';
    closeChat();
  });

  /* ---------- Names ---------- */

  // Names of the one or two at this browser. There are fields for them in the menu and where one votes.
  const ownNames = NAME_KEYS.map(key => stored(browser, key) || '');
  function rename(p, text) {
    if (text.trim() === ownNames[p]) return;
    ownNames[p] = text.trim();
    keep(browser, NAME_KEYS[p], ownNames[p]);
    send({ t: 'name', p, name: ownNames[p] });
  }
  function showName(input, p) {
    if (input !== document.activeElement && input.value !== ownNames[p]) input.value = ownNames[p];
    input.placeholder = `Spieler ${players[p].slot + 1}`;
  }
  // which() tells whose name it is: 0 or 1, less than 0 = nobody at this browser
  function nameField(input, which) {
    const commit = () => { if (which() >= 0) rename(which(), input.value); };
    input.maxLength = C.nameLength;
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
      if (!e.isComposing && ['Enter', 'NumpadEnter', 'Escape'].includes(e.code)) { e.stopPropagation(); e.preventDefault(); commit(); input.blur(); }
    });
  }
  NAME_KEYS.forEach((_, p) => nameField($(`nameInput${p + 1}`), () => p));

  /* ---------- Name and colour of the own character: small window at the pencil ---------- */

  const look = $('look'), lookInput = $('lookName');
  let looking = -1;   // whose: 0 or 1, -1 = closed
  nameField(lookInput, () => looking);
  lookInput.addEventListener('keydown', e => { if (!e.isComposing && ['Enter', 'NumpadEnter', 'Escape'].includes(e.code)) closeLook(); });
  COLORS.forEach((_, i) => {
    const b = el('button', { type: 'button' }, figure('#000000'));
    b.addEventListener('click', () => {
      keep(browser, COLOR_KEYS[looking], String(i));
      send({ t: 'color', p: looking, color: i });
    });
    $('lookColors').append(b);
  });
  function openLook(p, anchor) {
    if (p < 0) return;
    if (looking === p) { closeLook(); return; }
    closeLook();
    looking = p;
    releaseKeys();
    look.hidden = false;
    lookInput.value = ownNames[p];
    showLook();
    const at = anchor.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = look;
    look.style.left = `${clamp(at.left, 8, Math.max(8, innerWidth - w - 8))}px`;
    look.style.top = `${at.bottom + 6 + h < innerHeight ? at.bottom + 6 : Math.max(8, at.top - 6 - h)}px`;
    if (touch) return;   // the keyboard would cover the colours
    lookInput.focus();
    lookInput.select();
  }
  function closeLook() {
    if (looking < 0) return;
    if (look.contains(document.activeElement)) document.activeElement.blur();
    rename(looking, lookInput.value);
    looking = -1;
    look.hidden = true;
  }
  // Colours of the others cannot be taken
  function showLook() {
    if (looking < 0) return;
    if (looking && !two()) { closeLook(); return; }
    const slot = players[looking].slot;
    lookInput.placeholder = `Spieler ${slot + 1}`;
    [...$('lookColors').children].forEach((b, i) => {
      const owner = colors.findIndex((c, k) => c === i && k !== slot);
      paint(b.firstChild, COLORS[i].color);
      b.disabled = owner >= 0;
      b.setAttribute('aria-pressed', String(colors[slot] === i));
      b.setAttribute('aria-label', `Farbe ${i + 1}${owner >= 0 ? `, hat ${nameOf(owner)}` : ''}`);
      b.title = owner >= 0 ? `Hat schon ${nameOf(owner)}` : '';
    });
  }
  $('lookDone').addEventListener('click', closeLook);
  look.addEventListener('keydown', e => { if (e.code === 'Escape') { e.stopPropagation(); closeLook(); } });
  addEventListener('pointerdown', e => { if (looking >= 0 && !look.contains(e.target) && !e.target.closest('.pencil')) closeLook(); });
  [1, 2].forEach(n => {
    const edit = pencil('Name und Farbe ändern');
    edit.id = `lookButton${n}`;
    edit.addEventListener('click', () => openLook(n - 1, edit));
    $(`nameInput${n}`).after(edit);
  });

  /* ---------- Developer notes: the server adds time, position and progress and writes them to a file ---------- */

  const noteText = $('noteText');
  noteText.maxLength = C.noteLength;
  function saveNote() {
    if (!noteText.value.trim()) return;
    setText($('noteState'), send({ t: 'note', text: noteText.value }) ? 'Speichere …' : 'Keine Verbindung, nicht gespeichert.');
  }
  // The text stays until the server confirms that it is in the file
  function noteSaved({ error, file }) {
    if (editing && editing.sent) {   // the answer to an edit in the list
      if (error) editing.sent = false;
      else editing = null;
      setText($('notesState'), error || 'Gespeichert');
      drawNotes();
      return;
    }
    if (isOpen('notesScreen')) { setText($('notesState'), error || 'Gelöscht'); return; }
    setText($('noteState'), error || `Gespeichert in ${file}`);
    if (!error) noteText.value = '';
  }
  $('noteSave').addEventListener('click', () => { saveNote(); noteText.focus(); });
  // Ctrl+Enter saves, Esc leaves
  function noteKeys(area, save, leave) {
    area.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.code === 'Escape') { e.stopPropagation(); leave(); }
      if (['Enter', 'NumpadEnter'].includes(e.code) && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    });
  }
  noteKeys(noteText, saveNote, () => showWindow(null));

  /* ---------- All notes: read, edit, delete, copy ---------- */

  let noteList = null;       // from the server, oldest first, null = not here yet
  let editing = null;        // { id, text, sent } while one of them is being edited
  let deleting = null;       // id of the note whose button asks for the second click

  function openNotes() {
    noteList = editing = deleting = null;
    setText($('notesState'), '');
    drawNotes();
    if (!send({ t: 'notes' })) setText($('notesState'), 'Keine Verbindung zum Server.');
  }
  function drawNotes() {
    const list = $('noteList'), at = list.scrollTop, area = list.querySelector('.edit');
    if (editing && area) editing.caret = [area.selectionStart, area.selectionEnd];   // somebody else may have changed a note
    list.textContent = '';
    $('notesEmpty').hidden = !noteList || noteList.length > 0;
    $('notesCopy').disabled = !noteList || !noteList.length;
    // A note that vanished while somebody edits it stays, otherwise the text would be lost
    const shown = [...noteList || []].reverse();
    if (editing && !shown.some(n => n.id === editing.id)) shown.unshift({ ...editing.note, gone: true });
    for (const note of shown) list.append(noteItem(note));
    list.scrollTop = at;
  }
  function noteItem(note) {
    const row = el('div', { className: 'buttons' }), li = el('li', {}, el('h2', {}, note.head));
    const button = (text, onclick) => row.append(el('button', { type: 'button', onclick }, text));
    if (editing && editing.id === note.id) {
      const area = el('textarea', { className: 'edit', value: editing.text, rows: Math.min(14, editing.text.split('\n').length + 2), maxLength: C.noteLength, 'aria-label': 'Notiz bearbeiten' });
      const save = () => {
        if (!area.value.trim() || editing.sent) return;
        editing.sent = send({ t: 'noteEdit', id: note.id, text: area.value });
        if (!editing.sent) setText($('notesState'), 'Keine Verbindung, nicht gespeichert.');
      };
      const cancel = () => { editing = null; drawNotes(); };
      area.addEventListener('input', () => { editing.text = area.value; });
      noteKeys(area, save, cancel);
      button('Speichern', save);
      button('Abbrechen', cancel);
      li.append(area, row);
      if (note.gone) li.append(el('p', { className: 'facts' }, 'Diese Notiz wurde inzwischen von jemand anderem geändert oder gelöscht. Kopiert euren Text, wenn ihr ihn behalten wollt.'));
      setTimeout(() => {
        if (!area.isConnected) return;
        area.focus({ preventScroll: !!editing?.caret });
        if (editing?.caret) area.setSelectionRange(...editing.caret);
      });
      return li;
    }
    button('Bearbeiten', () => { editing = { id: note.id, text: note.text, note, sent: false }; deleting = null; setText($('notesState'), ''); drawNotes(); });
    button(deleting === note.id ? 'Wirklich löschen?' : 'Löschen', () => {
      if (deleting === note.id) { deleting = null; send({ t: 'noteDelete', id: note.id }); } else deleting = note.id;
      drawNotes();
    });
    li.append(el('p', { className: 'text' }, note.text), el('p', { className: 'facts' }, note.facts), row);
    return li;
  }
  // The modern way to copy only exists with https or on localhost
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {
      const area = el('textarea', { value: text });
      document.body.append(area);
      area.select();
      const done = document.execCommand('copy');
      area.remove();
      return done;
    }
  }
  // What others need to join. "localhost" only works on the computer of the server itself.
  function invitation() {
    const here = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    return `${here ? address || location.origin : location.origin}/${LOBBY}`;
  }
  for (const b of document.querySelectorAll('.invite')) {
    const label = b.textContent;
    let timer = 0;
    b.addEventListener('click', async () => {
      if (touch && navigator.share) {   // phones: straight into a messenger
        try { await navigator.share({ title: 'Sloprock', url: invitation() }); return; } catch (error) { if (error.name === 'AbortError') return; }
      }
      setText(b, await copyText(invitation()) ? 'Link kopiert' : 'Kopieren hat nicht geklappt');
      clearTimeout(timer);
      timer = setTimeout(() => setText(b, label), 2500);
    });
  }
  async function copyNotes() {
    const done = await copyText(noteList.map(n => n.text).filter(Boolean).join('\n\n'));
    setText($('notesState'), done ? 'Text kopiert' : 'Kopieren hat nicht geklappt.');
  }
  $('notesAll').addEventListener('click', () => showWindow('notesScreen'));
  $('notesCopy').addEventListener('click', copyNotes);

  /* ---------- Why does it stutter? Checked once a second, judged like in the log of the server ---------- */

  const LAG_SHOWN = 4000;      // ms a cause stays visible
  const lag = {
    frames: 0, frame: 0, gap: 0, paused: false,         // since the last check
    stuck: false,                                       // the page stood still in the second before
    drawn: performance.now(), heard: performance.now(), checked: performance.now(), from: Infinity,
    open: null, ping: 0, fps: 0,                        // open = values waiting for the answer of the server
  };
  const causes = new Map();    // cause -> { text, until }

  // The first seconds after joining are loading, not lag
  function restartLag() {
    const now = performance.now();
    Object.assign(lag, { frames: 0, frame: 0, gap: 0, paused: document.hidden, drawn: now, heard: now, checked: now, from: now + 2500, open: null });
  }
  function checkLag() {
    const now = performance.now(), span = now - lag.checked;
    const frame = Math.max(lag.frame, now - lag.drawn), gap = Math.max(lag.gap, now - lag.heard);
    const paused = lag.paused || document.hidden || frame >= PROTOCOL.LAG.pause;
    const seen = { fps: lag.frames / span * 1000, frame, gap: lag.stuck ? 0 : gap, ping: lag.ping, paused };
    // Messages that piled up while the page was stuck still arrive in the second after it: not the fault of the network
    lag.stuck = paused || frame >= PROTOCOL.LAG.frame;
    Object.assign(lag, { frames: 0, frame: 0, gap: 0, paused: document.hidden, checked: now });
    if (!document.hidden) lag.fps = seen.fps;
    if (now < lag.from || !socket || socket.readyState !== WebSocket.OPEN) return;
    if (lag.open) {   // no answer yet. Whose fault it is only the answer will tell.
      if (!seen.paused && now - lag.open.at > PROTOCOL.LAG.pause) showCause('wait', `Keine Antwort vom Server seit ${num((now - lag.open.at) / 1000)} s`);
      for (const k of ['frame', 'gap']) lag.open[k] = Math.max(lag.open[k], seen[k]);
      lag.open.paused = lag.open.paused || seen.paused;
      return;
    }
    lag.open = { ...seen, at: now };
    send({ t: 'stats', ...lag.open });
  }
  function answerLag({ at, server }) {
    if (!lag.open || lag.open.at !== at) return;
    const seen = lag.open;
    lag.open = null;
    lag.ping = performance.now() - at;
    causes.delete('wait');
    for (const cause of PROTOCOL.judgeLag({ ...seen, ping: lag.ping }, server)) {
      showCause(cause, {
        server: `Server: stand ${num(server, 0)} ms still`,
        pause: `Pause: Browser oder Tab stand ${num(seen.frame / 1000)} s still`,
        client: `Dieses Gerät ist zu langsam: ${num(seen.fps, 0)} Bilder/s, hängt bis ${num(seen.frame, 0)} ms`,
        network: `Netzwerk: Ping ${num(lag.ping, 0)} ms, längste Lücke ${num(seen.gap, 0)} ms`,
      }[cause]);
    }
    updateLag();
  }
  function showCause(cause, text) {
    causes.set(cause, { text, until: performance.now() + LAG_SHOWN });
    updateLag();
  }
  function updateLag() {
    const now = performance.now();
    for (const [cause, { until }] of causes) if (now > until) causes.delete(cause);
    $('lag').hidden = !causes.size;
    setText($('lagText'), [...causes.values()].map(c => c.text).join('\n'));
    setText($('speed'), `${num(lag.fps, 0)} Bilder/s, Ping ${num(lag.ping, 0)} ms`);
  }
  setInterval(checkLag, 1000);
  document.addEventListener('visibilitychange', () => { lag.paused = true; });

  let uiTime = 0;          // since the panels were last updated
  const shareFormat = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2 });
  const clockFormat = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

  // The server sends its state 5 times a second, with that comes all of this. Without it the main loop does it.
  function updatePanel() {
    uiTime = 0;
    setText($('money'), cheat ? '∞' : short(Math.floor(money)));
    $('cheat').hidden = !cheat;
    setText($('cheatButton'), cheat ? 'Cheat-Modus ausschalten' : 'Cheat-Modus einschalten');
    $('cheatButton').setAttribute('aria-pressed', String(cheat));
    setText($('playClock'), clock(Math.floor(playTime)));
    setText($('dayClock'), clockFormat.format(new Date()) + ' Uhr');
    setText($('rate'), short(rate) + ' pro Sekunde' + (teamActive() ? `, Team + ${pct(S.teamBonus)} Tempo` : ''));
    setText($('progress'), shareFormat.format(Math.floor(minedBlocks / totalBlocks * 10000) / 100) + ' % abgetragen');
    if (isOpen('menu')) updateMenu();
    updateVote();
    updateLag();
    $('intro').hidden = minedBlocks >= 8 || UPGRADES.some(u => level[u.id] > 0);   // after a rebuild everybody knows how it works
    for (const kind of ABILITIES) {
      $(kind + 'Button').hidden = !S[kind];
      $(kind + 'Button').classList.toggle('can', players.some(p => isReady(p, kind)));
      setText($(kind + 'State'), readyText(kind));
    }
    $('fireButton').hidden = !S.laser;
    $('shopButton').classList.toggle('can', UPGRADES.some(u => canBuy(u)));
    if (isOpen('shop')) updateTree();
    const near = players.some(canShop);
    const p = players.filter(q => q.active).sort((a, b) => shopDistance(a) - shopDistance(b))[0] || players[0];
    $('shopWay').hidden = near;
    setText($('shopWay'), wayToShop(p));
    setText($('mapCount'), `${whole(minedBlocks)} von ${whole(totalBlocks)} Blöcken`);
    drawMap();
  }

  function updateMenu() {
    const second = two(), crowd = people.filter(p => p.active), full = crowd.length >= PLAYERS.length;
    setText($('twoButton'), second ? 'Zweiten Spieler hier entfernen' : 'Zu zweit an diesem Gerät spielen');
    $('twoButton').setAttribute('aria-pressed', String(second));
    $('twoButton').disabled = full && !second;
    $('twoButton').hidden = touch && !second;   // there is room for one pair of thumbs
    setText($('nameOne'), nameOf(players[0].slot));
    setText($('nameTwo'), second ? nameOf(players[1].slot) : 'auch');
    $('colorOne').style.background = players[0].color;
    $('colorTwo').style.background = players[1].color;
    $('colorTwo').hidden = !second;
    $('nameInput2').hidden = $('lookButton2').hidden = !second;
    showName($('nameInput1'), 0);
    showName($('nameInput2'), 1);
    setText($('lobbyCode'), LOBBY);
    setText($('address'), invitation());
    const list = crowd.map(p => p.slot + p.color + nameOf(p.slot)).join();
    if ($('crowd').dataset.list === list) return;
    $('crowd').dataset.list = list;
    $('crowd').replaceChildren(...crowd.map(p => el('li', {}, spot(p.color, 'person'), nameOf(p.slot))));
  }

  function win() {
    const m = Math.floor(playTime / 60);
    $('winText').textContent = $('replayText').textContent = `${whole(totalBlocks)} Blöcke in ${Math.floor(m / 60)} Std. ${m % 60} Min.`;
    $('rebuildSeed').value = '';
    $('rebuildSeed').placeholder = MOUNTAIN.seed;
    $('win').hidden = false;
    $('win').classList.toggle('late', finale.time === 0);
  }

  /* ---------- Values of config.js (editor.js) ---------- */

  const editor = createEditor({ send, copy: copyText, players: () => people.filter(p => p.active).length });
  $('editorButton').addEventListener('click', () => showWindow('editor'));

  /* ---------- Main loop ---------- */

  let last = performance.now(), incomeWait = 0;

  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, 0.1), real = performance.now();
    last = now;
    lag.frames++;
    lag.frame = Math.max(lag.frame, real - lag.drawn);
    lag.drawn = real;
    playBack(dt);
    updateLooks(dt);
    updateShots(dt);
    updateAim(dt);
    updateEffects(dt);
    updateFinale(dt);
    updateRebuild(dt);
    updateCamera(dt);
    if (isOpen('shop')) placeShop();
    render();
    if (isOpen('replay')) updateReplay(dt);
    uiTime += dt;
    if (uiTime > 0.3) updatePanel();
    incomeWait += dt;
    if (incomeWait > C.chartSeconds) {
      incomeWait = 0;
      if (isOpen('incomeScreen')) send({ t: 'income' });
    }
    requestAnimationFrame(frame);
  }

  for (const u of UPGRADES) level[u.id] = 0;
  refreshStats();
  sizeMaps();
  buildMapChoice();
  buildLobby();
  buildTree();
  buildLayerLegend();
  buildIncomeTable();
  buildPad();
  resize();
  updatePanel();
  setTouch(matchMedia('(hover: none) and (pointer: coarse)').matches);
  connect();
  requestAnimationFrame(t => { last = t; frame(t); });

  // For the console: a look at what this browser knows. Changing anything here changes nothing on the server.
  window.GAME = {
    people, drones, level, stats: S, cam, aim, send, replay: requestReplay, finale: startFinale,
    get touch() { return touch; },
    get overview() { return overview; },
    get block() { return block; },
    get hurt() { return hurt; },
    get shots() { return shots; },
    get players() { return players; },
    get money() { return money; },
    get mined() { return minedBlocks; },
    get queue() { return queue.length; },
  };
})();

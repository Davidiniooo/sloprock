'use strict';

(() => {
  const C = CONFIG;
  const W = C.worldWidth, H = C.worldHeight;
  const PW = 0.7, PH = 0.9, HW = PW / 2, HH = PH / 2, EPS = 1e-4;
  const SAVE_KEY = 'sloprock-save-1', OLD_SAVE_KEY = 'abtrag-save-1';   // the game used to be called Abtrag
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------- Mountain ---------- */

  const { hash, origin, ore, snow, total: totalBlocks } = MOUNTAIN;   // origin = untouched state
  const block = new Uint8Array(W * H);    // 0 = empty, otherwise layer index + 1
  const hp = new Float64Array(W * H);
  const colTop = new Int16Array(W);       // topmost block of each column
  const minedAt = new Uint16Array(W * H);   // play time in seconds when a block broke, 0 = not yet or unknown
  let minedBlocks = 0;

  function resetMountain() {
    minedBlocks = 0;
    for (let i = 0; i < W * H; i++) {
      block[i] = origin[i];
      hp[i] = block[i] ? maxHp(i) : 0;
    }
    for (let x = 0; x < W; x++) { colTop[x] = 0; settleTop(x); }
  }
  function settleTop(x) {
    while (colTop[x] < H && !block[colTop[x] * W + x]) colTop[x]++;
  }

  const maxHp = i => LAYERS[origin[i] - 1].hp * (ore[i] ? C.oreHp : 1);
  const baseValue = i => LAYERS[origin[i] - 1].value * (ore[i] ? C.oreValue : 1);

  function solid(x, y) {
    if (y >= H || x < 0 || x >= W) return true;
    return y >= 0 && block[y * W + x] > 0;
  }
  const minable = (x, y) => x >= 0 && x < W && y >= 0 && y < H && block[y * W + x] > 0;

  /* ---------- Progress, money, upgrades ---------- */

  const level = {};
  const S = {};            // current value of every upgrade variable
  let money = 0, earned = 0, playTime = 0, won = false;

  function refreshStats() {
    for (const u of UPGRADES) S[u.id] = u.value(level[u.id]);
  }
  const costOf = u => costAt(u, level[u.id]);

  // Cheat mode: everything is affordable, the real money stays untouched.
  let cheat = false;
  const canAfford = cost => cheat || money >= cost;

  const unlocked = u => level[u.id] > 0 || !u.needs || level[u.needs[0]] >= u.needs[1];

  function buy(u) {
    const cost = costOf(u);
    if (level[u.id] >= u.max || !unlocked(u) || !canAfford(cost)) return false;
    if (!cheat) money -= cost;
    level[u.id]++;
    refreshStats();
    syncDrones();
    updatePanel();
    return true;
  }

  function maxAll() {
    if (!cheat) return;
    for (const u of UPGRADES) level[u.id] = u.max;
    refreshStats();
    syncDrones();
    updatePanel();
  }

  function teamActive() {
    const [a, b] = players;
    return a.active && b.active && Math.hypot(a.x - b.x, a.y - b.y) <= C.teamRadius;
  }

  /* Income by source, in time slices. "recent" holds the last minutes, "all" the
     whole game: once "all" is full, every two slices are merged into one. */
  const zeros = () => SOURCES.map(() => 0);
  const makeSeries = merge => ({ merge, step: C.historyStep, time: 0, cur: zeros(), rows: [] });
  const income = { recent: makeSeries(false), all: makeSeries(true) };

  function book(source, amount) {
    income.recent.cur[source] += amount;
    income.all.cur[source] += amount;
  }
  function advanceIncome(dt) {
    for (const s of Object.values(income)) {
      s.time += dt;
      if (s.time < s.step - 1e-6) continue;
      s.rows.push(s.cur);
      s.cur = zeros();
      s.time = 0;
      if (s.rows.length < C.historyMax + (s.merge ? 0 : 1)) continue;
      if (!s.merge) { s.rows.shift(); continue; }
      const half = [];
      for (let i = 0; i < s.rows.length; i += 2) half.push(s.rows[i].map((v, k) => v + s.rows[i + 1][k]));
      s.rows = half;
      s.step *= 2;
    }
  }

  // Damages a block. Returns the gain if it breaks.
  function damage(x, y, amount, source) {
    if (!minable(x, y)) return 0;
    const i = y * W + x;
    hp[i] -= amount;
    if (hp[i] > 0) return 0;

    const color = blockColor(i);
    block[i] = 0;
    minedAt[i] = clamp(Math.ceil(playTime), 1, 65535);
    minedBlocks++;
    if (colTop[x] === y) settleTop(x);
    paintMap(i);
    burst(x + 0.5, y + 0.5, color, 6);

    const base = baseValue(i) * S.valueMult;
    const team = teamActive() ? base * S.teamBonus : 0;
    const luck = Math.random() < S.luck ? (base + team) * (C.luckMultiplier - 1) : 0;
    const gain = base + team + luck;
    book(source, base);
    book(FROM_TEAM, team);
    book(FROM_LUCK, luck);
    money += gain;
    earned += gain;
    if (minedBlocks === totalBlocks) {
      win();
      setTimeout(startReplay, 2500);   // first a moment for the empty view
    }
    return gain;
  }

  const hitPower = () => S.hitDamage * S.toolPower;

  /* ---------- Players ---------- */

  const makePlayer = (color, keys, tag, x) => ({
    color, map: keys, tag, x, y: H - HH - EPS, vx: 0, vy: 0, face: 1,
    left: false, right: false, up: false, down: false,
    active: false, ground: true, bonk: false, cool: 0, swing: 0, aim: [1, 0], target: null, jet: false, fuel: 1, dry: false,
  });
  const players = [
    makePlayer('#ff5a36', { KeyA: 'left', KeyD: 'right', KeyW: 'up', KeyS: 'down', Space: 'buy' }, 'W A S D', C.spawnX + 2),
    makePlayer('#ffc21a', { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
      Enter: 'buy', NumpadEnter: 'buy', Numpad0: 'buy' }, '↑ ← ↓ →', C.spawnX),
  ];
  players[0].active = true;

  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || isOpen('menu')) return;
    for (const p of players) {
      const k = p.map[e.code];
      if (!k) continue;
      // In the shop the buyer's keys move through the skill tree. Alone, both sets of keys do.
      if (isOpen('shop') && (p === buyer || !players[1].active)) {
        if (k === 'buy' && e.target.tagName === 'BUTTON') continue;   // the button handles it itself
        shopKey(k, e.repeat);
        e.preventDefault();
        continue;
      }
      if (k === 'buy') continue;
      p[k] = true;
      p.active = true;
      p.moved = true;
      e.preventDefault();
    }
  });
  addEventListener('keyup', e => {
    for (const p of players) if (p.map[e.code]) p[p.map[e.code]] = false;
  });
  function releaseKeys() {
    for (const p of players) p.left = p.right = p.up = p.down = false;
  }
  addEventListener('blur', releaseKeys);

  // Down > up > sideways. Up + sideways walks and climbs without mining the wall.
  function findTarget(p, h) {
    const dir = p.down ? [0, 1] : p.up ? [0, -1] : h ? [h, 0] : null;
    if (!dir) return null;
    const cx = Math.floor(p.x), cy = Math.floor(p.y);
    for (let n = 1; n <= S.reach; n++) {
      const x = cx + dir[0] * n, y = cy + dir[1] * n;
      if (minable(x, y)) return { x, y, dir };
      if (solid(x, y)) return null;
    }
    return null;
  }

  function updatePlayer(p, dt) {
    const h = (p.right ? 1 : 0) - (p.left ? 1 : 0);
    if (h) p.face = h;
    const target = p.target = findTarget(p, h);

    // Walking. When digging up or down, slide to the middle of the column.
    const col = Math.floor(p.x), toCenter = clamp((col + 0.5 - p.x) * 14, -4, 4);
    const flying = p.up && !p.ground && S.jetpack > 0 && !p.dry;
    let want = h * (flying ? Math.max(S.moveSpeed, S.jetpack) : S.moveSpeed);
    if (!h && p.down && Math.floor(p.y + HH + 0.1) < H) want = toCenter;
    if (!h && p.up && p.bonk) want = toCenter;
    p.vx += (want - p.vx) * Math.min(1, dt * 18);

    // Jumping and climbing
    const row = Math.floor(p.y), foot = Math.floor(p.y + HH - 0.05);
    const ceiling = solid(col, row - 1);
    const l = Math.floor(p.x - HW - 0.2), r = Math.floor(p.x + HW + 0.2);
    const wall = solid(l, foot) || solid(r, foot);
    p.vy = Math.min(C.maxFall, p.vy + C.gravity * dt);
    if (p.up && p.ground && !ceiling) p.vy = -Math.sqrt(2 * C.gravity * S.jumpHeight);
    else if (p.up && wall && !p.ground) p.vy = Math.min(p.vy, -S.moveSpeed * C.climbFactor);

    // Jetpack: thrust until the flying speed is reached
    p.jet = flying;
    // The tank refills while standing or climbing. Once empty, it has to fill up completely first.
    if (flying) p.fuel = Math.max(0, p.fuel - dt / S.jetTank);
    else if (p.ground || wall) p.fuel = Math.min(1, p.fuel + dt / S.jetCharge);
    if (p.fuel === 0) p.dry = true;
    if (p.fuel === 1) p.dry = false;
    if (flying && p.vy > -S.jetpack) p.vy = Math.max(-S.jetpack, p.vy - (C.gravity + 70) * dt);
    if (flying && Math.random() < 0.5) {
      bits.push({ x: p.x - p.face * 0.42, y: p.y + 0.4, vx: (Math.random() - 0.5) * 2, vy: 5, color: ORE, life: 0.3 });
    }

    if (p.vx) moveX(p, p.vx * dt);
    moveY(p, p.vy * dt);
    if (p.y < -C.skyLimit) { p.y = -C.skyLimit; p.vy = Math.max(0, p.vy); }

    // Mining
    p.cool = Math.max(target ? -dt : 0, p.cool - dt);   // carry the rest over, otherwise the hit rate is off
    p.swing = Math.max(0, p.swing - dt * Math.max(5, S.hitRate * 1.2));
    if (target) {
      p.aim = target.dir;
      if (p.cool <= 0) strike(p, target);
    } else if (h) p.aim = [h, 0];
  }

  // Players do not block each other, but should never hide each other completely.
  function keepVisible() {
    const [a, b] = players, d = b.x - a.x, min = 0.28;
    if (!b.active || Math.abs(d) >= min || Math.abs(b.y - a.y) > 0.5) return;
    const dir = Math.abs(d) > 0.01 ? Math.sign(d) : -b.face, push = (min - Math.abs(d)) * 0.4;
    const before = b.x;
    moveX(b, dir * push);
    if (Math.abs(b.x - before) < push * 0.5) moveX(a, -dir * push);
  }

  function strike(p, t) {
    p.cool += 1 / S.hitRate;
    p.swing = 1;
    burst(t.x + 0.5 - t.dir[0] * 0.5, t.y + 0.5 - t.dir[1] * 0.5, blockColor(t.y * W + t.x), 2);
    const power = hitPower(), source = players.indexOf(p);
    let gain = damage(t.x, t.y, power, source);
    if (S.splash > 0) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx || dy) gain += damage(t.x + dx, t.y + dy, power * S.splash, source);
      }
    }
    if (gain > 0) floats.push({ x: t.x + 0.5, y: t.y + 0.2, text: '+' + short(gain), life: 1 });
  }

  function moveX(p, dx) {
    p.x += dx;
    const c = Math.floor(dx > 0 ? p.x + HW : p.x - HW);
    const top = Math.floor(p.y - HH + EPS), bot = Math.floor(p.y + HH - EPS);
    for (let r = top; r <= bot; r++) {
      if (!solid(c, r)) continue;
      // Small edge while crossing a gap: just walk over it
      if (r === bot && p.vy >= 0 && p.y + HH - r < 0.35 && !solid(c, r - 1)) {
        p.y = r - HH - EPS;
        continue;
      }
      p.x = dx > 0 ? c - HW - EPS : c + 1 + HW + EPS;
      p.vx = 0;
      return;
    }
  }

  function moveY(p, dy) {
    p.y += dy;
    p.ground = false;
    p.bonk = false;
    const r = Math.floor(dy > 0 ? p.y + HH : p.y - HH);
    const a = Math.floor(p.x - HW), b = Math.floor(p.x + HW);
    for (let c = a; c <= b; c++) {
      if (!solid(c, r)) continue;
      if (dy > 0) { p.y = r - HH - EPS; p.ground = true; }
      else { p.y = r + 1 + HH + EPS; p.bonk = !solid(Math.floor(p.x), r); }
      p.vy = 0;
      return;
    }
  }

  /* ---------- Drones ---------- */

  const drones = [];

  function syncDrones() {
    while (drones.length < S.droneCount) {
      drones.push({ x: players[0].x, y: players[0].y - 2, tx: -1, ty: -1, cool: 0, fire: 0, phase: Math.random() * 6 });
    }
    drones.length = S.droneCount;
  }

  // droneSense = share of the drones that look for the best block
  const isSeeker = d => drones.indexOf(d) < Math.ceil(S.droneSense * drones.length - 1e-9);

  /* The topmost block within r that pays most per shot, flight does not count. Equal pay:
     the highest block goes first. Deeper rock pays more, so without the droneStep limit
     every seeker would dig a narrow shaft straight down. */
  function bestDroneTarget(d, taken, r) {
    const power = hitPower() * S.dronePower;
    let best = 0, tx = -1, top = H;
    for (let x = Math.max(0, Math.ceil(d.x - r)); x < W && x <= d.x + r; x++) {
      const y = colTop[x], dist = Math.hypot(x + 0.5 - d.x, y - 1.6 - d.y);
      if (y >= H || dist > r || taken.has(x)) continue;
      if (y - Math.min(x ? colTop[x - 1] : H, x < W - 1 ? colTop[x + 1] : H) >= C.droneStep) continue;
      const i = y * W + x, pay = baseValue(i) / Math.ceil(hp[i] / power);
      if (pay > best || (pay === best && y < top)) { best = pay; tx = x; top = y; }
    }
    return tx;
  }

  // Drones that are no seekers take the topmost block of a random nearby column, soft ones first.
  function pickDroneTarget(d) {
    const taken = new Set();   // columns other drones are working on
    for (const o of drones) if (o !== d) taken.add(o.tx);
    let best = Infinity;
    d.tx = -1;
    // With many drones everything in sight may be taken: then seekers look further away
    if (isSeeker(d)) for (let r = C.droneSight; d.tx < 0 && r < 2 * W; r *= 2) d.tx = bestDroneTarget(d, taken, r);
    if (d.tx >= 0) { d.ty = colTop[d.tx]; return; }
    for (let n = 0; n < 14; n++) {
      const x = clamp(Math.round(d.x + (Math.random() - 0.5) * 2 * C.droneSight), 0, W - 1);
      if (colTop[x] >= H || taken.has(x)) continue;
      const score = hp[colTop[x] * W + x] * (6 + Math.abs(x - d.x));
      if (score < best) { best = score; d.tx = x; }
    }
    if (d.tx < 0) {   // the nearest column, if possible one that is free
      for (let x = 0; x < W; x++) {
        const way = Math.abs(x - d.x) + (taken.has(x) ? W : 0);
        if (colTop[x] < H && way < best) { best = way; d.tx = x; }
      }
    }
    d.ty = d.tx < 0 ? -1 : colTop[d.tx];
  }

  function updateDrone(d, dt) {
    d.phase += dt * 3;
    d.cool = Math.max(-dt, d.cool - dt);
    d.fire = Math.max(0, d.fire - dt * 6);
    if (d.tx < 0 || !minable(d.tx, d.ty)) pickDroneTarget(d);
    if (d.tx < 0) return;
    const gx = d.tx + 0.5, gy = d.ty - 1.6 + Math.sin(d.phase) * 0.12;
    const dx = gx - d.x, dy = gy - d.y, dist = Math.hypot(dx, dy);
    const step = Math.min(dist, C.droneRange * S.droneSpeed * dt);
    if (dist > 1e-6) { d.x += dx / dist * step; d.y += dy / dist * step; }
    if (dist < 0.5 && d.cool <= 0) {
      d.cool += 1 / S.droneSpeed;
      d.fire = 1;
      damage(d.tx, d.ty, hitPower() * S.dronePower, FROM_DRONES);
    }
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

  /* ---------- Colours ---------- */

  const SKY = '#d9e3ea', GHOST = '#c6d3dc', GROUND = '#aebdc9', GROUND_TOP = '#9aacb9';
  const ORE = '#6fe0e4', SEEKER = '#ff3030', INK = '#16242f';
  const rgb = (c, f) => `rgb(${c.map(v => clamp(Math.round(v * f), 0, 255)).join()})`;
  const SHADES = [0.94, 0.98, 1.02, 1.07];
  const PALETTE = LAYERS.map(l => ({
    fill: SHADES.map(f => rgb(l.color, f)),
    edge: rgb(l.color, 0.84),
    light: rgb(l.color, 1.25),
  }));
  const SNOW = { fill: ['#f1f6f9', '#f5f9fb', '#f9fbfd', '#fdfefe'], edge: '#dbe6ed', light: '#ffffff' };
  const paletteOf = i => snow[i] ? SNOW : PALETTE[origin[i] - 1];
  const blockColor = i => ore[i] ? ORE : paletteOf(i).fill[2];

  /* ---------- Camera: one view while both players fit in, otherwise split ---------- */

  const canvas = $('view'), ctx = canvas.getContext('2d', { alpha: false });
  let vw = 1, vh = 1, dpr = 1;
  const cam = { s: 0, x: 0, y: 0, split: false, k: 0, left: 0, flash: 0, own: [{ x: 0, y: 0 }, { x: 0, y: 0 }], ready: false };

  function resize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    vw = canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    vh = canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  }
  new ResizeObserver(resize).observe(canvas);

  const floorCam = (y, s) => Math.min(y, H + 4 - vh / s / 2);   // do not look below the ground

  function updateCamera(dt) {
    const [a, b] = players;
    const sMax = clamp(Math.min(vh / 20, vw / 26), 12 * dpr, 44 * dpr), sMin = sMax * 0.6;
    const ease = cam.ready ? 1 - Math.exp(-dt * 7) : 1;
    const slow = cam.ready ? 1 - Math.exp(-dt * 3.5) : 1;
    let mx = a.x, my = a.y, want = sMax;

    if (b.active) {
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      mx = (a.x + b.x) / 2;
      my = (a.y + b.y) / 2;
      const fit = Math.min(vw * 0.55 / Math.max(dx, 1), vh * 0.55 / Math.max(dy, 1));
      const shopping = isOpen('shop');   // always split then: one half for the shop, one to keep playing
      if (cam.split) {
        // Merge at once when both fit again. The 4 % gap prevents flickering at the limit.
        if (!shopping && fit > sMin * 1.04) cam.split = false;
      } else if (shopping || fit < sMin) {
        cam.split = true;
        if (!shopping) cam.flash = 1;
        if (cam.k < 0.02) cam.left = a.x <= b.x ? 0 : 1;
      }
      want = cam.split ? sMax * 0.75 : clamp(fit, sMin, sMax);
    }
    cam.s = lerp(cam.s, want, slow);
    cam.x = lerp(cam.x, mx, ease);
    cam.y = lerp(cam.y, floorCam(my - 2, cam.s), ease);
    players.forEach((p, i) => {
      cam.own[i].x = lerp(cam.own[i].x, p.x, ease);
      cam.own[i].y = lerp(cam.own[i].y, floorCam(p.y - 1, cam.s), ease);
    });
    cam.flash = Math.max(0, cam.flash - dt / C.splitFlash);
    cam.k = clamp(cam.k + (cam.split ? dt : -dt) * 2.2, 0, 1);
    cam.ready = true;
  }

  /* ---------- Drawing ---------- */

  function render() {
    const s = cam.s;
    if (cam.k <= 0) {
      drawView(cam.x, cam.y, 0, vw, s);
      return;
    }
    const k = cam.k * cam.k * (3 - 2 * cam.k), half = Math.round(vw / 2);
    for (let side = 0; side < 2; side++) {
      const who = side === 0 ? cam.left : 1 - cam.left, own = cam.own[who];
      const jointX = cam.x + (side ? 1 : -1) * vw / 4 / s, width = side ? vw - half : half;
      drawView(lerp(jointX, own.x, k), lerp(cam.y, own.y, k), side * half, width, s);
      if (cam.flash > 0) drawGlow(side * half, width, players[who].color, cam.flash);
    }
    ctx.globalAlpha = k;
    ctx.fillStyle = '#eef3f6';
    ctx.fillRect(half - 2 * dpr, 0, 4 * dpr, vh);
    ctx.globalAlpha = 1;
  }

  // Each half glows from its edge in the colour of its player
  function drawGlow(left, width, color, strength) {
    const cx = left + width / 2, cy = vh / 2;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(width, vh) / 2);
    g.addColorStop(0.55, color + '00');
    g.addColorStop(1, color + '58');
    ctx.globalAlpha = strength * strength * (3 - 2 * strength);   // fade out smoothly
    ctx.fillStyle = g;
    ctx.fillRect(left, 0, width, vh);
    ctx.globalAlpha = 1;
  }

  function drawView(cx, cy, left, width, s) {
    const ox = left + width / 2 - cx * s, oy = vh / 2 - cy * s;
    const X = x => Math.round(ox + x * s), Y = y => Math.round(oy + y * s);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, width, vh);
    ctx.clip();
    ctx.fillStyle = SKY;
    ctx.fillRect(left, 0, width, vh);

    const x0 = Math.max(0, Math.floor((left - ox) / s)), x1 = Math.min(W - 1, Math.floor((left + width - ox) / s));
    const y0 = Math.max(0, Math.floor(-oy / s)), y1 = Math.min(H - 1, Math.floor((vh - oy) / s));
    const gap = Math.max(1, Math.round(s * 0.04));
    const lip = Math.max(1, Math.round(s * 0.12));

    for (let y = y0; y <= y1; y++) {
      const py = Y(y), ph = Y(y + 1) - py;
      for (let x = x0; x <= x1; x++) {
        const i = y * W + x;
        if (!origin[i]) continue;
        const px = X(x), pw = X(x + 1) - px;
        if (!block[i]) {
          ctx.fillStyle = GHOST;
          ctx.fillRect(px, py, pw, ph);
          continue;
        }
        const pal = paletteOf(i), hurt = 1 - hp[i] / maxHp(i);
        const inset = hurt > 0 ? Math.round(s * (0.05 + 0.2 * hurt)) : 0;
        ctx.fillStyle = inset ? GHOST : pal.edge;
        ctx.fillRect(px, py, pw, ph);
        ctx.fillStyle = pal.fill[hash(x, y, 9) * 4 | 0];
        ctx.fillRect(px + inset, py + inset, pw - gap - inset * 2, ph - gap - inset * 2);
        if (!inset && !solid(x, y - 1)) {
          ctx.fillStyle = pal.light;
          ctx.fillRect(px, py, pw - gap, lip);
        }
        if (ore[i]) {
          const o = Math.round(s * 0.32);
          ctx.fillStyle = ORE;
          ctx.fillRect(px + o, py + o, pw - gap - o * 2, ph - gap - o * 2);
        }
      }
    }

    const gy = Y(H);
    if (gy < vh) {
      ctx.fillStyle = GROUND;
      ctx.fillRect(left, gy, width, vh - gy);
      ctx.fillStyle = GROUND_TOP;
      ctx.fillRect(left, gy, width, lip);
    }

    drawShop(ox, oy, s);

    if (teamActive()) {
      const [a, b] = players;
      ctx.strokeStyle = 'rgba(255,255,255,.75)';
      ctx.lineWidth = Math.max(1, s * 0.05);
      ctx.setLineDash([s * 0.12, s * 0.22]);
      ctx.beginPath();
      ctx.moveTo(ox + a.x * s, oy + a.y * s);
      ctx.lineTo(ox + b.x * s, oy + b.y * s);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (const d of drones) drawDrone(d, ox, oy, s);
    for (const b of bits) {
      const z = s * 0.16 * Math.min(1, b.life * 3);
      ctx.fillStyle = b.color;
      ctx.fillRect(ox + b.x * s - z / 2, oy + b.y * s - z / 2, z, z);
    }
    for (const p of players) drawPlayer(p, ox, oy, s);

    ctx.textAlign = 'center';
    ctx.font = `600 ${Math.round(s * 0.5)}px Bahnschrift, "DIN Alternate", system-ui, sans-serif`;
    ctx.lineJoin = 'round';
    ctx.lineWidth = s * 0.14;
    ctx.strokeStyle = INK;
    ctx.fillStyle = '#ffffff';
    for (const f of floats) {
      ctx.globalAlpha = Math.min(1, f.life * 2);
      ctx.strokeText(f.text, ox + f.x * s, oy + f.y * s);
      ctx.fillText(f.text, ox + f.x * s, oy + f.y * s);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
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

    const font = k => `600 ${Math.round(s * k)}px Bahnschrift, "DIN Alternate", system-ui, sans-serif`;
    const x = ox + C.shopX * s;
    ctx.textAlign = 'center';
    ctx.fillStyle = INK;
    ctx.font = font(0.62);
    ctx.fillText('Shop', x, oy + (H - 3) * s);
    if (players.some(atShop) && $('shop').hidden) {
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
    if (!p.moved) {
      ctx.fillStyle = INK;
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.round(s * 0.42)}px Bahnschrift, "DIN Alternate", system-ui, sans-serif`;
      ctx.fillText(p.tag, x, y - s * 0.85);
    }
    ctx.save();
    ctx.translate(x, y);
    if (!p.active) ctx.globalAlpha = 0.45;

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

  function drawDrone(d, ox, oy, s) {
    const x = ox + d.x * s, y = oy + d.y * s;
    if (d.fire > 0 && d.tx >= 0) {
      ctx.globalAlpha = d.fire;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = s * 0.09;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ox + (d.tx + 0.5) * s, oy + (d.ty + 0.15) * s);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(x - s * 0.26, y - s * 0.12, s * 0.52, s * 0.24, s * 0.08);
    ctx.fill();
    ctx.fillRect(x - s * 0.4, y - s * 0.2, s * 0.8, s * 0.05);
    ctx.fillStyle = isSeeker(d) ? SEEKER : ORE;
    ctx.fillRect(x - s * 0.06, y - s * 0.06, s * 0.12, s * 0.12);
  }

  /* ---------- Maps ---------- */

  const map = $('map'), mapCtx = map.getContext('2d');
  const MAP_TOP = 8;
  const mapLayer = document.createElement('canvas');
  map.width = mapLayer.width = W;
  map.height = mapLayer.height = H - MAP_TOP;
  const mapLayerCtx = mapLayer.getContext('2d');

  const GONE = '#dbe4ea';
  function paintBlock(g, i, gone) {
    g.fillStyle = gone ? GONE : ore[i] ? ORE : paletteOf(i).fill[1];
    g.fillRect(i % W, (i / W | 0) - MAP_TOP, 1, 1);
  }
  const paintMap = i => paintBlock(mapLayerCtx, i, !block[i]);
  function paintWholeMap() {
    mapLayerCtx.clearRect(0, 0, W, H);
    for (let i = 0; i < W * H; i++) if (origin[i]) paintMap(i);
  }
  function drawMap() {
    mapCtx.clearRect(0, 0, W, H);
    mapCtx.drawImage(mapLayer, 0, 0);
    mapCtx.fillStyle = INK;
    const shop = W / 52, z = W / 80;   // marker sizes, independent of the mountain size
    mapCtx.fillRect(C.shopX - shop / 2, H - MAP_TOP - shop * 0.75, shop, shop * 0.75);
    for (const d of drones) mapCtx.fillRect(d.x - z / 5, d.y - MAP_TOP - z / 5, z / 2.5, z / 2.5);
    for (const p of players) {
      if (!p.active) continue;
      mapCtx.fillStyle = p.color;
      mapCtx.fillRect(p.x - z / 2, p.y - MAP_TOP - z * 0.8, z, z);
    }
  }

  // The same map in full size. mapView = zoom (1 = whole mountain) and centre in map pixels.
  const bigMap = $('bigMap'), bigCtx = bigMap.getContext('2d');

  function fitCanvas(c) {
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return [w, h];
  }
  const MAP_ROWS = H - MAP_TOP + 6;   // including some ground
  const mapView = { zoom: 1, x: W / 2, y: MAP_ROWS / 2 };

  function mapScale() {
    const [w, h] = fitCanvas(bigMap);
    let fit = Math.min(w / W, h / MAP_ROWS);
    if (fit >= 2) fit = Math.floor(fit);
    const most = Math.max(1, C.mapMaxBlock * dpr / fit);
    mapView.zoom = clamp(mapView.zoom, 1, most);
    return { w, h, s: fit * mapView.zoom, most };
  }
  function clampMapView({ w, h, s }) {
    const limit = (v, size, seen) => seen >= size ? size / 2 : clamp(v, seen / 2, size - seen / 2);
    mapView.x = limit(mapView.x, W, w / s);
    mapView.y = limit(mapView.y, MAP_ROWS, h / s);
  }
  // Zooms around a point of the canvas, so that the block under it stays there
  function zoomMap(factor, px = bigMap.width / 2, py = bigMap.height / 2) {
    const a = mapScale(), dx = px - a.w / 2, dy = py - a.h / 2;
    mapView.zoom *= factor;
    const b = mapScale();
    mapView.x += dx / a.s - dx / b.s;
    mapView.y += dy / a.s - dy / b.s;
    clampMapView(b);
  }

  bigMap.addEventListener('wheel', e => {
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode ? 33 : 1);
    zoomMap(Math.exp(-clamp(delta, -300, 300) * 0.002), e.offsetX * dpr, e.offsetY * dpr);
  }, { passive: false });
  bigMap.addEventListener('pointerdown', e => bigMap.setPointerCapture(e.pointerId));
  bigMap.addEventListener('pointermove', e => {
    if (!bigMap.hasPointerCapture(e.pointerId)) return;
    const { s } = mapScale();
    mapView.x -= e.movementX * dpr / s;
    mapView.y -= e.movementY * dpr / s;
  });
  for (const [id, factor] of [['zoomIn', 1.6], ['zoomOut', 1 / 1.6], ['zoomAll', 0]]) {
    $(id).addEventListener('click', e => {
      zoomMap(factor);
      if (e.detail) $(id).blur();
    });
  }

  function drawBigMap() {
    const scale = mapScale(), { w, h, s, most } = scale, g = bigCtx;
    clampMapView(scale);
    const ox = Math.round(w / 2 - mapView.x * s), oy = Math.round(h / 2 - mapView.y * s), ground = oy + (H - MAP_TOP) * s;
    bigMap.classList.toggle('zoomed', mapView.zoom > 1);
    $('zoomOut').disabled = $('zoomAll').disabled = mapView.zoom <= 1;
    $('zoomIn').disabled = mapView.zoom >= most;

    g.clearRect(0, 0, w, h);
    g.imageSmoothingEnabled = false;
    g.drawImage(mapLayer, ox, oy, W * s, (H - MAP_TOP) * s);
    g.fillStyle = GROUND;
    g.fillRect(0, ground, w, 6 * s);

    const X = x => ox + x * s, Y = y => oy + (y - MAP_TOP) * s;
    g.fillStyle = INK;
    g.fillRect(X(C.shopX - 2), Y(H - 2.5), 4 * s, 2.5 * s);
    g.fillRect(X(C.shopX - 3), Y(H - 3.5), 6 * s, 1.2 * s);
    g.textAlign = 'center';
    g.font = `600 ${Math.round(15 * dpr)}px Bahnschrift, "DIN Alternate", system-ui, sans-serif`;
    g.fillText('Shop', X(C.shopX), Y(H - 3.5) - 7 * dpr);
    const z = Math.max(0.8 * s, 3 * dpr);
    for (const d of drones) g.fillRect(X(d.x) - z / 2, Y(d.y) - z / 2, z, z);
    for (const p of players) if (p.active) markPlayer(g, X(p.x), Y(p.y + HH), s, p.color);
  }
  function markPlayer(g, x, foot, s, color) {
    const w = Math.max(PW * s, 6 * dpr), h = w * 1.25;
    g.beginPath();
    g.roundRect(x - w / 2, foot - h, w, h, w * 0.22);
    g.lineWidth = 2.5 * dpr;
    g.strokeStyle = INK;
    g.stroke();
    g.fillStyle = color;
    g.fill();
  }
  function buildLayerLegend() {
    const entries = [...LAYERS.map(l => [l.name, rgb(l.color, 1)]), ['Erz', ORE], ['Abgetragen', GONE]];
    for (const [name, color] of entries) {
      const li = document.createElement('li'), key = document.createElement('i');
      key.style.background = color;
      li.append(key, name);
      $('layers').append(li);
    }
  }

  /* ---------- Time-lapse of the whole game ---------- */

  // Player positions, one point every trail.step seconds: [x1, y1, x2, y2], null = not playing.
  // Older saves start recording later, at the play time trail.from.
  const trail = { from: 0, step: C.trailStep, points: [] };

  function recordTrail() {
    if (playTime < trail.from + trail.points.length * trail.step) return;
    trail.points.push(players.flatMap(p => p.active ? [Math.round(p.x), Math.round(p.y)] : [null, null]));
    if (trail.points.length < C.trailMax) return;
    trail.points = trail.points.filter((_, i) => i % 2 === 0);
    trail.step *= 2;
  }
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
  replayLayer.width = W;
  replayLayer.height = H - MAP_TOP;
  const replayLayerCtx = replayLayer.getContext('2d');
  const replay = { order: [], end: 0, done: 0, part: 0 };   // order = blocks as they broke, done = already shown

  function startReplay() {
    replay.order = [];
    replayLayerCtx.clearRect(0, 0, W, H);
    for (let i = 0; i < W * H; i++) {
      if (!origin[i]) continue;
      if (minedAt[i]) replay.order.push(i);
      paintBlock(replayLayerCtx, i, !block[i] && !minedAt[i]);   // unknown time: missing from the start
    }
    replay.order.sort((a, b) => minedAt[a] - minedAt[b]);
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
    const [w, h] = fitCanvas(replayMap), g = replayCtx, s = Math.min(w / W, h / MAP_ROWS);
    const ox = Math.round((w - W * s) / 2), oy = Math.round((h - MAP_ROWS * s) / 2), ground = oy + (H - MAP_TOP) * s;
    g.clearRect(0, 0, w, h);
    g.imageSmoothingEnabled = false;
    g.drawImage(replayLayer, ox, oy, W * s, (H - MAP_TOP) * s);
    g.fillStyle = GROUND;
    g.fillRect(0, ground, w, 6 * s);
    players.forEach((p, k) => {
      const at = trailAt(k, t);
      if (at) markPlayer(g, ox + at[0] * s, oy + (at[1] + HH - MAP_TOP) * s, s, p.color);
    });

    const gone = totalBlocks - n + replay.done;
    setText($('replayClock'), clock(t));
    setText($('replayShare'), Math.floor(gone / totalBlocks * 100) + ' % abgetragen');
    $('replayBar').style.setProperty('--part', replay.part);
  }
  for (const id of ['replayButton', 'replayAgain']) {
    $(id).addEventListener('click', e => {
      startReplay();
      if (e.detail) $(id).blur();
    });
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

  const cells = [];
  function buildIncomeTable() {
    for (const { name, color } of [...SOURCES, { name: 'Zusammen' }]) {
      const tr = document.createElement('tr'), th = document.createElement('th');
      const sum = document.createElement('td'), share = document.createElement('td');
      th.scope = 'row';
      if (color) {
        const key = document.createElement('i');
        key.style.background = color;
        th.append(key);
      }
      th.append(name);
      tr.append(th, sum, share);
      $('incomeRows').append(tr);
      cells.push([sum, share]);
    }
  }

  function drawIncome() {
    const series = income[range], rows = series.rows, n = rows.length;
    const sums = SOURCES.map((_, k) => rows.reduce((a, r) => a + r[k], series.cur[k]));
    const total = sums.reduce((a, v) => a + v, 0);
    [...sums, total].forEach((v, k) => {
      setText(cells[k][0], short(v));
      setText(cells[k][1], total ? pct(v / total) : '0 %');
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
    const end = playTime - series.time, startOf = i => end - (n - i) * series.step;
    const hover = hoverX === null ? -1 : Math.floor((hoverX - PLOT.left) / slot);

    g.font = '13px Bahnschrift, "DIN Alternate", system-ui, sans-serif';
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
    const line = (value, name, color) => {
      const p = document.createElement('p'), key = document.createElement('i'), b = document.createElement('b');
      if (color) key.style.background = color;
      b.textContent = short(value / step) + ' /s';
      p.append(key, b, name);
      tip.append(p);
    };
    const head = document.createElement('p');
    head.textContent = `${clock(start)} bis ${clock(start + step)}`;
    tip.append(head);
    for (let k = SOURCES.length - 1; k >= 0; k--) line(row[k], SOURCES[k].name, SOURCES[k].color);
    line(row.reduce((a, v) => a + v, 0), 'Zusammen');
    tip.hidden = false;
    tip.style.left = (x + tip.offsetWidth + 18 > w ? x - tip.offsetWidth - 14 : x + 14) + 'px';
  }

  chart.addEventListener('pointermove', e => { hoverX = e.offsetX; drawIncome(); });
  chart.addEventListener('pointerleave', () => { hoverX = null; drawIncome(); });
  for (const b of document.querySelectorAll('#ranges button')) {
    b.addEventListener('click', e => {
      range = b.dataset.range;
      for (const o of document.querySelectorAll('#ranges button')) o.setAttribute('aria-pressed', String(o === b));
      if (e.detail) b.blur();
      drawIncome();
    });
  }

  /* ---------- Panels and shop ---------- */

  // The shop is a skill tree: position (at), connections (needs) and icons come from config.js.
  const SVG = 'http://www.w3.org/2000/svg';
  const nodes = [];
  let shown = UPGRADES[0];   // upgrade explained below the tree

  function svg(tag, attributes, parent) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    parent.append(el);
    return el;
  }
  function buildTree() {
    const tree = $('tree');
    const cols = Math.max(...UPGRADES.map(u => u.at[0])) + 1, lines = Math.max(...UPGRADES.map(u => u.at[1])) + 1;
    tree.style.setProperty('--cols', cols);
    tree.style.setProperty('--rows', lines);
    const links = svg('svg', { class: 'links', viewBox: `0 0 ${cols} ${lines}`, preserveAspectRatio: 'none' }, tree);

    for (const u of UPGRADES) {
      const [x, y] = u.at, parent = u.needs && UPGRADES.find(o => o.id === u.needs[0]);
      const link = parent && svg('line', { x1: parent.at[0] + 0.5, y1: parent.at[1] + 0.5, x2: x + 0.5, y2: y + 0.5 }, links);

      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'node';
      el.style.gridArea = `${y + 1} / ${x + 1}`;
      const [tile, name, cost] = ['tile', 'name', 'cost'].map(c => {
        const span = document.createElement('span');
        span.className = c;
        el.append(span);
        return span;
      });
      svg('path', { d: u.icon }, svg('svg', { viewBox: '0 0 24 24' }, tile));
      name.textContent = u.name;
      const show = () => { if (shown !== u) { shown = u; updatePanel(); } };
      el.addEventListener('pointerenter', show);
      el.addEventListener('focus', show);
      el.addEventListener('click', e => {
        shown = u;
        if (!buy(u)) updatePanel();
        if (e.detail) el.blur();
      });
      tree.append(el);
      nodes.push({ u, el, cost, link });
    }
  }

  // Selects the nearest upgrade in that direction. Upgrades connected by a line come first.
  function shopKey(key, repeat) {
    if (key === 'buy') { buy(shown); return; }   // holding the key keeps buying
    if (repeat) return;
    const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[key];
    const linked = u => (u.needs && u.needs[0] === shown.id) || (shown.needs && shown.needs[0] === u.id);
    let best = null, least = Infinity;
    for (const { u, el } of nodes) {
      const x = u.at[0] - shown.at[0], y = u.at[1] - shown.at[1];
      const ahead = x * dx + y * dy, aside = Math.abs(x * dy) + Math.abs(y * dx);
      if (ahead <= 0 || aside > ahead) continue;
      const way = ahead + 2 * aside - (linked(u) ? 1.5 : 0);
      if (way < least) { least = way; best = { u, el }; }
    }
    if (!best) return;
    document.activeElement.blur();
    shown = best.u;
    best.el.scrollIntoView({ block: 'nearest' });
    updatePanel();
  }

  // Colours and prices in the tree, text below it. Returns whether anything is affordable.
  function updateTree() {
    let any = false;
    for (const { u, el, cost, link } of nodes) {
      const l = level[u.id], open = unlocked(u), max = l >= u.max, price = costOf(u), can = open && !max && canAfford(price);
      any = any || can;
      setText(cost, max ? 'Max' : open ? short(price) : 'gesperrt');
      el.classList.toggle('can', can);
      el.classList.toggle('max', max);
      el.classList.toggle('locked', !open);
      el.classList.toggle('shown', u === shown);
      el.setAttribute('aria-disabled', String(!can));
      el.style.setProperty('--level', (l / u.max).toFixed(3));
      if (link) link.classList.toggle('open', open);
    }
    const u = shown, l = level[u.id], max = l >= u.max, now = u.show(u.value(l), l);
    setText($('upName'), u.name);
    setText($('upLevel'), `Stufe ${l} von ${u.max}`);
    setText($('upInfo'), u.info);
    setText($('upValue'), max ? now : now + ' → ' + u.show(u.value(l + 1), l + 1));
    const need = u.needs && UPGRADES.find(o => o.id === u.needs[0]);
    setText($('upCost'), max ? 'Höchste Stufe' : unlocked(u) ? 'Kostet ' + short(costOf(u)) : `Braucht ${need.name} Stufe ${u.needs[1]}`);
    setText($('upKey'), buyer === players[0] ? 'Leertaste' : 'Enter');
    $('upKey').hidden = max || !unlocked(u) || !canAfford(costOf(u));
    return any;
  }
  $('maxAll').addEventListener('click', e => {
    maxAll();
    if (e.detail) $('maxAll').blur();
  });

  const shopDistance = p => Math.hypot(p.x - C.shopX, p.y - H);
  const atShop = p => p.active && shopDistance(p) <= C.shopRadius;
  // With "Shop überall" the place does not matter.
  const canShop = p => p.active && (S.shopAnywhere > 0 || atShop(p));
  let buyer = players[0];   // is shopping right now (for both), the shop covers this player's half

  // At most one window is open. Only the menu pauses the game.
  const WINDOWS = { shop: 'shopButton', mapScreen: 'mapButton', incomeScreen: null, menu: 'menuButton', replay: null };
  const isOpen = id => !$(id).hidden;

  function showWindow(id) {
    if (id === 'shop' && !canShop(buyer)) id = null;
    for (const [win, button] of Object.entries(WINDOWS)) {
      $(win).hidden = win !== id;
      if (button) $(button).setAttribute('aria-expanded', String(win === id));
    }
    if (id === 'menu') releaseKeys();
    if (id === 'shop') buyer.left = buyer.right = buyer.up = buyer.down = false;   // the keys belong to the skill tree now
    disarmReset();
    if (id) updatePanel();
  }
  const toggleWindow = id => showWindow(isOpen(id) ? null : id);

  // Opens the shop for p, or for the other player if p cannot shop right now.
  function toggleShop(p) {
    const who = [p, ...players].find(canShop), again = isOpen('shop') && who === buyer;
    if (who) buyer = who;
    showWindow(who && !again ? 'shop' : null);
  }
  function placeShop() {
    const two = players[1].active, i = players.indexOf(buyer);
    $('shop').classList.toggle('half', two);
    $('shop').classList.toggle('left', two && i === cam.left);
    $('shopWho').hidden = $('shopColor').hidden = $('shopMoney').hidden = $('shopClose').hidden = !two;
    $('shopHead').hidden = !two && !cheat;
    $('maxAll').hidden = !cheat;
    $('maxAll').disabled = UPGRADES.every(u => level[u.id] >= u.max);
    $('shopColor').className = 'p' + (i + 1);
    setText($('shopExit'), i ? '+' : 'E');
    setText($('shopWho'), `Spieler ${i + 1} kauft ein`);
    setText($('shopMoney'), $('money').textContent);
  }

  for (const [win, button] of Object.entries(WINDOWS)) {
    if (button) $(button).addEventListener('click', e => {
      if (win === 'shop' && !isOpen(win)) toggleShop(players.find(atShop) || buyer);
      else toggleWindow(win);
      if (e.detail) $(button).blur();
    });
  }
  for (const b of document.querySelectorAll('.close')) b.addEventListener('click', () => showWindow(null));
  $('map').addEventListener('click', () => toggleWindow('mapScreen'));
  $('view').addEventListener('pointerdown', () => showWindow(null));

  addEventListener('keydown', e => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    // Esc closes whatever is open, otherwise it opens the menu
    if (e.code === 'Escape') showWindow(Object.keys(WINDOWS).some(isOpen) ? null : 'menu');
    if (isOpen('menu')) return;
    if (e.code === 'KeyE') toggleShop(players[0]);
    if (e.code === 'BracketRight' || e.code === 'NumpadAdd') toggleShop(players[1]);   // the + key on German keyboards
    if (e.code === 'KeyM') toggleWindow('mapScreen');
    if (e.code === 'KeyG') toggleWindow('incomeScreen');
  });
  $('cheatButton').addEventListener('click', () => { cheat = !cheat; updatePanel(); });

  const clockFormat = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

  const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
  let rate = 0;

  function updatePanel() {
    setText($('money'), cheat ? '∞' : short(Math.floor(money)));
    $('cheat').hidden = !cheat;
    setText($('cheatButton'), cheat ? 'Cheat-Modus ausschalten' : 'Cheat-Modus einschalten');
    $('cheatButton').setAttribute('aria-pressed', String(cheat));
    setText($('playClock'), clock(Math.floor(playTime)));
    setText($('dayClock'), clockFormat.format(new Date()) + ' Uhr');
    setText($('rate'), short(rate) + ' pro Sekunde' + (teamActive() ? `, Team + ${pct(S.teamBonus)}` : ''));
    setText($('progress'), (Math.floor(minedBlocks / totalBlocks * 10000) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 }) + ' % abgetragen');
    $('joinHint').hidden = players[1].active;
    $('intro').hidden = minedBlocks >= 8;
    $('shopButton').classList.toggle('can', updateTree());
    const near = players.some(canShop);
    if (isOpen('shop') && !canShop(buyer)) showWindow(null);
    const p = players.filter(q => q.active).sort((a, b) => shopDistance(a) - shopDistance(b))[0];
    $('shopKey').hidden = !near;
    $('shopWay').hidden = near;
    setText($('shopWay'), p.x > C.shopX ? `← ${Math.round(shopDistance(p))}` : `${Math.round(shopDistance(p))} →`);
    $('shopButton').setAttribute('aria-disabled', String(!near));
    setText($('mapTitle'), $('progress').textContent);
    setText($('mapCount'), `${minedBlocks.toLocaleString('de-DE')} von ${totalBlocks.toLocaleString('de-DE')} Blöcken`);
    if (isOpen('incomeScreen')) drawIncome();
    drawMap();
  }

  function win() {
    won = true;
    const m = Math.floor(playTime / 60);
    $('replayButton').hidden = !minedAt.some(t => t);
    $('winText').textContent = $('replayText').textContent = `${totalBlocks.toLocaleString('de-DE')} Blöcke in ${Math.floor(m / 60)} Std. ${m % 60} Min.`;
    $('win').hidden = false;
  }

  /* ---------- Saving ---------- */

  let wiping = false;

  function save() {
    if (wiping) return;
    const gone = new Uint8Array(Math.ceil(W * H / 8));
    for (let i = 0; i < W * H; i++) if (origin[i] && !block[i]) gone[i >> 3] |= 1 << (i & 7);
    const text = bytes => {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(bin);
    };
    const times = new Uint8Array(totalBlocks * 2);   // two bytes per block of the original mountain
    for (let i = 0, k = 0; i < W * H; i++) if (origin[i]) { times[k++] = minedAt[i] & 255; times[k++] = minedAt[i] >> 8; }
    const round = (k, v) => k === 'rows' || k === 'cur' ? JSON.parse(JSON.stringify(v), (_, n) => typeof n === 'number' ? Math.round(n * 10) / 10 : n) : v;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ seed: C.seed, size: totalBlocks, money, level, playTime, income, gone: text(gone), times: text(times), trail }, round));
    } catch { /* storage blocked: the game runs anyway */ }
  }

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVE_KEY) || localStorage.getItem(OLD_SAVE_KEY));
      if (!d) return;
      for (const u of UPGRADES) level[u.id] = clamp(d.level[u.id] | 0, 0, u.max);
      money = +d.money || 0;
      playTime = +d.playTime || 0;
      // If the saved mountain does not fit any more, only money and upgrades survive.
      const bin = d.seed === C.seed && d.size === totalBlocks ? atob(d.gone) : '';
      for (let i = 0; bin && i < W * H; i++) {
        if (origin[i] && bin.charCodeAt(i >> 3) & (1 << (i & 7))) { block[i] = 0; minedBlocks++; }
      }
      for (let x = 0; x < W; x++) settleTop(x);
      const times = bin && d.times ? atob(d.times) : '';
      for (let i = 0, k = 0; times.length === totalBlocks * 2 && i < W * H; i++) {
        if (origin[i]) { minedAt[i] = block[i] ? 0 : times.charCodeAt(k) | times.charCodeAt(k + 1) << 8; k += 2; }
      }
      if (bin && d.trail && d.trail.step > 0 && Array.isArray(d.trail.points)) Object.assign(trail, d.trail);
      else trail.from = playTime;
      const fits = r => Array.isArray(r) && r.length === SOURCES.length && r.every(Number.isFinite);
      for (const [key, s] of Object.entries(income)) {
        const old = d.income && d.income[key];
        // Older saves may know more or fewer sources
        const pad = r => Array.isArray(r) ? SOURCES.map((_, k) => r[k] || 0) : r;
        if (old && Array.isArray(old.rows)) { old.cur = pad(old.cur); old.rows = old.rows.map(pad); }
        if (old && old.step > 0 && old.time >= 0 && fits(old.cur) && Array.isArray(old.rows) && old.rows.every(fits)) {
          Object.assign(s, { step: old.step, time: old.time, cur: old.cur, rows: old.rows });
        }
      }
    } catch { /* no save or a broken one: start fresh */ }
  }

  // Restarting takes two clicks, so nothing gets lost by accident
  let resetArmed = false;
  function disarmReset() {
    resetArmed = false;
    $('reset').textContent = 'Neu starten';
  }
  $('reset').addEventListener('click', () => {
    if (!resetArmed) {
      resetArmed = true;
      $('reset').textContent = 'Wirklich alles löschen?';
      return;
    }
    wiping = true;
    try { localStorage.removeItem(SAVE_KEY); localStorage.removeItem(OLD_SAVE_KEY); } catch { /* does not matter */ }
    location.reload();
  });
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  setInterval(save, 10000);

  /* ---------- Main loop ---------- */

  const STEP = 1 / 60;

  function step() {
    if (!won) { playTime += STEP; advanceIncome(STEP); recordTrail(); }
    for (const p of players) if (p.active) updatePlayer(p, STEP);
    keepVisible();
    for (const d of drones) updateDrone(d, STEP);
    updateEffects(STEP);
  }

  let last = performance.now(), acc = 0, uiTime = 0, earnedMark = 0;

  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    acc += dt;
    while (acc >= STEP) { if (!isOpen('menu')) step(); acc -= STEP; }
    updateCamera(dt);
    if (isOpen('shop')) placeShop();
    render();
    if (isOpen('mapScreen')) drawBigMap();
    if (isOpen('replay')) updateReplay(dt);
    uiTime += dt;
    if (uiTime > 0.2) {
      rate = lerp(rate, (earned - earnedMark) / uiTime, 0.06);
      if (rate < 0.05) rate = 0;
      earnedMark = earned;
      uiTime = 0;
      updatePanel();
    }
    requestAnimationFrame(frame);
  }

  for (const u of UPGRADES) level[u.id] = 0;
  resetMountain();
  load();
  refreshStats();
  syncDrones();
  paintWholeMap();
  buildTree();
  buildLayerLegend();
  buildIncomeTable();
  resize();
  updatePanel();
  if (minedBlocks === totalBlocks) win();
  requestAnimationFrame(t => { last = t; frame(t); });

  // For the console, e.g. GAME.give(1e6). GAME.replay() shows the time-lapse so far.
  window.GAME = {
    players, drones, level, stats: S, cam, mapView, income, step, save, totalBlocks, origin, block, ore, minedAt, trail, replay: startReplay,
    give(n) { money += n; updatePanel(); },
    get money() { return money; },
    get mined() { return minedBlocks; },
  };
})();

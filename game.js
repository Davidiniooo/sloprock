'use strict';

(() => {
  const C = CONFIG;
  const W = C.worldWidth, H = C.worldHeight;
  const PW = 0.7, PH = 0.9, HW = PW / 2, HH = PH / 2, EPS = 1e-4;
  const SAVE_KEY = 'abtrag-save-1';
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------- Zufall und Rauschen (immer derselbe Berg) ---------- */

  function hash(x, y, s) {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s + C.seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function noise(x, y, s) {
    const xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    return lerp(
      lerp(hash(xi, yi, s), hash(xi + 1, yi, s), fx),
      lerp(hash(xi, yi + 1, s), hash(xi + 1, yi + 1, s), fx), fy);
  }

  /* ---------- Berg ---------- */

  const block = new Uint8Array(W * H);    // 0 = leer, sonst Schicht + 1
  const origin = new Uint8Array(W * H);   // Ursprungszustand
  const ore = new Uint8Array(W * H);
  const snow = new Uint8Array(W * H);
  const hp = new Float64Array(W * H);
  const colTop = new Int16Array(W);       // oberster Block je Spalte
  let totalBlocks = 0, minedBlocks = 0;

  function generate() {
    for (let x = C.mountainLeft; x < C.mountainRight; x++) {
      const t = x < C.mountainPeakX
        ? (x - C.mountainLeft) / (C.mountainPeakX - C.mountainLeft)
        : (C.mountainRight - x) / (C.mountainRight - C.mountainPeakX);
      let h = C.mountainPeak * (0.45 * t + 0.55 * t ** 1.9) + 7 * (1 - Math.exp(-t * 45));
      h += (noise(x / 30, 0, 1) - 0.5) * 40 * Math.sqrt(t) + (noise(x / 5, 0, 2) - 0.5) * 7 * Math.sqrt(t);
      h = clamp(Math.round(h), 1, H - 4);
      for (let y = H - h; y < H; y++) origin[y * W + x] = 1;
    }

    // Tiefe = Abstand zur Oberfläche, per Breitensuche von der Luft aus
    const depth = new Int16Array(W * H).fill(-1);
    const queue = [];
    for (let i = 0; i < W * H; i++) if (!origin[i]) { depth[i] = 0; queue.push(i); }
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], x = i % W, d = depth[i] + 1;
      const visit = j => { if (j >= 0 && j < W * H && depth[j] < 0) { depth[j] = d; queue.push(j); } };
      if (x > 0) visit(i - 1);
      if (x < W - 1) visit(i + 1);
      visit(i - W);
      visit(i + W);
    }

    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!origin[i]) continue;
      const d = depth[i] + (noise(x / 9, y / 9, 3) - 0.5) * 8;
      let l = 0;
      while (l < LAYERS.length - 1 && d >= LAYERS[l + 1].depth) l++;
      origin[i] = l + 1;
      ore[i] = noise(x / 2.6, y / 2.6, 4) > 0.83 ? 1 : 0;
      snow[i] = depth[i] <= 3 && y < H - C.snowLine + (noise(x / 7, 0, 5) - 0.5) * 26 ? 1 : 0;
      totalBlocks++;
    }
  }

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

  /* ---------- Fortschritt, Geld, Upgrades ---------- */

  const level = {};
  const S = {};            // aktuelle Werte aller Variablen
  let money = 0, earned = 0, playTime = 0, won = false;

  function refreshStats() {
    for (const u of UPGRADES) S[u.id] = u.value(level[u.id]);
  }
  const costOf = u => Math.round(u.cost * u.growth ** level[u.id]);

  // Cheat-Modus: alles ist bezahlbar, das echte Geld bleibt unangetastet.
  let cheat = false;
  const canAfford = cost => cheat || money >= cost;

  const unlocked = u => !u.needs || level[u.needs] > 0;

  function buy(u) {
    const cost = costOf(u);
    if (level[u.id] >= u.max || !unlocked(u) || !canAfford(cost)) return false;
    if (!cheat) money -= cost;
    level[u.id]++;
    if (level[u.id] === 1 && DEVICES.some(d => d.id === u.id)) for (const p of players) p.device = u.id;
    refreshStats();
    syncDrones();
    updatePanel();
    return true;
  }

  function teamActive() {
    const [a, b] = players;
    return a.active && b.active && Math.hypot(a.x - b.x, a.y - b.y) <= C.teamRadius;
  }

  /* Einnahmen nach Quelle, in Zeitabschnitten. recent hält die letzten Minuten,
     all das ganze Spiel: ist all voll, werden je zwei Abschnitte zusammengelegt. */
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

  // Schaden an einem Block. Gibt den Ertrag zurück, falls er zerbricht.
  function damage(x, y, amount, source) {
    if (!minable(x, y)) return 0;
    const i = y * W + x;
    hp[i] -= amount;
    if (hp[i] > 0) return 0;

    const color = blockColor(i);
    block[i] = 0;
    minedBlocks++;
    if (colTop[x] === y) settleTop(x);
    lanes[laneOf(y)].left--;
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
    if (minedBlocks === totalBlocks) win();
    return gain;
  }

  const hitPower = () => S.hitDamage * S.toolPower;

  /* ---------- Spieler ---------- */

  const makePlayer = (color, keys, tag, x) => ({
    color, map: keys, tag, x, y: H - HH - EPS, vx: 0, vy: 0, face: 1,
    left: false, right: false, up: false, down: false,
    active: false, ground: true, bonk: false, cool: 0, swing: 0, aim: [1, 0], target: null, jet: false, fuel: 1, dry: false,
    fire: false, device: null, loads: {}, armed: 0, fireDir: [1, 0], beam: null,
  });
  const players = [
    makePlayer('#ff5a36', { KeyA: 'left', KeyD: 'right', KeyW: 'up', KeyS: 'down', Space: 'fire', KeyQ: 'swap' }, 'W A S D', C.spawnX + 2),
    makePlayer('#ffc21a', { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
      Enter: 'fire', NumpadEnter: 'fire', Numpad0: 'fire', Slash: 'swap', NumpadSubtract: 'swap' }, '↑ ← ↓ →', C.spawnX),
  ];
  players[0].active = true;

  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || isOpen('menu')) return;
    const onButton = e.target.tagName === 'BUTTON' && (e.code === 'Space' || e.code.endsWith('Enter'));
    for (const p of players) {
      const k = p.map[e.code];
      if (!k || onButton) continue;
      if (k === 'swap') { if (!e.repeat) swapDevice(p); }
      else p[k] = true;
      p.active = true;
      p.moved = true;
      e.preventDefault();
    }
  });
  addEventListener('keyup', e => {
    for (const p of players) if (p.map[e.code]) p[p.map[e.code]] = false;
  });
  function releaseKeys() {
    for (const p of players) p.left = p.right = p.up = p.down = p.fire = false;
  }
  addEventListener('blur', releaseKeys);

  // Runter > Hoch > Seite. Hoch + Seite läuft und klettert, ohne die Wand abzubauen.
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

    // Laufen. Beim Graben nach unten/oben in die Spaltenmitte rutschen.
    const col = Math.floor(p.x), toCenter = clamp((col + 0.5 - p.x) * 14, -4, 4);
    const flying = p.up && !p.ground && S.jetpack > 0 && !p.dry;
    let want = h * (flying ? Math.max(S.moveSpeed, S.jetpack) : S.moveSpeed);
    if (!h && p.down && Math.floor(p.y + HH + 0.1) < H) want = toCenter;
    if (!h && p.up && p.bonk) want = toCenter;
    p.vx += (want - p.vx) * Math.min(1, dt * 18);

    // Springen und klettern
    const row = Math.floor(p.y), foot = Math.floor(p.y + HH - 0.05);
    const ceiling = solid(col, row - 1);
    const l = Math.floor(p.x - HW - 0.2), r = Math.floor(p.x + HW + 0.2);
    const wall = solid(l, foot) || solid(r, foot);
    p.vy = Math.min(C.maxFall, p.vy + C.gravity * dt);
    if (p.up && p.ground && !ceiling) p.vy = -Math.sqrt(2 * C.gravity * S.jumpHeight);
    else if (p.up && wall && !p.ground) p.vy = Math.min(p.vy, -S.moveSpeed * C.climbFactor);

    // Jetpack: Schub, bis das Flugtempo erreicht ist
    p.jet = flying;
    // Der Tank lädt beim Stehen oder Klettern. Ist er einmal leer, muss er erst ganz voll werden.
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

    // Abbauen
    p.cool = Math.max(target ? -dt : 0, p.cool - dt);   // Rest mitnehmen, sonst stimmt das Schlagtempo nicht
    p.swing = Math.max(0, p.swing - dt * Math.max(5, S.hitRate * 1.2));
    if (target) {
      p.aim = target.dir;
      if (p.cool <= 0) strike(p, target);
    } else if (h) p.aim = [h, 0];
    updateDevice(p, h, dt);
  }

  // Die Spieler blockieren sich nicht, sollen sich aber nie ganz verdecken.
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
      // Kleine Kante beim Überqueren einer Lücke: einfach drüberlaufen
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

  /* ---------- Geräte: Kanone, Dynamit, Laser ---------- */

  const shots = [], blasts = [];
  const ownedDevices = () => DEVICES.filter(d => S[d.id] > 0);
  const deviceOf = p => { const own = ownedDevices(); return own.find(d => d.id === p.device) || own[0]; };

  function swapDevice(p) {
    const own = ownedDevices();
    if (!own.length) return;
    const next = own[(own.indexOf(deviceOf(p)) + 1) % own.length];
    p.device = next.id;
    floats.push({ x: p.x, y: p.y - 0.9, text: next.name, life: 1.2 });
  }

  function updateDevice(p, h, dt) {
    for (const d of DEVICES) p.loads[d.id] = Math.max(0, (p.loads[d.id] || 0) - dt * S.reload);
    p.armed = Math.max(0, p.armed - dt);
    p.beam = null;
    const d = deviceOf(p);
    if (!d || !p.fire || p.loads[d.id] > 0) return;
    const source = players.indexOf(p);
    p.loads[d.id] = d.cooldown;
    p.armed = 0.6;

    if (d.id === 'dynamite') {
      shots.push({ kind: d.id, x: p.x, y: p.y, vx: p.face * 3 + p.vx * 0.5, vy: -5, life: C.fuse, source });
      return;
    }
    if (d.id === 'cannon') {
      // Gerade, steil oder schräg, je nach gehaltenen Tasten
      const v = p.down ? 1 : p.up ? -1 : -0.08, q = p.up || p.down ? h : p.face, len = Math.hypot(q, v);
      const dir = p.fireDir = [q / len, v / len];
      shots.push({ kind: d.id, x: p.x + dir[0] * 0.5, y: p.y + dir[1] * 0.5, vx: dir[0] * C.shotSpeed, vy: dir[1] * C.shotSpeed, life: 6, source });
      return;
    }
    const dir = p.fireDir = p.down ? [0, 1] : p.up ? [0, -1] : [p.face, 0];
    const cx = Math.floor(p.x), cy = Math.floor(p.y);
    let gain = 0, n = 1;
    for (; n <= C.laserRange; n++) {
      const x = cx + dir[0] * n, y = cy + dir[1] * n;
      if (!minable(x, y)) { if (solid(x, y)) break; else continue; }
      if (Math.random() < 0.06) burst(x + 0.5, y + 0.5, ORE, 1);
      gain += damage(x, y, hitPower() * S.laser * dt, source);
    }
    p.beam = { dir, len: n - 0.5 };
    if (gain > 0) floats.push({ x: p.x + dir[0] * 2, y: p.y + dir[1] * 2 - 0.5, text: '+' + short(gain), life: 1 });
  }

  function explode(s) {
    const dynamite = s.kind === 'dynamite';
    const r = s.kind === 'turret' ? C.turretRadius : S.blastRadius * (dynamite ? C.dynamiteRadius : 1), power = hitPower() * S[s.kind];
    let gain = 0;
    for (let y = Math.floor(s.y - r); y <= s.y + r; y++) for (let x = Math.floor(s.x - r); x <= s.x + r; x++) {
      if (Math.hypot(x + 0.5 - s.x, y + 0.5 - s.y) <= r) gain += damage(x, y, power, s.source);
    }
    blasts.push({ x: s.x, y: s.y, r, life: 1 });
    burst(s.x, s.y, '#ffffff', 10);
    if (gain > 0) floats.push({ x: s.x, y: s.y, text: '+' + short(gain), life: 1.3 });
  }

  function updateShots(dt) {
    for (let i = shots.length - 1; i >= 0; i--) {
      const s = shots[i], dynamite = s.kind === 'dynamite';
      s.life -= dt;
      if (s.kind === 'turret') {   // Granate: Flugbahn ist berechnet, sie zündet genau am Ziel
        s.vy += C.shellGravity * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (s.life <= 0) { explode(s); shots.splice(i, 1); }
        continue;
      }
      s.vy += (dynamite ? C.gravity : C.shotGravity) * dt;
      let hit = false;
      // Kleine Schritte, damit nichts durch Blöcke fliegt
      const parts = Math.ceil(Math.hypot(s.vx, s.vy) * dt / 0.3) || 1;
      for (let n = 0; n < parts && !hit; n++) {
        const nx = s.x + s.vx * dt / parts, ny = s.y + s.vy * dt / parts;
        if (!dynamite) { s.x = nx; s.y = ny; hit = solid(Math.floor(nx), Math.floor(ny)); continue; }
        if (solid(Math.floor(nx), Math.floor(s.y))) s.vx = 0; else s.x = nx;
        if (solid(Math.floor(s.x), Math.floor(ny + 0.15))) { s.vy = 0; s.vx *= 0.7; } else s.y = ny;
      }
      if (hit || (dynamite && s.life <= 0)) explode(s);
      if (hit || s.life <= 0) shots.splice(i, 1);
    }
    for (let i = blasts.length - 1; i >= 0; i--) if ((blasts[i].life -= dt * 3) <= 0) blasts.splice(i, 1);
  }

  /* ---------- Drohnen ---------- */

  const drones = [];

  function syncDrones() {
    while (drones.length < S.droneCount) {
      drones.push({ x: players[0].x, y: players[0].y - 2, tx: -1, ty: -1, cool: 0, fire: 0, phase: Math.random() * 6 });
    }
    drones.length = S.droneCount;
    while (drills.length < S.drillCount) {
      drills.push({ x: C.mountainLeft - 3, y: H - C.drillHeight / 2, lane: -1, from: 0, dir: 1, edge: null, spin: 0, gain: 0, wait: 0 });
    }
    drills.length = S.drillCount;
  }

  // Nimmt den obersten Block einer nahen Spalte, lieber weiche als harte.
  function pickDroneTarget(d) {
    let best = Infinity;
    d.tx = -1;
    for (let n = 0; n < 14; n++) {
      const x = clamp(Math.round(d.x + (Math.random() - 0.5) * 50), 0, W - 1);
      if (colTop[x] >= H || drones.some(o => o !== d && o.tx === x)) continue;
      const score = hp[colTop[x] * W + x] * (6 + Math.abs(x - d.x));
      if (score < best) { best = score; d.tx = x; }
    }
    if (d.tx < 0) {
      for (let x = 0; x < W; x++) {
        if (colTop[x] < H && Math.abs(x - d.x) < best) { best = Math.abs(x - d.x); d.tx = x; }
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
    const step = Math.min(dist, 7 * S.droneSpeed * dt);
    if (dist > 1e-6) { d.x += dx / dist * step; d.y += dy / dist * step; }
    if (dist < 0.5 && d.cool <= 0) {
      d.cool += 1 / S.droneSpeed;
      d.fire = 1;
      damage(d.tx, d.ty, hitPower() * S.dronePower, FROM_DRONES);
    }
  }

  /* ---------- Maschinen: Bohrer, Geschütz, Satellit ---------- */

  // Der Berg ist für die Bohrer in waagrechte Bahnen geteilt, 0 = ganz unten.
  const lanes = [], drills = [];
  const laneOf = y => Math.floor((H - 1 - y) / C.drillHeight);

  function countLanes() {
    lanes.length = 0;
    for (let k = 0; k <= laneOf(0); k++) lanes.push({ left: 0, min: W, max: 0 });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!origin[y * W + x]) continue;
      const l = lanes[laneOf(y)];
      l.min = Math.min(l.min, x);
      l.max = Math.max(l.max, x);
      if (block[y * W + x]) l.left++;
    }
  }

  // Maschinen melden ihren Ertrag gesammelt, sonst wäre alles voller Zahlen.
  function report(m, gain, x, y, dt) {
    m.gain += gain;
    m.wait -= dt;
    if (m.wait > 0 || m.gain <= 0) return;
    floats.push({ x, y, text: '+' + short(m.gain), life: 1 });
    m.gain = 0;
    m.wait = 0.7;
  }

  const approach = (v, to, d) => Math.abs(to - v) <= d ? to : v + Math.sign(to - v) * d;

  function updateDrill(d, dt) {
    if (d.lane >= 0 && !lanes[d.lane].left) { d.from = d.lane; d.lane = -1; }
    if (d.lane < 0) {
      // Oberste Bahn, die noch Blöcke hat und in der kein anderer bohrt
      let k = lanes.length - 1;
      while (k >= 0 && (!lanes[k].left || drills.some(o => o !== d && o.lane === k))) k--;
      if (k < 0) return;
      // Aussen herum fahren: erst neben den Berg, dann auf die neue Höhe
      const wide = lanes[Math.min(k, d.from)], right = d.x > (wide.min + wide.max) / 2;
      d.lane = k;
      d.dir = right ? -1 : 1;
      d.edge = right ? wide.max + 4 : wide.min - 3;
    }
    const lane = lanes[d.lane], row = H - (d.lane + 1) * C.drillHeight, fast = 40 * dt;
    if (d.edge !== null) {
      const y = row + C.drillHeight / 2;
      if (d.x !== d.edge && d.y !== y) d.x = approach(d.x, d.edge, fast);
      else if (d.y !== y) d.y = approach(d.y, y, fast);
      else d.edge = null;
      return;
    }
    const front = Math.floor(d.x + d.dir * 2);
    let gain = 0, busy = false;
    for (let y = row; y < row + C.drillHeight; y++) {
      if (!minable(front, y)) continue;
      busy = true;
      if (Math.random() < 0.15) burst(front + 0.5, y + 0.5, blockColor(y * W + front), 1);
      gain += damage(front, y, hitPower() * S.drillPower * dt, FROM_DRILL);
    }
    d.spin += dt * (busy ? 14 : 4);
    if (!busy) {
      const outside = d.x < lane.min - 3 || d.x > lane.max + 4;
      d.x += d.dir * (outside ? fast : C.drillSpeed * dt);
      if (d.dir > 0 ? d.x > lane.max + 4 : d.x < lane.min - 3) d.dir = -d.dir;
    }
    report(d, gain, d.x, d.y - 2, dt);
  }

  const turret = { cool: 0, angle: -1.1, kick: 0 };

  function updateTurret(dt) {
    if (!S.turret) return;
    turret.kick = Math.max(0, turret.kick - dt * 4);
    turret.cool = Math.max(-dt, turret.cool - dt);
    if (turret.cool > 0) return;
    // Wertvollstes Ziel unter einigen zufälligen Spalten, das eine Granate auch zerbricht
    const power = hitPower() * S.turret;
    let tx = -1, best = 0;
    for (let n = 0; n < 12; n++) {
      const x = C.mountainLeft + Math.floor(Math.random() * (C.mountainRight - C.mountainLeft));
      if (colTop[x] >= H) continue;
      const i = colTop[x] * W + x, score = baseValue(i) * Math.min(1, power / hp[i]);
      if (score > best) { best = score; tx = x; }
    }
    if (tx < 0) tx = colTop.findIndex(y => y < H);
    if (tx < 0) return;
    const x = C.turretX, y = H - 3, dx = tx + 0.5 - x, dy = colTop[tx] + 1 - y;
    const time = 4 + Math.abs(dx) / 150, vy = dy / time - C.shellGravity * time / 2;
    shots.push({ kind: 'turret', x, y, vx: dx / time, vy, life: time, source: FROM_TURRET });
    turret.angle = Math.atan2(vy, dx / time);
    turret.kick = 1;
    turret.cool += 1 / S.turretRate;
  }

  const sat = { x: C.mountainPeakX, y: -10, dir: -1, end: 0, gain: 0, wait: 0 };   // end = Zeile, bis zu der der Strahl reicht

  const satFloor = new Map();   // Spalte im Strahl -> Zeile, bis zu der dieser Überflug brennt

  function updateSatellite(dt) {
    if (!S.satellite) return;
    const from = Math.round(sat.x - S.satWidth / 2), power = hitPower() * S.satellite * dt;
    let gain = 0;
    sat.end = 0;
    for (const x of satFloor.keys()) if (x < from || x >= from + S.satWidth) satFloor.delete(x);
    for (let x = from; x < from + S.satWidth; x++) {
      if (x < 0 || x >= W) continue;
      const top = colTop[x];
      if (top >= H) continue;
      if (!satFloor.has(x)) satFloor.set(x, Math.min(H, top + C.satDepth));
      sat.end = Math.max(sat.end, satFloor.get(x));
      for (let y = top; y < satFloor.get(x); y++) {
        if (!block[y * W + x]) continue;
        gain += damage(x, y, power, FROM_SATELLITE);
      }
    }
    // Über leere Spalten schnell hinweg
    sat.x += sat.dir * (sat.end ? C.satSpeed : 60) * dt;
    if (sat.x < C.mountainLeft) sat.dir = 1;
    if (sat.x > C.mountainRight) sat.dir = -1;
    report(sat, gain, sat.x, sat.end - 4, dt);
  }

  /* ---------- Effekte ---------- */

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

  /* ---------- Farben ---------- */

  const SKY = '#d9e3ea', GHOST = '#c6d3dc', GROUND = '#aebdc9', GROUND_TOP = '#9aacb9';
  const ORE = '#6fe0e4', INK = '#16242f';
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

  /* ---------- Kamera: ein Bild, solange beide hineinpassen, sonst geteilt ---------- */

  const canvas = $('view'), ctx = canvas.getContext('2d', { alpha: false });
  let vw = 1, vh = 1, dpr = 1;
  const cam = { s: 0, x: 0, y: 0, split: false, k: 0, left: 0, flash: 0, own: [{ x: 0, y: 0 }, { x: 0, y: 0 }], ready: false };

  function resize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    vw = canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    vh = canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  }
  new ResizeObserver(resize).observe(canvas);

  const floorCam = (y, s) => Math.min(y, H + 4 - vh / s / 2);   // nicht unter den Boden schauen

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
      const shopping = isOpen('shop');   // dann immer geteilt: eine Hälfte Shop, eine zum Weiterspielen
      if (cam.split) {
        // Sofort zusammen, sobald beide ins Bild passen. 4 % Abstand verhindern Flackern an der Grenze.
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

  /* ---------- Zeichnen ---------- */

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

  // Bildhälfte leuchtet vom Rand her in der Farbe ihres Spielers
  function drawGlow(left, width, color, strength) {
    const cx = left + width / 2, cy = vh / 2;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(width, vh) / 2);
    g.addColorStop(0.55, color + '00');
    g.addColorStop(1, color + '58');
    ctx.globalAlpha = strength * strength * (3 - 2 * strength);   // weich ausblenden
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
    if (S.turret) drawTurret(ox, oy, s);
    for (const d of drills) drawDrill(d, ox, oy, s);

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
    for (const p of players) if (p.beam) drawBeam(p, ox, oy, s);
    for (const p of players) drawPlayer(p, ox, oy, s);
    for (const q of shots) drawShot(q, ox, oy, s);
    if (S.satellite) drawSatellite(ox, oy, s);
    for (const b of blasts) {
      ctx.globalAlpha = b.life * 0.8;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = s * 0.5 * b.life;
      ctx.beginPath();
      ctx.arc(ox + b.x * s, oy + b.y * s, b.r * s * (1 - b.life * b.life * 0.7), 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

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

  // Kiosk am Startpunkt: 4 Blöcke breit, steht auf dem Boden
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

    // Jetpack auf dem Rücken, Flamme in kühler Farbe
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

    // Körper: streckt sich beim Springen, Füsse bleiben am Boden
    const stretch = clamp(Math.abs(p.vy) * 0.008, 0, 0.14);
    const w = PW * s * (1 - stretch), h = PH * s * (1 + stretch), bottom = HH * s;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.roundRect(-w / 2, bottom - h, w, h, s * 0.16);
    ctx.fill();

    // Augen schauen in die Arbeitsrichtung
    const lookX = (p.target ? p.aim[0] : p.face) * s * 0.1, lookY = p.target ? p.aim[1] * s * 0.09 : 0;
    ctx.fillStyle = INK;
    const e = s * 0.11;
    for (const side of [-1, 1]) ctx.fillRect(lookX + side * s * 0.12 - e / 2, -s * 0.14 + lookY - e / 2, e, e * 1.5);

    // Tankanzeige über dem Kopf, solange der Tank nicht voll ist. Blass = leergeflogen, lädt erst auf.
    if (S.jetpack > 0 && p.fuel < 1) {
      ctx.fillStyle = INK;
      ctx.fillRect(-s * 0.49, -s * 0.94, s * 0.98, s * 0.18);
      ctx.fillStyle = p.dry ? '#8fa3b3' : ORE;
      ctx.fillRect(-s * 0.45, -s * 0.9, s * 0.9 * p.fuel, s * 0.1);
    }

    // Nachladebalken über dem Kopf
    const device = deviceOf(p);
    if (device && device.cooldown && p.loads[device.id] > 0) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-s * 0.45, -s * 0.72, s * 0.9, s * 0.12);
      ctx.fillStyle = INK;
      ctx.fillRect(-s * 0.45, -s * 0.72, s * 0.9 * (1 - p.loads[device.id] / device.cooldown), s * 0.12);
    }

    // Kanone und Laser ersetzen kurz das Werkzeug in der Hand
    if (p.armed > 0 && device && device.id !== 'dynamite') {
      ctx.translate(0, s * 0.1);
      ctx.rotate(Math.atan2(p.fireDir[1], p.fireDir[0]));
      const thick = device.id === 'cannon' ? 0.36 : 0.22;
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.roundRect(s * 0.05, -s * thick / 2, s * 0.68, s * thick, s * 0.07);
      ctx.fill();
      ctx.fillStyle = ORE;
      ctx.fillRect(s * 0.55, -s * thick / 2, s * 0.08, s * thick);
      ctx.restore();
      return;
    }

    // Werkzeug schwingt um die Hand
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

  function drawBeam(p, ox, oy, s) {
    const x = ox + p.x * s, y = oy + (p.y + 0.1) * s, [dx, dy] = p.beam.dir, len = p.beam.len * s;
    ctx.lineCap = 'round';
    for (const [color, w] of [[ORE, 0.34 + Math.random() * 0.1], ['#ffffff', 0.14]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = s * w;
      ctx.beginPath();
      ctx.moveTo(x + dx * s * 0.6, y + dy * s * 0.6);
      ctx.lineTo(x + dx * len, y + dy * len);
      ctx.stroke();
    }
  }

  function drawShot(q, ox, oy, s) {
    const x = ox + q.x * s, y = oy + q.y * s;
    ctx.fillStyle = INK;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = s * 0.07;
    ctx.beginPath();
    if (q.kind !== 'dynamite') ctx.arc(x, y, s * (q.kind === 'turret' ? 0.45 : 0.2), 0, Math.PI * 2);
    else ctx.roundRect(x - s * 0.13, y - s * 0.3, s * 0.26, s * 0.46, s * 0.06);
    ctx.stroke();
    ctx.fill();
    if (q.kind === 'dynamite' && Math.floor(q.life * 10) % 2) {
      ctx.fillStyle = ORE;
      ctx.fillRect(x - s * 0.08, y - s * 0.46, s * 0.16, s * 0.16);
    }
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
    ctx.fillStyle = ORE;
    ctx.fillRect(x - s * 0.05, y - s * 0.05, s * 0.1, s * 0.1);
  }

  function drawDrill(d, ox, oy, s) {
    ctx.save();
    ctx.translate(ox + d.x * s, oy + d.y * s);
    ctx.scale(d.dir * s, s);
    // Ketten, Gehäuse, Fenster
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(-2, 0.75, 2.7, 0.7, 0.35);
    ctx.fill();
    ctx.fillStyle = '#eef3f6';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.14;
    ctx.beginPath();
    ctx.roundRect(-1.9, -1.2, 2.5, 2.05, 0.3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.fillRect(-0.7, -0.8, 0.8, 0.6);
    // Bohrkopf mit laufenden Rillen
    ctx.beginPath();
    ctx.moveTo(0.65, -1.4);
    ctx.lineTo(2.05, 0);
    ctx.lineTo(0.65, 1.4);
    ctx.fill();
    ctx.strokeStyle = ORE;
    for (let n = 0; n < 3; n++) {
      const t = (n / 3 + d.spin / 6) % 1, half = 1.4 * (1 - t);
      ctx.beginPath();
      ctx.moveTo(0.65 + 1.4 * t, -half);
      ctx.lineTo(0.65 + 1.4 * t * 0.8, half);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawTurret(ox, oy, s) {
    ctx.save();
    ctx.translate(ox + C.turretX * s, oy + H * s);
    ctx.scale(s, s);
    ctx.fillStyle = INK;
    ctx.save();
    ctx.translate(0, -1.6);
    ctx.rotate(turret.angle);
    ctx.fillRect(-0.3 - turret.kick * 0.5, -0.42, 3, 0.84);
    ctx.fillStyle = ORE;
    ctx.fillRect(2.2 - turret.kick * 0.5, -0.42, 0.2, 0.84);
    ctx.restore();
    ctx.fillStyle = '#52677a';
    ctx.beginPath();
    ctx.arc(0, -1.3, 1.05, Math.PI, 0);
    ctx.fill();
    ctx.fillRect(-1.05, -1.32, 2.1, 0.7);
    ctx.fillStyle = INK;
    ctx.fillRect(-1.6, -0.65, 3.2, 0.65);
    ctx.restore();
  }

  function drawSatellite(ox, oy, s) {
    const x = ox + sat.x * s, y = oy + sat.y * s, w = S.satWidth * s;
    if (sat.end) {
      const end = oy + sat.end * s;
      ctx.fillStyle = ORE;
      ctx.globalAlpha = 0.35 + Math.random() * 0.1;
      ctx.fillRect(x - w / 2, y, w, end - y);
      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = 0.75;
      ctx.fillRect(x - w * 0.2, y, w * 0.4, end - y);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = '#52677a';
    ctx.fillRect(x - s * 5, y - s * 0.9, s * 3, s * 1.4);
    ctx.fillRect(x + s * 2, y - s * 0.9, s * 3, s * 1.4);
    ctx.fillStyle = INK;
    ctx.fillRect(x - s * 2, y - s * 0.3, s * 4, s * 0.2);
    ctx.fillRect(x - s * 1.2, y - s * 1.2, s * 2.4, s * 2);
    ctx.fillStyle = ORE;
    ctx.fillRect(x - s * 0.5, y + s * 0.8, s, s * 0.4);
  }

  /* ---------- Übersichtskarte ---------- */

  const map = $('map'), mapCtx = map.getContext('2d');
  const MAP_TOP = 8;
  const mapLayer = document.createElement('canvas');
  map.width = mapLayer.width = W;
  map.height = mapLayer.height = H - MAP_TOP;
  const mapLayerCtx = mapLayer.getContext('2d');

  function paintMap(i) {
    const x = i % W, y = (i / W | 0) - MAP_TOP;
    mapLayerCtx.fillStyle = block[i] ? (ore[i] ? ORE : paletteOf(i).fill[1]) : '#dbe4ea';
    mapLayerCtx.fillRect(x, y, 1, 1);
  }
  function paintWholeMap() {
    mapLayerCtx.clearRect(0, 0, W, H);
    for (let i = 0; i < W * H; i++) if (origin[i]) paintMap(i);
  }
  // Maschinen auf beiden Karten. X und Y rechnen Blöcke in Kartenpunkte um.
  function drawMachines(g, X, Y, size) {
    if (S.satellite && sat.end) {
      g.fillStyle = ORE;
      g.fillRect(X(sat.x) - size * 0.3, 0, size * 0.6, Y(sat.end));
    }
    g.fillStyle = INK;
    if (S.turret) g.fillRect(X(C.turretX) - size * 0.4, Y(H) - size * 0.8, size * 0.8, size * 0.8);
    for (const d of drills) g.fillRect(X(d.x) - size * 0.6, Y(d.y) - size * 0.35, size * 1.2, size * 0.7);
  }
  function drawMap() {
    mapCtx.clearRect(0, 0, W, H);
    mapCtx.drawImage(mapLayer, 0, 0);
    mapCtx.fillStyle = INK;
    const z = W / 52;   // Markierungen bleiben bei jeder Berggrösse gleich gross
    mapCtx.fillRect(C.shopX - z / 2, H - MAP_TOP - z * 0.75, z, z * 0.75);
    drawMachines(mapCtx, x => x, y => y - MAP_TOP, z * 0.6);
    for (const d of drones) mapCtx.fillRect(d.x - z / 8, d.y - MAP_TOP - z / 8, z / 4, z / 4);
    for (const p of players) {
      if (!p.active) continue;
      mapCtx.fillStyle = p.color;
      mapCtx.fillRect(p.x - z / 2, p.y - MAP_TOP - z * 0.9, z, z);
    }
  }

  // Dieselbe Karte, so gross wie der Bildschirm es zulässt
  const bigMap = $('bigMap'), bigCtx = bigMap.getContext('2d');

  function fitCanvas(c) {
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return [w, h];
  }
  function drawBigMap() {
    const [w, h] = fitCanvas(bigMap), mh = H - MAP_TOP, g = bigCtx;
    let s = Math.min(w / W, h / (mh + 6));
    if (s >= 2) s = Math.floor(s);
    const ox = Math.round((w - W * s) / 2), oy = Math.round((h - (mh + 6) * s) / 2);
    g.clearRect(0, 0, w, h);
    g.imageSmoothingEnabled = false;
    g.drawImage(mapLayer, ox, oy, W * s, mh * s);
    g.fillStyle = GROUND;
    g.fillRect(0, oy + mh * s, w, 6 * s);

    const X = x => ox + x * s, Y = y => oy + (y - MAP_TOP) * s;
    g.fillStyle = INK;
    g.fillRect(X(C.shopX - 2), Y(H - 2.5), 4 * s, 2.5 * s);
    g.fillRect(X(C.shopX - 3), Y(H - 3.5), 6 * s, 1.2 * s);
    g.textAlign = 'center';
    g.font = `600 ${Math.round(15 * dpr)}px Bahnschrift, "DIN Alternate", system-ui, sans-serif`;
    g.fillText('Shop', X(C.shopX), Y(H - 3.5) - 7 * dpr);
    const z = Math.max(2 * s, 3 * dpr);
    drawMachines(g, X, Y, z * 2);
    for (const d of drones) g.fillRect(X(d.x) - z / 2, Y(d.y) - z / 2, z, z);
    for (const p of players) {
      if (!p.active) continue;
      const pw = Math.max(PW * s, 13 * dpr), ph = pw * 1.25, foot = Y(p.y + HH);
      g.beginPath();
      g.roundRect(X(p.x) - pw / 2, foot - ph, pw, ph, pw * 0.22);
      g.lineWidth = 4 * dpr;
      g.strokeStyle = INK;
      g.stroke();
      g.fillStyle = p.color;
      g.fill();
    }
  }
  function buildLayerLegend() {
    const entries = [...LAYERS.map(l => [l.name, rgb(l.color, 1)]), ['Erz', ORE], ['Abgetragen', '#dbe4ea']];
    for (const [name, color] of entries) {
      const li = document.createElement('li'), key = document.createElement('i');
      key.style.background = color;
      li.append(key, name);
      $('layers').append(li);
    }
  }

  /* ---------- Einnahmen-Graph ---------- */

  const chart = $('chart'), chartCtx = chart.getContext('2d');
  const PLOT = { left: 58, right: 6, top: 12, bottom: 26 };
  let range = 'recent', hoverX = null;

  const clock = t => {
    t = Math.max(0, Math.round(t));
    const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  };
  // Runde Achsenschritte: 1, 2, 5, 10, 20 ...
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
      cells.push([sum, share, tr]);
    }
  }

  function drawIncome() {
    const series = income[range], rows = series.rows, n = rows.length;
    const sums = SOURCES.map((_, k) => rows.reduce((a, r) => a + r[k], series.cur[k]));
    const total = sums.reduce((a, v) => a + v, 0);
    [...sums, total].forEach((v, k) => {
      setText(cells[k][0], short(v));
      setText(cells[k][1], total ? pct(v / total) : '0 %');
      cells[k][2].hidden = k >= FROM_DRILL && k < SOURCES.length && !v;   // Maschinen erst zeigen, wenn es sie gibt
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
    for (let k = SOURCES.length - 1; k >= 0; k--) {
      if (k < FROM_DRILL || row[k]) line(row[k], SOURCES[k].name, SOURCES[k].color);
    }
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

  /* ---------- Anzeigen und Shop ---------- */

  function short(n) {
    if (n < 1000) return num(n, n < 10 ? 1 : 0);
    const units = ['K', 'M', 'B', 'T', 'Qa', 'Qi'];
    let u = -1;
    while (n >= 1000 && u < units.length - 1) { n /= 1000; u++; }
    return num(n, n < 100 ? 1 : 0) + ' ' + units[u];
  }

  const rows = [];
  function buildShop() {
    let group = null, box;
    for (const u of UPGRADES) {
      if (u.group !== group) {
        group = u.group;
        box = document.createElement('section');
        const h = document.createElement('h2');
        h.textContent = group;
        box.append(h);
        $('upgrades').append(box);
      }
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'up';
      el.title = u.info;
      const [name, val, cost] = ['name', 'val', 'cost'].map(c => {
        const span = document.createElement('span');
        span.className = c;
        el.append(span);
        return span;
      });
      name.textContent = u.name;
      el.addEventListener('click', e => {
        buy(u);
        if (e.detail) el.blur();
      });
      box.append(el);
      rows.push({ u, el, val, cost });
    }
  }

  const shopDistance = p => Math.hypot(p.x - C.shopX, p.y - H);
  const atShop = p => p.active && shopDistance(p) <= C.shopRadius;
  // Mit "Shop überall" ist der Ort egal.
  const canShop = p => p.active && (S.shopAnywhere > 0 || atShop(p));
  let buyer = players[0];   // kauft gerade ein (für beide), der Shop liegt auf seiner Bildhälfte

  // Höchstens ein Fenster ist offen. Nur das Menü hält das Spiel an.
  const WINDOWS = { shop: 'shopButton', mapScreen: 'mapButton', incomeScreen: null, menu: 'menuButton' };
  const isOpen = id => !$(id).hidden;

  function showWindow(id) {
    if (id === 'shop' && !canShop(buyer)) id = null;
    for (const [win, button] of Object.entries(WINDOWS)) {
      $(win).hidden = win !== id;
      if (button) $(button).setAttribute('aria-expanded', String(win === id));
    }
    if (id === 'menu') releaseKeys();
    disarmReset();
    if (id) updatePanel();
  }
  const toggleWindow = id => showWindow(isOpen(id) ? null : id);

  // Öffnet den Shop für p. Kann p gerade nicht einkaufen, dann für den Mitspieler.
  function toggleShop(p) {
    const who = [p, ...players].find(canShop), again = isOpen('shop') && who === buyer;
    if (who) buyer = who;
    showWindow(who && !again ? 'shop' : null);
  }
  function placeShop() {
    const two = players[1].active, i = players.indexOf(buyer);
    $('shop').classList.toggle('half', two);
    $('shop').classList.toggle('left', two && i === cam.left);
    $('shopHead').hidden = !two;
    $('shopColor').className = 'p' + (i + 1);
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
    // Esc schliesst, was offen ist, sonst öffnet es das Menü
    if (e.code === 'Escape') showWindow(Object.keys(WINDOWS).some(isOpen) ? null : 'menu');
    if (isOpen('menu')) return;
    if (e.code === 'KeyE') toggleShop(players[0]);
    if (e.code === 'BracketRight' || e.code === 'NumpadAdd') toggleShop(players[1]);   // + auf deutschen Tastaturen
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
    $('devices').hidden = !ownedDevices().length;
    players.forEach((p, i) => setText($('device' + i), (deviceOf(p) || { name: '' }).name));
    setText($('rate'), short(rate) + ' pro Sekunde' + (teamActive() ? `, Team + ${pct(S.teamBonus)}` : ''));
    setText($('progress'), (Math.floor(minedBlocks / totalBlocks * 10000) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 }) + ' % abgetragen');
    $('joinHint').hidden = players[1].active;
    $('intro').hidden = minedBlocks >= 8;
    let affordable = false;
    for (const { u, el, val, cost } of rows) {
      el.hidden = !unlocked(u);
      if (el.hidden) continue;
      const l = level[u.id], max = l >= u.max, price = costOf(u), can = !max && canAfford(price);
      const now = u.show(u.value(l), l);
      setText(val, max ? now : now + ' → ' + u.show(u.value(l + 1), l + 1));
      setText(cost, max ? 'Max' : short(price));
      affordable = affordable || can;
      el.classList.toggle('can', can);
      el.classList.toggle('max', max);
      el.setAttribute('aria-disabled', String(!can));
      el.style.setProperty('--saved', max ? 0 : Math.min(1, money / price).toFixed(3));
    }
    $('shopButton').classList.toggle('can', affordable);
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
    $('winText').textContent = `${totalBlocks.toLocaleString('de-DE')} Blöcke in ${Math.floor(m / 60)} Std. ${m % 60} Min.`;
    $('win').hidden = false;
  }

  /* ---------- Speichern ---------- */

  let wiping = false;

  function save() {
    if (wiping) return;
    const gone = new Uint8Array(Math.ceil(W * H / 8));
    for (let i = 0; i < W * H; i++) if (origin[i] && !block[i]) gone[i >> 3] |= 1 << (i & 7);
    let bin = '';
    for (const b of gone) bin += String.fromCharCode(b);
    const round = (k, v) => k === 'rows' || k === 'cur' ? JSON.parse(JSON.stringify(v), (_, n) => typeof n === 'number' ? Math.round(n * 10) / 10 : n) : v;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ seed: C.seed, size: totalBlocks, money, level, playTime, income, gone: btoa(bin) }, round));
    } catch { /* Speicher gesperrt: Spiel läuft trotzdem weiter */ }
  }

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (!d) return;
      for (const u of UPGRADES) level[u.id] = clamp(d.level[u.id] | 0, 0, u.max);
      money = +d.money || 0;
      playTime = +d.playTime || 0;
      // Passt der gespeicherte Berg nicht mehr (andere Grösse), bleiben nur Geld und Upgrades.
      const bin = d.seed === C.seed && d.size === totalBlocks ? atob(d.gone) : '';
      for (let i = 0; bin && i < W * H; i++) {
        if (origin[i] && bin.charCodeAt(i >> 3) & (1 << (i & 7))) { block[i] = 0; minedBlocks++; }
      }
      for (let x = 0; x < W; x++) settleTop(x);
      const fits = r => Array.isArray(r) && r.length === SOURCES.length && r.every(Number.isFinite);
      for (const [key, s] of Object.entries(income)) {
        const old = d.income && d.income[key];
        // Ältere Spielstände kennen weniger Quellen
        const pad = r => Array.isArray(r) ? SOURCES.map((_, k) => r[k] || 0) : r;
        if (old && Array.isArray(old.rows)) { old.cur = pad(old.cur); old.rows = old.rows.map(pad); }
        if (old && old.step > 0 && old.time >= 0 && fits(old.cur) && Array.isArray(old.rows) && old.rows.every(fits)) {
          Object.assign(s, { step: old.step, time: old.time, cur: old.cur, rows: old.rows });
        }
      }
    } catch { /* kein oder defekter Spielstand: neu beginnen */ }
  }

  // Neustart braucht zwei Klicks, damit nichts aus Versehen weg ist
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
    try { localStorage.removeItem(SAVE_KEY); } catch { /* egal */ }
    location.reload();
  });
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  setInterval(save, 10000);

  /* ---------- Ablauf ---------- */

  const STEP = 1 / 60;

  function step() {
    if (!won) { playTime += STEP; advanceIncome(STEP); }
    for (const p of players) if (p.active) updatePlayer(p, STEP);
    keepVisible();
    updateShots(STEP);
    for (const d of drones) updateDrone(d, STEP);
    for (const d of drills) updateDrill(d, STEP);
    updateTurret(STEP);
    updateSatellite(STEP);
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
  generate();
  resetMountain();
  load();
  countLanes();
  refreshStats();
  syncDrones();
  paintWholeMap();
  buildShop();
  buildLayerLegend();
  buildIncomeTable();
  resize();
  updatePanel();
  if (minedBlocks === totalBlocks) win();
  requestAnimationFrame(t => { last = t; frame(t); });

  // Zum Ausprobieren in der Konsole, z. B. GAME.give(1e6)
  window.GAME = {
    players, drones, drills, lanes, sat, shots, level, stats: S, cam, income, step, save, totalBlocks, origin, block, ore,
    give(n) { money += n; updatePanel(); },
    get money() { return money; },
    get mined() { return minedBlocks; },
  };
})();

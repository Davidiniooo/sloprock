'use strict';

/* The rules of the game: mountain, money, upgrades, players and drones. Knows nothing about
   the network. config.js, mountain.js and protocol.js are globals, server.js loads them.
   MOUNTAIN is the mountain being played, reset(map) and load change it.
   createGame(saved) starts from a save (see save below) or, without one, from scratch. */

const C = CONFIG;
const PW = 0.7, PH = 0.9, HW = PW / 2, HH = PH / 2, EPS = 1e-4;
const STEP = 1 / PROTOCOL.TICKS;
const SHOP_SLACK = 0.5;     // blocks: browsers see positions slightly late, do not refuse at the edge
const REMEMBER = 200;       // positions of this many people who left are kept

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

module.exports = function createGame(saved) {
  /* ---------- Mountain ---------- */

  let W, H, origin, ore, totalBlocks;     // of the mountain being played, see mountain.js
  let block;      // 0 = empty, otherwise layer index + 1
  let hp;
  let colTop;     // topmost block of each column
  let place;      // blocks of the original mountain, counted in reading order: the number of each cell
  let times;      // play time in seconds when a block broke, by that number. 0 = not yet or unknown
  let minedBlocks = 0;

  const maxHp = i => LAYERS[origin[i] - 1].hp * (ore[i] ? ORES[ore[i] - 1].hp : 1);
  const baseValue = i => LAYERS[origin[i] - 1].value * (ore[i] ? ORES[ore[i] - 1].value : 1);

  // An untouched mountain
  function buildWorld(map) {
    ({ W, H, origin, ore, total: totalBlocks } = useMountain(map));
    block = Uint8Array.from(origin);
    hp = new Float64Array(W * H);
    colTop = new Int16Array(W);
    place = new Uint32Array(W * H);
    times = new Uint16Array(totalBlocks);
    minedBlocks = 0;
    for (let i = 0, k = 0; i < W * H; i++) if (block[i]) { hp[i] = maxHp(i); place[i] = k++; }
    for (let x = 0; x < W; x++) settleTop(x);
  }
  function settleTop(x) {
    while (colTop[x] < H && !block[colTop[x] * W + x]) colTop[x]++;
  }
  function solid(x, y) {
    if (y >= H || x < 0 || x >= W) return true;
    return y >= 0 && block[y * W + x] > 0;
  }
  const minable = (x, y) => x >= 0 && x < W && y >= 0 && y < H && block[y * W + x] > 0;

  // Damage as the browsers get it: 0 = untouched, PROTOCOL.GONE = broken
  function hurtOf(i) {
    if (!origin[i]) return 0;
    if (!block[i]) return PROTOCOL.GONE;
    const share = 1 - hp[i] / maxHp(i);
    return share > 0 ? clamp(Math.round(share * 255), 1, PROTOCOL.GONE - 1) : 0;
  }

  /* ---------- Progress, money, upgrades ---------- */

  const level = {};
  const S = {};            // current value of every upgrade variable
  let money = 0, earned = 0, playTime = 0, won = false, tick = 0;
  let rate = 0, earnedMarks = [0];   // what had been earned at each of the last seconds
  let cheat = false;       // everything is affordable, the real money stays untouched

  // What happened since the last snapshot
  let strikes = [], changes = new Map();

  function refreshStats() {
    for (const u of UPGRADES) S[u.id] = valueOf(u, level[u.id]);
  }
  const unlocked = u => level[u.id] > 0 || !u.needs || level[u.needs[0]] >= u.needs[1];
  const canShop = p => p.active && (S.shopAnywhere > 0 || Math.hypot(p.x - C.shopX, p.y - H) <= C.shopRadius + SHOP_SLACK);

  function buy(slot, id) {
    const u = UPGRADES.find(o => o.id === id);
    if (!u || !canShop(players[slot])) return false;
    const cost = costAt(u, level[u.id]);
    if (level[u.id] >= u.max || !unlocked(u) || !(cheat || money >= cost)) return false;
    if (!cheat) money -= cost;
    level[u.id]++;
    refreshStats();
    syncDrones();
    syncMoles();
    return true;
  }
  function maxAll() {
    if (!cheat) return;
    for (const u of UPGRADES) level[u.id] = u.max;
    refreshStats();
    syncDrones();
    syncMoles();
  }

  /* Income by source, in time slices. "recent" holds the last minutes, "all" the
     whole game: once "all" is full, every two slices are merged into one.
     A bar of "recent" is made of several slices (see barsOf), so that it can move on more often. */
  const SLICES = 5;
  const zeros = () => SOURCES.map(() => 0);
  const makeSeries = merge => ({ merge, step: C.historyStep / (merge ? 1 : SLICES), time: 0, cur: zeros(), rows: [] });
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
      const most = C.historyMax * SLICES;
      if (!s.merge) { if (s.rows.length > most) s.rows.splice(0, s.rows.length - most); continue; }
      if (s.rows.length < C.historyMax) continue;
      const half = [];
      for (let i = 0; i < s.rows.length; i += 2) half.push(s.rows[i].map((v, k) => v + (s.rows[i + 1]?.[k] || 0)));
      s.rows = half;
      s.step *= 2;
    }
  }

  // The recent slices put together to bars, counted from now. What is left over counts as not finished.
  function barsOf(s) {
    const add = (a, b) => a.map((v, k) => v + b[k]), rest = s.rows.length % SLICES, rows = [];
    for (let i = rest; i < s.rows.length; i += SLICES) rows.push(s.rows.slice(i, i + SLICES).reduce(add));
    return { step: s.step * SLICES, time: s.time, cur: s.rows.slice(0, rest).reduce(add, s.cur), rows };
  }

  // What a hit brings: gain, and on top of it luck from lucky finds
  const noGain = () => ({ gain: 0, luck: 0 });

  // Damages a block. What it pays if it breaks is added to sum. worth = how many times the normal value.
  function damage(x, y, amount, source, sum, worth = 1) {
    if (!minable(x, y)) return;
    const i = y * W + x;
    hp[i] -= amount;
    if (hp[i] > 0) { changes.set(i, hurtOf(i)); return; }

    block[i] = 0;
    changes.set(i, PROTOCOL.GONE);
    times[place[i]] = clamp(Math.ceil(playTime), 1, 65535);
    minedBlocks++;
    if (colTop[x] === y) settleTop(x);

    const gain = baseValue(i) * S.valueMult * worth;
    const luck = Math.random() < S.luck ? gain * (C.luckMultiplier - 1) : 0;
    book(source, gain);
    book(FROM_LUCK, luck);
    sum.gain += gain;
    sum.luck += luck;
    money += gain + luck;
    earned += gain + luck;
    if (minedBlocks === totalBlocks) won = true;
    if (ore[i] && S.vein && Math.random() < S.vein) breakNest(i, source);
    if (S.nano && Math.random() < S.nano) spread(i, source);
  }

  /* Blocks that break a moment later because of another one. sum = what the whole group pays,
     shown as one number with the last block. */
  let later = [];            // { i, tick, source, sum, last }
  const LATER_MAX = 4000;    // more are not worth waiting for

  // Vein: the whole nest around the ore i, from the inside out
  function breakNest(i, source) {
    const seen = new Set([i]), nest = [i], sum = noGain();
    for (let n = 0; n < nest.length && nest.length < C.nestMax; n++) {
      const x = nest[n] % W, y = nest[n] / W | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = (y + dy) * W + x + dx;
        if (seen.has(j) || !minable(x + dx, y + dy) || ore[j] !== ore[i]) continue;
        seen.add(j);
        nest.push(j);
      }
    }
    nest.slice(1).forEach((j, n) => { if (later.length < LATER_MAX) later.push({ i: j, tick: tick + 3 + n * 2, source, sum, last: n === nest.length - 2 }); });
  }
  // Nanobots: one of the neighbours
  function spread(i, source) {
    const x = i % W, y = i / W | 0, next = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dy]) => minable(x + dx, y + dy));
    if (!next.length || later.length >= LATER_MAX) return;
    const [dx, dy] = next[Math.random() * next.length | 0], j = (y + dy) * W + x + dx;
    later.push({ i: j, tick: tick + 9, source, sum: noGain(), nano: true });
  }
  function updateLater() {
    if (!later.some(l => l.tick <= tick)) return;
    const due = later.filter(l => l.tick <= tick);
    later = later.filter(l => l.tick > tick);
    for (const l of due) {
      if (!l.nano || !feet.has(l.i)) damage(l.i % W, l.i / W | 0, Infinity, l.source, l.sum);
      if (l.last && l.sum.gain > 0 && l.source < PLAYERS.length) strikes.push({ slot: l.source, i: l.i, dir: [0, 1], ...l.sum, laser: true });
    }
  }

  const hitPower = () => S.hitDamage * S.toolPower;

  /* ---------- Players: one place (slot) each ---------- */

  const makePlayer = slot => ({
    slot, id: null, x: C.spawnX + 2 - slot * 0.7, y: H - HH - EPS, vx: 0, vy: 0, face: 1,
    left: false, right: false, up: false, down: false, fire: false, team: false,
    charge: 0, held: 0, burned: noGain(), burnedFor: 0, burnedAt: 0,   // laser drill: 1 = hot, seconds held, income not shown yet, for how long, block
    active: false, ground: true, bonk: false, cool: 0, aim: [1, 0], target: null, jet: false, fuel: 1, dry: false,
    rush: 0, bomb: 0,   // 1 = mines as fast as the rush allows, seconds until the next dynamite
  });
  const players = PLAYERS.map((_, slot) => makePlayer(slot));
  const present = () => players.filter(p => p.active);
  const known = new Map();   // id of a browser -> where it left, so a lost connection costs nothing
  const teamSpeed = near => near ? 1 + S.teamBonus : 1;   // how much faster one mines
  const speedOf = p => teamSpeed(p.team) * (1 + S.rush * p.rush);
  let anyTeam = false;       // at least two players are close to each other

  // Returns the slot, or -1 if the game is full
  function join(id) {
    const old = known.get(id);
    const p = old && !players[old.slot].active ? players[old.slot] : players.find(q => !q.active);
    if (!p) return -1;
    Object.assign(p, makePlayer(p.slot), { id, active: true });
    if (old) { p.x = old.x; p.y = old.y; }
    return p.slot;
  }
  function leave(slot) {
    const p = players[slot];
    known.delete(p.id);
    known.set(p.id, { slot, x: p.x, y: p.y });
    if (known.size > REMEMBER) known.delete(known.keys().next().value);
    Object.assign(p, makePlayer(slot));
  }
  function setKeys(slot, bits) {
    for (const [key, bit] of Object.entries(PROTOCOL.KEYS)) players[slot][key] = (bits & bit) > 0;
  }

  function updateTeam() {
    const here = present();
    for (const p of here) p.team = here.some(q => q !== p && Math.hypot(p.x - q.x, p.y - q.y) <= C.teamRadius);
    anyTeam = here.some(p => p.team);
  }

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

  // The rush grows while somebody mines and fades otherwise
  function updateRush(p, working, dt) { p.rush = clamp(p.rush + (working && S.rush ? dt / C.rushTime : -dt / C.rushFade), 0, 1); }

  function updatePlayer(p, dt) {
    p.bomb = Math.max(0, p.bomb - dt);
    // While the laser drill runs, one stands still and the direction keys only aim. With a jetpack
    // one can take off: in the air the keys steer and the beam keeps the direction it had.
    const laser = p.fire && S.laser > 0, side = (p.right ? 1 : 0) - (p.left ? 1 : 0);
    const steering = !laser || (S.jetpack > 0 && (p.up || !p.ground));
    const h = steering ? side : 0, up = p.up && steering;
    if (side && !(laser && steering)) p.face = side;
    if (!steering) p.aim = p.down ? [0, 1] : p.up ? [0, -1] : side ? [side, 0] : p.aim;
    const target = p.target = laser ? null : findTarget(p, h), down = laser ? !steering && p.aim[1] > 0 : p.down;

    // Walking. When digging up or down, slide to the middle of the column.
    const col = Math.floor(p.x), toCenter = clamp((col + 0.5 - p.x) * 14, -4, 4);
    const flying = up && !p.ground && S.jetpack > 0 && !p.dry;
    let want = h * (flying ? Math.max(S.moveSpeed, S.jetpack) : S.moveSpeed);
    if (!h && down && Math.floor(p.y + HH + 0.1) < H) want = toCenter;
    if (!h && up && p.bonk) want = toCenter;
    p.vx += (want - p.vx) * Math.min(1, dt * 18);

    // Jumping and climbing
    const row = Math.floor(p.y), foot = Math.floor(p.y + HH - 0.05);
    const ceiling = solid(col, row - 1);
    const l = Math.floor(p.x - HW - 0.2), r = Math.floor(p.x + HW + 0.2);
    const wall = solid(l, foot) || solid(r, foot);
    p.vy = Math.min(C.maxFall, p.vy + C.gravity * dt);
    if (up && p.ground && !ceiling) p.vy = -Math.sqrt(2 * C.gravity * S.jumpHeight);
    else if (up && wall && !p.ground) p.vy = Math.min(p.vy, -S.moveSpeed * C.climbFactor);

    // Jetpack: thrust until the flying speed is reached
    p.jet = flying;
    // The tank refills while standing or climbing. Once empty, it has to fill up completely first.
    if (flying) p.fuel = Math.max(0, p.fuel - dt / S.jetTank);
    else if (p.ground || wall) p.fuel = Math.min(1, p.fuel + dt / S.jetCharge);
    if (p.fuel === 0) p.dry = true;
    if (p.fuel === 1) p.dry = false;
    if (flying && p.vy > -S.jetpack) p.vy = Math.max(-S.jetpack, p.vy - (C.gravity + 70) * dt);

    if (p.vx) moveX(p, p.vx * dt);
    moveY(p, p.vy * dt);
    if (p.y < -C.skyLimit) { p.y = -C.skyLimit; p.vy = Math.max(0, p.vy); }

    updateLaser(p, laser, dt);
    if (laser) return;
    updateRush(p, !!target, dt);

    // Mining
    p.cool = Math.max(target ? -dt : 0, p.cool - dt);   // carry the rest over, otherwise the hit rate is off
    if (target) {
      p.aim = target.dir;
      if (p.cool <= 0) strike(p, target);
    } else if (h) p.aim = [h, 0];
  }

  // Players walk through each other. Only when both stand still they move apart a little, so that nobody is hidden.
  function keepVisible() {
    const here = present().filter(p => p.ground && !(p.left || p.right || p.up || p.down || p.fire)), min = 0.28;
    for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
      const a = here[i], b = here[j], d = b.x - a.x;
      if (Math.abs(d) >= min || Math.abs(b.y - a.y) > 0.5) continue;
      const dir = Math.abs(d) > 0.01 ? Math.sign(d) : -b.face, push = (min - Math.abs(d)) * 0.4;
      const before = b.x;
      moveX(b, dir * push);
      if (Math.abs(b.x - before) < push * 0.5) moveX(a, -dir * push);
    }
  }

  function strike(p, t) {
    p.cool += 1 / (S.hitRate * speedOf(p));
    const sum = noGain();
    hit(p, t.x, t.y, sum);
    strikes.push({ slot: p.slot, i: t.y * W + t.x, dir: t.dir, ...sum });
  }
  // One hit on a block and, with splash, its neighbours
  function hit(p, x, y, sum) {
    const power = hitPower();
    damage(x, y, power, p.slot, sum);
    if (!S.splash) return;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (dx || dy) damage(x + dx, y + dy, power * S.splash, p.slot, sum);
    }
  }

  /* Laser drill: hits like the pickaxe, only S.laser times as often, always the first block in
     a straight line, however far away. The pickaxe also has to walk through its tunnel, so the
     beam advances at most S.laser times as fast as one walks. That way it is exactly that much
     faster in every rock. On the highest level laserPower (config.js) takes the place of S.laser. */
  function laserTarget(p) {
    const [dx, dy] = p.aim;
    let x = Math.floor(p.x) + dx, y = Math.floor(p.y) + dy;
    if (dy < 0) y = Math.min(y, H - 1);
    while (x >= 0 && x < W && y < H && (y >= 0 || dy >= 0)) {
      if (minable(x, y)) return { x, y };
      if (y < 0 && dx) return null;   // above the world there is nothing to hit sideways
      x += dx;
      y += dy;
    }
    return null;
  }
  function updateLaser(p, on, dt) {
    p.burnedFor += dt;
    if (p.burned.gain > 0 && (!on || p.burnedFor >= C.laserSum)) {
      strikes.push({ slot: p.slot, i: p.burnedAt, dir: p.aim, ...p.burned, laser: true });
      p.burned = noGain();
      p.burnedFor = 0;
    }
    if (!on) { p.charge = p.held = 0; return; }
    p.held += dt;
    p.charge = Math.min(1, p.charge + dt / C.laserCharge);
    const power = (level.laser >= C.laserRampLevel ? laserPower(p.held) : S.laser) * speedOf(p);
    let t = p.charge < 1 ? null : laserTarget(p);
    updateRush(p, !!t, dt);
    p.cool = Math.max(t ? -dt : 0, p.cool - dt);
    // The strongest beam hits several times per step
    const [dx, dy] = p.aim, ahead = () => (minable(t.x, t.y) ? 1 : 0) + (minable(t.x + dx, t.y + dy) ? 1 : 0);
    while (t && p.cool <= 0) {
      const before = ahead();   // splash also breaks the block behind the first one
      hit(p, t.x, t.y, p.burned);
      p.burnedAt = t.y * W + t.x;
      p.cool += Math.max(1 / S.hitRate, (before - ahead()) / S.moveSpeed) / power;
      t = laserTarget(p);
    }
  }

  /* ---------- Arsenal: what a weapon hits and when is in arsenal.js ---------- */

  let shots = [];            // under way: { shot, hits, next, time, end, sum, shown, at }
  let fresh = [];            // shots the browsers do not know yet
  let waits = {};            // weapon -> seconds until it can be fired again, one for everybody together
  let feet = new Set();      // blocks somebody stands on: machines leave them alone

  const aimed = id => ARSENAL.AIMED.includes(id);
  const waitOf = id => S[id] * S.cooling;
  const ground = () => ({ W, H, block, ore });

  function launch(shot) {
    shot.tick = tick;
    shots.push({ shot, hits: ARSENAL.hits(ground(), shot), next: 0, time: 0, end: ARSENAL.lasts(shot), sum: noGain(), shown: 0, at: 0 });
    fresh.push(shot);
    return shot;
  }
  // One of the weapons that are aimed on the map. Returns the shot, or null if it is not possible.
  function fire(slot, id, x, y, angle = 0) {
    if (!aimed(id) || !S[id] || waits[id] > 0 || shots.some(o => o.shot.kind === id) || won || ![x, y, angle].every(Number.isFinite)) return null;
    const shot = { ...ARSENAL.make(id, level[id]), slot, x: clamp(x, 0, W), y: clamp(y, 0, H), angle: id === 'orbital' ? clamp(angle, -C.orbitalAngle, C.orbitalAngle) : 0 };
    if (id === 'meteor') shot.spots = ARSENAL.meteors(ground(), shot);
    if (id === 'bolt') {
      shot.spots = ARSENAL.chain(ground(), shot.x, shot.y, shot.size, shot.count);
      if (!shot.spots.length) return null;   // no ore around: do not waste it
    }
    waits[id] = waitOf(id);
    return launch(shot);
  }
  // Dynamite: falls down from where the player is
  function dropDynamite(slot) {
    const p = players[slot];
    if (!S.dynamite || !p.active || p.bomb > 0 || won) return null;
    let y = Math.floor(p.y);
    while (!solid(Math.floor(p.x), y + 1)) y++;
    p.bomb = S.dynamite;
    return launch({ ...ARSENAL.make('dynamite', level.dynamite), slot, x: p.x, y: y + 0.7, from: p.y });
  }

  function updateShots(dt) {
    for (const id of Object.keys(waits)) waits[id] = clamp(waits[id] - dt, 0, waitOf(id));
    if (!shots.length) return;
    for (const o of shots) {
      const { kind, slot } = o.shot, source = slot < 0 ? FROM_DRONES : slot, worth = ARMS[kind]?.pay ?? 1;
      o.time += dt;
      for (; o.next < o.hits.length && o.hits[o.next].at <= o.time; o.next++) {
        const { i, power, share } = o.hits[o.next];
        if (!block[i] || (slot < 0 && feet.has(i))) continue;
        if (share) { hp[i] *= 1 - share; changes.set(i, hurtOf(i)); continue; }
        damage(i % W, i / W | 0, power * hitPower(), source, o.sum, worth);
        if (!block[i]) o.at = i;
      }
      o.shown += dt;
      const over = o.next >= o.hits.length;
      if (slot >= 0 && o.sum.gain > 0 && (over || o.shown >= C.laserSum)) {   // like the laser: a few sums instead of a number per block
        strikes.push({ slot, i: o.at, dir: [0, 1], ...o.sum, laser: true });
        o.sum = noGain();
        o.shown = 0;
      }
    }
    shots = shots.filter(o => o.time < o.end || o.next < o.hits.length);
  }

  /* ---------- Machines: mortar, satellites, drill worms. What they earn counts as automatic ---------- */

  let mortarWait = 0;
  const moles = [];          // { x, y, i: block it is after, -1 = none, cool, rest }

  function findFeet() {
    feet = new Set();
    for (const p of present()) {
      for (let x = Math.max(0, Math.floor(p.x - HW)); x <= p.x + HW && x < W; x++) {
        let y = Math.max(0, Math.floor(p.y + HH));
        while (y < H && !block[y * W + x]) y++;
        if (y < H) feet.add(y * W + x);
      }
    }
  }
  // Which of these columns pays most per hit, -1 = all of them are empty
  function bestColumn(columns) {
    let best = -1, most = 0;
    for (const x of columns) {
      const i = colTop[x] * W + x;
      if (colTop[x] >= H || feet.has(i)) continue;
      const pay = baseValue(i) / Math.ceil(hp[i] / hitPower());
      if (pay > most) { most = pay; best = x; }
    }
    return best;
  }
  function updateMortar(dt) {
    mortarWait = Math.max(0, mortarWait - dt);
    if (!S.mortar || mortarWait > 0) return;
    const x = bestColumn(Array.from({ length: 16 }, () => Math.random() * W | 0));
    if (x < 0) { mortarWait = 0.5; return; }
    mortarWait = 60 / S.mortar;
    launch({ ...ARSENAL.make('mortar', level.mortar), slot: -1, x: x + 0.5, y: colTop[x] + 0.5 });
  }
  function updateSatellites() {
    const every = Math.max(1, Math.round(ARMS.satellite.every * PROTOCOL.TICKS));
    for (let k = 0; k < S.satellite; k++) {
      if ((tick + Math.round(k * every / S.satellite)) % every) continue;
      const from = ARSENAL.satelliteX(k, S.satellite, tick * STEP, W), middle = Math.floor(from);
      const x = bestColumn(Array.from({ length: 13 }, (_, n) => clamp(middle + n - 6, 0, W - 1)));
      if (x >= 0) launch({ ...ARSENAL.make('satellite', level.satellite), slot: -1, x, y: colTop[x], from });
    }
  }

  function syncMoles() {
    while (moles.length < S.mole) moles.push({ x: C.mountainLeft + 1, y: H - 1.5, i: -1, cool: 0, rest: 0 });
    moles.length = S.mole;
  }
  // Looks around at random: the best ore in sight, otherwise any rock, otherwise further away
  function pickMoleTarget(m) {
    let best = 0;
    m.i = -1;
    for (let n = 0; n < 60; n++) {
      const x = Math.floor(m.x + (Math.random() - 0.5) * 2 * C.moleSight), y = Math.floor(m.y + (Math.random() - 0.5) * 2 * C.moleSight);
      if (!minable(x, y) || feet.has(y * W + x)) continue;
      const i = y * W + x, score = (ore[i] ? 10 : 1) * baseValue(i) / Math.ceil(hp[i] / (hitPower() * C.molePower)) / (4 + Math.hypot(x - m.x, y - m.y));
      if (score > best) { best = score; m.i = i; }
    }
    if (m.i >= 0) return;
    let way = Infinity;
    for (let x = 0; x < W; x++) {
      const i = colTop[x] * W + x, d = Math.abs(x - m.x);
      if (colTop[x] < H && d < way && !feet.has(i)) { way = d; m.i = i; }
    }
  }
  function updateMole(m, dt) {
    m.cool = Math.max(-dt, m.cool - dt);
    if (m.i < 0 || !block[m.i] || feet.has(m.i)) {
      if (tick < m.rest) return;
      pickMoleTarget(m);
      if (m.i < 0) { m.rest = tick + 30; return; }
    }
    const dx = m.i % W + 0.5 - m.x, dy = (m.i / W | 0) + 0.5 - m.y, dist = Math.hypot(dx, dy) || 1;
    const x = Math.floor(m.x + dx / dist * Math.min(dist, 0.9)), y = Math.floor(m.y + dy / dist * Math.min(dist, 0.9));
    if (minable(x, y) && !feet.has(y * W + x)) {   // bites its way through
      if (m.cool > 0) return;
      m.cool += 1 / S.hitRate;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        if (!feet.has((y + oy) * W + x + ox)) damage(x + ox, y + oy, hitPower() * C.molePower, FROM_DRONES, noGain());
      }
      return;
    }
    const step = Math.min(dist, C.moleSpeed * dt);
    m.x += dx / dist * step;
    m.y += dy / dist * step;
  }
  function updateMachines(dt) {
    if (won) return;
    updateMortar(dt);
    updateSatellites();
    for (const m of moles) updateMole(m, dt);
  }
  // Nothing is under way any more
  function clearArsenal() {
    shots = [];
    fresh = [];
    later = [];
    feet = new Set();
    mortarWait = moles.length = 0;
    syncMoles();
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
  let kept = new Set();   // columns drones leave alone, because somebody is above their topmost block

  function keepFooting() {
    kept = new Set();
    for (const p of present()) {
      for (let x = Math.max(0, Math.floor(p.x - HW)); x <= p.x + HW && x < W; x++) if (colTop[x] > Math.floor(p.y)) kept.add(x);
    }
  }

  function syncDrones() {
    const home = present()[0] || players[0];
    while (drones.length < S.droneCount) {
      drones.push({ x: home.x, y: home.y - 2, tx: -1, ty: -1, cool: 0, rest: 0, phase: Math.random() * 6, shot: false, shotX: -1, shotY: -1 });
    }
    drones.length = S.droneCount;
  }

  // droneSense = share of the drones that look for the best block. game.js marks the same ones.
  const isSeeker = d => drones.indexOf(d) < Math.ceil(S.droneSense * drones.length - 1e-9);

  /* The topmost block within r that pays most per shot, flight does not count. Equal pay:
     the highest block goes first. Deeper rock pays more, so without the droneStep limit
     every seeker would dig a narrow shaft straight down. */
  function bestDroneTarget(d, taken, r) {
    const power = hitPower() * S.dronePower;
    let best = 0, tx = -1, top = H;
    for (let x = Math.max(0, Math.ceil(d.x - r)); x < W && x <= d.x + r; x++) {
      const y = colTop[x], dist = Math.hypot(x + 0.5 - d.x, y - 1.6 - d.y);
      if (y >= H || dist > r || taken.has(x) || kept.has(x)) continue;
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
      if (colTop[x] >= H || taken.has(x) || kept.has(x)) continue;
      const score = hp[colTop[x] * W + x] * (6 + Math.abs(x - d.x));
      if (score < best) { best = score; d.tx = x; }
    }
    if (d.tx < 0) {   // the nearest column, if possible one that is free
      for (let x = 0; x < W; x++) {
        const way = Math.abs(x - d.x) + (taken.has(x) ? W : 0);
        if (colTop[x] < H && !kept.has(x) && way < best) { best = way; d.tx = x; }
      }
    }
    d.ty = d.tx < 0 ? -1 : colTop[d.tx];
  }

  function updateDrone(d, dt) {
    d.phase += dt * 3;
    d.cool = Math.max(-dt, d.cool - dt);
    if (won) return;
    if (d.tx < 0 || !minable(d.tx, d.ty) || kept.has(d.tx)) {
      if (tick < d.rest) return;
      pickDroneTarget(d);
      if (d.tx < 0) d.rest = tick + 15;   // nothing to do right now: looking everywhere takes time, so not in every step
    }
    if (d.tx < 0) return;
    const gx = d.tx + 0.5, gy = d.ty - 1.6 + Math.sin(d.phase) * 0.12;
    const dx = gx - d.x, dy = gy - d.y, dist = Math.hypot(dx, dy);
    const speed = S.droneSpeed * teamSpeed(anyTeam), step = Math.min(dist, C.droneRange * speed * dt);
    if (dist > 1e-6) { d.x += dx / dist * step; d.y += dy / dist * step; }
    if (dist < 0.5 && d.cool <= 0) {
      d.cool += 1 / speed;
      d.shot = true;
      d.shotX = d.tx;
      d.shotY = d.ty;
      damage(d.tx, d.ty, hitPower() * S.dronePower, FROM_DRONES, noGain());
    }
  }

  /* ---------- Time-lapse ---------- */

  // Player positions, one point every trail.step seconds: x and y of every slot, null = not playing.
  const trail = { from: 0, step: C.trailStep, points: [] };

  function recordTrail() {
    if (playTime < trail.from + trail.points.length * trail.step) return;
    trail.points.push(players.flatMap(p => p.active ? [Math.round(p.x), Math.round(p.y)] : [null, null]));
    if (trail.points.length < C.trailMax) return;
    trail.points = trail.points.filter((_, i) => i % 2 === 0);
    trail.step *= 2;
  }

  // When each block broke, two bytes per block of the original mountain, as text
  const packTimes = () => Buffer.from(times.buffer).toString('base64');

  /* ---------- Saving ---------- */

  function save() {
    const gone = Buffer.alloc(Math.ceil(W * H / 8));
    for (let i = 0; i < W * H; i++) if (origin[i] && !block[i]) gone[i >> 3] |= 1 << (i & 7);
    return { seed: MOUNTAIN.seed, map: MOUNTAIN.id, size: totalBlocks, shape: MOUNTAIN.shape, money, level: { ...level }, playTime, income, gone: gone.toString('base64'), times: packTimes(), trail };
  }

  function load(d) {
    buildWorld(d.map);
    for (const u of UPGRADES) level[u.id] = clamp(d.level[u.id] | 0, 0, u.max);
    money = +d.money || 0;
    playTime = +d.playTime || 0;
    // If the saved mountain does not fit any more, only money and upgrades survive.
    const fitsMountain = d.seed === C.seed && d.size === totalBlocks && (d.shape === undefined || d.shape === MOUNTAIN.shape);
    if (fitsMountain) {
      const gone = Buffer.from(d.gone, 'base64');
      for (let i = 0; i < W * H; i++) if (origin[i] && gone[i >> 3] & (1 << (i & 7))) { block[i] = 0; minedBlocks++; }
      for (let x = 0; x < W; x++) settleTop(x);
      const saved = Buffer.from(d.times || '', 'base64');
      for (let i = 0; saved.length === times.byteLength && i < W * H; i++) {
        if (origin[i] && !block[i]) times[place[i]] = saved.readUInt16LE(place[i] * 2);
      }
    }
    if (fitsMountain && d.trail && d.trail.step > 0 && Array.isArray(d.trail.points)) Object.assign(trail, d.trail);
    else Object.assign(trail, { from: playTime, step: C.trailStep, points: [] });
    // Older saves also have the income from the team bonus, which now makes you faster instead
    for (const old of Object.values(d.income || {})) {
      for (const r of [old?.cur, ...(Array.isArray(old?.rows) ? old.rows : [])]) if (Array.isArray(r) && r.length === SOURCES.length + 1) r.splice(FROM_LUCK, 1);
    }
    const fits = r => Array.isArray(r) && r.length === SOURCES.length && r.every(Number.isFinite);
    for (const [key, s] of Object.entries(income)) {
      const old = d.income && d.income[key];
      if (old && old.step > 0 && (s.merge || old.step === s.step) && old.time >= 0 && fits(old.cur) && Array.isArray(old.rows) && old.rows.every(fits)) {
        Object.assign(s, { step: old.step, time: old.time, cur: old.cur, rows: old.rows });
      }
    }
    won = minedBlocks === totalBlocks;
    return fitsMountain;
  }

  /* The values of config.js have changed (tuning.js). saved = what save() returned before that.
     Returns whether the mountain is still the same one. */
  function retune(saved) {
    const cheating = cheat;
    Object.assign(income, { recent: makeSeries(false), all: makeSeries(true) });
    const fits = load(JSON.parse(JSON.stringify(saved)));
    cheat = cheating;
    refreshStats();
    drones.length = 0;   // they all start again from the players
    syncDrones();
    clearArsenal();
    for (const id of Object.keys(waits)) waits[id] = clamp(waits[id], 0, waitOf(id));
    strikes = [];
    changes = new Map();
    for (const old of known.values()) if (!fits) { old.x = C.spawnX + 2; old.y = H - HH - EPS; }
    for (const p of players) if (!fits) Object.assign(p, makePlayer(p.slot), { id: p.id, active: p.active });
    return fits;
  }

  // map = id in MAPS, without one the same mountain again
  function reset(map = MOUNTAIN?.id) {
    for (const u of UPGRADES) level[u.id] = 0;
    money = earned = playTime = rate = 0;
    earnedMarks = [0];
    won = cheat = false;
    Object.assign(income, { recent: makeSeries(false), all: makeSeries(true) });
    Object.assign(trail, { from: 0, step: C.trailStep, points: [] });
    waits = {};
    buildWorld(map);
    refreshStats();
    syncDrones();
    clearArsenal();
    known.clear();
    for (const p of players) Object.assign(p, makePlayer(p.slot), { id: p.id, active: p.active });
    strikes = [];
    changes = new Map();
  }

  /* ---------- One step of the game ---------- */

  function step() {
    tick++;
    if (!won) { playTime += STEP; advanceIncome(STEP); recordTrail(); }
    updateTeam();
    for (const p of players) if (p.active) updatePlayer(p, STEP);
    keepVisible();
    keepFooting();
    for (const d of drones) updateDrone(d, STEP);
    findFeet();
    updateMachines(STEP);
    updateShots(STEP);
    updateLater();
    if (tick % PROTOCOL.TICKS) return;
    earnedMarks.push(earned);
    earnedMarks.splice(0, earnedMarks.length - C.rateSeconds - 1);
    rate = (earned - earnedMarks[0]) / (earnedMarks.length - 1);
  }

  // Damage of the whole mountain. A plain loop: everybody waits while this runs.
  function world() {
    const hurt = new Uint8Array(W * H);
    for (let i = 0; i < hurt.length; i++) hurt[i] = hurtOf(i);
    return PROTOCOL.encodeWorld(hurt);
  }

  // Everybody's position plus everything that happened since the last call
  function snapshot() {
    const buffer = PROTOCOL.encodeSnapshot({ tick, players: present(), drones, moles, strikes, changes });
    strikes = [];
    changes = new Map();
    for (const d of drones) d.shot = false;
    return buffer;
  }

  reset();
  if (saved) {
    load(saved);
    refreshStats();
    syncDrones();
    clearArsenal();
  }

  return {
    join, leave, retune, setKeys, buy, maxAll, reset, step, snapshot, save,
    setCheat(on) { cheat = on; },
    count: () => present().length,
    world,
    fire, dropDynamite,
    shots: () => shots.map(o => o.shot),
    newShots() { const list = fresh; fresh = []; return list; },
    state: () => ({ money, rate, playTime, level, cheat, won, waits, bombs: players.map(p => p.bomb) }),
    income: () => ({ playTime, series: { recent: barsOf(income.recent), all: income.all } }),
    replay: () => ({ times: packTimes(), trail }),
    get mined() { return minedBlocks; },
    get drones() { return drones; },
    get moles() { return moles; },
    get players() { return players; },
  };
};

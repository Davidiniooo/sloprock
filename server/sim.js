'use strict';

/* The rules of the game: mountain, money, upgrades, players and drones. Knows nothing about
   the network. config.js, mountain.js and protocol.js are globals, lobby.js loads them.
   MOUNTAIN is the mountain being played, reset(map, own) and load change it.
   createGame(saved) starts from a save (see save below) or, without one, from scratch. */

const C = CONFIG;
const PW = 0.7, PH = 0.9, HW = PW / 2, HH = PH / 2, EPS = 1e-4;
const STEP = 1 / PROTOCOL.TICKS;
const SHOP_SLACK = 0.5;     // blocks: browsers see positions slightly late, do not refuse at the edge
const REMEMBER = 200;       // positions of this many people who left are kept

const SIDES = [[0, -1], [-1, 0], [1, 0], [0, 1]];

module.exports = function createGame(saved) {
  /* ---------- Mountain ---------- */

  let W, H, origin, ore, totalBlocks;     // of the mountain being played, see mountain.js
  let block;      // 0 = empty, otherwise layer index + 1
  let hp;
  let hurt;       // damage as the browsers get it: 0 = untouched, PROTOCOL.GONE = broken
  let gone;       // the broken blocks as a save holds them, one bit per cell
  let bare;       // 1 = the block has a free side, so it can be mined
  let faces;      // for each column the rows of its bare blocks
  let open;       // columns with anything left, in order
  let place;      // blocks of the original mountain, counted in reading order: the number of each cell
  let times;      // play time in seconds when a block broke, by that number. 0 = not yet or unknown
  let minedBlocks = 0;

  let layers;     // LAYERS as they are on this map
  const maxHp = i => layers[origin[i] - 1].hp * (ore[i] ? ORES[ore[i] - 1].hp : 1);
  const baseValue = i => layers[origin[i] - 1].value * (ore[i] ? ORES[ore[i] - 1].value : 1);

  // An untouched mountain
  function buildWorld(map, own) {
    ({ W, H, origin, ore, total: totalBlocks } = useMountain(map, own));
    layers = layersOf(MOUNTAIN.id);
    block = Uint8Array.from(origin);
    hp = new Float64Array(W * H);
    hurt = new Uint8Array(W * H);
    gone = Buffer.alloc(Math.ceil(W * H / 8));
    place = new Uint32Array(W * H);
    times = new Uint16Array(totalBlocks);
    minedBlocks = 0;
    for (let i = 0, k = 0; i < W * H; i++) if (block[i]) { hp[i] = maxHp(i); place[i] = k++; }
    findFaces();
  }
  function findFaces() {
    bare = new Uint8Array(W * H);
    faces = Array.from({ length: W }, () => []);
    for (let i = 0; i < W * H; i++) {   // a plain loop, a large mountain has nearly two million cells
      const x = i % W;
      if (block[i] && (i < W || !block[i - W] || (x && !block[i - 1]) || (x < W - 1 && !block[i + 1]) || (i < W * (H - 1) && !block[i + W]))) addFace(x, (i - x) / W);
    }
    open = [...faces.keys()].filter(x => faces[x].length);
  }
  function addFace(x, y) {
    bare[y * W + x] = 1;
    faces[x].push(y);
  }
  // The block at x, y has just been broken: its neighbours can be reached from there now
  function updateFaces(x, y) {
    const own = faces[x];
    if (bare[y * W + x]) own.splice(own.indexOf(y), 1);
    bare[y * W + x] = 0;
    for (const [dx, dy] of SIDES) if (minable(x + dx, y + dy) && !bare[(y + dy) * W + x + dx]) addFace(x + dx, y + dy);
    if (!own.length) open.splice(openFrom(x), 1);
  }
  function solid(x, y) {
    if (y >= H || x < 0 || x >= W) return true;
    return y >= 0 && block[y * W + x] > 0;
  }
  const minable = (x, y) => x >= 0 && x < W && y >= 0 && y < H && block[y * W + x] > 0;

  function removeBlock(i) {
    block[i] = 0;
    hurt[i] = PROTOCOL.GONE;
    gone[i >> 3] |= 1 << (i & 7);
    minedBlocks++;
  }

  /* ---------- Progress, money, upgrades ---------- */

  const level = {};
  const S = {};            // current value of every upgrade variable
  let money = 0, earned = 0, playTime = 0, won = false, tick = 0;
  let rebuilding = 0;      // seconds until the new mountain stands, see reset
  let rate = 0, earnedMarks = [0];   // what had been earned at each of the last seconds
  let cheat = false;       // everything is affordable, the real money stays untouched

  // What happened since the last snapshot
  let strikes = [], changes = new Map();

  function refreshStats() {
    for (const u of UPGRADES) S[u.id] = valueOf(u, level[u.id]);
  }
  const canShop = p => p.active && (S.shopAnywhere > 0 || Math.hypot(p.x - C.shopX, p.y - H) <= C.shopRadius + SHOP_SLACK);

  function buy(slot, id) {
    const u = upgradeOf(id);
    if (!u || !canShop(players[slot])) return false;
    const cost = costAt(u, level[u.id]);
    if (level[u.id] >= u.max || !isUnlocked(u, level) || !(cheat || money >= cost)) return false;
    if (!cheat) money -= cost;
    level[u.id]++;
    refreshStats();
    shortenWaits();
    syncDrones();
    return true;
  }
  function maxAll() {
    if (!cheat) return;
    for (const u of UPGRADES) level[u.id] = u.max;
    refreshStats();
    shortenWaits();
    syncDrones();
  }

  /* Income by source, in time slices. "recent" holds the last minutes, "all" the
     whole game: once "all" is full, every two slices are merged into one.
     A bar of "recent" is made of several slices (see barsOf), so that it can move on more often. */
  const SLICES = 5;
  const zeros = () => SOURCES.map(() => 0);
  const makeSeries = merge => ({ merge, step: C.historyStep / (merge ? 1 : SLICES), time: 0, cur: zeros(), rows: [] });
  const income = {};
  const resetIncome = () => Object.assign(income, { recent: makeSeries(false), all: makeSeries(true) });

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

  // Damages a block. What it pays if it breaks is added to sum.
  function damage(x, y, amount, source, sum) {
    if (!minable(x, y)) return;
    const i = y * W + x;
    hp[i] -= amount;
    if (hp[i] > 0) {
      hurt[i] = clamp(Math.round((1 - hp[i] / maxHp(i)) * 255), 1, PROTOCOL.GONE - 1);
      changes.set(i, hurt[i]);
      return;
    }

    removeBlock(i);
    changes.set(i, hurt[i]);
    times[place[i]] = clamp(Math.ceil(playTime), 1, 65535);
    updateFaces(x, y);

    const gain = baseValue(i) * S.valueMult;
    const factor = C.luckMultiplier + (Math.random() * 2 - 1) * C.luckSpread;
    const luck = Math.random() < S.luck ? gain * Math.max(0, factor - 1) : 0;
    book(source, gain);
    book(FROM_LUCK, luck);
    sum.gain += gain;
    sum.luck += luck;
    money += gain + luck;
    earned += gain + luck;
    if (minedBlocks === totalBlocks) won = true;
  }

  const hitPower = () => S.hitDamage * S.toolPower;

  /* ---------- Players: one place (slot) each ---------- */

  const makePlayer = slot => ({
    slot, id: null, x: C.spawnX + 2 - slot * 0.7, y: H - HH - EPS, vx: 0, vy: 0, face: 1,
    left: false, right: false, up: false, down: false, fire: false, team: false,
    charge: 0, held: 0, burned: noGain(), burnedFor: 0, burnedAt: 0,   // laser drill: 1 = hot, seconds held, income not shown yet, for how long, block
    active: false, ground: true, bonk: false, cool: 0, aim: [1, 0], target: null, jet: false, fuel: 1, dry: false,
    ready: { orbital: 0, beam: 0 },   // step from which on each ability can be used again
  });
  const players = PLAYERS.map((_, slot) => makePlayer(slot));
  const backToStart = () => { for (const p of players) Object.assign(p, makePlayer(p.slot), { id: p.id, active: p.active }); };
  const present = () => players.filter(p => p.active);
  const known = new Map();   // id of a browser -> where it left, so a lost connection costs nothing
  const teamSpeed = near => near ? 1 + S.teamBonus : 1;   // how much faster one mines
  let anyTeam = false;       // at least two players are close to each other

  // Returns the slot, or -1 if the game is full
  function join(id) {
    const old = known.get(id);
    const p = old && !players[old.slot].active ? players[old.slot] : players.find(q => !q.active);
    if (!p) return -1;
    Object.assign(p, makePlayer(p.slot), { id, active: true });
    if (old) { p.x = old.x; p.y = old.y; p.ready = old.ready; }
    return p.slot;
  }
  function leave(slot) {
    const p = players[slot];
    known.delete(p.id);
    known.set(p.id, { slot, x: p.x, y: p.y, ready: p.ready });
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

  function updatePlayer(p, dt) {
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
    p.cool += 1 / (S.hitRate * teamSpeed(p.team));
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
    const power = (level.laser >= C.laserRampLevel ? laserPower(p.held) : S.laser) * teamSpeed(p.team);
    let t = p.charge < 1 ? null : laserTarget(p);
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

  /* ---------- Shots from the orbit: orbital strike and sky beam ---------- */

  let shots = [];            // those burning right now, see fire

  const waitOf = (p, kind) => Math.max(0, (p.ready[kind] - tick) * STEP);
  // After an upgrade nobody waits longer than the new cooldown
  function shortenWaits() {
    for (const p of players) for (const kind of ABILITIES) p.ready[kind] = Math.min(p.ready[kind], tick + S[kind] / STEP);
  }
  // Returns what the browsers need to draw it, or null if it is not possible
  function fire(kind, slot, x, y, angle, width) {
    const p = players[slot], busy = shots.some(o => o.shot.kind === kind && o.shot.slot === slot);
    if (!S[kind] || busy || waitOf(p, kind) > 0 || won || rebuilding > 0 || ![x, y, angle].every(Number.isFinite)) return null;
    const shot = { kind, slot, x: clamp(x, 0, W), y: clamp(y, 0, H), angle, width, tick }, { from, to } = orbitalPath(H, shot.y, angle, width);
    // clock = when the lane had got as far as along, in seconds since the beam started
    const lanes = shotLanes({ W, H }, shot).map(cells => ({ cells, next: 0, along: from, clock: 0 }));
    shots.push({ shot, lanes, speed: (to - from) / shotTimes(kind).burn, to, time: 0, landed: 0, sum: noGain(), shown: 0, at: 0 });
    p.ready[kind] = tick + S[kind] / STEP;
    return shot;
  }
  const fireOrbital = (slot, x, y, angle) => fire('orbital', slot, x, y, clamp(angle, -C.orbitalAngle, C.orbitalAngle), orbitalWidthOf(level.orbital));
  const fireBeam = slot => fire('beam', slot, players[slot].x, players[slot].y, (Math.random() * 2 - 1) * C.beamAngle, C.beamWidth);

  // Every lane goes on by itself: through air at full speed, rock holds the orbital strike up
  function burnLane(o, lane, now) {
    for (; lane.next < lane.cells.length; lane.next++) {
      const { i, along } = lane.cells[lane.next];
      const done = lane.clock + (along - lane.along) / o.speed + (block[i] && o.shot.kind === 'orbital' ? burnTime(maxHp(i), MOUNTAIN.scale) : 0);
      if (done > now) return false;
      lane.clock = done;
      lane.along = along;
      if (!block[i]) continue;
      damage(i % W, i / W | 0, Infinity, o.shot.slot, o.sum);
      o.at = i;
    }
    return now >= lane.clock + (o.to - lane.along) / o.speed;   // on the ground
  }
  function updateShots(dt) {
    for (const o of shots) {
      const { charge, hold } = shotTimes(o.shot.kind);
      o.time += dt;
      if (o.time < charge) continue;
      const through = o.lanes.map(lane => burnLane(o, lane, o.time - charge)).every(Boolean);
      if (through) o.landed += dt;
      o.shown += dt;
      if (o.sum.gain > 0 && (through || o.shown >= C.laserSum)) {   // like the laser: a few sums instead of a number per block
        strikes.push({ slot: o.shot.slot, i: o.at, dir: [0, 1], ...o.sum, laser: true });
        o.sum = noGain();
        o.shown = 0;
      }
      o.over = o.landed > hold;
    }
    if (shots.some(o => o.over)) shots = shots.filter(o => !o.over);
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
  let kept = new Set();    // blocks drones leave alone, because somebody stands on them or is above them
  const aims = new Map();  // block -> how many drones are working on it

  function keepFooting() {
    kept = new Set();
    for (const p of present()) {
      for (let x = Math.max(0, Math.floor(p.x - HW)); x <= p.x + HW && x < W; x++) {
        let y = Math.max(0, Math.floor(p.y) + 1);
        while (y < H && !block[y * W + x]) y++;
        if (y < H) kept.add(y * W + x);
      }
    }
  }

  function syncDrones() {
    const home = present()[0] || players[0];
    while (drones.length < S.droneCount) {
      drones.push({ x: home.x, y: home.y - 2, tx: -1, ty: -1, cool: 0, rest: 0, phase: Math.random() * 6, shot: false, shotX: -1, shotY: -1 });
    }
    drones.length = S.droneCount;
    aims.clear();
    for (const { tx, ty } of drones) if (tx >= 0) aims.set(ty * W + tx, (aims.get(ty * W + tx) || 0) + 1);
  }
  // The block a drone works on, x = -1: none
  function aimAt(d, x, y) {
    if (d.tx >= 0) {
      const i = d.ty * W + d.tx, others = aims.get(i) - 1;
      if (others) aims.set(i, others); else aims.delete(i);
    }
    d.tx = x;
    d.ty = y;
    if (x >= 0) aims.set(y * W + x, (aims.get(y * W + x) || 0) + 1);
  }
  // Index in open of the first column that is not left of x
  function openFrom(x) {
    let a = 0, b = open.length;
    while (a < b) { const m = (a + b) >> 1; if (open[m] < x) a = m + 1; else b = m; }
    return a;
  }

  const isFree = (x, y) => !aims.has(y * W + x) && !kept.has(y * W + x);

  /* The block within r that pays most per shot, flight does not count. Equal pay: the highest one goes first. */
  function bestDroneTarget(d, r) {
    const power = hitPower() * S.dronePower;
    let best = 0, tx = -1, ty = H;
    for (let n = openFrom(d.x - r); n < open.length && open[n] <= d.x + r; n++) {
      const x = open[n];
      for (const y of faces[x]) {
        if (Math.hypot(x + 0.5 - d.x, y - 1.6 - d.y) > r) continue;
        const i = y * W + x, pay = baseValue(i) / Math.ceil(hp[i] / power);
        if ((pay > best || (pay === best && y < ty)) && isFree(x, y)) { best = pay; tx = x; ty = y; }
      }
    }
    return tx < 0 ? null : [tx, ty];
  }
  // Any block nearby, soft ones first
  function softDroneTarget(d) {
    let best = Infinity, target = null;
    for (let n = 0; n < 14; n++) {
      const x = clamp(Math.round(d.x + (Math.random() - 0.5) * 2 * C.droneSight), 0, W - 1), y = faces[x][Math.random() * faces[x].length | 0];
      if (y === undefined || !isFree(x, y)) continue;
      const score = hp[y * W + x] * (6 + Math.hypot(x - d.x, y - d.y));
      if (score < best) { best = score; target = [x, y]; }
    }
    return target;
  }
  // The nearest block, if possible one that is free. Column by column to both sides, until all others are further away.
  function nearDroneTarget(d) {
    let best = Infinity, target = null;
    for (let right = openFrom(d.x), left = right - 1; left >= 0 || right < open.length;) {
      const x = right >= open.length || (left >= 0 && d.x - open[left] < open[right] - d.x) ? open[left--] : open[right++];
      if (Math.abs(x - d.x) >= best) break;
      for (const y of faces[x]) {
        if (kept.has(y * W + x)) continue;
        const way = Math.hypot(x - d.x, y - d.y) + (aims.has(y * W + x) ? W + H : 0);
        if (way < best) { best = way; target = [x, y]; }
      }
    }
    return target;
  }
  function pickDroneTarget(d, seeker) {
    aimAt(d, -1, -1);
    let target = null;
    // With many drones everything in sight may be taken: then seekers look further away
    if (seeker) for (let r = C.droneSight; !target && r < 2 * W; r *= 2) target = bestDroneTarget(d, r);
    target = target || softDroneTarget(d) || nearDroneTarget(d);
    if (target) aimAt(d, ...target);
  }
  // Where a drone hovers to shoot at its block: on a free side, above if possible, with some distance if there is room
  function hoverAt(d) {
    const near = d.x < d.tx + 0.5 ? -1 : 1;
    const [dx, dy] = [[0, -1], [near, 0], [-near, 0], [0, 1]].find(([dx, dy]) => !solid(d.tx + dx, d.ty + dy)) || [0, -1];
    const far = solid(d.tx + 2 * dx, d.ty + 2 * dy) ? 1 : 2.1;
    return [d.tx + 0.5 + dx * far, d.ty + 0.5 + dy * far];
  }

  function updateDrone(d, seeker, dt) {
    d.phase += dt * 3;
    d.cool = Math.max(-dt, d.cool - dt);
    if (won) return;
    if (d.tx < 0 || !minable(d.tx, d.ty) || kept.has(d.ty * W + d.tx)) {
      if (tick < d.rest) return;
      pickDroneTarget(d, seeker);
      if (d.tx < 0) d.rest = tick + 15;   // nothing to do right now: looking everywhere takes time, so not in every step
    }
    if (d.tx < 0) return;
    const [gx, gy] = hoverAt(d), dx = gx - d.x, dy = gy + Math.sin(d.phase) * 0.12 - d.y, dist = Math.hypot(dx, dy);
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
    return { seed: MOUNTAIN.seed, own: MOUNTAIN.own, map: MOUNTAIN.id, size: totalBlocks, shape: MOUNTAIN.shape, money, level: { ...level }, levels: 3, playTime, income, gone: gone.toString('base64'), times: packTimes(), trail };
  }

  // Saves without "levels: 2" are from when there were more, smaller levels. This many of each:
  const FORMER = { hitDamage: 40, toolPower: 7, hitRate: 14, splash: 10, laser: 5, orbital: 5, moveSpeed: 12, jumpHeight: 8, reach: 4, jetpack: 4, jetTank: 8, jetCharge: 8,
    valueMult: 40, luck: 10, shopAnywhere: 1, teamBonus: 9, dronePower: 18, droneSpeed: 12, droneSense: 5 };
  // Then the level that is worth about the same, but nothing somebody has bought gets lost
  function savedLevel(d, u) {
    const l = d.level[u.id] | 0;
    if (u.id === 'droneCount' && l && !(d.levels >= 3)) {   // before "levels: 3" each level had 15 drones, and one before "levels: 2"
      const had = d.levels === 2 ? l * 15 : l;
      let same = 1;
      while (same < u.max && u.value(same) < had) same++;
      return same;
    }
    return clamp(d.levels >= 2 || !l ? l : Math.max(1, Math.round(l / FORMER[u.id] * u.max)), 0, u.max);
  }

  function load(d) {
    buildWorld(d.map, seedOf(d.own));
    for (const u of UPGRADES) level[u.id] = savedLevel(d, u);
    money = +d.money || 0;
    playTime = +d.playTime || 0;
    // If the saved mountain does not fit any more, only money and upgrades survive.
    const fitsMountain = d.seed === MOUNTAIN.seed && d.size === totalBlocks && (d.shape === undefined || d.shape === MOUNTAIN.shape);
    if (fitsMountain) {
      const broken = Buffer.from(d.gone, 'base64');
      for (let i = 0; i < W * H; i++) if (origin[i] && broken[i >> 3] & (1 << (i & 7))) removeBlock(i);
      findFaces();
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
    resetIncome();
    const fits = load(JSON.parse(JSON.stringify(saved)));
    cheat = cheating;
    refreshStats();
    drones.length = 0;   // they all start again from the players
    syncDrones();
    shots = [];
    shortenWaits();
    strikes = [];
    changes = new Map();
    if (!fits) {
      known.clear();
      backToStart();
    }
    return fits;
  }

  /* map = id in MAPS, own = the seed the players chose or null. keep = the mountain is gone and gets
     built up again: money and upgrades stay, and nobody can do anything while the browsers show it. */
  function reset(map, own = null, keep = false) {
    if (!keep) {
      for (const u of UPGRADES) level[u.id] = 0;
      money = 0;
      cheat = false;
    }
    earned = playTime = rate = 0;
    earnedMarks = [0];
    won = false;
    rebuilding = keep ? C.rebuildSeconds : 0;
    resetIncome();
    Object.assign(trail, { from: 0, step: C.trailStep, points: [] });
    shots = [];
    buildWorld(map, own);
    refreshStats();
    known.clear();
    backToStart();
    drones.length = 0;   // their targets were in the old mountain
    syncDrones();
    strikes = [];
    changes = new Map();
  }

  /* ---------- One step of the game ---------- */

  function step() {
    tick++;
    if (rebuilding > 0) { rebuilding -= STEP; return; }
    if (!won) { playTime += STEP; advanceIncome(STEP); recordTrail(); }
    updateTeam();
    for (const p of players) if (p.active) updatePlayer(p, STEP);
    keepVisible();
    keepFooting();
    const seekers = seekersOf(S.droneSense, drones.length);   // game.js marks the same ones
    drones.forEach((d, i) => updateDrone(d, i < seekers, STEP));
    updateShots(STEP);
    if (tick % PROTOCOL.TICKS) return;
    earnedMarks.push(earned);
    earnedMarks.splice(0, earnedMarks.length - C.rateSeconds - 1);
    rate = (earned - earnedMarks[0]) / (earnedMarks.length - 1);
  }

  // Damage of the whole mountain
  const world = () => PROTOCOL.encodeWorld(hurt);

  // Everybody's position plus everything that happened since the last call
  function snapshot() {
    const buffer = PROTOCOL.encodeSnapshot({ tick, players: present(), drones, strikes, changes });
    strikes = [];
    changes = new Map();
    for (const d of drones) d.shot = false;
    return buffer;
  }

  reset(saved?.map, seedOf(saved?.own));
  if (saved) {
    load(saved);
    refreshStats();
    syncDrones();
  }

  return {
    join, leave, retune, setKeys, buy, maxAll, reset, step, snapshot, save,
    setCheat(on) { cheat = on; },
    count: () => present().length,
    world,
    fireOrbital, fireBeam,
    shots: () => shots.map(o => o.shot),
    state: () => ({ money, rate, playTime, level, cheat, won, waits: players.map(p => ABILITIES.map(kind => waitOf(p, kind))) }),
    income: () => ({ playTime, series: { recent: barsOf(income.recent), all: income.all } }),
    replay: () => ({ times: packTimes(), trail }),
    get mined() { return minedBlocks; },
    get players() { return players; },
  };
};

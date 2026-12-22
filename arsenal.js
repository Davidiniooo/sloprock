'use strict';

/* What the weapons hit, and when. Used by both sides: the server breaks the blocks (server/sim.js),
   the browser shows beforehand what would be hit and draws the shot (game.js). Values are in ARMS (config.js).

   A shot: { kind, slot, x, y, angle, size, count, spots, tick }. slot = -1: fired by a machine.
   spots = single points, from the server: impacts of the meteors, the ores a chain lightning jumps to.
   world: { W, H, block, ore } */
const ARSENAL = (() => {
  const AIMED = ['orbital', 'bunker', 'frost', 'meteor', 'bolt', 'blackhole', 'saw'];   // on the map, with the keys 1 to 7
  const BLAST = 0.3, FREEZE = 0.6;   // seconds until an explosion or the cold has spread

  // The part of a shot that follows from the level of its upgrade
  function make(kind, level) {
    const a = ARMS[kind];
    if (!a) return { kind, size: orbitalWidthOf(level) };
    return { kind, size: a.size + a.grow * (level - 1), ...(a.count && { count: a.count + a.more * (level - 1) }) };
  }

  // All cells within r of a point: each(cell, distance)
  function disc({ W, H }, x, y, r, each) {
    for (let row = Math.max(0, Math.floor(y - r)); row < H && row <= y + r; row++) {
      for (let col = Math.max(0, Math.floor(x - r)); col < W && col <= x + r; col++) {
        const d = Math.hypot(col + 0.5 - x, row + 0.5 - y);
        if (d <= r) each(row * W + col, d);
      }
    }
  }

  // Lightning: from ore to ore, always the nearest one it has not hit yet
  function chain(world, x, y, reach, count) {
    const { W, block, ore } = world, seen = new Set(), spots = [];
    while (spots.length < count) {
      let best = -1, least = Infinity;
      disc(world, x, y, reach, (i, d) => { if (d < least && ore[i] && block[i] && !seen.has(i)) { least = d; best = i; } });
      if (best < 0) break;
      seen.add(best);
      x = best % W + 0.5;
      y = (best / W | 0) + 0.5;
      spots.push({ x, y });
    }
    return spots;
  }

  // Topmost block of a column, H = none
  function topOf({ W, H, block }, x) {
    let y = 0;
    while (y < H && !block[y * W + x]) y++;
    return y;
  }
  function meteors(world, { x, count }) {
    const { delay, time, width } = ARMS.meteor;
    return Array.from({ length: count }, (_, n) => {
      const col = Math.max(0, Math.min(world.W - 1, Math.floor(x + (Math.random() - 0.5) * width)));
      return { x: col + 0.5, y: topOf(world, col), at: delay + time * n / count };
    });
  }

  /* Every cell in the order in which it is hit: [{ i, at, power, share }]. at = seconds after firing.
     power = damage compared to a hit of the players (Infinity breaks everything), share = part of the hardness that is lost instead. */
  function hits(world, shot) {
    const { W, H } = world, { kind, x, y, size } = shot, a = ARMS[kind], list = [];
    const blast = (cx, cy, at) => disc(world, cx, cy, size, (i, d) => list.push({ i, at: at + d / size * BLAST, power: a.power ?? Infinity }));
    if (kind === 'orbital') {
      const { from, to } = orbitalPath(H, y, shot.angle, size);
      for (const { i, along } of orbitalCells(world, x, y, shot.angle, size)) list.push({ i, at: CONFIG.orbitalCharge + CONFIG.orbitalBurn * (along - from) / (to - from), power: Infinity });
    } else if (kind === 'meteor') for (const s of shot.spots) blast(s.x, s.y, s.at);
    else if (kind === 'frost') disc(world, x, y, size, (i, d) => list.push({ i, at: a.delay + d / size * FREEZE, share: a.power }));
    else if (kind === 'bolt') shot.spots.forEach((s, n) => list.push({ i: Math.floor(s.y) * W + Math.floor(s.x), at: a.delay + n * a.time, power: Infinity }));
    else if (kind === 'blackhole') disc(world, x, y, size, (i, d) => list.push({ i, at: a.delay + d / size * a.time, power: Infinity }));
    else if (kind === 'saw') {
      const top = Math.round(y - size / 2);
      for (let col = 0; col < W; col++) for (let row = Math.max(0, top); row < Math.min(H, top + size); row++) list.push({ i: row * W + col, at: a.delay + (col + 0.5) / W * a.time, power: Infinity });
    } else if (kind === 'satellite') {
      for (let k = 0; k < size && y + k < H; k++) for (let c = 0; c < a.width && x + c < W; c++) list.push({ i: (y + k) * W + x + c, at: a.delay + k * 0.02, power: a.power });
    } else blast(x, y, a.delay);
    return list.sort((p, q) => p.at - q.at);
  }

  // Seconds until nothing is hit any more
  function lasts({ kind, spots, size }) {
    const a = ARMS[kind];
    if (kind === 'orbital') return CONFIG.orbitalCharge + CONFIG.orbitalBurn + CONFIG.orbitalHold;
    if (kind === 'bolt') return a.delay + spots.length * a.time;
    if (kind === 'satellite') return a.delay + size * 0.02;
    return a.delay + (a.time || 0) + (kind === 'frost' ? FREEZE : BLAST);
  }

  // Satellite k of n flies back and forth above the mountain. Both sides know where it is at time t.
  function satelliteX(k, n, t, W) {
    const left = CONFIG.mountainLeft, span = Math.max(1, W - 2 * left), at = (ARMS.satellite.speed * t + 2 * span * k / n) % (2 * span);
    return left + (at < span ? at : 2 * span - at);
  }

  return { AIMED, make, chain, meteors, topOf, hits, lasts, satelliteX };
})();

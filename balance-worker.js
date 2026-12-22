'use strict';

/* Calculates in the background what the values in the editor (editor.js) lead to, so that the game
   does not stutter. Has its own copy of all values, the game does not notice the draft.
   In:  { id, changes, map, players, pace }   changes = everything that differs from config.js
   Out: { id, error } or { id, result }, see calculate
   In:  { id, changes, range, starts }   range = path of a number, see TUNING.range
   Out: { id, range: [low, high] or null } */
importScripts('config.js', 'tuning.js', 'mountain.js', 'model.js');

const STAGES = 20;   // the ideal run is described at this many + 1 moments

function calculate({ changes, map, players, pace }) {
  TUNING.set(changes);
  const M = useMountain(map), model = createModel(), { layers } = model;
  const run = model.simulate({ players, pace });
  const none = model.noLevels(), all = Object.fromEntries(UPGRADES.map(u => [u.id, u.max]));

  // Levels, layers left and everything that follows from them at time t of the run
  function stage(t) {
    const level = { ...none }, sample = run.samples.filter(s => s.t <= t).pop() || run.samples[0];
    for (const b of run.buys) if (b.t <= t) level[b.id] = b.level;
    return { t, left: sample.left, ...look(level, sample.left) };
  }
  function look(level, left) {
    const plain = model.statsOf(level), S = model.inTeam(plain, players), power = model.powerOf(S), mult = model.multOf(S), now = model.work(plain, left, { players, pace }).income;
    return {
      level, power, mult, income: now,
      dronePower: S.droneCount ? power * S.dronePower : 0,
      layers: layers.map(l => {
        const speed = model.playerRate(S, l) * pace;
        return { hits: model.hits(l.hp, power), droneHits: S.droneCount ? model.hits(l.hp, power * S.dronePower) : 0, player: speed, drones: model.droneRate(S, l), pay: speed * l.meanValue * mult };
      }),
      upgrades: Object.fromEntries(UPGRADES.map(u => {
        const l = level[u.id], open = !u.needs || level[u.needs[0]] >= u.needs[1];
        const cost = l < u.max ? costAt(u, l) : null, gain = cost === null || !now ? 0 : model.work(model.statsOf({ ...level, [u.id]: l + 1 }), left, { players, pace }).income - now;
        return [u.id, { level: l, open, cost, gain: gain > now * 1e-6 ? gain / now : 0, payback: gain > now * 1e-6 ? cost / gain : null }];
      })),
    };
  }

  const bought = {};
  for (const b of run.buys) {
    const x = bought[b.id] || (bought[b.id] = { first: b.t, count: 0, spent: 0 });
    Object.assign(x, { last: b.t, count: x.count + 1, spent: x.spent + b.cost });
  }

  // Ores over all layers, the way to the summit, and one strike straight down through it
  const ores = ORES.map(() => ({ count: 0, value: 0 }));
  let top = M.H, topX = 0;
  M.origin.forEach((o, i) => {
    if (!o) return;
    const y = i / M.W | 0;
    if (y < top) { top = y; topX = i % M.W; }
    if (!M.ore[i]) return;
    const kind = M.ore[i] - 1;
    ores[kind].count++;
    ores[kind].value += LAYERS[o - 1].value * ORES[kind].value;
  });
  const S = model.statsOf(all), strike = { blocks: 0, value: 0 };
  for (const { i } of orbitalCells(M, topX + 0.5, M.H / 2, 0, CONFIG.orbitalWidthMax)) if (M.origin[i]) {
    strike.blocks++;
    strike.value += LAYERS[M.origin[i] - 1].value * (M.ore[i] ? ORES[M.ore[i] - 1].value : 1);
  }

  return {
    time: run.time, finished: run.samples[run.samples.length - 1].left.every(n => n <= 0), money: run.money,
    spent: run.buys.reduce((a, b) => a + b.cost, 0), buys: run.buys.length, bought, done: run.done,
    curve: run.samples.filter(s => s.income > 0).map(s => [s.t, s.income]),
    stages: Array.from({ length: STAGES + 1 }, (_, i) => stage(run.time * i / STAGES)),
    best: look(all, layers.map(l => l.count)),
    layers: layers.map(l => ({ count: l.count, oreShare: l.oreShare, meanValue: l.meanValue, totalValue: l.totalValue })),
    total: M.total, W: M.W, H: M.H, shape: `${M.seed}/${M.total}/${M.shape}`, value: layers.reduce((a, l) => a + l.totalValue, 0), ores,
    maps: MAPS.map(m => { const { W, H, heights } = mountainShape(m); return { id: m.id, W, H, blocks: heights.reduce((a, h) => a + h, 0) }; }),
    // Straight up, then across, as somebody does who does not know the way
    jet: { up: M.H - top, across: Math.max(0, topX - CONFIG.shopX), reach: S.jetTank * S.jetpack, seconds: S.jetTank, speed: S.jetpack },
    strike, wait: S.orbital * S.cooling,
    ramp: [0, 1, 2, 3, 4, 5, 7, 10].map(t => [t, laserPower(t)]),
  };
}

onmessage = ({ data }) => {
  try {
    if (data.range) { postMessage({ id: data.id, range: TUNING.range(data.range, data.changes, data.starts) }); return; }
    const error = TUNING.check(data.changes);
    postMessage(error ? { id: data.id, error } : { id: data.id, result: calculate(data) });
  } catch (error) {
    postMessage({ id: data.id, error: `Rechnen hat nicht geklappt: ${error.message}` });
  }
};

'use strict';

/* Calculates in the background what the values in the editor (editor.js) lead to, so that the game
   does not stutter. Has its own copy of all values, the game does not notice the draft.
   In:  { id, changes, map, seed, players, pace }   changes = everything that differs from config.js, seed = chosen by the players or null
   Out: { id, error } or { id, result }, see calculate
   In:  { id, changes, range, starts }   range = path of a number, see TUNING.range
   Out: { id, range: [low, high] or null } */
importScripts('config.js', 'tuning.js', 'mountain.js', 'model.js');

function calculate({ changes, map, seed, players, pace }) {
  TUNING.set(changes);
  const M = useMountain(map, seed), model = createModel(), { layers } = model;
  const run = model.simulate({ players, pace });
  const all = Object.fromEntries(UPGRADES.map(u => [u.id, u.max]));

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
  const S = model.statsOf(all), strike = { blocks: 0, value: 0, seconds: 0 }, held = [];
  for (const { i, lane } of orbitalCells(M, topX + 0.5, M.H / 2, 0, CONFIG.orbitalWidthMax)) if (M.origin[i]) {
    strike.blocks++;
    held[lane] = (held[lane] || 0) + burnTime(layers[M.origin[i] - 1].hp * (M.ore[i] ? ORES[M.ore[i] - 1].hp : 1), M.scale);
    strike.value += LAYERS[M.origin[i] - 1].value * (M.ore[i] ? ORES[M.ore[i] - 1].value : 1);
  }

  strike.seconds = CONFIG.orbitalBurn + Math.max(...held);

  return {
    time: run.time, finished: run.samples[run.samples.length - 1].left.every(n => n <= 0), money: run.money,
    spent: run.buys.reduce((a, b) => a + b.cost, 0), buys: run.buys.length, earliest: model.earliest({ players, pace }),
    curve: run.samples.filter(s => s.income > 0).map(s => [s.t, s.income]),
    layers: layers.map(l => ({ count: l.count, oreShare: l.oreShare, meanValue: l.meanValue, totalValue: l.totalValue })),
    total: M.total, W: M.W, H: M.H, shape: `${M.seed}/${M.total}/${M.shape}`, value: layers.reduce((a, l) => a + l.totalValue, 0), ores,
    maps: MAPS.map(m => { const { W, H, heights } = mountainShape(m, seed); return { id: m.id, W, H, blocks: heights.reduce((a, h) => a + h, 0) }; }),
    // Straight up, then across, as somebody does who does not know the way
    jet: { up: M.H - top, across: Math.max(0, topX - CONFIG.shopX), reach: S.jetTank * S.jetpack, seconds: S.jetTank, speed: S.jetpack },
    strike,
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

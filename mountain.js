'use strict';

/* Builds the mountain from CONFIG.seed, always the same one.
   Shared by the game (game.js) and the balance overview (balance.js). */
const MOUNTAIN = (() => {
  const C = CONFIG, W = C.worldWidth, H = C.worldHeight;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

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

  const origin = new Uint8Array(W * H);   // 0 = air, otherwise layer index + 1
  const ore = new Uint8Array(W * H);      // 0 = plain rock, otherwise index in ORES + 1
  const snow = new Uint8Array(W * H);
  let total = 0;

  for (let x = C.mountainLeft; x < C.mountainRight; x++) {
    const t = x < C.mountainPeakX
      ? (x - C.mountainLeft) / (C.mountainPeakX - C.mountainLeft)
      : (C.mountainRight - x) / (C.mountainRight - C.mountainPeakX);
    let h = C.mountainPeak * (0.45 * t + 0.55 * t ** 1.9) + 7 * (1 - Math.exp(-t * 45));
    h += (noise(x / 30, 0, 1) - 0.5) * 40 * Math.sqrt(t) + (noise(x / 5, 0, 2) - 0.5) * 7 * Math.sqrt(t);
    h = clamp(Math.round(h), 1, H - 4);
    for (let y = H - h; y < H; y++) origin[y * W + x] = 1;
  }

  // Depth = distance to the surface, by breadth-first search starting from the air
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
    total++;
  }

  // Each connected nest becomes one kind of ore, drawn by the chances in the layer where it starts
  const nests = Uint8Array.from(ore);
  for (let i = 0; i < W * H; i++) {
    if (!nests[i]) continue;
    const chances = ORES.map(o => o.chance[origin[i] - 1]);
    let pick = hash(i % W, i / W | 0, 6) * chances.reduce((a, v) => a + v, 0), kind = 0;
    while (kind < ORES.length - 1 && pick >= chances[kind]) pick -= chances[kind++];
    const nest = [i];
    nests[i] = 0;
    while (nest.length) {
      const j = nest.pop(), x = j % W;
      ore[j] = kind + 1;
      for (const n of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, j - W, j + W]) if (nests[n]) { nests[n] = 0; nest.push(n); }
    }
  }

  return { hash, origin, ore, snow, total };
})();

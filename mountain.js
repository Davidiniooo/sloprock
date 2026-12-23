'use strict';

/* Builds the mountain from a seed, for each entry in MAPS always the same one. The seed is CONFIG.seed,
   unless the players chose their own (own, null = they did not).
   Shared by the server, the game (game.js) and the balance overview (balance.js).
   MOUNTAIN is the one being played, useMountain(id, own) changes it. */
let MOUNTAIN = null;

const { mountainShape, useMountain } = (() => {
  const C = CONFIG;

  const hashOf = seed => (x, y, s) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s + seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  const noiseOf = hash => (x, y, s) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    return lerp(
      lerp(hash(xi, yi, s), hash(xi + 1, yi, s), fx),
      lerp(hash(xi, yi + 1, s), hash(xi + 1, yi + 1, s), fx), fy);
  };

  /* Size of the world and height of the mountain in each column. The numbers in CONFIG are those
     of scale 1. shape in the result of createMountain tells two outlines apart. The space for the shop on the left stays the same on every map. */
  function mountainShape({ scale }, own = null) {
    const noise = noiseOf(hashOf(own ?? C.seed));
    const left = C.mountainLeft, right = left + Math.round((C.mountainRight - left) * scale);
    const peakX = left + Math.round((C.mountainPeakX - left) * scale);
    const W = right + C.worldWidth - C.mountainRight, H = Math.round((C.worldHeight - 12) * scale) + 12;
    const heights = new Int16Array(W);
    for (let x = left; x < right; x++) {
      const t = x < peakX ? (x - left) / (peakX - left) : (right - x) / (right - peakX);
      let h = C.mountainPeak * scale * (0.45 * t + 0.55 * t ** 1.9) + 7 * (1 - Math.exp(-t * 45));
      h += (noise(x / (30 * scale), 0, 1) - 0.5) * 40 * scale * Math.sqrt(t) + (noise(x / 5, 0, 2) - 0.5) * 7 * Math.sqrt(t);
      heights[x] = clamp(Math.round(h), 1, H - 4);
    }
    return { W, H, heights };
  }

  function createMountain(map, own) {
    const { scale } = map, { W, H, heights } = mountainShape(map, own);
    const seed = own ?? C.seed, hash = hashOf(seed), noise = noiseOf(hash);
    const origin = new Uint8Array(W * H);   // 0 = air, otherwise layer index + 1
    const ore = new Uint8Array(W * H);      // 0 = plain rock, otherwise index in ORES + 1
    const snow = new Uint8Array(W * H);
    let total = 0;
    for (let x = 0; x < W; x++) for (let y = H - heights[x]; y < H; y++) origin[y * W + x] = 1;

    // Depth = distance to the surface, by breadth-first search starting from the air
    const depth = new Int16Array(W * H).fill(-1), queue = new Int32Array(W * H);
    let filled = 0;
    for (let i = 0; i < W * H; i++) if (!origin[i]) { depth[i] = 0; queue[filled++] = i; }
    for (let q = 0; q < filled; q++) {
      const i = queue[q], x = i % W, d = depth[i] + 1;
      if (x > 0 && depth[i - 1] < 0) { depth[i - 1] = d; queue[filled++] = i - 1; }
      if (x < W - 1 && depth[i + 1] < 0) { depth[i + 1] = d; queue[filled++] = i + 1; }
      if (i >= W && depth[i - W] < 0) { depth[i - W] = d; queue[filled++] = i - W; }
      if (i < W * (H - 1) && depth[i + W] < 0) { depth[i + W] = d; queue[filled++] = i + W; }
    }

    // The layers grow with the mountain, so that every map has the same share of each
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!origin[i]) continue;
      const d = depth[i] + (noise(x / (9 * scale), y / (9 * scale), 3) - 0.5) * 8 * scale;
      let l = 0;
      while (l < LAYERS.length - 1 && d >= LAYERS[l + 1].depth * scale) l++;
      origin[i] = l + 1;
      ore[i] = noise(x / 2.6, y / 2.6, 4) > 0.83 ? 1 : 0;
      snow[i] = depth[i] <= 3 && y < H - C.snowLine * scale + (noise(x / 7, 0, 5) - 0.5) * 26 * scale ? 1 : 0;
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
    return { id: map.id, scale, seed, own, shape: heights.reduce((sum, h) => Math.imul(sum, 31) + h | 0, W), W, H, hash, origin, ore, snow, total };
  }

  // The largest one takes a moment, so each is built only once, as long as no number behind it changes
  const built = new Map();
  function useMountain(id, own = null) {
    const map = mapOf(id), key = JSON.stringify([map.id, map.scale, own, C.seed, C.worldWidth, C.worldHeight, C.mountainLeft,
      C.mountainRight, C.mountainPeakX, C.mountainPeak, C.snowLine, LAYERS.map(l => l.depth), ORES.map(o => o.chance)]);
    if (!built.has(key)) {
      if (built.size > 5) built.delete(built.keys().next().value);
      built.set(key, createMountain(map, own));
    }
    return MOUNTAIN = built.get(key);
  }
  return { mountainShape, useMountain };
})();

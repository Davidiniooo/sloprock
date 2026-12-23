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

  /* ---------- Shapes: every seed has its own ----------
     A form gives the height for u = 0 (left foot) to 1 (right foot), the size does not matter: createMountain
     and mountainShape keep the amount of rock and the share of the layers about the same for all of them. */

  const ORIGINAL = 7;        // the mountain from before there were other shapes. It stays block for block the same, or saves are lost
  const ORIGINAL_DEPTH = 73; // how deep a block of it lies on average, on the medium map
  const slope = (t, power) => 0.45 * t + 0.55 * t ** power;
  const peak = (u, at, left, right, power) => slope(clamp(1 - (u < at ? (at - u) / left : (u - at) / right), 0, 1), power);
  // r(from, to) = the next random number of that seed
  const FORMS = [
    r => {   // one summit, from blunt to needle, anywhere
      const at = r(0.2, 0.62), power = r(1.2, 4);
      return u => peak(u, at, at, 1 - at, power);
    },
    r => {   // two summits with a deep valley
      const a = r(0.2, 0.32), b = r(0.66, 0.8), low = r(0.6, 0.95), power = r(1.2, 2.2), wide = r(0.24, 0.34);
      return u => Math.max(peak(u, a, a, wide, power), low * peak(u, b, wide, 1 - b, power), 0.22 * Math.min(1, 8 * u, 8 - 8 * u));
    },
    r => {   // a jagged range
      const n = Math.round(r(4, 7)), tops = Array.from({ length: n }, (_, k) => [(k + r(0.25, 0.75)) / n, r(0.45, 1), r(0.11, 0.2)]);
      return u => Math.max(0.3 * Math.min(1, 7 * u, 7 - 7 * u), ...tops.map(([at, high, wide]) => high * peak(u, at, Math.min(at, wide), Math.min(1 - at, wide), 1.3)));
    },
    r => {   // a table mountain
      const left = r(0.05, 0.2), right = r(0.05, 0.2), tilt = r(-0.35, 0.35);
      return u => Math.min(1, u / left, (1 - u) / right) * (1 + tilt * (u - 0.5));
    },
    r => {   // a volcano
      const at = r(0.35, 0.6), crater = r(0.05, 0.12), deep = r(0.2, 0.5), power = r(1.4, 2.4);
      return u => {
        const rim = peak(at - crater, at, at, 1 - at, power), off = Math.abs(u - at) / crater;
        return off < 1 ? rim * (1 - deep * (1 - off * off)) : peak(u, at, at, 1 - at, power);
      };
    },
    r => {   // a dome
      const lean = r(0.7, 1.4), full = r(0.45, 0.9);
      return u => Math.sin(Math.PI * u ** lean) ** full;
    },
    r => {   // a wall on one side, a long slope on the other
      const at = r(0.06, 0.16), power = r(0.9, 1.7);
      return u => peak(u, at, at, 1 - at, power);
    },
    r => {   // steps
      const at = r(0.3, 0.6), n = Math.round(r(3, 6)), power = r(1, 1.6);
      return u => {
        const h = peak(u, at, at, 1 - at, power) * n, step = Math.floor(h);
        return (step + clamp((h - step) * 4, 0, 1)) / n;
      };
    },
  ];
  // { high(u), hills and bumps = how rough it is, wobble = how much the layers wind }, null = the original
  function formOf(seed) {
    if (seed === ORIGINAL) return null;
    const hash = hashOf(seed);
    let n = 0;
    const r = (from, to) => from + (to - from) * hash(n++, 0, 20), kind = Math.floor(r(0, FORMS.length)), form = FORMS[kind](r);
    const mirrored = r(0, 1) < 0.5;
    return { high: mirrored ? u => form(1 - u) : form, hills: r(0.4, 1.7), hillSize: r(18, 45), bumps: r(0.3, 2), wobble: r(0.6, 2.4) };
  }

  /* Size of the world and height of the mountain in each column. The numbers in CONFIG are those
     of scale 1. shape in the result of createMountain tells two outlines apart. The space for the shop on the left stays the same on every map. */
  function mountainShape({ scale }, own = null) {
    const seed = own ?? C.seed, noise = noiseOf(hashOf(seed)), form = formOf(seed);
    const left = C.mountainLeft, right = left + Math.round((C.mountainRight - left) * scale);
    const peakX = left + Math.round((C.mountainPeakX - left) * scale);
    const W = right + C.worldWidth - C.mountainRight, H = Math.round((C.worldHeight - 12) * scale) + 12;
    const heights = new Int16Array(W), tOf = x => x < peakX ? (x - left) / (peakX - left) : (right - x) / (right - peakX);
    const original = x => C.mountainPeak * scale * slope(tOf(x), 1.9);
    if (form) {
      const u = x => (x + 0.5 - left) / (right - left), most = H - 10 - 14 * scale;
      let rock = 0, factor, power = 1;
      for (let x = left; x < right; x++) rock += original(x);
      // As much rock as in the original. A form that would get too high for that becomes wider.
      for (;; power -= 0.1) {
        let sum = 0, top = 0;
        for (let x = left; x < right; x++) { const h = form.high(u(x)) ** power; sum += h; top = Math.max(top, h); }
        factor = rock / sum;
        if (factor * top <= most || power < 0.35) break;
      }
      for (let x = left; x < right; x++) {
        const edge = Math.sqrt(Math.min(1, 5 * u(x), 5 - 5 * u(x)));
        const h = factor * form.high(u(x)) ** power + 5 + (noise(x / (form.hillSize * scale), 0, 1) - 0.5) * 34 * form.hills * scale * edge + (noise(x / 5, 0, 2) - 0.5) * 7 * form.bumps * edge;
        heights[x] = clamp(Math.round(h), 1, H - 4);
      }
      // The highest point must not be far away on the right, a full jetpack tank has to last until there
      const rockOnly = heights.subarray(left, right);
      if (rockOnly.indexOf(Math.max(...rockOnly)) > 0.6 * rockOnly.length) rockOnly.reverse();
      return { W, H, heights };
    }
    for (let x = left; x < right; x++) {
      const t = tOf(x);
      let h = original(x) + 7 * (1 - Math.exp(-t * 45));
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

    // The layers grow with the mountain, so that every map has the same share of each. In flat or jagged
    // ones the blocks lie less deep, there the layers are thinner.
    const form = formOf(seed);
    let deep = 0;
    if (form) { for (let i = 0; i < W * H; i++) if (origin[i]) deep += depth[i]; }
    const thick = scale * (form ? deep / heights.reduce((a, h) => a + h, 0) / (ORIGINAL_DEPTH * scale) : 1), wobble = 8 * thick * (form ? form.wobble : 1);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!origin[i]) continue;
      const d = depth[i] + (noise(x / (9 * scale), y / (9 * scale), 3) - 0.5) * wobble;
      let l = 0;
      while (l < LAYERS.length - 1 && d >= LAYERS[l + 1].depth * thick) l++;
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

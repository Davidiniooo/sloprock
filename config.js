'use strict';

/* ------------------------------------------------------------------
   All tuning values of the game, used by the server and the browser.
   server/sim.js holds the rules, game.js the display.
   Texts shown to the players are German, everything else is English.
   Open balance.html to see how a change here affects a whole run. In the game, key B changes
   nearly all of them (tuning.js lists which); those changes are kept in the
   tuning.json of the lobby.
   ------------------------------------------------------------------ */

const CONFIG = {
  seed: 7,

  // World (everything in blocks). Sizes are those of the medium map, see MAPS and mountainShape.
  worldWidth: 700,
  worldHeight: 280,       // row where the indestructible ground starts
  mountainLeft: 30,
  mountainRight: 670,
  mountainPeakX: 380,
  mountainPeak: 248,
  snowLine: 165,          // snow above this height
  spawnX: 24,
  shopX: 20.5,            // centre of the shop
  shopRadius: 4,          // a player has to be this close to buy something
  skyLimit: 12,           // how far above the world one can fly

  // Physics
  gravity: 42,            // blocks/s²
  maxFall: 28,            // blocks/s
  climbFactor: 0.6,       // climbing speed = walking speed * climbFactor

  // Laser drill
  laserCharge: 0.5,       // seconds of holding the key until it burns
  laserSum: 0.4,          // seconds of income that are shown as one number
  laserRampLevel: 5,      // from this level on it follows laserRamp instead of its value
  laserColors: ['#08b8d8', '#3d7bff', '#2bff5a', '#a04dff', '#ff3dbe'],   // one per level
  laserRamp: [[0, 0.5], [1, 1], [3, 2], [5, 40]],   // [seconds held, speed compared to the pickaxe], exponential in between

  // Orbital strike: comes from the sky and burns its way through everything down to the ground
  orbitalWidth: 6,        // blocks
  orbitalWidthMax: 12,    // the same on the highest level
  orbitalAngle: 60,       // at most this many degrees away from vertical
  orbitalTop: -6,         // row in which the thin beams meet
  orbitalCharge: 1.4,     // seconds until the beam starts
  orbitalBurn: 3,         // seconds from the sky to the ground, if nothing is in the way
  orbitalRock: 1.5,       // how long rock holds it up, see burnTime
  orbitalHold: 4,         // seconds it stays on the ground, only then the shaking stops
  orbitalFade: 1.5,
  orbitalColor: '#2bff5a',

  // Sky beam: small, hits the player who calls it and goes through everything at once
  beamWidth: 2,
  beamAngle: 50,          // by chance up to this many degrees away from vertical
  beamCharge: 0.5,
  beamBurn: 0.8,
  beamHold: 0.4,
  beamFade: 0.5,

  quake: 14,              // pixels the picture shakes at most (orbital strike, end of the game), 0 = never

  // Chat
  chatLength: 200,        // characters per message
  chatKept: 30,           // messages somebody who joins still gets to see
  voteSeconds: 5,         // from the last vote for a map to the new game
  chatSeconds: 12,        // how long a new message stays visible

  // Names and developer notes
  nameLength: 16,
  noteLength: 2000,

  // Drones
  droneRange: 7,          // blocks a drone flies in the time of one shot
  droneSight: 25,         // blocks around a drone in which it looks for targets

  // Split screen
  splitFlash: 1.1,        // seconds the glow in the player colour lasts

  // Map

  // Income chart
  historyStep: 5,         // seconds per bar
  chartSeconds: 5,        // the open chart draws itself anew this often, so that one can read it in peace
  historyMax: 60,         // at most this many bars

  rateSeconds: 5,         // the income per second is the average of this time, new every second

  // The end: first the effect, then the time-lapse
  finaleSeconds: 9,       // length of the animation after the last block
  replaySeconds: 25,      // length of the time-lapse
  rebuildSeconds: 5,      // how long a new mountain takes to build itself up after the end. Until then the game stands still
  trailStep: 2,           // seconds between two recorded player positions
  trailMax: 1500,         // at most this many, then every second one is dropped

  // Economy
  luckMultiplier: 5,      // a lucky find pays about this many times the normal value,
  luckSpread: 0.5,        // by chance up to this much more or less. Players are not told, decided by the user
  teamRadius: 10,         // distance within which the team bonus applies
};

/* Sizes of the mountain to choose from in a new game. scale = width and height compared to the
   medium one. Changing a scale discards saved mountains. core = hardness of the innermost layer there, compared
   to LAYERS: on the small one people cannot afford as much by then. */
const MAPS = [
  { id: 'small',  name: 'Klein',  scale: 0.431, core: 0.5, info: 'Ein Fünftel so groß' },
  { id: 'medium', name: 'Mittel', scale: 1,     core: 1,   info: 'Der normale Berg' },
  { id: 'large',  name: 'Groß',   scale: 3.229, core: 1,   info: 'Zehnmal so groß' },
];
// The seed players chose for their mountain, null = the one in CONFIG
const seedOf = v => Number.isInteger(v) && v >= 0 && v <= 999999 ? v : null;
const mapOf = id => MAPS.find(m => m.id === id) || MAPS[1];

/* Layers from the outside in. depth = distance to the surface. */
const LAYERS = [
  { name: 'Geröll',   depth: 0,  hp: 3,     value: 1,    color: [143, 163, 179] },
  { name: 'Stein',    depth: 9,  hp: 22,    value: 3,    color: [109, 131, 150] },
  { name: 'Schiefer', depth: 26, hp: 170,   value: 8,    color: [82, 104, 124] },
  { name: 'Granit',   depth: 50, hp: 1500,  value: 22,   color: [60, 80, 99] },
  { name: 'Basalt',   depth: 78, hp: 14000, value: 60,   color: [40, 58, 75] },
  { name: 'Kern',     depth: 108, hp: 140000, value: 170, color: [22, 36, 49] },
];
// The layers as they are on that map
const layersOf = id => LAYERS.map((l, i) => i < LAYERS.length - 1 ? l : { ...l, hp: l.hp * mapOf(id).core });

/* Ores, from common to precious. Each nest in the rock is one kind.
   hp, value: compared to the rock around it, so the same ore pays more further inside.
   chance: how often in each layer, from the outside in, compared to the other ores there.
   All look the same apart from the colour: a small square in the block. */
const ORES = [
  { name: 'Kupfer',  hp: 1.3, value: 6,  chance: [100, 90, 74, 62, 50, 45], color: '#c8703a' },
  { name: 'Smaragd', hp: 1.7, value: 14, chance: [0, 10, 26, 38, 44, 46], color: '#22c76a' },
  { name: 'Diamant', hp: 3,   value: 60, chance: [0, 0, 0, 0, 6, 9], color: '#8af4ff' },
];

const TOOLS = [
  { name: 'Faust',        color: null },
  { name: 'Holzhacke',    color: '#b9c4cc' },
  { name: 'Steinhacke',   color: '#93a5b3' },
  { name: 'Eisenhacke',   color: '#e4ebf0' },
  { name: 'Stahlhacke',   color: '#b4d3e6' },
  { name: 'Titanhacke',   color: '#8fc7ea' },
  { name: 'Diamanthacke', color: '#7fe9ec' },
  { name: 'Plasmahacke',  color: '#ffffff' },
];

/* One entry per place in the game, so this is also the highest number of players.
   Warm colours, apart from the blue of player 3. Eight of them cannot all be told apart by everyone, that is why players
   also carry their number. chart = darker variant for the income chart. */
const PLAYERS = [
  { color: '#ff5a36', chart: '#ea4a2a' },
  { color: '#ffc21a', chart: '#dda000' },
  { color: '#2f7bff', chart: '#3b82f6' },
  { color: '#8a9a1f', chart: '#8a9a1f' },
  { color: '#a8431f', chart: '#a8431f' },
  { color: '#e58a6a', chart: '#e58a6a' },
  { color: '#8c2f62', chart: '#8c2f62' },
  { color: '#a87a2c', chart: '#a87a2c' },
];

/* Everybody can choose a colour for the own character: those of the places, or one of these.
   No two players in the game have the same one, the server sees to that. */
const MORE_COLORS = [
  { color: '#f06ba8', chart: '#e0559a' },
  { color: '#7d56d6', chart: '#7d56d6' },
  { color: '#3c9a4b', chart: '#3c9a4b' },
  { color: '#c9203f', chart: '#c9203f' },
];
const COLORS = [...PLAYERS, ...MORE_COLORS];

/* Income sources in the chart. The order is the stacking order and the index in server/sim.js.
   Neighbouring colours were checked for colour vision deficiencies. */
const SOURCES = [
  ...PLAYERS.map((p, i) => ({ name: `Spieler ${i + 1}`, color: p.chart })),
  { name: 'Drohnen',    color: '#0f97a3' },
  { name: 'Glücksfund', color: '#a071d6' },
];
const FROM_DRONES = PLAYERS.length, FROM_LUCK = FROM_DRONES + 1;

/* ---------- Small helpers, shared by everything ---------- */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------- Number formats ---------- */

// Making a format takes long, using one does not
const FORMATS = [];
const num = (v, d = 1) => (FORMATS[d] ??= new Intl.NumberFormat('de-DE', { maximumFractionDigits: d })).format(v);
const pct = v => num(v * 100, 0) + ' %';
const whole = v => num(v, 0);

function short(n) {
  if (n < 1000) return num(n, n < 10 ? 1 : 0);
  const units = ['K', 'M', 'B', 'T', 'Qa', 'Qi'];
  let u = -1;
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u++; }
  return num(n, n < 100 ? 1 : 0) + ' ' + units[u];
}
function clock(t) {
  t = Math.max(0, Math.round(t));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// Speed of the laser drill of the highest level after holding it for t seconds
function laserPower(t) {
  const ramp = CONFIG.laserRamp, i = ramp.findIndex(([at]) => at > t);
  if (i < 0) return ramp[ramp.length - 1][1];
  const [[t0, a], [t1, b]] = [ramp[i - 1], ramp[i]];
  return a * (b / a) ** ((t - t0) / (t1 - t0));
}

/* Shots from the orbit, each player has their own cooldown for each of them. Both are followed lane by
   lane (one block wide) by the server, which breaks the blocks, and by the browsers, which draw them. */
const ABILITIES = ['orbital', 'beam'];
const shotTimes = kind => {
  const [charge, burn, hold, fade] = ['Charge', 'Burn', 'Hold', 'Fade'].map(k => CONFIG[kind + k]);
  return { charge, burn, hold, fade };
};
// Seconds a block holds up one lane of the orbital strike: grows with every digit of its hardness. Large mountains go faster.
const burnTime = (hp, scale) => CONFIG.orbitalRock / 1000 * Math.max(0, Math.log10(hp) + 1) ** 2 / scale;
function shotLanes(M, { x, y, angle, width }) {
  const lanes = Array.from({ length: Math.ceil(width) }, () => []);
  for (const c of orbitalCells(M, x, y, angle, width)) lanes[c.lane].push(c);
  for (const cells of lanes) cells.sort((a, b) => a.along - b.along);
  return lanes;
}
/* A shot goes through the point x, y. angle = degrees from vertical, positive = it comes
   from the left. "along" is the way on the beam, 0 at that point and growing downwards. */
const orbitalWidthOf = level => level >= upgradeOf('orbital').max ? CONFIG.orbitalWidthMax : CONFIG.orbitalWidth;
function orbitalPath(H, y, angle, width) {
  const a = angle * Math.PI / 180, cos = Math.cos(a);
  return {
    dx: Math.sin(a), dy: cos,
    from: (CONFIG.orbitalTop - y) / cos,
    to: (H - y) / cos + width / 2 * Math.abs(Math.tan(a)),
  };
}
// All cells it burns, row by row: [{ i, along, lane }]
function orbitalCells({ W, H }, x, y, angle, width) {
  const { dx, dy } = orbitalPath(H, y, angle, width), half = width / 2, cells = [];
  for (let row = 0; row < H; row++) {
    const v = row + 0.5 - y, middle = x + v * dx / dy, reach = half / dy + 1;
    for (let col = Math.max(0, Math.floor(middle - reach)); col < W && col <= middle + reach; col++) {
      const u = col + 0.5 - x, side = u * dy - v * dx;
      if (side >= -half && side < half) cells.push({ i: row * W + col, along: u * dx + v * dy, lane: Math.floor(side + half) });
    }
  }
  return cells;
}

/* ---------- Upgrades ----------
   One upgrade = one variable.
   kind, from, step (and limit, the largest value) make up value(level):
     add     from + step * level
     mul     from * step ^ level
     unlock  like add, but 0 on level 0
     fib     from + step * 1, 2, 3, 5, 8, 13 ... (Fibonacci), nothing added on level 0
   show(value, level) is its text.
   Few levels with a big effect each, and a price that is several times that of the level before: one
   saves up for something instead of buying all the time. The editor (key B) shows what the prices lead to.
   Price of the next level = cost * growth^level, rounded to two digits (costAt).
   first, if there is one, is the price of the first level instead.
   needs: [id, level] = locked until that other upgrade has this level, ['', 0] = open from the start.
   at: [column, row] in the skill tree, below TREE. A line connects it to the upgrade in needs.
   icon: SVG path, drawn as a line in a 24 x 24 box.
   perMap: the value grows with maps larger than the medium one, see valueOf.
   The skill tree editor writes into this list (server/config-file.js): one entry each, plain values. */
const TREE = { cols: 8, rows: 7 };
const UPGRADES = [
  // Mining
  { id: 'hitDamage',  group: 'Abbau', name: 'Schlagkraft',     info: 'Grundschaden pro Schlag, vor dem Werkzeug.',
    kind: 'add', from: 1, step: 2, show: v => num(v),            max: 10, cost: 100,  growth: 5,
    needs: ['', 0], at: [3, 2], icon: 'M12 2l2.5 5.7L20.5 6l-2.3 5.8L22 16.5l-6 .2L13.5 22l-3.5-4.6-5.5 2.1L6 13.8 2 9.5l6-.8z' },
  { id: 'toolPower',  group: 'Abbau', name: 'Werkzeug',        info: 'Jede Stufe verdreifacht den Schaden.',
    kind: 'mul', from: 1, step: 3, show: (v, l) => TOOLS[l].name, max: TOOLS.length - 1, cost: 500, growth: 7,
    needs: ['hitDamage', 1], at: [3, 1], icon: 'M4 20L15 9M6 4.5C13 3.5 20.5 11 19.5 18' },
  { id: 'hitRate',    group: 'Abbau', name: 'Schlagtempo',     info: 'Schläge pro Sekunde.',
    kind: 'mul', from: 2, step: 1.375, show: v => num(v) + ' /s',    max: 5, cost: 50,  growth: 17,
    needs: ['toolPower', 1], at: [2, 0], icon: 'M13.5 2L5 13.5h6L10 22l9-12h-6.5z' },
  { id: 'splash',     group: 'Abbau', name: 'Flächenschaden',  info: 'Anteil des Schadens, der die 8 Nachbarblöcke trifft.',
    kind: 'add', from: 0, step: 0.25, show: pct,                    max: 4, cost: 25000, growth: 7,
    needs: ['toolPower', 2], at: [4, 0], icon: 'M9 9h6v6H9zM12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22M4.5 4.5L7 7M17 17l2.5 2.5M19.5 4.5L17 7M7 17l-2.5 2.5' },
  { id: 'laser',      group: 'Abbau', name: 'Laserbohrer',     tap: 'Laserknopf halten', info: 'Leertaste halten (Spieler 2: Enter oder Num 0): brennt geradeaus durch den Stein, beliebig weit. Der Wert ist das Tempo im Vergleich zur Hacke. Mit dem Jetpack könnt ihr dabei fliegen. Jede Stufe hat ihre Farbe. Auf Stufe 5 wird der Strahl 5 Sekunden lang immer stärker.',
    kind: 'unlock', from: 1, step: 0.25, limit: 2, show: (v, l) => l >= CONFIG.laserRampLevel ? `bis × ${num(laserPower(Infinity))}` : v ? '× ' + num(v, 2) : 'keiner', max: 5, cost: 500000, growth: 2.6,
    needs: ['toolPower', 5], at: [3, 0], icon: 'M3 8l5 4-5 4zM8 12h9M20 12h1.5M19 8.5l1.5-1.5M19 15.5l1.5 1.5' },

  { id: 'orbital',    group: 'Abbau', name: 'Orbitalschlag',   tap: 'Knopf Orbitalschlag', info: 'Taste 1: Auf der Karte mit W A S D zielen, mit Q und E drehen, mit der Leertaste feuern. Der Strahl aus dem All ist 6 Blöcke breit, auf der höchsten Stufe 12, und frisst sich durch jedes Gestein bis zum Boden, durch hartes langsamer. Jeder hat seinen eigenen, der Wert ist die Ladezeit.',
    kind: 'unlock', from: 160, step: -40, show: v => v ? num(v, 0) + ' s' : 'keiner', max: 3, cost: 1000000, growth: 5,
    needs: ['toolPower', 4], at: [4, 1], icon: 'M12 2v11M8 2l4 4 4-4M5 13.5l2.5 2M19 13.5l-2.5 2M3 21h18M9 18l3-3 3 3' },
  { id: 'beam',       group: 'Abbau', name: 'Himmelsstrahl',   tap: 'Knopf Himmelsstrahl', info: 'Taste 2 (Spieler 2: Num 2): Ein schmaler Strahl aus dem All trifft genau euch, aus zufälligem Winkel, und schlägt sofort bis zum Boden durch. Euch passiert nichts. Jeder hat seinen eigenen, der Wert ist die Ladezeit.',
    kind: 'unlock', from: 75, step: -15, show: v => v ? num(v, 0) + ' s' : 'keiner', max: 3, cost: 150000, growth: 5,
    needs: ['toolPower', 3], at: [2, 1], icon: 'M15 2L9.5 15M4 21h16M9 15l-3.5 2M9 15l3 3M9 15l-1 5' },

  // Player
  { id: 'moveSpeed',  group: 'Spieler', name: 'Lauftempo',     info: 'Blöcke pro Sekunde. Klettern wird mit schneller.',
    kind: 'add', from: 5, step: 2.1, show: v => num(v) + ' Bl./s', max: 4, cost: 250,  growth: 12,
    needs: ['hitDamage', 1], at: [2, 2], icon: 'M5 5l7 7-7 7M12 5l7 7-7 7' },
  { id: 'jumpHeight', group: 'Spieler', name: 'Sprunghöhe',    info: 'Sprunghöhe in Blöcken.',
    kind: 'add', from: 2.2, step: 1.2, show: v => num(v) + ' Bl.',   max: 4,  cost: 60,  growth: 14,
    needs: ['moveSpeed', 1], at: [1, 2], icon: 'M12 17V3.5M6 9.5l6-6 6 6M5 21h14' },
  { id: 'reach',      group: 'Spieler', name: 'Reichweite',    info: 'So viele Blöcke weit reicht ein Schlag.',
    kind: 'add', from: 1, step: 2, show: v => num(v) + ' Bl.',   max: 2,  cost: 2000, growth: 40,
    needs: ['moveSpeed', 1], at: [1, 3], icon: 'M2 12h20M6.5 7.5L2 12l4.5 4.5M17.5 7.5L22 12l-4.5 4.5' },
  { id: 'jetpack',    group: 'Spieler', name: 'Jetpack',       info: 'Hoch gedrückt halten zum Fliegen. Wert ist das Flugtempo in jede Richtung.',
    kind: 'unlock', from: 8, step: 8, show: v => v ? num(v) + ' Bl./s' : 'keins', max: 2, cost: 6000000, growth: 5,
    needs: ['jumpHeight', 2], at: [0, 2], icon: 'M12 2c3.5 3 4.5 7 4.5 11h-9C7.5 9 8.5 5 12 2zM7.5 10L4 16h4M16.5 10l3.5 6h-4M10 17v4M14 17v4' },
  { id: 'jetTank',    group: 'Spieler', name: 'Jetpack-Tank',  info: 'So viele Sekunden könnt ihr am Stück fliegen. Ganz ausgebaut reicht es vom Shop bis zum Gipfel.',
    kind: 'add', from: 1.5, step: 9.5, show: v => num(v) + ' s', perMap: true, max: 3,  cost: 1000000, growth: 2.5,
    needs: ['jetpack', 1], at: [0, 1], icon: 'M7 7h10v14H7zM10 7V3h4v4M7 14h10' },
  { id: 'jetCharge',  group: 'Spieler', name: 'Tank-Ladezeit', info: 'So viele Sekunden dauert es, bis ein leerer Tank wieder voll ist.',
    kind: 'mul', from: 5, step: 0.65, show: v => num(v) + ' s',     max: 3,  cost: 1000000, growth: 2.5,
    needs: ['jetpack', 1], at: [0, 3], icon: 'M20 12a8 8 0 1 1-2.5-5.8M20 2.5V8h-5.5' },

  // Economy
  { id: 'valueMult',  group: 'Wirtschaft', name: 'Blockwert',  info: 'Multiplikator auf den Wert jedes Blocks.',
    kind: 'add', from: 1, step: 1, show: v => '× ' + num(v, 2),  max: 10, cost: 300,  growth: 4,
    needs: ['hitDamage', 1], at: [4, 2], icon: 'M6.5 4h11L22 10 12 21 2 10zM2 10h20' },
  { id: 'luck',       group: 'Wirtschaft', name: 'Glücksfund', info: 'Chance, dass ein Block viel mehr bringt als sonst.',
    kind: 'add', from: 0, step: 0.05, show: pct,                    max: 3, cost: 4000, growth: 30,
    needs: ['valueMult', 1], at: [5, 1], icon: 'M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7z' },
  { id: 'shopAnywhere', group: 'Wirtschaft', name: 'Shop überall', info: 'Einmal kaufen, danach könnt ihr an jedem Ort kaufen, nicht nur am Stand.',
    kind: 'add', from: 0, step: 1, show: v => v ? 'überall' : 'nur am Stand', max: 1, cost: 250000, growth: 1,
    needs: ['valueMult', 3], at: [5, 2], icon: 'M2.5 9.5L5 4h14l2.5 5.5zM5 9.5V20h14V9.5M10 20v-6h4v6' },
  { id: 'teamBonus',  group: 'Wirtschaft', name: 'Team-Bonus', info: 'Ihr und eure Drohnen baut schneller ab, solange mindestens zwei Spieler nah beieinander sind.',
    kind: 'add', from: 0.1, step: 0.3, show: v => '+ ' + pct(v),     max: 3,  cost: 500,  growth: 60,
    needs: ['valueMult', 1], at: [5, 3], icon: 'M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20c0-4 2.5-6 6-6s6 2 6 6M15.5 4.2a3.5 3.5 0 0 1 0 6.6M17 14.3c3 .6 5 2.5 5 5.7' },

  // Automation
  { id: 'droneCount', group: 'Automatisierung', name: 'Drohnen',        info: 'Drohnen bauen selbstständig ab, von oben, von der Seite und in euren Gängen: jeden Block mit einer freien Seite.',
    kind: 'fib', from: 0, step: 1, show: v => num(v),             max: 11, first: 1000, cost: 100, growth: 2.2,
    needs: ['hitDamage', 2], at: [3, 3], icon: 'M7 11h10v6H7zM12 11V7M3 7h18M9.5 17v3M14.5 17v3' },
  { id: 'dronePower', group: 'Automatisierung', name: 'Drohnenkraft',   info: 'Drohnenschaden als Anteil eures Schlagschadens.',
    kind: 'add', from: 0.2, step: 0.3, show: pct,                    max: 6, cost: 80000, growth: 3,
    needs: ['droneCount', 1], at: [2, 4], icon: 'M7 3h10v5H7zM12 8v7M7 21h10M8 12l4 4.5 4-4.5' },
  { id: 'droneSpeed', group: 'Automatisierung', name: 'Drohnentempo',   info: 'Schüsse pro Sekunde. Der Flug wird mit schneller.',
    kind: 'mul', from: 1, step: 1.4, show: v => num(v) + ' /s',    max: 5, cost: 8000, growth: 9,
    needs: ['droneCount', 1], at: [4, 4], icon: 'M11 10h10v6H11zM16 10V6M11 6h10M2 8h5M1 13h6M3 18h5' },
  { id: 'droneSense', group: 'Automatisierung', name: 'Zielsuche',      info: 'So viele eurer Drohnen nehmen immer den Block in der Umgebung, der am meisten einbringt.',
    kind: 'add', from: 0, step: 0.5, show: pct,                    max: 2,  cost: 40000, growth: 15,
    needs: ['droneCount', 1], at: [3, 4], icon: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 2v6M12 16v6M2 12h6M16 12h6' },
];

// 0, 1, 2, 3, 5, 8, 13 ...
function fibonacci(l) {
  let now = 0, next = 1;
  for (let n = 0; n < l; n++) [now, next] = [next, n ? now + next : 2];
  return now;
}
const KINDS = {
  add: (u, l) => u.from + u.step * l,
  mul: (u, l) => u.from * u.step ** l,
  unlock: (u, l) => l && u.from + u.step * l,
  fib: (u, l) => u.from + u.step * fibonacci(l),
};
const upgradeValue = (u, l) => Math.min(u.limit ?? Infinity, KINDS[u.kind](u, l));
for (const u of UPGRADES) u.value = l => upgradeValue(u, l);

const upgradeOf = id => UPGRADES.find(u => u.id === id);
// The upgrade that u needs, undefined = none
const neededBy = u => upgradeOf(u.needs[0]);
// Lines in the skill tree are curves with this middle point, in cells. They are straight, unless
// another upgrade is in the way: then it would look as if the line came from that one.
function bendOf([x0, y0], [x1, y1], others) {
  const dx = x1 - x0, dy = y1 - y0, far = Math.hypot(dx, dy) || 1;
  const blocked = others.some(([x, y]) => {
    const along = ((x - x0) * dx + (y - y0) * dy) / far, aside = Math.abs((x - x0) * dy - (y - y0) * dx) / far;
    return along > 0.3 && along < far - 0.3 && aside < 0.3;
  });
  const out = blocked ? 1.05 : 0;   // the curve itself goes half as far
  return [(x0 + x1) / 2 + dy / far * out, (y0 + y1) / 2 - dx / far * out];
}
const isUnlocked = (u, level) => level[u.id] > 0 || !u.needs[0] || level[u.needs[0]] >= u.needs[1];

// Current value of upgrade u at level l on the map being played (mountain.js)
const valueOf = (u, l) => u.value(l) * (u.perMap ? Math.max(1, MOUNTAIN.scale) : 1);

// droneSense = share of the drones that look for the best block: the first ones, this many
const seekersOf = (share, drones) => Math.ceil(share * drones - 1e-9);

// Price of the level after level l
function costAt(u, l) {
  if (l === 0 && u.first !== undefined) return u.first;
  const price = u.cost * u.growth ** l, digit = 10 ** Math.max(0, Math.floor(Math.log10(price)) - 1);
  return Math.round(price / digit) * digit;
}

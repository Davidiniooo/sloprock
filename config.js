'use strict';

/* ------------------------------------------------------------------
   All tuning values of the game, used by the server and the browser.
   server/sim.js holds the rules, game.js the display.
   Texts shown to the players are German, everything else is English.
   Open balance.html to see how a change here affects a whole run. In the game, key B changes
   nearly all of them (tuning.js lists which); those changes are kept in data/tuning.json.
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

  // Orbital strike: comes from the sky and burns through everything down to the ground
  orbitalWidth: 6,        // blocks
  orbitalWidthMax: 12,    // the same on the highest level
  orbitalAngle: 60,       // at most this many degrees away from vertical
  orbitalTop: -6,         // row in which the thin beams meet
  orbitalCharge: 1.4,     // seconds until the beam starts
  orbitalBurn: 3,         // seconds from the sky to the ground
  orbitalHold: 4,         // seconds it stays on the ground, only then the shaking stops
  orbitalFade: 1.5,
  orbitalColor: '#2bff5a',
  quake: 14,              // pixels the picture shakes at most (orbital strike, end of the game), 0 = never

  // Automation and bonuses, see ARMS for the weapons
  mortarX: 27.5,          // where the mortar stands
  moleSpeed: 6,           // blocks/s a drill worm crawls where nothing is in its way
  molePower: 3,           // damage compared to a hit of the players, on 3 x 3 blocks
  moleSight: 30,          // blocks around it in which it looks for ore
  rushTime: 8,            // seconds of mining until the rush is complete
  rushFade: 2.5,          // seconds without mining until it is gone
  nestMax: 60,            // blocks one vein takes at most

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
  droneStep: 3,           // seekers dig a column at most this many blocks below its neighbours

  // Split screen
  splitFlash: 1.1,        // seconds the glow in the player colour lasts

  // Map
  mapMaxBlock: 24,        // closest zoom: pixels per block

  // Income chart
  historyStep: 5,         // seconds per bar. The recent ones move on five times in that time
  historyMax: 60,         // at most this many bars

  rateSeconds: 5,         // the income per second is the average of this time, new every second

  // The end: first the effect, then the time-lapse
  finaleSeconds: 9,       // from the last block to the time-lapse
  replaySeconds: 25,      // how long it plays
  trailStep: 2,           // seconds between two recorded player positions
  trailMax: 1500,         // at most this many, then every second one is dropped

  // Economy
  luckMultiplier: 5,      // a lucky find pays this many times the normal value
  teamRadius: 10,         // distance within which the team bonus applies
};

/* Sizes of the mountain to choose from in a new game. scale = width and height compared to the
   medium one. Changing a scale discards saved mountains. */
const MAPS = [
  { id: 'small',  name: 'Klein',  scale: 0.431, info: 'Ein Fünftel so groß' },
  { id: 'medium', name: 'Mittel', scale: 1,     info: 'Der normale Berg' },
  { id: 'large',  name: 'Groß',   scale: 3.229, info: 'Zehnmal so groß' },
];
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
  { name: 'Automatik',  color: '#0f97a3' },
  { name: 'Glücksfund', color: '#a071d6' },
];
const FROM_DRONES = PLAYERS.length, FROM_LUCK = FROM_DRONES + 1;

/* ---------- Number formats ---------- */

const num = (v, d = 1) => v.toLocaleString('de-DE', { maximumFractionDigits: d });
const pct = v => num(v * 100, 0) + ' %';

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

/* The orbital strike goes through the point x, y. angle = degrees from vertical, positive = it comes
   from the left. "along" is the way on the beam, 0 at that point and growing downwards. */
const orbitalWidthOf = level => level >= UPGRADES.find(u => u.id === 'orbital').max ? CONFIG.orbitalWidthMax : CONFIG.orbitalWidth;
function orbitalPath(H, y, angle, width) {
  const a = angle * Math.PI / 180, cos = Math.cos(a);
  return {
    dx: Math.sin(a), dy: cos,
    from: (CONFIG.orbitalTop - y) / cos,
    to: (H - y) / cos + width / 2 * Math.abs(Math.tan(a)),
  };
}
// All cells it burns, in the order in which it reaches them: [{ i, along }]
function orbitalCells({ W, H }, x, y, angle, width) {
  const { dx, dy } = orbitalPath(H, y, angle, width), half = width / 2, cells = [];
  for (let row = 0; row < H; row++) {
    const v = row + 0.5 - y, middle = x + v * dx / dy, reach = half / dy + 1;
    for (let col = Math.max(0, Math.floor(middle - reach)); col < W && col <= middle + reach; col++) {
      const u = col + 0.5 - x, side = u * dy - v * dx;
      if (side >= -half && side < half) cells.push({ i: row * W + col, along: u * dx + v * dy });
    }
  }
  return cells.sort((a, b) => a.along - b.along);
}

/* ---------- Arsenal ----------
   The weapons apart from the orbital strike (that one is in CONFIG). arsenal.js says what they hit.
   size = radius in blocks on level 1, grow = more of it per level. power = damage compared to a hit of the players, without it everything breaks.
   delay = seconds until it hits, time = how long it goes on. shake: 0 to 1. The value of the upgrade is the loading time. */
const ARMS = {
  dynamite:  { size: 2.5, grow: 0.5, power: 12, delay: 1.5, shake: 0.35, color: '#6fe0e4' },
  bunker:    { size: 5, grow: 1, delay: 1.3, shake: 0.9, color: '#6fe0e4' },
  frost:     { size: 14, grow: 3, power: 0.85, delay: 1, shake: 0.25, color: '#8fdcff' },                        // power = share of the hardness that is lost
  meteor:    { size: 3.5, grow: 0.5, power: 25, pay: 3, delay: 1, time: 6, count: 20, more: 5, width: 90, shake: 0.4, color: '#a9c7ff' },   // width = of the strip
  bolt:      { size: 14, grow: 0, delay: 0.5, time: 0.04, count: 30, more: 15, shake: 0.3, color: '#4f7dff' },   // size = how far it jumps, time = per jump
  blackhole: { size: 10, grow: 2, pay: 2, delay: 0.8, time: 5, shake: 0.35, color: '#a071d6' },                  // pay = value of the blocks in it
  saw:       { size: 3, grow: 1, delay: 0.8, time: 7, shake: 0.4, color: '#a9bac6' },                             // size = height of the cut
  mortar:    { size: 2.2, grow: 0.3, power: 8, delay: 1.6, shake: 0, color: '#6fe0e4' },
  satellite: { size: 16, grow: 0, power: 15, delay: 0.4, width: 2, every: 8, speed: 5, shake: 0, color: '#6fe0e4' },   // size = depth of the shaft, every = seconds between two shots
};

/* ---------- Upgrades ----------
   One upgrade = one variable.
   kind, from, step (and limit, the largest value) make up value(level):
     add     from + step * level
     mul     from * step ^ level
     unlock  like add, but 0 on level 0
   show(value, level) is its text.
   The prices are tuned so that a whole mountain roughly pays for every level there is.
   Price of the next level = cost * growth^level, rounded to two digits (costAt).
   needs: [id, level] = locked until that other upgrade has this level.
   at: [column, row] in the skill tree. A line connects it to the upgrade in needs.
   icon: SVG path, drawn as a line in a 24 x 24 box.
   perMap: the value grows with maps larger than the medium one, see valueOf. */
const UPGRADES = [
  // Mining
  { id: 'hitDamage',  group: 'Abbau', name: 'Schlagkraft',     info: 'Grundschaden pro Schlag, vor dem Werkzeug.',
    kind: 'add', from: 1, step: 0.5, show: v => num(v),            max: 40, cost: 10,  growth: 1.42,
    at: [3, 2], icon: 'M12 2l2.5 5.7L20.5 6l-2.3 5.8L22 16.5l-6 .2L13.5 22l-3.5-4.6-5.5 2.1L6 13.8 2 9.5l6-.8z' },
  { id: 'toolPower',  group: 'Abbau', name: 'Werkzeug',        info: 'Jede Stufe verdreifacht den Schaden.',
    kind: 'mul', from: 1, step: 3, show: (v, l) => TOOLS[l].name, max: TOOLS.length - 1, cost: 100, growth: 6.8,
    needs: ['hitDamage', 2], at: [3, 1], icon: 'M4 20L15 9M6 4.5C13 3.5 20.5 11 19.5 18' },
  { id: 'hitRate',    group: 'Abbau', name: 'Schlagtempo',     info: 'Schläge pro Sekunde.',
    kind: 'mul', from: 2, step: 1.12, show: v => num(v) + ' /s',    max: 14, cost: 40,  growth: 2.6,
    needs: ['toolPower', 1], at: [2, 0], icon: 'M13.5 2L5 13.5h6L10 22l9-12h-6.5z' },
  { id: 'splash',     group: 'Abbau', name: 'Flächenschaden',  info: 'Anteil des Schadens, der die 8 Nachbarblöcke trifft.',
    kind: 'add', from: 0, step: 0.1, show: pct,                    max: 10, cost: 2500, growth: 2.5,
    needs: ['toolPower', 2], at: [4, 0], icon: 'M9 9h6v6H9zM12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22M4.5 4.5L7 7M17 17l2.5 2.5M19.5 4.5L17 7M7 17l-2.5 2.5' },
  { id: 'laser',      group: 'Abbau', name: 'Laserbohrer',     info: 'Leertaste halten (Spieler 2: Enter oder Num 0): brennt geradeaus durch den Stein, beliebig weit. Der Wert ist das Tempo im Vergleich zur Hacke. Mit dem Jetpack könnt ihr dabei fliegen. Jede Stufe hat ihre Farbe. Auf Stufe 5 wird der Strahl 5 Sekunden lang immer stärker.',
    kind: 'unlock', from: 1, step: 0.25, limit: 2, show: (v, l) => l >= CONFIG.laserRampLevel ? `bis × ${num(laserPower(Infinity))}` : v ? '× ' + num(v, 2) : 'keiner', max: 5, cost: 400000, growth: 2.2,
    needs: ['toolPower', 5], at: [3, 0], icon: 'M3 8l5 4-5 4zM8 12h9M20 12h1.5M19 8.5l1.5-1.5M19 15.5l1.5 1.5' },

  { id: 'orbital',    group: 'Abbau', name: 'Orbitalschlag',   info: 'Taste 1: Ziel und Winkel auf der Karte wählen und feuern. Der Strahl aus dem All ist 6 Blöcke breit, auf der höchsten Stufe 12, und brennt durch jedes Gestein bis zum Boden. Ihr teilt ihn euch, der Wert ist die Ladezeit.',
    kind: 'unlock', from: 140, step: -20, show: v => v ? num(v, 0) + ' s' : 'keiner', max: 5, cost: 1000000, growth: 2,
    needs: ['toolPower', 4], at: [4, 1], icon: 'M12 2v11M8 2l4 4 4-4M5 13.5l2.5 2M19 13.5l-2.5 2M3 21h18M9 18l3-3 3 3' },

  // Player
  { id: 'moveSpeed',  group: 'Spieler', name: 'Lauftempo',     info: 'Blöcke pro Sekunde. Klettern wird mit schneller.',
    kind: 'add', from: 5, step: 0.7, show: v => num(v) + ' Bl./s', max: 12, cost: 25,  growth: 2.6,
    needs: ['hitDamage', 1], at: [2, 2], icon: 'M5 5l7 7-7 7M12 5l7 7-7 7' },
  { id: 'jumpHeight', group: 'Spieler', name: 'Sprunghöhe',    info: 'Sprunghöhe in Blöcken.',
    kind: 'add', from: 2.2, step: 0.6, show: v => num(v) + ' Bl.',   max: 8,  cost: 40,  growth: 3.5,
    needs: ['moveSpeed', 1], at: [1, 2], icon: 'M12 17V3.5M6 9.5l6-6 6 6M5 21h14' },
  { id: 'reach',      group: 'Spieler', name: 'Reichweite',    info: 'So viele Blöcke weit reicht ein Schlag.',
    kind: 'add', from: 1, step: 1, show: v => num(v) + ' Bl.',   max: 4,  cost: 200, growth: 12,
    needs: ['moveSpeed', 2], at: [1, 3], icon: 'M2 12h20M6.5 7.5L2 12l4.5 4.5M17.5 7.5L22 12l-4.5 4.5' },
  { id: 'jetpack',    group: 'Spieler', name: 'Jetpack',       info: 'Hoch gedrückt halten zum Fliegen. Wert ist das Flugtempo in jede Richtung.',
    kind: 'unlock', from: 8, step: 4, show: v => v ? num(v) + ' Bl./s' : 'keins', max: 4, cost: 5000000, growth: 1.7,
    needs: ['jumpHeight', 4], at: [0, 2], icon: 'M12 2c3.5 3 4.5 7 4.5 11h-9C7.5 9 8.5 5 12 2zM7.5 10L4 16h4M16.5 10l3.5 6h-4M10 17v4M14 17v4' },
  { id: 'jetTank',    group: 'Spieler', name: 'Jetpack-Tank',  info: 'So viele Sekunden könnt ihr am Stück fliegen. Ganz ausgebaut reicht es vom Shop bis zum Gipfel.',
    kind: 'add', from: 1.5, step: 3.5, show: v => num(v) + ' s', perMap: true, max: 8,  cost: 500000, growth: 1.3,
    needs: ['jetpack', 1], at: [0, 1], icon: 'M7 7h10v14H7zM10 7V3h4v4M7 14h10' },
  { id: 'jetCharge',  group: 'Spieler', name: 'Tank-Ladezeit', info: 'So viele Sekunden dauert es, bis ein leerer Tank wieder voll ist.',
    kind: 'mul', from: 5, step: 0.85, show: v => num(v) + ' s',     max: 8,  cost: 500000, growth: 1.3,
    needs: ['jetpack', 1], at: [0, 3], icon: 'M20 12a8 8 0 1 1-2.5-5.8M20 2.5V8h-5.5' },

  // Economy
  { id: 'valueMult',  group: 'Wirtschaft', name: 'Blockwert',  info: 'Multiplikator auf den Wert jedes Blocks.',
    kind: 'add', from: 1, step: 0.25, show: v => '× ' + num(v, 2),  max: 40, cost: 50,  growth: 1.37,
    needs: ['hitDamage', 1], at: [4, 2], icon: 'M6.5 4h11L22 10 12 21 2 10zM2 10h20' },
  { id: 'luck',       group: 'Wirtschaft', name: 'Glücksfund', info: 'Chance, dass ein Block das Fünffache bringt.',
    kind: 'add', from: 0, step: 0.03, show: pct,                    max: 10, cost: 150, growth: 3.3,
    needs: ['valueMult', 3], at: [5, 1], icon: 'M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7z' },
  { id: 'shopAnywhere', group: 'Wirtschaft', name: 'Shop überall', info: 'Einmal kaufen, danach könnt ihr an jedem Ort kaufen, nicht nur am Stand.',
    kind: 'add', from: 0, step: 1, show: v => v ? 'überall' : 'nur am Stand', max: 1, cost: 1000000, growth: 1,
    needs: ['valueMult', 10], at: [5, 2], icon: 'M2.5 9.5L5 4h14l2.5 5.5zM5 9.5V20h14V9.5M10 20v-6h4v6' },
  { id: 'teamBonus',  group: 'Wirtschaft', name: 'Team-Bonus', info: 'Ihr und eure Drohnen baut schneller ab, solange mindestens zwei Spieler nah beieinander sind.',
    kind: 'add', from: 0.1, step: 0.1, show: v => '+ ' + pct(v),     max: 9,  cost: 100,  growth: 3.8,
    needs: ['valueMult', 2], at: [5, 3], icon: 'M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20c0-4 2.5-6 6-6s6 2 6 6M15.5 4.2a3.5 3.5 0 0 1 0 6.6M17 14.3c3 .6 5 2.5 5 5.7' },

  // Arsenal. The value of a weapon is its loading time.
  { id: 'dynamite',   group: 'Arsenal', name: 'Dynamit',       info: 'Taste Q (Spieler 2: Num , oder rechte Umschalttaste) legt eine Stange ab, die kurz darauf einen Krater sprengt. Jeder hat seine eigene. Mit jeder Stufe wird der Krater größer.',
    kind: 'unlock', from: 14, step: -2, show: v => v ? num(v) + ' s' : 'keins', max: 5, cost: 400, growth: 3.2,
    needs: ['toolPower', 1], at: [2, 1], icon: 'M6 10h9v11H6zM10.5 10V6.500c0-2 1.5-3 4-3M17.5 3l2-1M18 5.500h2.5' },
  { id: 'bunker',     group: 'Arsenal', name: 'Bunkerbrecher', info: 'Taste 2: Die Rakete explodiert erst tief im Berg, genau an dem Punkt, den ihr auf der Karte wählt, und zerstört dort jedes Gestein. Mit jeder Stufe wird die Explosion größer.',
    kind: 'unlock', from: 75, step: -9, show: v => v ? num(v, 0) + ' s' : 'keiner', max: 5, cost: 40000, growth: 2.6,
    needs: ['dynamite', 3], at: [1, 1], icon: 'M12 22c-3-3-4-6-4-10h8c0 4-1 7-4 10zM8 12V5l4-3 4 3v7M8 9H4l4-4M16 9h4l-4-4' },
  { id: 'frost',      group: 'Arsenal', name: 'Kältebombe',    info: 'Taste 3: Macht Gestein in einem großen Kreis spröde. Es bricht nicht, verliert aber 85 % seiner Härte. Gut vor allem, was danach kommt.',
    kind: 'unlock', from: 110, step: -12, show: v => v ? num(v, 0) + ' s' : 'keine', max: 5, cost: 120000, growth: 2.4,
    needs: ['bunker', 1], at: [0, 0], icon: 'M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17M9 3.500l3 3 3-3M9 20.500l3-3 3 3' },
  { id: 'meteor',     group: 'Arsenal', name: 'Meteore',       info: 'Taste 4: Ein Schauer aus Meteoriten geht auf einem breiten Streifen nieder, jeder schlägt einen Krater. Was sie zerstören, zahlt dreifach. Mit jeder Stufe werden es mehr und größere.',
    kind: 'unlock', from: 150, step: -18, show: v => v ? num(v, 0) + ' s' : 'keine', max: 5, cost: 60000, growth: 2.4,
    needs: ['splash', 2], at: [5, 0], icon: 'M8.5 21a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM13 10l8-8M15 15l6-6M8 7.500l5-5' },
  { id: 'bolt',       group: 'Arsenal', name: 'Kettenblitz',   info: 'Taste 5: Springt von Erz zu Erz und holt nur die heraus, egal wie hart. Mit jeder Stufe springt er weiter.',
    kind: 'unlock', from: 130, step: -16, show: v => v ? num(v, 0) + ' s' : 'keiner', max: 5, cost: 300000, growth: 2.3,
    needs: ['meteor', 1], at: [6, 0], icon: 'M4 2.500l5 6-3 2 6 5-2 2 5 4M9 8.500l6-3 5 4M12 15.500l8-1' },
  { id: 'blackhole',  group: 'Arsenal', name: 'Schwarzes Loch', info: 'Taste 6: Verschluckt alles in einem Kreis, von innen nach außen. Jeder Block darin zahlt doppelt.',
    kind: 'unlock', from: 200, step: -24, show: v => v ? num(v, 0) + ' s' : 'keins', max: 5, cost: 1200000, growth: 1.9,
    needs: ['vein', 2], at: [6, 2], icon: 'M12 15.500a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 14c4 5.5 17 5.5 20-2M22 10C18 4.5 5 4.5 2 12' },
  { id: 'saw',        group: 'Arsenal', name: 'Riesensäge',    info: 'Taste 7: Schneidet auf der gewählten Höhe von links nach rechts durch den ganzen Berg. Mit jeder Stufe wird der Schnitt höher.',
    kind: 'unlock', from: 260, step: -32, show: v => v ? num(v, 0) + ' s' : 'keine', max: 5, cost: 1000000, growth: 1.8,
    needs: ['satellite', 1], at: [6, 4], icon: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM12 13.500a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12 5l2.5-3M19 12l3 2.500M12 19l-2.5 3M5 12l-3-2.5' },
  { id: 'cooling',    group: 'Arsenal', name: 'Kühlung',       info: 'Alle Waffen auf den Tasten 1 bis 7 laden schneller.',
    kind: 'mul', from: 1, step: 0.9, show: v => '− ' + pct(1 - v),  max: 5, cost: 800000, growth: 1.9,
    needs: ['blackhole', 1], at: [6, 3], icon: 'M10 13.500V5a2 2 0 0 1 4 0v8.500a4.5 4.5 0 1 1-4 0zM12 17V9M18 5h3M18 9h3' },
  { id: 'rush',       group: 'Abbau', name: 'Rausch',          info: 'Wer ohne Pause abbaut, wird 8 Sekunden lang immer schneller. Der Wert ist das zusätzliche Tempo am Ende. Gilt auch für den Laserbohrer.',
    kind: 'add', from: 0, step: 0.1, show: v => '+ ' + pct(v),       max: 8, cost: 3000, growth: 2.2,
    needs: ['hitRate', 2], at: [1, 0], icon: 'M3 17.500l5-5 4 3 8-9M14 6.500h6v6' },
  { id: 'vein',       group: 'Wirtschaft', name: 'Aderbruch',  info: 'Chance, dass ein Erz sein ganzes Nest mitreißt.',
    kind: 'add', from: 0, step: 0.1, show: pct,                    max: 5, cost: 5000, growth: 4,
    needs: ['luck', 2], at: [6, 1], icon: 'M12 3l4 4-4 4-4-4zM6 12l3.5 3.500L6 19l-3.5-3.500zM18 12l3.5 3.500L18 19l-3.5-3.500z' },

  // Automation
  { id: 'droneCount', group: 'Automatisierung', name: 'Drohnen',        info: 'Drohnen tragen den Berg selbstständig von oben ab.',
    kind: 'add', from: 0, step: 1, show: v => num(v),            max: 150, cost: 200, growth: 1.062,
    needs: ['hitDamage', 5], at: [3, 3], icon: 'M7 11h10v6H7zM12 11V7M3 7h18M9.5 17v3M14.5 17v3' },
  { id: 'dronePower', group: 'Automatisierung', name: 'Drohnenkraft',   info: 'Drohnenschaden als Anteil eures Schlagschadens.',
    kind: 'add', from: 0.2, step: 0.1, show: pct,                    max: 18, cost: 5000, growth: 1.5,
    needs: ['droneCount', 1], at: [2, 4], icon: 'M7 3h10v5H7zM12 8v7M7 21h10M8 12l4 4.5 4-4.5' },
  { id: 'droneSpeed', group: 'Automatisierung', name: 'Drohnentempo',   info: 'Schüsse pro Sekunde. Der Flug wird mit schneller.',
    kind: 'mul', from: 1, step: 1.15, show: v => num(v) + ' /s',    max: 12, cost: 300, growth: 2.6,
    needs: ['droneCount', 1], at: [4, 4], icon: 'M11 10h10v6H11zM16 10V6M11 6h10M2 8h5M1 13h6M3 18h5' },
  { id: 'droneSense', group: 'Automatisierung', name: 'Zielsuche',      info: 'So viele eurer Drohnen nehmen immer den Block in der Umgebung, der am meisten einbringt.',
    kind: 'add', from: 0, step: 0.2, show: pct,                    max: 5,  cost: 10000, growth: 6,
    needs: ['droneCount', 3], at: [3, 4], icon: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 2v6M12 16v6M2 12h6M16 12h6' },
  { id: 'mole',       group: 'Automatisierung', name: 'Bohrwürmer',     info: 'Fressen sich im Inneren des Bergs von Erz zu Erz und lassen Tunnel zurück.',
    kind: 'add', from: 0, step: 1, show: v => num(v),            max: 5, cost: 8000, growth: 5,
    needs: ['droneCount', 5], at: [2, 3], icon: 'M2 16.5c4.5 0 4.5-8 8.5-8s3 6 6.5 6M17 11l5 3.5-5 3.5zM2 13v7' },
  { id: 'mortar',     group: 'Automatisierung', name: 'Mörser',         info: 'Steht am Fuß des Bergs und schießt von selbst auf Stellen, die sich lohnen. Der Wert sind die Schüsse pro Minute.',
    kind: 'unlock', from: 6, step: 6, show: v => v ? num(v) + ' /min' : 'keiner', max: 6, cost: 3000, growth: 4,
    needs: ['droneCount', 3], at: [4, 3], icon: 'M3 21h15M6 21l2-5M14 21l-2-5M6 14.5L14.5 6l3.5 3.5L9.5 18zM19 5l2-2' },
  { id: 'satellite',  group: 'Automatisierung', name: 'Satelliten',     info: 'Fliegen über dem Berg hin und her und brennen alle 8 Sekunden einen Schacht hinein.',
    kind: 'add', from: 0, step: 1, show: v => num(v),            max: 4, cost: 100000, growth: 4,
    needs: ['droneSpeed', 3], at: [5, 4], icon: 'M9 8h6v6H9zM2 9h7M2 13h7M2 9v4M15 9h7M15 13h7M22 9v4M12 14v7' },
  { id: 'nano',       group: 'Automatisierung', name: 'Nanobots',       info: 'Chance, dass ein Block beim Zerbrechen einen Nachbarn mitreißt, und der vielleicht den nächsten.',
    kind: 'add', from: 0, step: 0.05, show: pct,                   max: 5, cost: 50000, growth: 4,
    needs: ['dronePower', 3], at: [1, 4], icon: 'M5 5h4v4H5zM15 4h5v5h-5zM4 15h5v5H4zM14 14h4v4h-4zM9 7h6M7 9v6M9 17h5M17 9v5' },
];

const KINDS = {
  add: (u, l) => u.from + u.step * l,
  mul: (u, l) => u.from * u.step ** l,
  unlock: (u, l) => l && u.from + u.step * l,
};
const upgradeValue = (u, l) => Math.min(u.limit ?? Infinity, KINDS[u.kind](u, l));
for (const u of UPGRADES) u.value = l => upgradeValue(u, l);

// Current value of upgrade u at level l on the map being played (mountain.js)
const valueOf = (u, l) => u.value(l) * (u.perMap ? Math.max(1, MOUNTAIN.scale) : 1);

// Price of the level after level l
function costAt(u, l) {
  const price = u.cost * u.growth ** l, digit = 10 ** Math.max(0, Math.floor(Math.log10(price)) - 1);
  return Math.round(price / digit) * digit;
}

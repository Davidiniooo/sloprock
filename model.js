'use strict';

/* ------------------------------------------------------------------
   Model: how fast do blocks break and money come in, for given levels?
   Uses the same config.js and mountain.js as the game, so it never goes stale.
   Shared by balance.html and the editor in the game (balance-worker.js).
   createModel() takes the values and the mountain as they are at that moment.
   ------------------------------------------------------------------ */

const MODEL_GUESS = {
  SPLASH_TARGETS: 4,    // of the 8 neighbours, on average this many are still solid rock
  DRONE_FLIGHT: 0.4,    // flying to the next block costs a drone this many shots (measured over a whole mountain)
  SEEKER_FLIGHT: 0.7,   // the same for seekers, which fly further because they ignore the way
};

// Upgrades the model knows about. The others only save ways, or depend on how one plays.
const PAYING = ['hitDamage', 'toolPower', 'hitRate', 'splash', 'laser', 'moveSpeed', 'valueMult', 'luck', 'teamBonus', 'droneCount', 'dronePower', 'droneSpeed', 'droneSense', 'rush', 'nano'];

function createModel() {
  const { SPLASH_TARGETS, DRONE_FLIGHT, SEEKER_FLIGHT } = MODEL_GUESS;
  const layers = LAYERS.map(l => ({ ...l, count: 0, ores: ORES.map(() => 0) }));
  MOUNTAIN.origin.forEach((o, i) => {
    if (!o) return;
    layers[o - 1].count++;
    if (MOUNTAIN.ore[i]) layers[o - 1].ores[MOUNTAIN.ore[i] - 1]++;
  });
  for (const l of layers) {
    l.oreShare = l.ores.reduce((a, n) => a + n, 0) / l.count;
    // What the layer consists of: plain rock and each ore, with its share
    l.kinds = [{ share: 1 - l.oreShare, hp: l.hp, value: l.value }, ...ORES.map((o, k) => ({ share: l.ores[k] / l.count, hp: l.hp * o.hp, value: l.value * o.value }))].filter(k => k.share);
    l.meanValue = l.kinds.reduce((a, k) => a + k.share * k.value, 0);
    l.totalValue = l.count * l.meanValue;
  }

  const hits = (hp, power) => Math.ceil(hp / power - 1e-9);
  const statsOf = level => Object.fromEntries(UPGRADES.map(u => [u.id, valueOf(u, level[u.id])]));
  const noLevels = () => Object.fromEntries(UPGRADES.map(u => [u.id, 0]));
  const powerOf = S => S.hitDamage * S.toolPower;
  const multOf = S => S.valueMult * (1 + S.luck * (CONFIG.luckMultiplier - 1));
  // The team bonus makes hits, laser and drones faster. The rates below take what this returns.
  // Somebody who never stops always has the whole rush.
  const inTeam = (plain, players) => {
    const S = !plain.rush ? plain : { ...plain, ...(plain.laser ? { laser: plain.laser * (1 + plain.rush) } : { hitRate: plain.hitRate * (1 + plain.rush) }) };
    if (players < 2 || !S.teamBonus) return S;
    const f = 1 + S.teamBonus;
    return { ...S, droneSpeed: S.droneSpeed * f, ...(S.laser ? { laser: S.laser * f } : { hitRate: S.hitRate * f }) };
  };

  // Average over plain and ore blocks of a layer. rate(hp) = blocks per second.
  const mean = (l, rate) => 1 / l.kinds.reduce((a, k) => a + k.share / rate(k.hp), 0);

  // Blocks per second of one player who never stops
  const playerRate = (S, l) => mean(l, hp => {
    const power = powerOf(S);
    const perHit = 1 / hits(hp, power) + (S.splash ? SPLASH_TARGETS / hits(hp, power * S.splash) : 0);
    return Math.min(S.hitRate * perHit, S.moveSpeed * (S.splash ? 3 : 1)) * Math.max(1, S.laser);   // the laser drill is that much faster
  });
  // Blocks per second of all drones together
  const droneRate = (S, l, flight = DRONE_FLIGHT) => S.droneCount
    ? mean(l, hp => S.droneCount * S.droneSpeed / (hits(hp, powerOf(S) * S.dronePower) + flight)) : 0;

  /* Who works where: players take the layer that pays best per second. Drones take the
     outermost layer that is left. With droneSense that share of them digs pits down to
     the layer that pays best per shot, so it breaks as many blocks in each layer on the way. Returns rates per layer and the income. */
  function work(plain, left, { players, pace }) {
    const S = inTeam(plain, players), mult = multOf(S), rates = layers.map(() => 0);
    const outer = left.findIndex(n => n > 0);
    const seekers = S.droneCount ? Math.ceil(S.droneSense * S.droneCount - 1e-9) / S.droneCount : 0;
    let best = -1, most = 0;
    layers.forEach((l, i) => {
      const pay = left[i] > 0 ? playerRate(S, l) * l.meanValue : 0;
      if (pay > most) { most = pay; best = i; }
    });
    if (outer < 0) return { rates, income: 0, best, outer };
    rates[best] += players * pace * playerRate(S, layers[best]);
    rates[outer] += (1 - seekers) * droneRate(S, layers[outer]);
    if (seekers) {
      const pay = layers.map((l, i) => left[i] > 0 ? droneRate(S, l, 0) * l.meanValue : 0), deepest = pay.indexOf(Math.max(...pay));
      const pit = layers.map((l, i) => i).filter(i => i <= deepest && left[i] > 0);
      const each = seekers / pit.reduce((a, i) => a + 1 / droneRate(S, layers[i], SEEKER_FLIGHT), 0);
      for (const i of pit) rates[i] += each;
    }
    // Nanobots: every block takes a neighbour with it now and then, and that one the next
    if (S.nano) rates.forEach((r, i) => { rates[i] = r / (1 - S.nano); });
    return { rates, best, outer, income: rates.reduce((a, r, i) => a + r * layers[i].meanValue, 0) * mult };
  }

  /* Plays a whole run. Always buys what pays off fastest: saving up for it plus earning
     it back. Damage often needs several levels until a block takes one hit less, so up
     to 6 levels of the same upgrade count as one purchase.
     Options: players, pace (1 = never stops), level, left, money (to start mid-game). */
  function simulate(options) {
    const level = { ...noLevels(), ...options.level }, left = options.left ? [...options.left] : layers.map(l => l.count);
    const buys = [], samples = [], done = layers.map(() => null);
    let t = 0, money = options.money || 0, guard = 0;

    // Only these change the income in this model. For the others no level ever pays off.
    const useful = UPGRADES.filter(u => PAYING.includes(u.id));
    const prices = Object.fromEntries(useful.map(u => [u.id, Array.from({ length: u.max }, (_, l) => costAt(u, l))]));
    const values = Object.fromEntries(useful.map(u => [u.id, Array.from({ length: u.max + 1 }, (_, l) => valueOf(u, l))]));

    // The next purchase only depends on levels, layers that are left and the money. The gains stay
    // the same until one of the first two changes, so they are kept.
    let gains = null, gainsFor = '';
    function findGains(now) {
      const key = left.map(n => n > 0 ? 1 : 0).join('') + '/' + buys.length;
      if (key === gainsFor) return gains;
      gainsFor = key;
      gains = [];
      const S = statsOf(level);
      for (const u of useful) {
        if (level[u.id] >= u.max || (u.needs && level[u.needs[0]] < u.needs[1])) continue;
        const before = S[u.id];
        let cost = 0;
        for (let n = 1; n <= 6 && level[u.id] + n <= u.max; n++) {
          cost += prices[u.id][level[u.id] + n - 1];
          S[u.id] = values[u.id][level[u.id] + n];
          const gain = work(S, left, options).income - now;
          if (gain > now * 1e-6) gains.push({ u, cost, gain });
        }
        S[u.id] = before;
      }
      return gains;
    }
    const choose = now => {
      let best = null, score = Infinity;
      for (const { u, cost, gain } of findGains(now)) {
        const s = Math.max(0, cost - money) / now + cost / gain;
        if (s < score) { score = s; best = { u, cost: prices[u.id][level[u.id]], payback: cost / gain }; }
      }
      return best;
    };

    while (left.some(n => n > 0) && guard++ < 20000) {
      const { rates, income } = work(statsOf(level), left, options);
      const next = choose(income);
      if (next && money >= next.cost) {
        money -= next.cost;
        level[next.u.id]++;
        buys.push({ t, id: next.u.id, level: level[next.u.id], cost: next.cost, payback: next.payback, income });
        continue;
      }
      samples.push({ t, income, left: [...left] });
      let dt = next ? Math.max((next.cost - money) / income, 1e-3) : Infinity;
      rates.forEach((r, i) => { if (r) dt = Math.min(dt, left[i] / r); });
      dt = Math.min(dt, 10);
      t += dt;
      money += income * dt;
      rates.forEach((r, i) => {
        if (!r) return;
        left[i] -= r * dt;
        if (left[i] < 1e-6) { left[i] = 0; done[i] = t; }
      });
    }
    samples.push({ t, income: 0, left: [...left] });
    return { time: t, level, buys, samples, done, money };
  }

  return { SPLASH_TARGETS, DRONE_FLIGHT, SEEKER_FLIGHT, layers, hits, statsOf, noLevels, powerOf, multOf, inTeam, playerRate, droneRate, work, simulate };
}

// How the model calculates, in words: [term, text]
function modelFormulas() {
  const C = CONFIG, M = MODEL_GUESS;
  return [
    ['Schaden pro Schlag', 'Schlagkraft × Werkzeug'],
    ['Schläge pro Block', `Härte ÷ Schaden, aufgerundet. Erz ist härter: ${ORES.map(o => `${o.name} × ${num(o.hp)}`).join(', ')}.`],
    ['Blöcke/s pro Spieler', 'Schlagtempo ÷ Schläge, aber höchstens das Lauftempo'],
    ['mit Flächenschaden', `dazu ${M.SPLASH_TARGETS} × Schlagtempo ÷ Schläge der Nachbarblöcke, aber höchstens 3 × Lauftempo. Im Schnitt sind ${M.SPLASH_TARGETS} der 8 Nachbarn noch da.`],
    ['mit Laserbohrer', 'Blöcke/s × Laserbohrer'],
    ['Blöcke/s der Drohnen', `Anzahl × Drohnentempo ÷ (Schläge + ${num(M.DRONE_FLIGHT)}). Die Schläge zählen mit Schaden × Drohnenkraft, die ${num(M.DRONE_FLIGHT)} ist der Flug zum nächsten Block (mit Zielsuche ${num(M.SEEKER_FLIGHT)}).`],
    ['Geld pro Block', `Wert der Schicht (${ORES.map(o => `${o.name} × ${o.value}`).join(', ')}) × Blockwert × (1 + ${C.luckMultiplier - 1} × Glücksfund)`],
    ['Rausch', 'Schlagtempo und Laserbohrer × (1 + Rausch)'],
    ['Nanobots', 'Alle Blöcke/s ÷ (1 − Nanobots)'],
    ['Team-Bonus', 'Schlagtempo, Laserbohrer und Drohnentempo × (1 + Team-Bonus), ab zwei Spielern'],
    ['Preis einer Stufe', 'erster Preis × Faktor ^ Stufe, auf zwei Stellen gerundet'],
    ['Idealer Lauf', 'Spieler arbeiten dort, wo es am meisten Geld gibt. Drohnen tragen von außen nach innen ab, mit Zielsuche graben sie breite Gruben zu den wertvollen Schichten. Zusammen bleibt ihr immer nah genug für den Team-Bonus.'],
    ['Nicht eingerechnet', 'Wege zum Shop und im Berg. Sprunghöhe, Reichweite, Jetpack und Shop überall sparen nur solche Wege, deshalb kauft der ideale Lauf sie nie. Auch der pinke Strahl des Laserbohrers (Stufe 5) und alle Waffen fehlen, weil sie davon abhängen, wie ihr sie einsetzt, dazu Mörser, Satelliten, Bohrwürmer und Aderbruch.'],
  ];
}

'use strict';

/* Every value of config.js that can be changed in the game (editor.js, key B), with its label,
   explanation and limits. The server keeps the changes in data/tuning.json and appends
   TUNING.set(...) to this file when it is served, so all scripts after it see the changed values.
   A change is { path: value }. Only paths listed here can be written, whatever a browser sends. */
const TUNING = (() => {
  const fields = new Map();   // path -> { path, tab, label, info, type, min, max, int, unit, standard, spot }
  const TABLES = { CONFIG, LAYERS, ORES, TOOLS, PLAYERS, MORE_COLORS, SOURCES, ARMS };
  const byId = { UPGRADES, MAPS };

  // Where a path like UPGRADES.laser.needs.1 lives: [object, key]
  function spotOf(path) {
    const [table, first, ...rest] = path.split('.');
    let at = byId[table] ? byId[table].find(o => o.id === first) : TABLES[table], key = first;
    if (byId[table]) key = rest.shift();
    for (const next of rest) { at = at[key]; key = next; }
    return [at, key];
  }
  const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  const read = f => f.type === 'rgb' ? hex(f.spot[0][f.spot[1]]) : f.spot[0][f.spot[1]];
  function write(f, v) {
    const [at, key] = f.spot;
    at[key] = f.type === 'rgb' ? [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16)) : v;
  }
  function add(tab, path, label, info, more = {}) {
    const f = { path, tab, label, info, type: 'number', ...more, spot: spotOf(path) };
    f.standard = read(f);
    fields.set(path, f);
  }
  const numbers = (tab, rows) => rows.forEach(([key, label, unit, min, max, info, int]) => add(tab, `CONFIG.${key}`, label, info, { unit, min, max, int: !!int }));
  const text = max => ({ type: 'text', max });

  numbers('world', [
    ['seed', 'Seed', '', 0, 999999, 'Jede Zahl ergibt einen anderen Berg.', true],
    ['worldWidth', 'Breite der Welt', 'Bl.', 60, 2600, 'Alle Maße gelten für den mittleren Berg. Rechts vom Berg bleibt der Rest frei.', true],
    ['worldHeight', 'Höhe der Welt', 'Bl.', 60, 1200, 'Vom Himmel bis zum Boden.', true],
    ['mountainLeft', 'Berg beginnt bei', 'Bl.', 12, 200, 'Links davon ist Platz für den Shop, auf jeder Karte gleich viel.', true],
    ['mountainRight', 'Berg endet bei', 'Bl.', 40, 2590, 'Waagerecht gezählt, von links.', true],
    ['mountainPeakX', 'Gipfel bei', 'Bl.', 20, 2580, 'Waagerecht gezählt, von links.', true],
    ['mountainPeak', 'Höhe des Gipfels', 'Bl.', 10, 1100, 'Ungefähr, dazu kommt etwas Zufall.', true],
    ['snowLine', 'Schnee ab Höhe', 'Bl.', 0, 2000, 'Nur Optik.', true],
    ['spawnX', 'Start der Spieler', 'Bl.', 5, 190, 'Waagerecht gezählt, von links.'],
    ['shopX', 'Ort des Shops', 'Bl.', 3, 190, 'Mitte des Stands, waagerecht gezählt.'],
    ['shopRadius', 'Kaufen bis Abstand', 'Bl.', 0.5, 5000, 'So nah müsst ihr am Stand sein, um zu kaufen.'],
    ['skyLimit', 'Flughöhe über der Welt', 'Bl.', 0, 50, 'So weit könnt ihr über den oberen Rand hinaus fliegen.'],
  ]);
  numbers('weapons', [
    ['laserCharge', 'Laser: Aufladen', 's', 0, 10, 'So lange haltet ihr die Taste, bis er brennt.'],
    ['laserRampLevel', 'Laser: Steigerung ab Stufe', '', 1, 100, 'Ab dieser Stufe gilt die Kurve unten statt des Werts aus dem Upgrade.', true],
    ['laserSum', 'Laser: Geld zusammenfassen', 's', 0.05, 5, 'So viele Sekunden Einnahmen erscheinen als eine Zahl. Nur Anzeige.'],
    ['orbitalWidth', 'Orbitalschlag: Breite', 'Bl.', 1, 60, 'Breite des Strahls. Die Ladezeit ist der Wert des Upgrades.', true],
    ['orbitalWidthMax', 'Orbitalschlag: Breite, höchste Stufe', 'Bl.', 1, 60, 'Breite des Strahls, wenn das Upgrade ganz ausgebaut ist.', true],
    ['orbitalAngle', 'Orbitalschlag: größter Winkel', '°', 0, 75, 'So weit lässt er sich aus der Senkrechten drehen.', true],
    ['orbitalTop', 'Orbitalschlag: Höhe des Brennpunkts', 'Zeile', -50, 0, 'Dort treffen sich die dünnen Strahlen. 0 = oberer Rand der Welt.'],
    ['orbitalCharge', 'Orbitalschlag: Aufladen', 's', 0, 20, 'Vom Feuern bis der Strahl losgeht.'],
    ['orbitalBurn', 'Orbitalschlag: Brenndauer', 's', 0.1, 60, 'Vom Himmel bis zum Boden.'],
    ['orbitalHold', 'Orbitalschlag: Brennen am Boden', 's', 0, 30, 'So lange bleibt der Strahl nach dem Einschlag stehen und das Bild wackelt.'],
    ['orbitalFade', 'Orbitalschlag: Ausblenden', 's', 0.05, 10, 'Nur Anzeige.'],
  ]);
  numbers('weapons', [
    ['mortarX', 'Mörser: steht bei', 'Bl.', 3, 195, 'Waagerecht gezählt, von links.'],
  ]);
  // Every weapon has some of these. Labels that mean something else for one of them are in SPECIAL.
  const PARTS = {
    size: ['Radius', 'Bl.', 0.5, 60, 'Auf Stufe 1.'], grow: ['Radius pro Stufe', 'Bl.', 0, 20, 'Kommt mit jeder Stufe dazu.'],
    power: ['Schaden', '× Schlag', 0, 1e6, 'Im Vergleich zu einem Schlag von euch.'], delay: ['bis zum Einschlag', 's', 0.05, 20, 'Vom Feuern bis es losgeht.'],
    time: ['Dauer', 's', 0.1, 60, 'So lange wirkt sie.'], count: ['Anzahl', '', 1, 100, 'Auf Stufe 1.', true], more: ['Anzahl pro Stufe', '', 0, 50, 'Kommt mit jeder Stufe dazu.', true],
    width: ['Breite', 'Bl.', 1, 600, '', true], pay: ['Wert der Blöcke', '×', 0, 1000, 'So viel mehr zahlen Blöcke, die sie zerstört.'], every: ['Abstand der Schüsse', 's', 0.5, 600, 'Pro Satellit.'],
    speed: ['Flugtempo', 'Bl./s', 0, 200, ''], shake: ['Wackeln', '', 0, 1, '0 = gar nicht, 1 = so stark wie eingestellt.'],
  };
  const SPECIAL = {
    'frost.power': ['Anteil der Härte, der verloren geht', '', 0, 0.99, '0,85 = es bleiben 15 % übrig.'], 'bolt.size': ['Sprungweite', 'Bl.', 1, 40, 'So weit darf das nächste Erz entfernt sein.'],
    'bolt.time': ['Zeit pro Sprung', 's', 0.005, 2, ''], 'saw.size': ['Höhe des Schnitts', 'Bl.', 1, 40, 'Auf Stufe 1.', true], 'saw.grow': ['Höhe pro Stufe', 'Bl.', 0, 10, 'Kommt mit jeder Stufe dazu.', true],
    'satellite.size': ['Tiefe des Schachts', 'Bl.', 1, 1000, '', true], 'satellite.grow': ['Tiefe pro Stufe', 'Bl.', 0, 100, '', true],
  };
  for (const [id, arm] of Object.entries(ARMS)) for (const key of Object.keys(arm)) {
    const { name } = UPGRADES.find(u => u.id === id), path = `ARMS.${id}.${key}`;
    if (key === 'color') { add('display', path, name, 'Farbe der Waffe.', { type: 'color' }); continue; }
    const [label, unit, min, max, info, int] = SPECIAL[`${id}.${key}`] || PARTS[key];
    add('weapons', path, `${name}: ${label}`, info, { unit, min, max, int: !!int });
  }
  CONFIG.laserRamp.forEach((_, i) => {
    add('weapons', `CONFIG.laserRamp.${i}.0`, `Kurve Punkt ${i + 1}: Zeit`, 'Sekunden, die die Taste schon gehalten wird. Dazwischen steigt die Kraft exponentiell.', { unit: 's', min: 0, max: 60 });
    add('weapons', `CONFIG.laserRamp.${i}.1`, `Kurve Punkt ${i + 1}: Kraft`, 'Tempo im Vergleich zur Hacke.', { unit: '×', min: 0.01, max: 500 });
  });
  numbers('play', [
    ['gravity', 'Schwerkraft', 'Bl./s²', 1, 300, 'Wie schnell man beim Fallen schneller wird.'],
    ['maxFall', 'Höchstes Falltempo', 'Bl./s', 1, 50, 'Schneller fällt niemand.'],
    ['climbFactor', 'Klettertempo', '× Lauftempo', 0, 4, 'Klettern = Lauftempo × dieser Wert.'],
    ['luckMultiplier', 'Glücksfund bringt', '× Wert', 1, 1000, 'So viel zahlt ein Block bei einem Glücksfund. Die Chance ist der Wert des Upgrades.'],
    ['teamRadius', 'Team-Bonus bis Abstand', 'Bl.', 0, 5000, 'So nah müssen zwei Spieler beieinander sein, damit alle schneller abbauen.'],
    ['rushTime', 'Rausch: volle Kraft nach', 's', 0.1, 600, 'So lange müsst ihr ohne Pause abbauen.'],
    ['rushFade', 'Rausch: weg nach', 's', 0.1, 600, 'So lange dauert es ohne Abbauen, bis er vorbei ist.'],
    ['nestMax', 'Aderbruch: höchstens', 'Bl.', 1, 1000, 'So viele Blöcke reißt ein Erz höchstens mit.', true],
    ['moleSpeed', 'Bohrwürmer: Tempo', 'Bl./s', 0.1, 60, 'Wo nichts im Weg ist.'],
    ['molePower', 'Bohrwürmer: Schaden', '× Schlag', 0, 1e6, 'Im Vergleich zu einem Schlag von euch, auf 3 × 3 Blöcke.'],
    ['moleSight', 'Bohrwürmer: Sichtweite', 'Bl.', 2, 200, 'In diesem Umkreis suchen sie Erz.', true],
    ['droneRange', 'Drohnen: Flugweite pro Schuss', 'Bl.', 0.1, 200, 'So weit fliegt eine Drohne in der Zeit für einen Schuss.'],
    ['droneSight', 'Drohnen: Sichtweite', 'Bl.', 1, 300, 'In diesem Umkreis suchen sie ihr Ziel.', true],
    ['droneStep', 'Drohnen: Grubentiefe', 'Bl.', 1, 100, 'So viel tiefer als die Nachbarspalte graben Drohnen mit Zielsuche höchstens.', true],
  ]);
  numbers('display', [
    ['quake', 'Wackeln: Stärke', 'px', 0, 60, 'Beim Orbitalschlag und am Ende des Spiels. 0 = kein Wackeln.'],
    ['splitFlash', 'Splitscreen: Leuchten', 's', 0.05, 20, 'So lange leuchtet der Rand beim Teilen.'],
    ['mapMaxBlock', 'Karte: größter Zoom', 'px pro Block', 2, 100, 'Größe eines Blocks beim nächsten Zoom.'],
    ['historyStep', 'Einnahmen: Säule', 's', 1, 600, 'So viele Sekunden fasst eine Säule zusammen. In dieser Zeit rücken sie fünfmal weiter.'],
    ['historyMax', 'Einnahmen: Säulen', '', 4, 200, 'So viele Säulen gibt es höchstens.', true],
    ['rateSeconds', 'Geld pro Sekunde: Schnitt', 's', 1, 60, 'Über so viele Sekunden wird gemittelt. Die Zahl ändert sich jede Sekunde.', true],
    ['finaleSeconds', 'Ende: Animation', 's', 8, 60, 'Vom letzten Block bis zum Zeitraffer.'],
    ['replaySeconds', 'Zeitraffer: Länge', 's', 2, 300, 'So lange läuft er.'],
    ['trailStep', 'Zeitraffer: Spielerposition alle', 's', 0.5, 60, 'Kleiner ist genauer, macht aber den Spielstand größer.'],
    ['trailMax', 'Zeitraffer: Positionen', '', 10, 10000, 'Sind es mehr, fällt jede zweite weg.', true],
    ['chatLength', 'Chat: Länge einer Nachricht', 'Zeichen', 10, 1000, '', true],
    ['chatKept', 'Chat: Verlauf', 'Nachrichten', 0, 500, 'So viele sieht, wer neu dazukommt.', true],
    ['voteSeconds', 'Neues Spiel: Countdown', 's', 1, 60, 'Wenn alle für eine Karte gestimmt haben, geht es nach dieser Zeit los.'],
    ['chatSeconds', 'Chat: sichtbar', 's', 1, 600, 'So lange bleibt eine neue Nachricht stehen.'],
    ['nameLength', 'Länge eines Namens', 'Zeichen', 1, 40, '', true],
    ['noteLength', 'Länge einer Notiz', 'Zeichen', 100, 10000, '', true],
  ]);
  CONFIG.laserColors.forEach((_, i) => add('display', `CONFIG.laserColors.${i}`, `Laser Stufe ${i + 1}`, 'Farbe des Strahls.', { type: 'color' }));
  add('display', 'CONFIG.orbitalColor', 'Orbitalschlag', 'Farbe des Strahls.', { type: 'color' });
  PLAYERS.forEach((_, i) => {
    add('display', `PLAYERS.${i}.color`, `Spieler ${i + 1}`, 'Farbe der Figur.', { type: 'color' });
    add('display', `PLAYERS.${i}.chart`, `Spieler ${i + 1}, Einnahmen`, 'Farbe in der Einnahmen-Grafik.', { type: 'color' });
  });
  MORE_COLORS.forEach((_, i) => {
    add('display', `MORE_COLORS.${i}.color`, `Farbe zur Auswahl ${i + 1}`, 'Können sich Spieler für ihre Figur aussuchen.', { type: 'color' });
    add('display', `MORE_COLORS.${i}.chart`, `Farbe zur Auswahl ${i + 1}, Einnahmen`, 'Farbe in der Einnahmen-Grafik.', { type: 'color' });
  });
  SOURCES.forEach((s, i) => { if (i >= PLAYERS.length) add('display', `SOURCES.${i}.color`, `${s.name}, Einnahmen`, 'Farbe in der Einnahmen-Grafik.', { type: 'color' }); });
  TOOLS.forEach((t, i) => {
    add('display', `TOOLS.${i}.name`, `Werkzeug ${i}`, 'Name auf dieser Stufe.', text(24));
    if (t.color) add('display', `TOOLS.${i}.color`, `Werkzeug ${i}, Farbe`, 'Farbe des Kopfs.', { type: 'color' });
  });

  LAYERS.forEach((l, i) => {
    add('rock', `LAYERS.${i}.name`, 'Name', '', text(20));
    add('rock', `LAYERS.${i}.color`, 'Farbe', '', { type: 'rgb' });
    add('rock', `LAYERS.${i}.depth`, 'Ab Tiefe', 'Kürzester Weg zur Luft, für den mittleren Berg. Auf anderen Karten wächst die Tiefe mit.', { unit: 'Bl.', min: 0, max: 2000 });
    add('rock', `LAYERS.${i}.hp`, 'Härte', 'So viel Schaden hält ein Block aus.', { min: 0.01, max: 1e15 });
    add('rock', `LAYERS.${i}.value`, 'Wert', 'Geld pro Block, vor allen Multiplikatoren.', { min: 0, max: 1e15 });
  });
  ORES.forEach((o, i) => {
    add('rock', `ORES.${i}.name`, 'Name', '', text(20));
    add('rock', `ORES.${i}.color`, 'Farbe', '', { type: 'color' });
    add('rock', `ORES.${i}.hp`, 'Härte', 'Im Vergleich zum Gestein drumherum.', { unit: '×', min: 0.01, max: 10000 });
    add('rock', `ORES.${i}.value`, 'Wert', 'Im Vergleich zum Gestein drumherum.', { unit: '×', min: 0, max: 100000 });
    o.chance.forEach((_, k) => add('rock', `ORES.${i}.chance.${k}`, `Häufigkeit in ${LAYERS[k].name}`, 'Anteil an den Erznestern dieser Schicht, im Vergleich zu den anderen Erzen.', { min: 0, max: 10000 }));
  });
  for (const m of MAPS) {
    add('world', `MAPS.${m.id}.name`, 'Name', '', text(20));
    add('world', `MAPS.${m.id}.info`, 'Beschreibung', 'Steht im Fenster „Neues Spiel“.', text(60));
    add('world', `MAPS.${m.id}.scale`, 'Größe', 'Breite und Höhe im Vergleich zu den Maßen unten. Doppelt so groß heißt viermal so viele Blöcke.', { unit: '×', min: 0.1, max: 8 });
  }

  const KIND_NAMES = { add: 'plus', mul: 'mal', unlock: 'frei' };
  // Smallest and largest value an upgrade may reach, so that the game still runs
  const REACH = {
    hitDamage: [0.001, 1e12], toolPower: [0.001, 1e15], hitRate: [0.1, 60], splash: [0, 10], laser: [0, 500], orbital: [1, 36000],
    moveSpeed: [0.5, 50], jumpHeight: [0, 200], reach: [1, 60], jetpack: [1, 50], jetTank: [0.1, 3600], jetCharge: [0.05, 3600],
    valueMult: [0, 1e12], luck: [0, 1], shopAnywhere: [0, 1], teamBonus: [0, 10], droneCount: [0, 300], dronePower: [0, 1e6], droneSpeed: [0.01, 60], droneSense: [0, 1],
    dynamite: [0.2, 36000], bunker: [1, 36000], frost: [1, 36000], meteor: [1, 36000], bolt: [1, 36000], blackhole: [1, 36000], saw: [1, 36000], cooling: [0.05, 1],
    rush: [0, 10], vein: [0, 1], mole: [0, 20], mortar: [0.1, 300], satellite: [0, 20], nano: [0, 0.6],
  };
  const WHOLE = ['droneCount', 'mole', 'satellite'];   // there are only whole ones
  for (const u of UPGRADES) {
    const p = `UPGRADES.${u.id}.`;
    add('upgrades', p + 'name', 'Name', '', text(24));
    add('upgrades', p + 'info', 'Beschreibung', 'Steht im Shop.', text(400));
    add('upgrades', p + 'kind', 'Art', 'plus: Start + pro Stufe × Stufe. mal: Start × pro Stufe ^ Stufe. frei: wie plus, aber auf Stufe 0 gibt es nichts.', { type: 'choice', choices: Object.entries(KIND_NAMES) });
    const int = WHOLE.includes(u.id);
    add('upgrades', p + 'from', 'Start', 'Wert auf Stufe 0 (bei „frei“ gedacht).', { min: -1e9, max: 1e12, int });
    add('upgrades', p + 'step', 'Pro Stufe', 'Kommt mit jeder Stufe dazu, oder wird mit jeder Stufe malgenommen.', { min: -1e9, max: 1e9, int });
    if (u.limit !== undefined) add('upgrades', p + 'limit', 'Höchstens', 'Größer wird der Wert nie.', { min: 0, max: 1e12 });
    add('upgrades', p + 'max', 'Stufen', 'So oft kann man es kaufen.', { min: 1, max: u.id === 'toolPower' ? TOOLS.length - 1 : 300, int: true });
    add('upgrades', p + 'cost', 'Erster Preis', 'Preis der ersten Stufe.', { min: 0, max: 1e15 });
    add('upgrades', p + 'growth', 'Preisfaktor', 'Jede Stufe kostet so viel mal mehr als die davor. Preise werden auf zwei Stellen gerundet.', { unit: '×', min: 0.1, max: 1000 });
    if (!u.needs) continue;
    add('upgrades', p + 'needs.0', 'Braucht', 'Bleibt gesperrt, bis dieses Upgrade weit genug ist.', { type: 'choice', choices: UPGRADES.filter(o => o !== u).map(o => [o.id, o.name]) });
    add('upgrades', p + 'needs.1', 'Auf Stufe', 'So weit muss das andere Upgrade sein.', { min: 0, max: 300, int: true });
  }

  /* ---------- Changing ---------- */

  let live = {};   // what differs from config.js

  function set(changes) {
    for (const f of fields.values()) write(f, Object.hasOwn(changes, f.path) ? changes[f.path] : f.standard);
    PLAYERS.forEach((p, i) => { SOURCES[i].color = p.chart; });
    live = { ...changes };
  }

  // Returns [value] in the form it is kept, or a text saying what is wrong
  function clean(f, v) {
    const range = () => `${f.label}: ${num(f.min, 3)} bis ${num(f.max, 3)}${f.int ? ', ohne Komma' : ''}`;
    if (f.type === 'number') return typeof v === 'number' && Number.isFinite(v) && v >= f.min && v <= f.max && (!f.int || Number.isInteger(v)) ? [v] : range();
    if (typeof v !== 'string') return `${f.label}: ungültig`;
    if (f.type === 'choice') return f.choices.some(([id]) => id === v) ? [v] : `${f.label}: ungültig`;
    if (f.type !== 'text') return /^#[0-9a-f]{6}$/i.test(v) ? [v.toLowerCase()] : `${f.label}: Farbe wie #16242f`;
    const line = v.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\s]+/gu, ' ').trim();
    return line && [...line].length <= f.max ? [line] : `${f.label}: 1 bis ${f.max} Zeichen`;
  }

  // What does not work together with the values as they are now. Returns a text or null.
  function conflict() {
    const c = CONFIG;
    if (!(c.mountainLeft + 5 <= c.mountainPeakX && c.mountainPeakX + 5 <= c.mountainRight)) return 'Berg: Der Gipfel muss zwischen Anfang und Ende des Bergs liegen.';
    if (c.mountainRight + 5 > c.worldWidth) return 'Berg: Die Welt muss mindestens 5 Blöcke breiter sein als der Berg.';
    if (c.spawnX > c.mountainLeft - 3 || c.shopX > c.mountainLeft - 3) return 'Berg: Start und Shop müssen links vom Berg liegen.';
    for (const m of MAPS) {
      const { W, H } = mountainShape(m);
      if (W > 2600 || W * H > 4e6) return `Karte ${m.name}: ${W} × ${H} Blöcke sind zu groß (höchstens 2600 breit und 4 Millionen Felder).`;
      if (W < 50 || H < 25) return `Karte ${m.name}: ${W} × ${H} Blöcke sind zu klein.`;
    }
    if (LAYERS[0].depth !== 0) return `${LAYERS[0].name}: Die erste Schicht muss bei Tiefe 0 beginnen.`;
    for (let i = 1; i < LAYERS.length; i++) if (LAYERS[i].depth <= LAYERS[i - 1].depth) return `${LAYERS[i].name}: Muss tiefer beginnen als ${LAYERS[i - 1].name}.`;
    for (let i = 0; i < LAYERS.length; i++) if (!ORES.some(o => o.chance[i] > 0)) return `${LAYERS[i].name}: Mindestens ein Erz braucht hier eine Häufigkeit über 0.`;
    if (c.laserRamp[0][0] !== 0) return 'Laser: Der erste Punkt der Kurve muss bei 0 Sekunden liegen.';
    for (let i = 1; i < c.laserRamp.length; i++) if (c.laserRamp[i][0] <= c.laserRamp[i - 1][0]) return 'Laser: Die Zeiten der Kurve müssen steigen.';
    for (const u of UPGRADES) {
      const [low, high] = REACH[u.id];
      for (let l = u.kind === 'unlock' ? 1 : 0; l <= u.max; l++) {
        const v = u.value(l) * (u.perMap ? Math.max(1, ...MAPS.map(m => m.scale)) : 1);
        if (!(v >= low - 1e-9 && v <= high + 1e-9)) return `${u.name}: Stufe ${l} hätte den Wert ${num(v, 3)}, erlaubt sind ${num(low, 3)} bis ${num(high, 3)}.`;
        if (WHOLE.includes(u.id) && !Number.isInteger(v)) return `${u.name}: Die Anzahl muss eine ganze Zahl sein.`;
        if (!(costAt(u, l) <= 1e300)) return `${u.name}: Der Preis wird unendlich.`;
      }
      const seen = new Set();
      for (let o = u; o.needs; o = UPGRADES.find(q => q.id === o.needs[0])) {
        if (seen.has(o.id)) return `${u.name}: Die Voraussetzungen drehen sich im Kreis.`;
        seen.add(o.id);
        const other = UPGRADES.find(q => q.id === o.needs[0]);
        if (o.needs[1] > other.max) return `${o.name}: ${other.name} hat nur ${other.max} Stufen.`;
      }
    }
    return null;
  }
  // Tries the changes out for a moment
  function check(changes) {
    const before = live;
    set(changes);
    try { return conflict(); } finally { set(before); }
  }
  /* Between which values a number may be, as long as everything else stays as in changes.
     starts = values to begin with, the first one that works is used. Returns [low, high], or null if
     something else is wrong. Searches by halving: what is allowed is always one piece. */
  function range(path, changes, starts) {
    const f = fields.get(path), before = live;
    set(changes);
    const fits = v => { write(f, v); return !conflict(); };
    try {
      const start = [...starts, f.standard].find(fits);
      if (start === undefined) return null;
      return [f.min, f.max].map(end => {
        if (fits(end)) return end;
        let good = start, bad = end;
        for (let n = 0; n < 60 && Math.abs(bad - good) > (f.int ? 1 : Math.abs(good) * 1e-4 + 1e-9); n++) {
          // Far apart: in the middle of the digits, otherwise it takes ages to get down from 1e15
          let v = good > 0 && bad / good > 100 ? Math.sqrt(good * bad) : (good + bad) / 2;
          if (f.int) v = Math.trunc(v);
          if (v === good || v === bad) break;
          if (fits(v)) good = v; else bad = v;
        }
        const round = Math.abs(good) < 1e-6 ? 0 : +good.toPrecision(3);   // 0.1 instead of 0.09999
        return fits(round) ? round : good;
      });
    } finally { set(before); }
  }
  // Adds draft to changes. Values as in config.js are left out. Returns { changes } or { error }.
  function merge(changes, draft) {
    const next = { ...changes };
    for (const [path, raw] of Object.entries(draft)) {
      const f = fields.get(path), v = f && (raw === null ? [f.standard] : clean(f, raw));
      if (!f) return { error: `Unbekannter Wert: ${path.slice(0, 60)}` };
      if (typeof v === 'string') return { error: v };
      if (v[0] === f.standard) delete next[path]; else next[path] = v[0];
    }
    return { changes: next };
  }

  return { fields, read, set, clean, check, range, merge, KIND_NAMES, get live() { return live; } };
})();

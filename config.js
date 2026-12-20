'use strict';

/* ------------------------------------------------------------------
   Alle Stellschrauben des Spiels. game.js enthält nur die Logik.
   ------------------------------------------------------------------ */

const CONFIG = {
  seed: 7,

  // Welt (alles in Blöcken)
  worldWidth: 700,
  worldHeight: 280,       // Zeile, ab der der unzerstörbare Boden beginnt
  mountainLeft: 30,
  mountainRight: 670,
  mountainPeakX: 380,
  mountainPeak: 248,
  snowLine: 165,          // ab dieser Höhe liegt Schnee
  spawnX: 24,
  shopX: 20.5,            // Mitte des Shops
  shopRadius: 4,          // so nah muss ein Spieler stehen, um einzukaufen
  skyLimit: 12,           // so weit über den Weltrand darf man fliegen

  // Physik
  gravity: 42,            // Blöcke/s²
  maxFall: 28,            // Blöcke/s
  climbFactor: 0.6,       // Klettertempo = Lauftempo * climbFactor

  // Geräte
  shotSpeed: 30,          // Kanonenkugel, Blöcke/s
  shotGravity: 16,
  fuse: 1.4,              // Zündzeit von Dynamit in Sekunden
  dynamiteRadius: 1.6,    // Dynamit sprengt so viel weiter als die Kanone
  laserRange: 10,         // Blöcke

  // Maschinen
  drillHeight: 3,         // Zeilen, die ein Bohrer auf einmal abträgt
  drillSpeed: 8,          // Fahrtempo in freier Bahn, Blöcke/s
  turretX: 13,            // Standort des Geschützes
  turretRadius: 4,        // Sprengradius der Granaten
  shellGravity: 30,
  satDepth: 12,           // so viele Blöcke tief brennt der Satellit pro Überflug
  satSpeed: 6,            // Blöcke/s, mit denen der Strahl über den Berg wandert

  // Splitscreen
  splitFlash: 1.1,        // Sekunden, die das Aufleuchten in der Spielerfarbe dauert

  // Einnahmen-Graph
  historyStep: 5,         // Sekunden pro Säule
  historyMax: 60,         // höchstens so viele Säulen

  // Wirtschaft
  luckMultiplier: 5,      // Glücksfund = so oft der normale Wert
  teamRadius: 10,         // Abstand, in dem der Team-Bonus gilt
  oreHp: 1.5,             // Erz: Härte und Wert relativ zur Schicht
  oreValue: 8,
};

/* Schichten von aussen nach innen. depth = Abstand zur Oberfläche. */
const LAYERS = [
  { name: 'Geröll',   depth: 0,  hp: 3,     value: 1,    color: [143, 163, 179] },
  { name: 'Stein',    depth: 9,  hp: 22,    value: 3,    color: [109, 131, 150] },
  { name: 'Schiefer', depth: 26, hp: 170,   value: 8,    color: [82, 104, 124] },
  { name: 'Granit',   depth: 50, hp: 1500,  value: 22,   color: [60, 80, 99] },
  { name: 'Basalt',   depth: 78, hp: 14000, value: 60,   color: [40, 58, 75] },
  { name: 'Kern',     depth: 108, hp: 140000, value: 170, color: [22, 36, 49] },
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

/* Geräte ergänzen die Hacke. id = Upgrade, cooldown = Sekunden zwischen zwei Einsätzen. */
const DEVICES = [
  { id: 'cannon',   name: 'Kanone',  cooldown: 1.2 },
  { id: 'dynamite', name: 'Dynamit', cooldown: 5 },
  { id: 'laser',    name: 'Laser',   cooldown: 0 },
];

/* Einnahmequellen im Graph. Reihenfolge = Stapelung und Index in game.js.
   Die Farben sind auf Unterscheidbarkeit bei Farbfehlsichtigkeit geprüft. */
const SOURCES = [
  { name: 'Spieler 1',  color: '#ea4a2a' },
  { name: 'Spieler 2',  color: '#dda000' },
  { name: 'Drohnen',    color: '#0f97a3' },
  { name: 'Team-Bonus', color: '#2f62b8' },
  { name: 'Glücksfund', color: '#a071d6' },
  { name: 'Bohrer',     color: '#2e8b4f' },
  { name: 'Geschütz',   color: '#c2408f' },
  { name: 'Satellit',   color: '#7d8c1a' },
];
const FROM_DRONES = 2, FROM_TEAM = 3, FROM_LUCK = 4, FROM_DRILL = 5, FROM_TURRET = 6, FROM_SATELLITE = 7;

/* Ein Upgrade = eine Variable.
   value(level) liefert den aktuellen Wert, show(wert) die Anzeige.
   Preis der nächsten Stufe = cost * growth^level.
   needs: erscheint erst im Shop, wenn dieses andere Upgrade gekauft ist.                      */
const num = (v, d = 1) => v.toLocaleString('de-DE', { maximumFractionDigits: d });
const pct = v => num(v * 100, 0) + ' %';

const UPGRADES = [
  // Spieler
  { id: 'moveSpeed',  group: 'Spieler', name: 'Lauftempo',     info: 'Blöcke pro Sekunde. Klettern wird mit schneller.',
    value: l => 5 + 0.7 * l,       show: v => num(v) + ' Bl./s', max: 12, cost: 20,  growth: 2 },
  { id: 'jumpHeight', group: 'Spieler', name: 'Sprunghöhe',    info: 'Sprunghöhe in Blöcken.',
    value: l => 2.2 + 0.6 * l,     show: v => num(v) + ' Bl.',   max: 8,  cost: 30,  growth: 2.2 },
  { id: 'reach',      group: 'Spieler', name: 'Reichweite',    info: 'So viele Blöcke weit reicht ein Schlag.',
    value: l => 1 + l,             show: v => num(v) + ' Bl.',   max: 4,  cost: 150, growth: 8 },
  { id: 'jetpack',    group: 'Spieler', name: 'Jetpack',       info: 'Hoch gedrückt halten zum Fliegen. Wert ist das Flugtempo in jede Richtung.',
    value: l => l && 8 + 4 * l,    show: v => v ? num(v) + ' Bl./s' : 'keins', max: 4, cost: 2000000, growth: 5 },
  { id: 'jetTank',    group: 'Spieler', name: 'Jetpack-Tank',  info: 'So viele Sekunden könnt ihr am Stück fliegen.', needs: 'jetpack',
    value: l => 1.5 + 0.75 * l,    show: v => num(v, 2) + ' s',  max: 8,  cost: 1000000, growth: 2.2 },
  { id: 'jetCharge',  group: 'Spieler', name: 'Tank-Ladezeit', info: 'So viele Sekunden dauert es, bis ein leerer Tank wieder voll ist.', needs: 'jetpack',
    value: l => 5 * 0.85 ** l,     show: v => num(v) + ' s',     max: 8,  cost: 1000000, growth: 2.2 },
  // Abbau
  { id: 'toolPower',  group: 'Abbau', name: 'Werkzeug',        info: 'Jede Stufe verdreifacht den Schaden.',
    value: l => 3 ** l,            show: (v, l) => TOOLS[l].name, max: TOOLS.length - 1, cost: 80, growth: 12 },
  { id: 'hitDamage',  group: 'Abbau', name: 'Schlagkraft',     info: 'Grundschaden pro Schlag, vor dem Werkzeug.',
    value: l => 1 + 0.5 * l,       show: v => num(v),            max: 40, cost: 10,  growth: 1.6 },
  { id: 'hitRate',    group: 'Abbau', name: 'Schlagtempo',     info: 'Schläge pro Sekunde.',
    value: l => 2 * 1.12 ** l,     show: v => num(v) + ' /s',    max: 14, cost: 25,  growth: 2.3 },
  { id: 'splash',     group: 'Abbau', name: 'Flächenschaden',  info: 'Anteil des Schadens, der die 8 Nachbarblöcke trifft.',
    value: l => 0.1 * l,           show: pct,                    max: 10, cost: 1500, growth: 4 },

  // Geräte
  { id: 'cannon',     group: 'Geräte', name: 'Kanone',          info: 'Schießt Kugeln, die beim Aufprall sprengen. Wert: Schaden als Vielfaches eures Schlagschadens.',
    value: l => l && 2 + l,        show: v => v ? '× ' + num(v) : 'keine', max: 10, cost: 6000, growth: 3.5 },
  { id: 'dynamite',   group: 'Geräte', name: 'Dynamit',         info: 'Wird abgelegt und zündet kurz darauf. Wert: Schaden als Vielfaches eures Schlagschadens.',
    value: l => l && 8 + 4 * l,    show: v => v ? '× ' + num(v) : 'keins', max: 10, cost: 60000, growth: 3.5 },
  { id: 'laser',      group: 'Geräte', name: 'Laser',           info: 'Dauerstrahl durch 10 Blöcke. Wert: Schaden pro Sekunde als Vielfaches eures Schlagschadens.',
    value: l => l && 10 + 10 * l,   show: v => v ? '× ' + num(v) + ' /s' : 'keiner', max: 10, cost: 1500000, growth: 3.5 },
  { id: 'blastRadius', group: 'Geräte', name: 'Sprengradius',   info: 'Radius der Kanonenkugel in Blöcken. Dynamit sprengt 1,6-mal so weit.',
    value: l => 1.5 + 0.5 * l,     show: v => num(v) + ' Bl.',   max: 6,  cost: 20000, growth: 6 },
  { id: 'reload',     group: 'Geräte', name: 'Nachladetempo',   info: 'So viel schneller laden Kanone und Dynamit nach.',
    value: l => 1.15 ** l,         show: v => '× ' + num(v, 2),  max: 10, cost: 15000, growth: 2.8 },

  // Wirtschaft
  { id: 'valueMult',  group: 'Wirtschaft', name: 'Blockwert',  info: 'Multiplikator auf den Wert jedes Blocks.',
    value: l => 1 + 0.25 * l,      show: v => '× ' + num(v, 2),  max: 40, cost: 50,  growth: 1.8 },
  { id: 'luck',       group: 'Wirtschaft', name: 'Glücksfund', info: 'Chance, dass ein Block das Fünffache bringt.',
    value: l => 0.03 * l,          show: pct,                    max: 10, cost: 100, growth: 2.6 },
  { id: 'teamBonus',  group: 'Wirtschaft', name: 'Team-Bonus', info: 'Mehr Wert, solange beide Spieler nah beieinander sind.',
    value: l => 0.1 + 0.1 * l,     show: v => '+ ' + pct(v),     max: 9,  cost: 75,  growth: 2.4 },

  { id: 'shopAnywhere', group: 'Wirtschaft', name: 'Shop überall', info: 'Einmal kaufen, danach öffnet E den Shop an jedem Ort.',
    value: l => l,                 show: v => v ? 'überall' : 'nur am Stand', max: 1, cost: 150000, growth: 1 },

  // Automatisierung
  { id: 'droneCount', group: 'Automatisierung', name: 'Drohnen',        info: 'Drohnen tragen den Berg selbstständig von oben ab.',
    value: l => l,                 show: v => num(v),            max: 20, cost: 150, growth: 1.9 },
  { id: 'dronePower', group: 'Automatisierung', name: 'Drohnenkraft',   info: 'Drohnenschaden als Anteil eures Schlagschadens.',
    value: l => 0.2 + 0.1 * l,     show: pct,                    max: 18, cost: 200, growth: 2 },
  { id: 'droneSpeed', group: 'Automatisierung', name: 'Drohnentempo',   info: 'Schüsse pro Sekunde. Der Flug wird mit schneller.',
    value: l => 1.15 ** l,         show: v => num(v) + ' /s',    max: 12, cost: 200, growth: 2.1 },

  // Maschinen: viel stärker als Drohnen, aber teuer
  { id: 'drillCount', group: 'Maschinen', name: 'Bohrer',          info: 'Fahren quer durch den Berg und tragen ihn von oben her in Bahnen von 3 Blöcken Höhe ab.',
    value: l => l,                 show: v => num(v),            max: 6,  cost: 400000, growth: 3 },
  { id: 'drillPower', group: 'Maschinen', name: 'Bohrkraft',       info: 'Schaden pro Sekunde an jedem Block vor dem Bohrer, als Vielfaches eures Schlagschadens.', needs: 'drillCount',
    value: l => 20 + 10 * l,       show: v => '× ' + num(v) + ' /s', max: 10, cost: 300000, growth: 2.2 },
  { id: 'turret',     group: 'Maschinen', name: 'Geschütz',        info: 'Steht am Start und beschießt den ganzen Berg. Wert: Schaden einer Granate als Vielfaches eures Schlagschadens.',
    value: l => l && 20 + 20 * l,  show: v => v ? '× ' + num(v) : 'keins', max: 10, cost: 3000000, growth: 2.2 },
  { id: 'turretRate', group: 'Maschinen', name: 'Feuerrate',       info: 'Granaten pro Sekunde.', needs: 'turret',
    value: l => 0.5 * 1.15 ** l,   show: v => num(v, 2) + ' /s', max: 10, cost: 2000000, growth: 2.2 },
  { id: 'satellite',  group: 'Maschinen', name: 'Satellit',        info: 'Brennt aus dem All Spalte für Spalte weg. Wert: Schaden pro Sekunde als Vielfaches eures Schlagschadens.',
    value: l => l && 40 + 40 * l,  show: v => v ? '× ' + num(v) + ' /s' : 'keiner', max: 10, cost: 20000000, growth: 2.2 },
  { id: 'satWidth',   group: 'Maschinen', name: 'Strahlbreite',    info: 'Breite des Satellitenstrahls in Blöcken.', needs: 'satellite',
    value: l => 4 + l,             show: v => num(v) + ' Bl.',   max: 8,  cost: 15000000, growth: 2.2 },];

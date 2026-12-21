'use strict';

/* Serves the page and runs the one game everybody on this server plays together.
   Settings (environment variables):
     PORT  port, default 8080
     HOST  address to listen on, default 0.0.0.0 = the whole network
     DATA  folder for the save, default data/ next to this folder

   Messages from the browser, all JSON. p = 0 or 1, which of the players at that browser:
     join { id, two }   keys { p, k }   two { on }   buy { p, id }   cheat { on }
     maxAll   reset   income   replay
   Messages to the browser: hello, places, state, income, replay, full (JSON) and the binary
   ones in protocol.js.

   There is no login: whoever reaches the port may play, cheat and restart the game. */

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { WebSocketServer } = require('./vendor/ws');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8080), HOST = process.env.HOST || '0.0.0.0';
const DATA = path.resolve(process.env.DATA || path.join(ROOT, 'data'));
const SAVE = path.join(DATA, 'save.json');

const SEND_EVERY = 1;              // ticks between two snapshots
const STATE_EVERY = 12;            // ticks between two states (money, levels)
const SAVE_MS = 10000;
const PING_MS = 5000;              // whoever misses two pings in a row is gone
const MAX_BACKLOG = 4 * 1024 * 1024;   // bytes waiting for a slow connection before it is cut
const MAX_CONNECTIONS = 32;

// The same classic scripts as in the browser. They share their globals here, too.
for (const file of ['config.js', 'mountain.js', 'protocol.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), { filename: file });
}
const createGame = require('./sim.js');

/* ---------- Save ---------- */

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
fs.mkdirSync(DATA, { recursive: true });

function openGame() {
  if (!fs.existsSync(SAVE)) return createGame();
  try {
    const saved = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
    if (saved.seed !== CONFIG.seed || saved.size !== MOUNTAIN.total) {
      const copy = path.join(DATA, `save-old-mountain-${stamp()}.json`);
      fs.copyFileSync(SAVE, copy);
      console.warn(`The mountain has changed, only money and upgrades are kept. Old save: ${copy}`);
    }
    return createGame(saved);
  } catch (error) {
    const copy = path.join(DATA, `save-broken-${stamp()}.json`);
    fs.renameSync(SAVE, copy);
    console.warn(`Could not read the save (${error.message}), starting a new game. Moved it to ${copy}`);
    return createGame();
  }
}
const game = openGame();
let unsaved = false;

// First next to it, then rename: a crash while writing never damages the save
function saveNow() {
  if (!unsaved) return;
  try {
    const next = SAVE + '.tmp';
    fs.writeFileSync(next, JSON.stringify(game.save()));
    fs.renameSync(next, SAVE);
    unsaved = false;
  } catch (error) {
    console.error(`Could not save: ${error.message}`);
  }
}
setInterval(saveNow, SAVE_MS);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { saveNow(); process.exit(0); });

/* ---------- Page ---------- */

// Only these files are served, nothing else in the folder
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const FILES = ['index.html', 'style.css', 'config.js', 'mountain.js', 'protocol.js', 'game.js', 'balance.html', 'balance.js'];

// Changes with every version, so that open pages reload after an update
const build = crypto.createHash('sha256');
for (const file of FILES) build.update(fs.readFileSync(path.join(ROOT, file)));
const BUILD = build.digest('hex').slice(0, 12);

const server = http.createServer((req, res) => {
  const send = (code, type, body) => {
    res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
  const name = req.url.split('?')[0].slice(1) || 'index.html';
  if (name === 'save.json') return send(200, 'application/json', JSON.stringify(game.save()));   // for balance.html
  if (!FILES.includes(name)) return send(404, 'text/plain', 'Not found');
  fs.readFile(path.join(ROOT, name), (error, body) => {
    if (error) send(500, 'text/plain', 'Error');
    else send(200, TYPES[path.extname(name)], body);
  });
});

/* ---------- Connections ---------- */

// Other websites must not be able to connect through the browser of someone in this network
function sameSite({ req }) {
  const { origin, host } = req.headers;
  if (!origin) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
const sockets = new WebSocketServer({ server, path: '/ws', maxPayload: 1024, perMessageDeflate: false, verifyClient: sameSite });
sockets.on('error', () => { /* the web server reports it, see the end */ });
const connections = new Set();   // everybody who has joined: { ws, id, slots }

const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
function broadcast(data) {
  for (const { ws } of connections) {
    if (ws.bufferedAmount > MAX_BACKLOG) ws.terminate();   // the browser connects again and starts fresh
    else if (ws.readyState === 1) ws.send(data);
  }
}
const sendState = () => broadcast(JSON.stringify({ t: 'state', ...game.state() }));

function addresses() {
  if (HOST !== '0.0.0.0' && HOST !== '::') return [`http://${HOST}:${PORT}`];
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !/^(docker|br-|veth|virbr)/.test(name))
    .flatMap(([, list]) => list.filter(a => a.family === 'IPv4' && !a.internal).map(a => `http://${a.address}:${PORT}`));
}

function join(ws, { id, two }) {
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  const slot = game.join(id);
  if (slot < 0) {
    send(ws, { t: 'full', max: PLAYERS.length });
    ws.close();
    return null;
  }
  const me = { ws, id, slots: [slot] };
  if (two === true) addSecond(me);
  send(ws, { t: 'hello', build: BUILD, slots: me.slots, address: addresses()[0] || null, state: game.state() });
  ws.send(game.world());
  connections.add(me);
  return me;
}
function addSecond(me) {
  const slot = me.slots.length < 2 ? game.join(me.id + '/2') : -1;
  if (slot >= 0) me.slots.push(slot);
}

const HANDLERS = {
  keys(me, { p, k }) { if (me.slots[p] !== undefined && Number.isInteger(k)) game.setKeys(me.slots[p], k); },
  two(me, { on }) {
    if (on === true) addSecond(me);
    else if (me.slots.length > 1) game.leave(me.slots.pop());
    send(me.ws, { t: 'places', slots: me.slots });
  },
  buy(me, { p, id }) { if (me.slots[p] !== undefined && game.buy(me.slots[p], id)) sendState(); },
  cheat(me, { on }) { game.setCheat(on === true); sendState(); },
  maxAll() { game.maxAll(); sendState(); },
  reset() {
    unsaved = true;
    saveNow();
    // One step back, in case somebody restarted by accident
    if (fs.existsSync(SAVE)) fs.copyFileSync(SAVE, path.join(DATA, 'save-before-restart.json'));
    game.reset();
    unsaved = true;
    saveNow();
    broadcast(game.world());
    sendState();
  },
  income(me) { send(me.ws, { t: 'income', ...game.income() }); },
  replay(me) { send(me.ws, { t: 'replay', ...game.replay() }); },
};

sockets.on('connection', ws => {
  if (sockets.clients.size > MAX_CONNECTIONS) { ws.close(); return; }
  let me = null;
  ws.missed = 0;
  ws.on('pong', () => { ws.missed = 0; });
  ws.on('error', () => { /* close follows */ });
  ws.on('message', (data, isBinary) => {
    let m;
    try { m = JSON.parse(isBinary ? '' : data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (!me) { if (m.t === 'join') me = join(ws, m); return; }
    if (typeof m.t === 'string' && Object.hasOwn(HANDLERS, m.t)) HANDLERS[m.t](me, m);
  });
  ws.on('close', () => {
    if (!me) return;
    connections.delete(me);
    me.slots.forEach(game.leave);
  });
});
setInterval(() => {
  for (const ws of sockets.clients) {
    if (++ws.missed > 2) ws.terminate();
    else ws.ping();
  }
}, PING_MS);

/* ---------- Clock: the game stands still while nobody is connected ---------- */

const STEP_MS = 1000 / PROTOCOL.TICKS;
let last = performance.now(), behind = 0, ticks = 0;

setInterval(() => {
  const now = performance.now();
  behind = Math.min(behind + now - last, 250);   // after a hiccup the game rather loses time than rushes
  last = now;
  if (!game.count()) { behind = 0; return; }
  while (behind >= STEP_MS) {
    behind -= STEP_MS;
    game.step();
    unsaved = true;
    if (++ticks % SEND_EVERY === 0) broadcast(game.snapshot());
    if (ticks % STATE_EVERY === 0) sendState();
  }
}, 4);

server.on('error', error => {
  if (error.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Try another one: PORT=8081 ./start.sh`);
  else console.error(error.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log('\nSloprock is running. Open it in a browser:\n');
  console.log(`  on this computer     http://localhost:${PORT}`);
  for (const address of addresses()) console.log(`  in your network      ${address}`);
  console.log(`\nSave: ${SAVE}\nStop with Ctrl+C.\n`);
});

'use strict';

/* Serves the page and runs the one game everybody on this server plays together.
   Settings (environment variables):
     PORT  port, default 8080
     HOST  address to listen on, default 0.0.0.0 = the whole network
     NOTES file for the developer notes (key N in the game), default dev-notes.md in the main folder.
           Next to it: the same with -plain in its name, only the texts
     DATA  folder for the save and the lag log (lag.log, see monitor.js), default data/.
           tuning.json in it holds the values changed with the editor in the game,
           config-<time>.js is config.js from before the editor wrote into it

   Messages from the browser, all JSON. p = 0 or 1, which of the players at that browser:
     join { id, two, names, colors }   name { p, name }   color { p, color }   note { text }   notes   noteEdit { id, text }
     noteDelete { id }   keys { p, k }   two { on }   buy { p, id }   cheat { on }
     maxAll   tune { draft, file }   orbital { p, x, y, angle }   income   replay   chat { text }   stats { at, fps, frame, gap, ping, paused }
     voteOpen   vote { p, map }   voteStart   voteCancel   (new game, see below)
   Messages to the browser: hello, vote, building, map, places, names, state, orbital, income, replay, chat, note, notes,
   notesChanged, tuning, tuned, stats, full (JSON) and the binary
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
const NOTES = path.resolve(process.env.NOTES || path.join(ROOT, 'dev-notes.md'));

const SEND_EVERY = 1;              // ticks between two snapshots
const STATE_EVERY = 12;            // ticks between two states (money, levels)
const SAVE_MS = 10000;
const PING_MS = 2000, PINGS_MISSED = 5;   // whoever misses that many in a row is gone
const CHAT_BURST = 5, CHAT_MS = 1500;     // that many messages at once, then one more per CHAT_MS
const MAX_BACKLOG = 16 * 1024 * 1024;   // bytes waiting for a slow connection before it is cut
const MAX_CONNECTIONS = 32;

// The same classic scripts as in the browser. They share their globals here, too.
for (const file of ['config.js', 'tuning.js', 'mountain.js', 'protocol.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), { filename: file });
}
const createGame = require('./sim.js');
const createMonitor = require('./monitor.js');
const createNotes = require('./notes.js');
const { writeConfig } = require('./config-file.js');

/* ---------- Save ---------- */

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
fs.mkdirSync(DATA, { recursive: true });

// Values changed in the game with the editor (key B), see tuning.js
const TUNED = path.join(DATA, 'tuning.json');
function openTuning() {
  if (!fs.existsSync(TUNED)) return;
  try {
    let changes = {};
    for (const [key, value] of Object.entries(JSON.parse(fs.readFileSync(TUNED, 'utf8')))) {
      const next = TUNING.merge(changes, { [key]: value });
      if (next.error) console.warn(`${TUNED}: ${next.error}, ignored`);
      else changes = next.changes;
    }
    const problem = TUNING.check(changes);
    if (problem) throw new Error(problem);
    TUNING.set(changes);
    console.log(`${Object.keys(changes).length} changed values from ${TUNED}`);
  } catch (error) {
    const copy = path.join(DATA, `tuning-broken-${stamp()}.json`);
    fs.renameSync(TUNED, copy);
    console.warn(`Could not use the changed values (${error.message}), going on with config.js. Moved them to ${copy}`);
  }
}
openTuning();

function openGame() {
  if (!fs.existsSync(SAVE)) return createGame();
  try {
    const saved = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
    if (saved.seed !== CONFIG.seed || saved.size !== useMountain(saved.map).total || (saved.shape ?? MOUNTAIN.shape) !== MOUNTAIN.shape) {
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
const names = PLAYERS.map(() => null);   // chosen name of each slot
const colors = PLAYERS.map(() => null);  // index in COLORS of each slot, null = nobody there
const nameOf = slot => names[slot] || `Spieler ${slot + 1}`;
const monitor = createMonitor(path.join(DATA, 'lag.log'), slot => `Spieler ${slot + 1}${names[slot] ? ` (${names[slot]})` : ''}`);
let unsaved = false;

// First next to it, then rename: a crash while writing never damages the save
function saveNow() {   // at once, for the end and for a restart
  if (!unsaved) return;
  saves++;
  try {
    const next = SAVE + '.tmp';
    fs.writeFileSync(next, JSON.stringify(game.save()));
    fs.renameSync(next, SAVE);
    unsaved = false;
  } catch (error) {
    console.error(`Could not save: ${error.message}`);
  }
}
// While the game runs, the disk is written in the background: a slow one must not stop the game
let saves = 0;
async function saveLater() {
  if (!unsaved) return;
  const text = monitor.timed('saving', () => JSON.stringify(game.save())), mine = ++saves;
  unsaved = false;
  try {
    const next = `${SAVE}.${mine}.tmp`;
    await fs.promises.writeFile(next, text);
    if (mine === saves) fs.renameSync(next, SAVE);
    else fs.unlinkSync(next);   // meanwhile a newer one was saved
  } catch (error) {
    unsaved = true;
    console.error(`Could not save: ${error.message}`);
  }
}
setInterval(saveLater, SAVE_MS);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { saveNow(); process.exit(0); });

/* ---------- Page ---------- */

// Only these files are served, nothing else in the folder
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const FILES = ['index.html', 'style.css', 'config.js', 'tuning.js', 'mountain.js', 'protocol.js', 'editor.js', 'game.js', 'balance.html', 'balance.js', 'model.js', 'balance-worker.js'];

// Changes with every version, so that open pages reload after an update
const hash = (...parts) => parts.reduce((h, part) => h.update(part), crypto.createHash('sha256')).digest('hex').slice(0, 12);
const hashFiles = () => hash(...FILES.map(file => fs.readFileSync(path.join(ROOT, file))));
let filesHash = hashFiles();
const buildNow = () => hash(filesHash, JSON.stringify(TUNING.live));
let build = buildNow();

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
    else send(200, TYPES[path.extname(name)], name === 'tuning.js' ? `${body}\nTUNING.set(${JSON.stringify(TUNING.live)});\n` : body);
  });
});

/* ---------- Connections ---------- */

// Other websites must not be able to connect through the browser of someone in this network
function sameSite({ req }) {
  const { origin, host } = req.headers;
  if (!origin) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
const sockets = new WebSocketServer({ server, path: '/ws', maxPayload: 65536, perMessageDeflate: false, verifyClient: sameSite });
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

function join(ws, { id, two, names: wanted, colors: liked }) {
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  const slot = game.join(id);
  if (slot < 0) {
    send(ws, { t: 'full', max: PLAYERS.length });
    ws.close();
    return null;
  }
  const me = { ws, id, slots: [slot], allowance: {} };
  me.names = Array.isArray(wanted) ? wanted.slice(0, 2) : [];
  me.colors = Array.isArray(liked) ? liked.slice(0, 2) : [];
  if (two === true) addSecond(me);
  setName(me, 0, me.names[0]);
  setColor(me, 0, me.colors[0]);
  send(ws, { t: 'hello', build, slots: me.slots, map: MOUNTAIN.id, orbital: game.orbital(), address: addresses()[0] || null, state: game.state(), chat, names, colors, vote: voteNow() });
  ws.send(game.world());
  connections.add(me);
  sendNames();
  monitor.join(slot);
  return me;
}
function addSecond(me) {
  const slot = me.slots.length < 2 ? game.join(me.id + '/2') : -1;
  if (slot < 0) return;
  me.slots.push(slot);
  setName(me, 1, me.names[1]);
  setColor(me, 1, me.colors[1]);
}
function setName(me, p, text) {
  me.names[p] = typeof text === 'string' ? text : '';
  names[me.slots[p]] = oneLine(me.names[p], CONFIG.nameLength) || null;
}
// The colour somebody wants, if nobody else has it. Otherwise the one from before, that of the place, or any that is free.
function setColor(me, p, wanted) {
  const slot = me.slots[p], free = i => COLORS[i] && !colors.some((c, k) => c === i && k !== slot);
  if (Number.isInteger(wanted)) me.colors[p] = wanted;
  colors[slot] = [wanted, colors[slot], slot, ...COLORS.keys()].find(i => Number.isInteger(i) && free(i));
}
const sendNames = () => broadcast(JSON.stringify({ t: 'names', names, colors }));
function leave(slot) {
  game.leave(slot);
  names[slot] = colors[slot] = null;
  if (vote) { vote.votes[slot] = null; checkVote(); }
}

/* ---------- New game: everybody votes for a map ----------

   Anybody can open the vote, then all browsers show it. Once everybody has voted, or somebody does
   not want to wait any longer, the countdown runs. Votes may still change until it ends, then it starts again. */

let vote = null;   // { votes: map id or null for each slot, end: when the countdown ends, 0 = not running }, null = no vote
let voteTimer = 0;
const voteNow = () => vote && { votes: vote.votes, left: vote.end ? Math.max(0, vote.end - performance.now()) : null };
const sendVote = () => broadcast(JSON.stringify({ t: 'vote', vote: voteNow() }));

function startCountdown() {
  if (!vote || vote.end || !vote.votes.some(Boolean)) return;
  vote.end = performance.now() + CONFIG.voteSeconds * 1000;
  voteTimer = setTimeout(finishVote, CONFIG.voteSeconds * 1000);
}
function closeVote() {
  clearTimeout(voteTimer);
  vote = null;
  sendVote();
}
// After every change of votes or players
function checkVote() {
  if (!vote) return;
  const slots = [...connections].flatMap(c => c.slots);
  if (!slots.length) { closeVote(); return; }
  if (slots.every(slot => vote.votes[slot])) startCountdown();
  else if (vote.end && !vote.votes.some(Boolean)) {   // whoever voted has left
    clearTimeout(voteTimer);
    vote.end = 0;
  }
  sendVote();
}
function finishVote() {
  const counts = MAPS.map(m => vote.votes.filter(v => v === m.id).length), most = Math.max(...counts);
  const first = MAPS.filter((_, i) => counts[i] === most), map = first[crypto.randomInt(first.length)];
  closeVote();
  if (first.length > 1) broadcast(JSON.stringify({ t: 'chat', slot: null, text: `Gleichstand, das Los entscheidet: ${map.name}` }));
  restart(map.id);
}
function restart(map) {
  broadcast(JSON.stringify({ t: 'building' }));   // a large mountain takes a moment, here and in the browsers
  unsaved = true;
  saveNow();
  // One step back, in case somebody restarted by accident
  if (fs.existsSync(SAVE)) fs.copyFileSync(SAVE, path.join(DATA, 'save-before-restart.json'));
  game.reset(map);
  unsaved = true;
  saveNow();
  broadcast(JSON.stringify({ t: 'map', map: MOUNTAIN.id }));
  broadcast(game.world());
  sendState();
}

/* ---------- Chat: only in memory, gone after a restart of the server ---------- */

const chat = [];
// One line without control characters or ones that turn the writing direction around
const HIDDEN = '\\p{Cc}\\p{Zl}\\p{Zp}\\u202a-\\u202e\\u2066-\\u2069';
const cut = (text, length) => [...text].slice(0, length).join('');
const oneLine = (text, length) => cut(text.replace(new RegExp(`[${HIDDEN}\\s]+`, 'gu'), ' ').trim(), length);

// Chat, notes and names, each on its own: a few at once are fine, floods are not
function mayWrite(me, kind) {
  const now = performance.now(), left = me.allowance[kind] || (me.allowance[kind] = { free: CHAT_BURST, at: now });
  left.free = Math.min(CHAT_BURST, left.free + (now - left.at) / CHAT_MS);
  left.at = now;
  if (left.free < 1) return false;
  left.free--;
  return true;
}
function say(me, text) {
  const line = typeof text === 'string' ? oneLine(text, CONFIG.chatLength) : '';
  if (!line) return;
  if (!mayWrite(me, 'chat')) { send(me.ws, { t: 'chat', slot: null, text: 'Nicht so schnell, die Nachricht wurde nicht gesendet.' }); return; }
  const message = { slot: me.slots[0], color: colors[me.slots[0]], name: nameOf(me.slots[0]), text: line };
  chat.push(message);
  if (chat.length > CONFIG.chatKept) chat.shift();
  broadcast(JSON.stringify({ t: 'chat', ...message }));
}

/* ---------- Developer notes: written down while playtesting, with what was going on ---------- */

const { dir, name: noteName, ext } = path.parse(NOTES);
const notes = createNotes({ file: NOTES, plain: path.join(dir, `${noteName}-plain${ext}`), old: path.join(DATA, 'dev-notes-old.md') });
notes.refresh().catch(error => console.error(`Could not read the notes: ${error.message}`));

const two = n => String(n).padStart(2, '0');
const noteText = text => typeof text !== 'string' ? '' : cut(text.replace(/\r\n?/g, '\n'), CONFIG.noteLength).split('\n')
  .map(l => l.replace(new RegExp(`[${HIDDEN}]+`, 'gu'), ' ').trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');

// job returns a promise for an error text, or for nothing if it worked
function noteJob(me, job) {
  const answer = error => send(me.ws, { t: 'note', error: error || null, file: path.basename(NOTES) });
  if (!mayWrite(me, 'note')) { answer('Nicht so schnell, bitte gleich noch mal.'); return; }
  job().then(error => {
    answer(error);
    broadcast(JSON.stringify({ t: 'notesChanged' }));
  }).catch(error => {
    console.error(`Notes: ${error.message}`);
    answer('Der Server konnte die Notizen nicht speichern.');
  });
}
function takeNote(me, raw) {
  const text = noteText(raw);
  if (!text) return;
  const d = new Date(), s = game.state(), p = game.players[me.slots[0]];
  const head = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}, ${nameOf(me.slots[0])}`;
  const facts = [
    `Spielzeit ${clock(Math.floor(s.playTime))}`, `${num(game.mined / MOUNTAIN.total * 100, 2)} % abgetragen`, `Geld ${short(s.money)}`,
    `Position ${Math.floor(p.x)}/${Math.floor(p.y)}`, `${game.count()} Spieler`, `${s.level.droneCount} Drohnen`, TOOLS[s.level.toolPower].name,
    monitor.latest(me.slots[0]), s.cheat ? 'Cheat-Modus' : '', `Version ${build}`,
  ].filter(Boolean).join(' · ');
  noteJob(me, async () => await notes.add({ head, text, facts }) ? null : 'Die Datei mit den Notizen ist voll.');
}
// text = null deletes the note
function changeNote(me, id, text) {
  if (typeof id !== 'string' || text === '') return;
  noteJob(me, async () => await notes.change(id, text) ? null : 'Diese Notiz wurde inzwischen geändert oder gelöscht.');
}

/* ---------- Values of config.js, changed in the game ---------- */

/* draft = { path: value }, null = back to what config.js says. Everybody loads the page again afterwards.
   toFile: all changed upgrades go into config.js itself. The other changes stay in tuning.json. */
function tune(me, draft, toFile) {
  const answer = error => send(me.ws, { t: 'tuning', error });
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return;
  if (!mayWrite(me, 'tune')) { answer('Nicht so schnell, bitte gleich noch mal.'); return; }
  const { changes, error } = TUNING.merge(TUNING.live, draft), problem = error || TUNING.check(changes);
  if (problem) { answer(problem); return; }
  const fixed = toFile ? Object.keys(changes).filter(name => name.startsWith('UPGRADES.')) : [];
  if (toFile && !fixed.length) { answer('Im Skilltree ist nichts anders als in config.js.'); return; }
  if (toFile) {
    try {
      const values = Object.fromEntries(fixed.map(name => [name, changes[name]]));
      const expected = Object.fromEntries([...TUNING.fields.values()].map(f => [f.path, f.standard]));
      if (!writeConfig(values, { ...expected, ...values }, { backup: path.join(DATA, `config-${stamp()}.js`) })) {
        answer('config.js wurde geändert, seit der Server läuft. Startet ihn neu, dann geht es.');
        return;
      }
    } catch (e) {
      console.error(`Could not write config.js: ${e.message}`);
      answer('Der Server konnte config.js nicht schreiben.');
      return;
    }
  }
  try {
    const rest = Object.fromEntries(Object.entries(changes).filter(([name]) => !fixed.includes(name)));
    fs.writeFileSync(TUNED + '.tmp', JSON.stringify(rest, null, 2));
    fs.renameSync(TUNED + '.tmp', TUNED);
  } catch (e) {
    console.error(`Could not save the values: ${e.message}`);
    // With toFile it goes on: what is left over in there is the same as in config.js now
    if (!toFile) { answer('Der Server konnte die Werte nicht speichern.'); return; }
  }
  const saved = game.save();
  TUNING.set(changes);
  if (toFile) { TUNING.adopt(fixed); filesHash = hashFiles(); }
  if (!game.retune(saved)) fs.writeFileSync(path.join(DATA, `save-old-mountain-${stamp()}.json`), JSON.stringify(saved));
  unsaved = true;
  build = buildNow();
  broadcast(JSON.stringify({ t: 'tuned', build }));
}

const STATS = ['fps', 'frame', 'gap', 'ping'];
// p comes from the browser: anything but 0 or 1 must not lead to the place of somebody else
const slotOf = (me, p) => p === 0 || p === 1 ? me.slots[p] : undefined;
const HANDLERS = {
  chat(me, { text }) { say(me, text); },
  note(me, { text }) { takeNote(me, text); },
  noteEdit(me, { id, text }) { changeNote(me, id, noteText(text)); },
  noteDelete(me, { id }) { changeNote(me, id, null); },
  notes(me) {
    notes.list().then(list => send(me.ws, { t: 'notes', list }), error => console.error(`Notes: ${error.message}`));
  },
  name(me, { p, name }) { if (slotOf(me, p) !== undefined && mayWrite(me, 'name')) { setName(me, p, name); sendNames(); } },
  color(me, { p, color }) { if (slotOf(me, p) !== undefined && mayWrite(me, 'color')) { setColor(me, p, color); sendNames(); } },
  stats(me, m) {
    if (!STATS.every(k => Number.isFinite(m[k]) && m[k] >= 0) || !Number.isFinite(m.at)) return;
    monitor.report(me.slots[0], { fps: m.fps, frame: m.frame, gap: m.gap, ping: m.ping, paused: m.paused === true }, me.ws.line);
    send(me.ws, { t: 'stats', at: m.at, server: Math.round(monitor.hang()) });
  },
  keys(me, { p, k }) { if (slotOf(me, p) !== undefined && Number.isInteger(k)) game.setKeys(me.slots[p], k); },
  two(me, { on }) {
    if (on === true) addSecond(me);
    else if (me.slots.length > 1) leave(me.slots.pop());
    send(me.ws, { t: 'places', slots: me.slots });
    sendNames();
    checkVote();   // one more or one less to wait for
  },
  buy(me, { p, id }) { if (slotOf(me, p) !== undefined && game.buy(me.slots[p], id)) sendState(); },
  cheat(me, { on }) { game.setCheat(on === true); sendState(); },
  maxAll() { game.maxAll(); sendState(); },
  tune(me, { draft, file }) { tune(me, draft, file === true); },
  orbital(me, { p, x, y, angle }) {
    const shot = slotOf(me, p) === undefined ? null : game.fireOrbital(me.slots[p], x, y, angle);
    if (!shot) return;
    broadcast(JSON.stringify({ t: 'orbital', ...shot }));
    sendState();
  },
  voteOpen(me) {
    if (vote || !mayWrite(me, 'vote')) return;
    vote = { votes: PLAYERS.map(() => null), end: 0 };
    sendVote();
  },
  vote(me, { p, map }) {
    const slot = slotOf(me, p);
    if (!vote || slot === undefined || vote.votes[slot] === map || !MAPS.some(m => m.id === map)) return;
    vote.votes[slot] = map;
    if (vote.end) {   // everybody gets the full time again to react to it
      clearTimeout(voteTimer);
      vote.end = 0;
      startCountdown();
    }
    checkVote();
  },
  voteStart() { if (vote && !vote.end) { startCountdown(); sendVote(); } },
  voteCancel(me) {
    if (!vote) return;
    closeVote();
    broadcast(JSON.stringify({ t: 'chat', slot: null, text: `${nameOf(me.slots[0])} hat das neue Spiel abgebrochen.` }));
  },
  income(me) { send(me.ws, { t: 'income', ...game.income() }); },
  replay(me) { send(me.ws, { t: 'replay', ...game.replay() }); },
};

sockets.on('connection', ws => {
  if (sockets.clients.size > MAX_CONNECTIONS) { ws.close(); return; }
  let me = null;
  ws.missed = 0;
  ws.line = 0;       // ms for a ping, answered by the browser without the page
  ws.on('pong', sent => { ws.missed = 0; ws.line = Math.max(0, performance.now() - Number(sent)) || 0; });
  ws.on('error', () => { /* close follows */ });
  ws.on('message', (data, isBinary) => {
    let m;
    try { m = JSON.parse(isBinary ? '' : data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (!me) { if (m.t === 'join') me = join(ws, m); return; }
    if (typeof m.t === 'string' && Object.hasOwn(HANDLERS, m.t)) monitor.timed('answering players', () => HANDLERS[m.t](me, m));
  });
  ws.on('close', () => {
    if (!me) return;
    connections.delete(me);
    monitor.leave(me.slots[0]);
    me.slots.forEach(leave);
    sendNames();
  });
});
setInterval(() => {
  for (const ws of sockets.clients) {
    if (++ws.missed > PINGS_MISSED) ws.terminate();
    else ws.ping(String(performance.now()));
  }
}, PING_MS);

/* ---------- Clock: the game stands still while nobody is connected ---------- */

const STEP_MS = 1000 / PROTOCOL.TICKS;
let last = performance.now(), behind = 0, ticks = 0, steps = 0;

setInterval(() => {
  const now = performance.now(), gap = now - last;
  behind = Math.min(behind + gap, 250);   // after a hiccup the game rather loses time than rushes
  last = now;
  monitor.loop(gap, steps);   // what was measured since the last run is what filled this gap
  steps = 0;
  if (!game.count()) behind = 0;
  while (behind >= STEP_MS) {
    behind -= STEP_MS;
    steps++;
    monitor.timed('calculating the game', game.step);
    unsaved = true;
    monitor.timed('sending', () => {
      if (++ticks % SEND_EVERY === 0) broadcast(game.snapshot());
      if (ticks % STATE_EVERY === 0) sendState();
    });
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

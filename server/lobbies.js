'use strict';

/* All lobbies of this server. Each has a code, a folder with its save, and while somebody plays
   a process of its own (lobby.js). Empty ones go to sleep: they save, stop, and start again when
   the next player comes. The code is the only key: it is never shown to anybody who does not have it. */

const { fork } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const createLink = require('./link.js');

// Nothing that looks alike when read out or written down, and no vowels, so that no words come out
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ23456789', LENGTH = 6;
const START_MS = 30000;                  // a lobby that takes longer than this to start has failed
const STOP_MS = 10000;
const UNUSED_MS = 24 * 60 * 60 * 1000;   // a lobby in which no game was ever started is kept this long
const NEW_BURST = 10, NEW_MS = 6000;     // that many new lobbies at once, then one more per NEW_MS

/* folder = where the lobbies are, idle = ms until an empty one goes to sleep, most = how many may run
   at the same time, env = settings for lobby.js, handlers = what a lobby may ask for (link.js) */
module.exports = function createLobbies({ folder, idle, most, env, handlers }) {
  const running = new Map();   // code -> { child, link, ready, over, sockets, players, timer }
  const free = { count: NEW_BURST, at: performance.now() };
  fs.mkdirSync(folder, { recursive: true });

  const dirOf = code => path.join(folder, code);
  const isCode = text => typeof text === 'string' && text.length === LENGTH && [...text].every(c => LETTERS.includes(c));
  const exists = code => isCode(code) && fs.existsSync(dirOf(code));
  const isFull = () => running.size >= most;

  function create() {
    let code;
    do code = Array.from({ length: LENGTH }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join(''); while (exists(code));
    fs.mkdirSync(dirOf(code));
    return code;
  }
  // For players: null if there were too many lately
  function createByPlayer() {
    const now = performance.now();
    free.count = Math.min(NEW_BURST, free.count + (now - free.at) / NEW_MS);
    free.at = now;
    if (free.count < 1) return null;
    free.count--;
    return create();
  }

  // Resolves when the lobby takes players. Starts it if it is asleep.
  async function wake(code) {
    let lobby = running.get(code);
    if (lobby?.stopping) { await lobby.over; lobby = running.get(code); }
    if (!lobby) {
      if (isFull()) throw new Error('Too many lobbies are running');
      lobby = start(code);
    }
    await lobby.ready;
    rest(lobby);   // whoever woke it up gets some time to connect
    return lobby;
  }
  function start(code) {
    const child = fork(path.join(__dirname, 'lobby.js'), { env: { ...process.env, ...env, LOBBY: code, DATA: dirOf(code) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const lobby = { code, child, sockets: 0, players: 0, timer: 0, stopping: false };
    for (const [from, to] of [[child.stdout, console.log], [child.stderr, console.error]]) {
      readline.createInterface({ input: from }).on('line', line => to(`${code}  ${line}`));
    }
    lobby.ready = new Promise((resolve, reject) => {
      const late = setTimeout(() => { reject(new Error(`Lobby ${code} does not start`)); child.kill('SIGKILL'); }, START_MS);
      lobby.link = createLink(child, {
        ...handlers,
        ready() { clearTimeout(late); resolve(); },
        crowd({ sockets, players }) { Object.assign(lobby, { sockets, players }); rest(lobby); },
        configChanged() { for (const other of running.values()) if (other !== lobby) stop(other); },
      });
      lobby.over = new Promise(done => child.once('exit', (exitCode, signal) => {
        clearTimeout(late);
        clearTimeout(lobby.timer);
        running.delete(code);
        if (exitCode !== 0) console.error(`${code}  The lobby has crashed (${signal || exitCode}). It starts again from its save with the next player.`);
        reject(new Error(`Lobby ${code} has ended`));
        done();
      }));
    });
    lobby.ready.catch(() => { /* whoever waits for it gets the error */ });
    child.on('error', error => console.error(`${code}  ${error.message}`));
    running.set(code, lobby);
    return lobby;
  }
  function rest(lobby) {
    clearTimeout(lobby.timer);
    lobby.timer = lobby.sockets ? 0 : setTimeout(stop, idle, lobby);
  }
  function stop(lobby) {
    if (!lobby.stopping) {
      lobby.stopping = true;
      lobby.link.tell('stop');
      setTimeout(() => lobby.child.kill('SIGKILL'), STOP_MS).unref();
    }
    return lobby.over;
  }

  // For the start page. started = false: still waiting for the vote
  function info(code) {
    const lobby = running.get(code);
    let card = null;
    try { card = JSON.parse(fs.readFileSync(path.join(dirOf(code), 'lobby.json'), 'utf8')); } catch { /* not started yet */ }
    return { code, players: lobby ? lobby.players : 0, started: !!card, ...card };
  }

  // The ones played last, newest first
  function latest(count) {
    const played = code => { try { return fs.statSync(path.join(dirOf(code), 'save.json')).mtimeMs; } catch { return 0; } };
    return fs.readdirSync(folder).filter(isCode).map(code => ({ code, at: played(code) })).filter(l => l.at).sort((a, b) => b.at - a.at).slice(0, count).map(l => l.code);
  }
  // Only folders without anything of a game in them. Whatever was played stays.
  function tidy() {
    for (const code of fs.readdirSync(folder).filter(isCode)) {
      const old = Date.now() - fs.statSync(dirOf(code)).mtimeMs > UNUSED_MS;
      if (old && !running.has(code) && !fs.readdirSync(dirOf(code)).some(file => file.startsWith('save'))) fs.rmSync(dirOf(code), { recursive: true });
    }
  }
  tidy();
  setInterval(tidy, 60 * 60 * 1000).unref();

  return { create, createByPlayer, exists, isFull, isRunning: code => running.has(code), wake, info, latest, dirOf, stopAll: () => Promise.all([...running.values()].map(stop)) };
};

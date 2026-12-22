'use strict';

/* Serves the pages and brings the players to their lobby. The games themselves run in processes
   of their own, see lobbies.js and lobby.js.
     /             start page: new lobby, enter a code, lobbies played before
     /CODE/        the game in this lobby, /CODE/ws its connection
     /lobbies      POST makes a new one, GET ?codes=A,B says how they are doing
   Settings (environment variables):
     PORT     port, default 8080
     HOST     address to listen on, default 0.0.0.0 = the whole network
     PUBLIC   1 = on the internet: nobody may write config.js from the editor or read the developer notes
     LOBBIES  how many may run at the same time, default 20. Each is a process with about 80 MB
     IDLE     minutes until an empty lobby goes to sleep, default 5
     NOTES    file for the developer notes (key N in the game), default dev-notes.md in the main folder.
              Next to it: the same with -plain in its name, only the texts
     DATA     folder for everything that is saved, default data/. The lobbies are in lobbies/CODE/

   There is no login: whoever knows the code of a lobby is in. Behind a proxy (HTTPS) it has to pass on
   the Host header and WebSockets, otherwise the browsers of the players are refused, see sameSite. */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const createLobbies = require('./lobbies.js');
const createNotes = require('./notes.js');
const { PAGE_FILES, HOME_FILES } = require('./files.js');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8080), HOST = process.env.HOST || '0.0.0.0';
const DATA = path.resolve(process.env.DATA || path.join(ROOT, 'data')), FOLDER = path.join(DATA, 'lobbies');
const NOTES = path.resolve(process.env.NOTES || path.join(ROOT, 'dev-notes.md'));
const MAX_ASKED = 30;   // lobbies in one question of the start page

/* ---------- Developer notes: one file for all lobbies ---------- */

const { dir, name: noteName, ext } = path.parse(NOTES);
const notes = createNotes({ file: NOTES, plain: path.join(dir, `${noteName}-plain${ext}`), old: path.join(DATA, 'dev-notes-old.md') });
notes.refresh().catch(error => console.error(`Could not read the notes: ${error.message}`));

/* ---------- Lobbies ---------- */

function addresses() {
  if (HOST !== '0.0.0.0' && HOST !== '::') return [`http://${HOST}:${PORT}`];
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !/^(docker|br-|veth|virbr)/.test(name))
    .flatMap(([, list]) => list.filter(a => a.family === 'IPv4' && !a.internal).map(a => `http://${a.address}:${PORT}`));
}
const isFirstStart = !fs.existsSync(FOLDER);
const lobbies = createLobbies({
  folder: FOLDER,
  idle: Number(process.env.IDLE || 5) * 60000,
  most: Number(process.env.LOBBIES || 20),
  env: { BACKUPS: DATA, ADDRESS: addresses()[0] || '' },
  handlers: {
    notes: () => notes.list(),
    noteAdd: note => notes.add(note),
    noteChange: ({ id, text }) => notes.change(id, text),
  },
});

// The game from before there were lobbies becomes one. Its files stay where they are.
if (isFirstStart && fs.existsSync(path.join(DATA, 'save.json'))) {
  const code = lobbies.create();
  for (const file of ['save.json', 'tuning.json']) {
    if (fs.existsSync(path.join(DATA, file))) fs.copyFileSync(path.join(DATA, file), path.join(lobbies.dirOf(code), file));
  }
}

/* ---------- Pages ---------- */

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// Other websites must not be able to connect or make lobbies through the browser of a player
function sameSite({ headers: { origin, host } }) {
  if (!origin) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
// /CODE/rest -> { code, rest }, null for everything else. rest is undefined without the second slash.
function lobbyOf(url) {
  const [, code, rest] = /^\/([a-z0-9]{6})(?:\/([^?]*))?(?:\?.*)?$/i.exec(url) || [];
  return code ? { code: code.toUpperCase(), typed: code, rest } : null;
}

async function answer(req, res) {
  const send = (status, type, body, headers) => {
    res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  const sendJson = (status, value) => send(status, 'application/json', JSON.stringify(value));
  const goTo = where => send(302, 'text/plain', '', { Location: where });
  const sendFile = async (name, extra = '') => send(200, TYPES[path.extname(name)], await fs.promises.readFile(path.join(ROOT, name), 'utf8') + extra);

  const { pathname, searchParams } = new URL(req.url, 'http://server');
  if (req.method === 'POST' && pathname === '/lobbies') {
    if (!sameSite(req)) return send(403, 'text/plain', 'Forbidden');
    const code = lobbies.isFull() ? null : lobbies.createByPlayer();
    return code ? sendJson(201, { code }) : sendJson(503, { error: 'busy' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
  if (pathname === '/lobbies') {
    const codes = (searchParams.get('codes') || '').split(',').slice(0, MAX_ASKED);
    return sendJson(200, codes.filter(lobbies.exists).map(lobbies.info));
  }

  const place = lobbyOf(pathname);
  if (!place) {
    const name = pathname.slice(1) || 'home.html';
    return HOME_FILES.includes(name) ? sendFile(name) : send(404, 'text/plain', 'Not found');
  }
  const { code, typed, rest } = place, name = rest || 'index.html', isPage = name === 'index.html';
  if (!lobbies.exists(code)) return isPage ? goTo(`/?missing=${code}`) : send(404, 'text/plain', 'Not found');
  if (rest === undefined || typed !== code) return goTo(`/${code}/${rest || ''}`);
  if (name !== 'save.json' && !PAGE_FILES.includes(name)) return send(404, 'text/plain', 'Not found');
  if (!lobbies.isRunning(code) && lobbies.isFull()) return isPage ? goTo(`/?busy=${code}`) : send(503, 'text/plain', 'Busy');
  if (name === 'save.json') return send(200, 'application/json', await (await lobbies.wake(code)).link.ask('save'));
  // Every lobby has its own values from the editor
  if (name === 'tuning.js') return sendFile(name, `\nTUNING.set(${JSON.stringify(await (await lobbies.wake(code)).link.ask('live'))});\n`);
  return sendFile(name);
}

const server = http.createServer((req, res) => {
  answer(req, res).catch(error => {
    console.error(`${req.method} failed: ${error.message}`);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end();
  });
});

// The connection itself moves to the process of the lobby, nothing of the game goes through here
server.on('upgrade', async (req, socket, head) => {
  socket.on('error', () => { /* gone, the browser tries again */ });
  const refuse = status => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  const place = lobbyOf(req.url);
  if (!sameSite(req)) return refuse('403 Forbidden');
  if (!place || place.rest !== 'ws' || !lobbies.exists(place.code)) return refuse('404 Not Found');
  try {
    const { link } = await lobbies.wake(place.code);
    if (!socket.destroyed) link.tell('player', { headers: req.headers, head: head.toString('base64') }, socket);
  } catch (error) {
    console.error(error.message);
    refuse('503 Service Unavailable');
  }
});

/* ---------- Start and end ---------- */

let ending = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, async () => {
    if (ending) return;
    ending = true;
    server.close();
    await lobbies.stopAll();   // they save first
    process.exit(0);
  });
}
server.on('error', error => {
  if (error.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Try another one: PORT=8081 ./start.sh`);
  else console.error(error.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  const local = `http://${HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST}:${PORT}`, last = lobbies.latest(5);
  console.log('\nSloprock is running. Open it in a browser:\n');
  console.log(`  on this computer     ${local}`);
  for (const address of addresses()) console.log(`  in your network      ${address}`);
  if (last.length) console.log(`\nPlayed last:\n\n${last.map(code => `  ${local}/${code}/`).join('\n')}`);
  console.log(`\nSaves: ${FOLDER}\nStop with Ctrl+C.\n`);
});

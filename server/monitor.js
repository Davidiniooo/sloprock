'use strict';

/* Finds out why the game stutters and writes it to a log: the server itself, the network, or
   the browser of one player (too slow, or paused). The browsers report once a second how they
   are doing, the server measures itself. Needs the global PROTOCOL, see judgeLag there.

   The log: "LAG" lines name the cause, "ok" lines once a minute show the normal values.
     LAG server     the game loop stood still, with the reason
     LAG client     the browser of this player draws too slowly
     LAG network    messages to or from this player take too long
     PAUSE          tab in the background, computer asleep or browser frozen */

const fs = require('fs');

const CHECK_MS = 5000;               // at most one line per cause and player in this time
const SUMMARY_MS = 60000;
const RECENT = 3;                    // seconds a hang stays in the answer to the browsers
const MAX_BYTES = 2 * 1024 * 1024;   // then the log moves to .old and a new one starts

const ms = v => `${Math.round(v)} ms`;

// nameOf(slot) = how a player is called in the log
module.exports = function createMonitor(file, nameOf) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* no log yet */ }

  function write(text, show) {
    const line = `${new Date().toISOString()}  ${text}\n`;
    if (show) process.stdout.write(line);
    try {
      if (size > MAX_BYTES) { fs.renameSync(file, file + '.old'); size = 0; }
      fs.appendFileSync(file, line);
      size += Buffer.byteLength(line);
    } catch { /* a full disk must not stop the game */ }
  }

  /* ---------- The server itself ---------- */

  let sections = {};                              // what the time since the last loop was spent on
  let recent = new Array(RECENT).fill(0);         // longest hang in each of the last seconds
  const fresh = () => ({ hangs: 0, longest: 0, reason: '', steps: 0, busy: 0, since: performance.now() });
  let check = fresh(), minute = fresh();

  // Runs f and remembers how long it took
  function timed(name, f) {
    const start = performance.now(), result = f();
    sections[name] = (sections[name] || 0) + performance.now() - start;
    return result;
  }

  // Once per game loop: gap = time since the last one, steps = steps of the game since then
  function loop(gap, steps) {
    const [name, spent] = Object.entries(sections).sort((a, b) => b[1] - a[1])[0] || ['', 0];
    const busy = Object.values(sections).reduce((a, v) => a + v, 0);
    sections = {};
    recent[recent.length - 1] = Math.max(recent[recent.length - 1], gap);
    for (const w of [check, minute]) {
      w.steps += steps;
      w.busy += busy;
      if (gap >= PROTOCOL.LAG.server) w.hangs++;
      if (gap <= w.longest) continue;
      w.longest = gap;
      w.reason = spent > gap / 2 ? `${name} took ${ms(spent)}` : 'the computer was busy with something else, or asleep';
    }
  }
  const hang = () => Math.max(...recent);

  /* ---------- The browsers ---------- */

  const watched = new Map();   // slot -> { check, minute } with the worst values, paused

  const calm = () => ({ fps: Infinity, frame: 0, gap: 0, ping: 0, line: 0, causes: new Set() });
  function join(slot) { watched.set(slot, { check: calm(), minute: calm(), paused: false }); }
  function leave(slot) { watched.delete(slot); }

  // line = ping measured by the server. The browser answers it even while the page is stuck.
  function report(slot, stats, line) {
    const seen = watched.get(slot);
    if (!seen) return;
    seen.last = stats;
    const causes = PROTOCOL.judgeLag(stats, hang());
    if (stats.paused !== seen.paused) {
      seen.paused = stats.paused;
      write(stats.paused ? `PAUSE        ${nameOf(slot)}: tab in the background, or the browser stood still for ${ms(stats.frame)}`
        : `PAUSE over   ${nameOf(slot)}`, true);
    }
    for (const w of [seen.check, seen.minute]) {
      if (!stats.paused) {
        w.fps = Math.min(w.fps, stats.fps);
        for (const k of ['frame', 'gap', 'ping']) w[k] = Math.max(w[k], stats[k]);
      }
      w.line = Math.max(w.line, line);
      for (const c of causes) w.causes.add(c);
    }
  }
  const values = w => `${w.fps === Infinity ? '-' : Math.round(w.fps)} fps, longest picture ${ms(w.frame)}, longest wait for data ${ms(w.gap)}, ping ${ms(w.ping)} (line alone ${ms(w.line)})`;

  /* ---------- Writing ---------- */

  setInterval(() => { recent.push(0); recent.shift(); }, 1000).unref();

  setInterval(() => {
    if (check.hangs && watched.size) write(`LAG server   stood still ${check.hangs}x, longest ${ms(check.longest)}: ${check.reason}`, true);
    check = fresh();
    for (const [slot, seen] of watched) {
      for (const cause of ['client', 'network']) {
        if (seen.check.causes.has(cause)) write(`LAG ${cause.padEnd(8)} ${nameOf(slot)}: ${values(seen.check)}`, true);
      }
      seen.check = calm();
    }
  }, CHECK_MS).unref();

  setInterval(() => {
    const seconds = (performance.now() - minute.since) / 1000;
    if (watched.size) {
      write(`ok server    ${Math.round(minute.steps / seconds)} steps/s, busy ${(minute.busy / seconds / 10).toFixed(1)} %, longest gap ${ms(minute.longest)}, hangs ${minute.hangs}`);
      for (const [slot, seen] of watched) { write(`ok client    ${nameOf(slot)}: ${values(seen.minute)}`); seen.minute = calm(); }
    }
    minute = fresh();
  }, SUMMARY_MS).unref();

  // The latest values in one line, for the developer notes
  const latest = slot => {
    const last = watched.get(slot)?.last;
    return last ? `${Math.round(last.fps)} Bilder/s, Ping ${ms(last.ping)}` : '';
  };

  return { timed, loop, hang, join, leave, report, latest };
};

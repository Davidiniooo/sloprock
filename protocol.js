'use strict';

/* Binary messages from the server to the browsers. Used by both sides, so they always match.
   Everything rare (joining, buying, money) is sent as JSON instead, see server/server.js. */
const PROTOCOL = (() => {
  const SNAPSHOT = 1, WORLD = 2;
  const GONE = 255;                                   // damage of a block that is no longer there
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];    // directions a player can mine in
  const KEYS = { left: 1, right: 2, up: 4, down: 8, fire: 16 };   // bits of the pressed keys
  const TICKS = 60;                                   // steps of the game per second
  const SCALE = 24, SHIFT = 64;                       // drone positions are sent in 1/24 blocks, from -64 to 2666
  const HEAD = 5, PLAYER = 17, DRONE = 9, STRIKE = 14, CHANGE = 5, MOLE = 4;

  const dirIndex = dir => DIRS.findIndex(d => d[0] === dir[0] && d[1] === dir[1]);

  /* One snapshot = where everybody is, plus what happened since the last one:
     strikes [{ slot, i, dir, gain, luck, laser }] (luck = what lucky finds added, not in gain), changes = Map of block index -> damage (0 to GONE) */
  function encodeSnapshot({ tick, players, drones, moles = [], strikes, changes }) {
    const size = HEAD + 1 + players.length * PLAYER + 2 + drones.length * DRONE + 2 + strikes.length * STRIKE + 4 + changes.size * CHANGE + 1 + moles.length * MOLE;
    const v = new DataView(new ArrayBuffer(size));
    let o = 0;
    v.setUint8(o, SNAPSHOT); v.setUint32(o + 1, tick, true); o += HEAD;
    v.setUint8(o, players.length); o += 1;
    for (const p of players) {
      v.setUint8(o, p.slot);
      v.setUint8(o + 1, (p.face > 0 ? 1 : 0) | (p.jet ? 2 : 0) | (p.dry ? 4 : 0) | (p.target ? 8 : 0) | dirIndex(p.aim) << 4
        | (p.charge > 0 ? 64 : 0) | (p.charge >= 1 ? 128 : 0));
      v.setFloat32(o + 2, p.x, true);
      v.setFloat32(o + 6, p.y, true);
      v.setFloat32(o + 10, p.vy, true);
      v.setUint16(o + 14, Math.round(p.fuel * 65535), true);
      v.setUint8(o + 16, Math.round((p.rush || 0) * 255));
      o += PLAYER;
    }
    v.setUint16(o, drones.length, true); o += 2;
    for (const d of drones) {
      v.setUint16(o, Math.round((d.x + SHIFT) * SCALE), true);
      v.setUint16(o + 2, Math.round((d.y + SHIFT) * SCALE), true);
      v.setInt16(o + 4, d.shotX, true);
      v.setInt16(o + 6, d.shotY, true);
      v.setUint8(o + 8, d.shot ? 1 : 0);
      o += DRONE;
    }
    v.setUint16(o, strikes.length, true); o += 2;
    for (const s of strikes) {
      v.setUint8(o, s.slot);
      v.setUint8(o + 1, dirIndex(s.dir) | (s.laser ? 4 : 0));
      v.setUint32(o + 2, s.i, true);
      v.setFloat32(o + 6, s.gain, true);
      v.setFloat32(o + 10, s.luck, true);
      o += STRIKE;
    }
    v.setUint32(o, changes.size, true); o += 4;
    for (const [i, hurt] of changes) {
      v.setUint32(o, i, true);
      v.setUint8(o + 4, hurt);
      o += CHANGE;
    }
    v.setUint8(o, moles.length); o += 1;
    for (const m of moles) {
      v.setUint16(o, Math.round((m.x + SHIFT) * SCALE), true);
      v.setUint16(o + 2, Math.round((m.y + SHIFT) * SCALE), true);
      o += MOLE;
    }
    return v.buffer;
  }

  function decodeSnapshot(buffer) {
    const v = new DataView(buffer), s = { tick: v.getUint32(1, true), players: [], drones: [], moles: [], strikes: [], changes: [] };
    let o = HEAD;
    for (let n = v.getUint8(o++); n > 0; n--, o += PLAYER) {
      const flags = v.getUint8(o + 1);
      s.players.push({
        slot: v.getUint8(o), face: flags & 1 ? 1 : -1, jet: !!(flags & 2), dry: !!(flags & 4), target: !!(flags & 8), aim: DIRS[flags >> 4 & 3],
        firing: !!(flags & 64), burning: !!(flags & 128),   // laser drill: key held, and hot enough to burn
        x: v.getFloat32(o + 2, true), y: v.getFloat32(o + 6, true), vy: v.getFloat32(o + 10, true), fuel: v.getUint16(o + 14, true) / 65535, rush: v.getUint8(o + 16) / 255,
      });
    }
    let n = v.getUint16(o, true);
    for (o += 2; n > 0; n--, o += DRONE) {
      s.drones.push({
        x: v.getUint16(o, true) / SCALE - SHIFT, y: v.getUint16(o + 2, true) / SCALE - SHIFT,
        shotX: v.getInt16(o + 4, true), shotY: v.getInt16(o + 6, true), shot: v.getUint8(o + 8) === 1,
      });
    }
    n = v.getUint16(o, true);
    for (o += 2; n > 0; n--, o += STRIKE) {
      s.strikes.push({ slot: v.getUint8(o), dir: DIRS[v.getUint8(o + 1) & 3], laser: v.getUint8(o + 1) > 3, i: v.getUint32(o + 2, true), gain: v.getFloat32(o + 6, true), luck: v.getFloat32(o + 10, true) });
    }
    n = v.getUint32(o, true);
    for (o += 4; n > 0; n--, o += CHANGE) s.changes.push([v.getUint32(o, true), v.getUint8(o + 4)]);
    n = v.getUint8(o);
    for (o += 1; n > 0; n--, o += MOLE) s.moles.push({ x: v.getUint16(o, true) / SCALE - SHIFT, y: v.getUint16(o + 2, true) / SCALE - SHIFT });
    return s;
  }

  // The whole mountain: one byte of damage per cell
  function encodeWorld(hurt) {
    const bytes = new Uint8Array(1 + hurt.length);
    bytes[0] = WORLD;
    bytes.set(hurt, 1);
    return bytes.buffer;
  }
  const decodeWorld = buffer => new Uint8Array(buffer, 1);
  const typeOf = buffer => new Uint8Array(buffer, 0, 1)[0];

  /* What makes the game stutter? Used by the browser for its display and by the server for its
     log, so both say the same. window = the last second in one browser:
     fps, frame = longest picture, gap = longest time without a snapshot, ping (ms),
     paused = browser or tab stood still. server = longest hang of the server (ms). */
  const LAG = { fps: 40, frame: 150, gap: 150, ping: 150, server: 80, pause: 1000 };

  function judgeLag({ fps, frame, gap, ping, paused }, server) {
    const causes = [], slow = paused || fps < LAG.fps || frame >= LAG.frame;
    if (server >= LAG.server) causes.push('server');
    if (paused) causes.push('pause');
    else if (slow) causes.push('client');
    // A hang on either side also delays the messages. The network is only to blame for the rest.
    const explained = server + (slow ? frame : 0);
    if (gap - explained >= LAG.gap || ping - explained >= LAG.ping) causes.push('network');
    return causes;
  }

  return { LAG, judgeLag, SNAPSHOT, WORLD, GONE, KEYS, TICKS, encodeSnapshot, decodeSnapshot, encodeWorld, decodeWorld, typeOf };
})();

'use strict';

/* Start page: make a lobby, join one with its code, or go on in one played before. The browser
   remembers those (written by game.js), the server never lists lobbies on its own. */
(() => {
  const $ = id => document.getElementById(id);
  const LOBBIES_KEY = 'sloprock-lobbies';   // the same as in game.js
  const SHOWN = 6;

  function note(text) {
    $('homeNote').textContent = text;
    $('homeNote').hidden = !text;
  }
  const open = code => { location.href = `/${code}/`; };
  const ask = async codes => (await fetch(`/lobbies?codes=${codes.join()}`)).json();

  $('createButton').addEventListener('click', async () => {
    $('createButton').disabled = true;
    note('');
    try {
      const { code } = await (await fetch('/lobbies', { method: 'POST' })).json();
      if (code) open(code);
      else note('Gerade sind zu viele Lobbys offen. Versucht es gleich noch mal.');
    } catch { note('Der Server antwortet nicht.'); }
    $('createButton').disabled = false;
  });

  // A whole invitation link works too
  const readCode = text => /(?:^|\/)([a-z0-9]{6})\/?$/i.exec(text.trim())?.[1].toUpperCase();
  $('joinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const code = readCode($('codeInput').value);
    if (!code) { note('Ein Code hat 6 Zeichen.'); return; }
    try {
      if ((await ask([code])).length) open(code);
      else note(`Die Lobby ${code} gibt es nicht.`);
    } catch { note('Der Server antwortet nicht.'); }
  });

  async function showPlayed() {
    let codes = [];
    try { codes = JSON.parse(localStorage.getItem(LOBBIES_KEY)) || []; } catch { /* works without */ }
    if (!codes.length) return;
    let found;
    try { found = await ask(codes); } catch { return; }
    $('played').hidden = !found.length;
    $('playedList').replaceChildren(...found.slice(0, SHOWN).map(l => {
      const li = document.createElement('li'), a = document.createElement('a');
      const state = l.started ? `Karte ${mapOf(l.map).name}, ${pct(l.share)} abgetragen, ${clock(Math.floor(l.playTime))} gespielt` : 'Noch nicht gestartet';
      a.href = `/${l.code}/`;
      for (const [tag, text] of [['b', l.code], ['span', state], ['small', l.players ? `${l.players} ${l.players === 1 ? 'spielt' : 'spielen'} gerade` : 'Niemand da']]) {
        const part = document.createElement(tag);
        part.textContent = text;
        a.append(part);
      }
      li.append(a);
      return li;
    }));
  }
  addEventListener('pageshow', showPlayed);   // also when coming back from a game

  // Sent here by the server
  const asked = new URLSearchParams(location.search), missing = readCode(asked.get('missing') || ''), busy = readCode(asked.get('busy') || '');
  if (missing) note(`Die Lobby ${missing} gibt es nicht.`);
  if (busy) { note('Gerade sind zu viele Lobbys offen. Versucht es gleich noch mal.'); $('codeInput').value = busy; }
  if (missing || busy) history.replaceState(null, '', '/');
})();

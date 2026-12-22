'use strict';

/* The developer notes from playtesting. They live in one Markdown file that may also be edited
   by hand, so it is read again every time and only the note in question is touched:

     ## 2026-12-22 00:04, Name

     > the text, quoted, so that nothing in it can be mistaken for the rest of the file

     facts about the game at that moment

   Next to it, a second file holds nothing but the texts, for copying. Whatever gets changed or
   deleted is kept in a third one, because everybody in the game may do that. */

const crypto = require('crypto');
const fs = require('fs').promises;

const TITLE = '# Sloprock: Notizen vom Testen\n\n';
const MAX_BYTES = 1024 * 1024;   // then no more notes are taken

const quote = text => text.split('\n').map(l => `> ${l}`.trimEnd()).join('\n');

// One note as it stands in the file -> { id, head, text, facts }. The id changes with the content.
function parse(raw) {
  const [first, ...lines] = raw.replace(/\r\n?/g, '\n').split('\n');
  const from = lines.findIndex(l => l.startsWith('>'));
  let to = from;
  while (to >= 0 && to < lines.length && lines[to].startsWith('>')) to++;
  const note = { id: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16), head: first.replace(/^## */, '').trim() };
  // Without a quote somebody has written it by hand: then all of it is the text
  if (from < 0) return { ...note, text: lines.join('\n').trim(), facts: '' };
  return {
    ...note, text: lines.slice(from, to).map(l => l.replace(/^> ?/, '')).join('\n'),
    facts: [...lines.slice(0, from), ...lines.slice(to)].join('\n').trim(),
  };
}
const build = ({ head, text, facts }) => `## ${head}\n\n${quote(text)}\n\n${facts ? `${facts}\n\n` : ''}`;

module.exports = function createNotes({ file, plain, old }) {
  // One job after the other, so that two people saving at once do not overwrite each other
  let last = Promise.resolve();
  function queue(job) {
    const run = last.then(job);
    last = run.catch(() => { /* whoever asked gets the error */ });
    return run;
  }

  async function read() {
    let text = '';
    try { text = await fs.readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parts = text.split(/^(?=## )/m), start = parts.length && !parts[0].startsWith('## ') ? parts.shift() : '';
    return { start, parts };
  }
  // First next to it, then rename: a crash while writing never damages the notes
  async function put(name, text) {
    await fs.writeFile(name + '.tmp', text);
    await fs.rename(name + '.tmp', name);
  }
  const putPlain = parts => put(plain, parts.map(p => parse(p).text).filter(Boolean).join('\n\n') + '\n');
  async function write({ start, parts }) {
    await put(file, (start || TITLE) + parts.join(''));
    await putPlain(parts);
  }

  // Changes one note, or deletes it if text is null. Returns false if it no longer is what the player saw.
  const change = (id, text) => queue(async () => {
    const all = await read(), at = all.parts.findIndex(p => parse(p).id === id);
    if (at < 0) return false;
    await fs.appendFile(old, all.parts[at].trimEnd() + '\n\n');
    if (text === null) all.parts.splice(at, 1);
    else all.parts[at] = build({ ...parse(all.parts[at]), text });
    await write(all);
    return true;
  });

  return {
    list: () => queue(async () => (await read()).parts.map(parse)),
    // Returns false if the file is full
    add: note => queue(async () => {
      const all = await read();
      if (all.parts.join('').length > MAX_BYTES) return false;
      if (all.parts.length) all.parts.push(all.parts.pop().trimEnd() + '\n\n');   // after editing by hand
      all.parts.push(build(note));
      await write(all);
      return true;
    }),
    change,
    // Notes from before there was a plain file, or edited by hand while the server was off
    refresh: () => queue(async () => { const { parts } = await read(); if (parts.length) await putPlain(parts); }),
  };
};

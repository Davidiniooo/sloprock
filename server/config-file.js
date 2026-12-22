'use strict';

/* Puts changed upgrades into the text of config.js, for the skill tree editor in the game.
   Only the values change: comments, order, formulas and icons stay as they are. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');

// Where the values of an object literal stand: key -> [from, to]. text[start] is its opening brace.
function valuesIn(text, start) {
  const found = {};
  let depth = 0, key = null, from = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '\'' || c === '"' || c === '`') {   // texts can contain anything, also "cost: 5"
      for (i++; text[i] !== c; i++) if (text[i] === '\\') i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); continue; }
    if (depth === 1 && key === null) {
      const m = /^([A-Za-z]\w*):\s*/.exec(text.slice(i, i + 40));
      if (m) { key = m[1]; i += m[0].length - 1; from = i + 1; continue; }
    }
    if (depth === 1 && key !== null && (c === ',' || c === '}')) {
      found[key] = [from, from + text.slice(from, i).trimEnd().length];
      key = null;
    }
    if ('{[('.includes(c)) depth++;
    if ('}])'.includes(c) && --depth === 0) return found;
  }
  throw new Error('config.js: an upgrade has no end');
}
const literal = v => typeof v === 'string' ? `'${v.replace(/[\\']/g, '\\$&')}'` : String(v);

// changes = { 'UPGRADES.laser.cost': 5, 'UPGRADES.laser.needs.0': 'reach', ... }
function rewrite(text, changes) {
  const edits = new Map();   // upgrade -> { key: value }, of needs and at the changed places only
  for (const [name, v] of Object.entries(changes)) {
    const [, id, key, place] = name.split('.');
    if (!edits.has(id)) edits.set(id, {});
    if (place === undefined) edits.get(id)[key] = v;
    else (edits.get(id)[key] ??= {})[place] = v;
  }
  for (const [id, values] of edits) {
    const start = text.indexOf(`{ id: '${id}',`, text.indexOf('const UPGRADES = ['));
    if (start < 0) throw new Error(`config.js: ${id} not found`);
    const places = valuesIn(text, start);
    const jobs = Object.entries(values).map(([key, v]) => {
      if (!places[key]) throw new Error(`config.js: ${id} has no ${key}`);
      const [from, to] = places[key];
      return { from, to, v: typeof v === 'object' ? Object.assign(vm.runInNewContext(text.slice(from, to)), v) : v };
    });
    for (const { from, to, v } of jobs.sort((a, b) => b.from - a.from)) {
      text = text.slice(0, from) + (typeof v === 'object' ? `[${[...v].map(literal).join(', ')}]` : literal(v)) + text.slice(to);
    }
  }
  return text;
}

// All values that such a config.js would lead to: path -> value
function standardsOf(text) {
  const box = vm.createContext({});
  vm.runInContext(text, box);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'tuning.js'), 'utf8'), box);
  return JSON.parse(vm.runInContext('JSON.stringify(Object.fromEntries([...TUNING.fields.values()].map(f => [f.path, f.standard])))', box));
}

/* Writes the changes into the file. expected = all values afterwards (path -> value): if the new text
   leads to anything else, for example because the file was edited meanwhile, nothing is written.
   Returns whether it was. backup = where the old one goes. */
function writeConfig(changes, expected, { file = path.join(ROOT, 'config.js'), backup }) {
  const old = fs.readFileSync(file, 'utf8'), text = rewrite(old, changes), now = standardsOf(text);
  const names = Object.keys(expected);
  if (names.length !== Object.keys(now).length || names.some(name => now[name] !== expected[name])) return false;
  if (backup) fs.writeFileSync(backup, old);
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
  return true;
}

module.exports = { rewrite, standardsOf, writeConfig };

'use strict';

/* Small helpers for everything that builds a page: the game, the editor, the start page and balance.html. */
const FONT = 'Bahnschrift, "DIN Alternate", system-ui, sans-serif';   // for canvases, the same as in style.css
const LOBBIES_KEY = 'sloprock-lobbies';   // in localStorage: codes of the lobbies played last

const $ = id => document.getElementById(id);
const setText = (e, text) => { if (e.textContent !== text) e.textContent = text; };

// props are properties of the element, or attributes if it has no such property
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...children.filter(c => c !== null && c !== undefined));
  return e;
}
function svg(tag, attributes = {}, ...children) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}

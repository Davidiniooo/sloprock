'use strict';

/* The line between server.js and the process of a lobby, the same at both ends.
   port = the other process, handlers = { name(value, socket) } for what comes from there.
   tell sends something, ask also returns a promise for what the handler over there returns. */
module.exports = function createLink(port, handlers) {
  const waiting = new Map();   // number of a question -> { resolve, reject }
  let last = 0;

  // The callback keeps a closed line from throwing: then the other end is gone anyway
  const post = (message, socket) => { if (port.connected) port.send(message, socket, () => { /* see above */ }); };

  port.on('message', async (m, socket) => {
    if (m.answer) {
      const question = waiting.get(m.answer);
      waiting.delete(m.answer);
      if (m.error) question?.reject(new Error(m.error));
      else question?.resolve(m.value);
      return;
    }
    try {
      const value = await handlers[m.name](m.value, socket);
      if (m.ask) post({ answer: m.ask, value });
    } catch (error) {
      if (m.ask) post({ answer: m.ask, error: error.message });
      else console.error(error);
    }
  });
  port.on('disconnect', () => {
    for (const { reject } of waiting.values()) reject(new Error('The other process is gone'));
    waiting.clear();
  });

  return {
    tell: (name, value, socket) => post({ name, value }, socket),
    ask: (name, value) => new Promise((resolve, reject) => {
      if (!port.connected) { reject(new Error('The other process is gone')); return; }
      waiting.set(++last, { resolve, reject });
      post({ ask: last, name, value });
    }),
  };
};

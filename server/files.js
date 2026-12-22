'use strict';

const fs = require('fs');

/* What is served, nothing else in the folder. PAGE_FILES belong to a lobby (/CODE/...),
   HOME_FILES to the start page (/...). */
exports.PAGE_FILES = ['index.html', 'style.css', 'dom.js', 'config.js', 'tuning.js', 'mountain.js', 'protocol.js', 'editor.js', 'game.js', 'balance.html', 'balance.js', 'model.js', 'balance-worker.js'];
exports.HOME_FILES = ['home.html', 'home.js', 'style.css', 'dom.js', 'config.js', 'tuning.js', 'mountain.js', 'balance.html', 'balance.js', 'model.js'];

// First next to it, then rename: a crash while writing never damages the file
exports.writeSafely = (file, text) => {
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
};

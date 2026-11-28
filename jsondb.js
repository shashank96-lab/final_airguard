// Tiny plain-text database: every table is one readable, editable JSON file in ./data
// (or DATA_DIR). No binary files, no native modules — open any of them in VS Code.
const fs = require('fs');
const path = require('path');

const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DIR, { recursive: true });
const cache = {};
const file = n => path.join(DIR, n + '.json');

// Returns the table (cached). Missing file -> fallback. A file with a JSON typo throws,
// so a hand-edit mistake can never silently overwrite your data.
function load(name, fallback) {
  if (name in cache) return cache[name];
  try { cache[name] = JSON.parse(fs.readFileSync(file(name), 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Cannot read ${file(name)} — fix the JSON syntax. (${e.message})`);
    cache[name] = fallback;
  }
  return cache[name];
}
// Writes the table to disk (atomically). Pass a value to replace the whole table.
function save(name, value) {
  if (value !== undefined) cache[name] = value;
  const tmp = file(name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cache[name], null, 2));
  fs.renameSync(tmp, file(name));
}
module.exports = { load, save, DIR };

// Fills data/training_data.json with sample readings from non-polluting industries.
// Replace the numbers in that file with your real dataset (it is plain JSON — edit it in VS Code).
// Run: npm run seed (append) · npm run seed:reset (replace) · start auto-seeds only if the file is empty.
const { load, save, DIR } = require('./jsondb');
const rows = load('training_data', []);

if (process.argv.includes('--ifempty') && rows.length > 0) {
  console.log(`Training data already present (${rows.length} rows), skipping seed.`);
  process.exit(0);
}
const base = { co2: 0.04, no2: 0.0002, so2: 0.0002, hg: 0.000001, co: 0.0005 };
let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const fresh = [...Array(12)].map(() => Object.fromEntries(Object.entries(base).map(([k, v]) => [k, +(v * (0.75 + rand() * 0.5)).toPrecision(3)])));
const out = process.argv.includes('--reset') ? fresh : [...rows, ...fresh];
save('training_data', out);
console.log(`training_data.json now has ${out.length} rows → ${DIR}`);

const fs = require('fs');
const p = 'apps/web/src/features/trades/Trades.tsx';
let s = fs.readFileSync(p, 'utf8');
const marker = '            {/* NEW_METRICS_DONE */}\n';
const replacement = fs.readFileSync('scratch/replacement.txt', 'utf8') + '\n';
const idx = s.indexOf(marker);
console.log('marker found at:', idx);
if (idx === -1) {
  console.log('MARKER NOT FOUND');
  process.exit(1);
}
s = s.replace(marker, replacement, 1);
fs.writeFileSync(p, s);
console.log('done');
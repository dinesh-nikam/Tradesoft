const fs = require('fs');
const p = 'apps/web/src/features/trades/Trades.tsx';
let s = fs.readFileSync(p, 'utf8');
const old = '<DecimalMetric label="Recovery factor" value={audit.recovery_factor} />\n            </div>\n';
const idx = s.indexOf(old);
console.log('found at:', idx);
if (idx === -1) {
  console.log('NOT FOUND');
  process.exit(1);
}
const marker = '            {/* NEW_METRICS_INSERTED */}\n';
s = s.slice(0, idx + old.length) + marker + s.slice(idx + old.length);
fs.writeFileSync(p, s);
console.log('done');
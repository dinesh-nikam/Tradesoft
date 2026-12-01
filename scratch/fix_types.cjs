const fs = require('fs');
const files = [
  'packages/db/src/live-feed-cli.ts',
  'packages/db/src/multi-feed-cli.ts',
  'packages/db/src/moneycontrol-cli.ts',
  'packages/db/src/nse-polling-cli.ts',
  'packages/db/src/yahoo-feed-cli.ts',
  'packages/db/src/tradingview-cli.ts',
];
for (const f of files) {
  let s = fs.readFileSync(f, 'utf8');
  s = s.replace("const dbUrl =\n    process.env.DATABASE_URL;", "const dbUrl =\n    process.env.DATABASE_URL ?? '';");
  fs.writeFileSync(f, s);
  console.log('done:', f);
}
const fs = require('fs');
const files = [
  'packages/db/src/live-feed-cli.ts',
  'packages/db/src/multi-feed-cli.ts',
  'packages/db/src/moneycontrol-cli.ts',
  'packages/db/src/nse-polling-cli.ts',
  'packages/db/src/yahoo-feed-cli.ts',
  'packages/db/src/tradingview-cli.ts',
];
const old = "if (!apiKey || !accessToken || !tokensStr) {";
const neu = "if (!process.env.DATABASE_URL) {\n    console.error('DATABASE_URL environment variable is required');\n    process.exit(64);\n  }\n  if (!apiKey || !accessToken || !tokensStr) {";
for (const f of files) {
  let s = fs.readFileSync(f, 'utf8');
  if (s.includes(old)) {
    s = s.replace(old, neu);
    fs.writeFileSync(f, s);
    console.log('done:', f);
  } else {
    console.log('not found:', f);
  }
}
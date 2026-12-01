const fs = require('fs');
const files = [
  'packages/db/src/live-feed-cli.ts',
  'packages/db/src/multi-feed-cli.ts',
  'packages/db/src/moneycontrol-cli.ts',
  'packages/db/src/nse-polling-cli.ts',
  'packages/db/src/yahoo-feed-cli.ts',
  'packages/db/src/tradingview-cli.ts',
];
const old = "process.env.DATABASE_URL ?? 'postgresql://tradesoft_app:tradesoft_dev_app_pw@localhost:5432/tradesoft'";
const neu = "process.env.DATABASE_URL";
for (const f of files) {
  let s = fs.readFileSync(f, 'utf8');
  if (s.includes(old)) {
    s = s.replace(old, neu);
    fs.writeFileSync(f, s);
    console.log('fixed:', f);
  } else {
    console.log('not found in:', f);
  }
}
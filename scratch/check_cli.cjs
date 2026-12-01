const fs = require('fs');
const files = [
  'packages/db/src/multi-feed-cli.ts',
  'packages/db/src/moneycontrol-cli.ts',
  'packages/db/src/nse-polling-cli.ts',
  'packages/db/src/yahoo-feed-cli.ts',
  'packages/db/src/tradingview-cli.ts',
];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const lines = s.split('\n');
  console.log('=== ' + f + ' ===');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('process.exit') || lines[i].includes('if (!')) {
      console.log((i+1) + ': ' + lines[i].trim());
    }
  }
}
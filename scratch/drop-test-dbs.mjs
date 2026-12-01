import { createRequire } from 'node:module';
const require = createRequire('file:///D:/mirai/tradesoft/packages/db/package.json');
const pg = require('pg');
const client = new pg.Client({ connectionString: 'postgres://postgres@127.0.0.1:5432/postgres' });
await client.connect();
try {
  const { rows } = await client.query("select datname from pg_database where datname like 'ts_test_%' order by datname");
  for (const row of rows) {
    await client.query(`drop database if exists "${row.datname}" with (force)`);
    console.log('dropped', row.datname);
  }
  if (rows.length === 0) console.log('no scratch databases found');
} finally {
  await client.end();
}

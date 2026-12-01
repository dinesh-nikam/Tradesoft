import { createRequire } from 'node:module';

const require = createRequire('file:///D:/mirai/tradesoft/packages/db/package.json');
const pg = require('pg');

const ADMIN = 'postgres://postgres@127.0.0.1:5432/postgres';

const client = new pg.Client({ connectionString: ADMIN });
await client.connect();

try {
  const locks = await client.query(`
    select l.locktype, l.database, d.datname, l.classid, l.objid, l.objsubid, l.granted,
           a.pid, a.datname as session_db, a.state, a.wait_event_type, a.wait_event,
           left(a.query, 300) as query, a.backend_start, a.state_change
      from pg_locks l
      left join pg_database d on d.oid = l.database
      left join pg_stat_activity a on a.pid = l.pid
     where l.locktype = 'advisory'
     order by l.granted, a.pid
  `);
  console.log('=== ADVISORY LOCKS ===');
  console.log(JSON.stringify(locks.rows, null, 2));

  const sessions = await client.query(`
    select pid, datname, usename, state, wait_event_type, wait_event,
           backend_start, state_change, left(query, 300) as query
      from pg_stat_activity
     where datname like 'ts_test_%' or datname = 'tradesoft'
     order by datname, pid
  `);
  console.log('=== SESSIONS ===');
  console.log(JSON.stringify(sessions.rows, null, 2));

  const dbs = await client.query(`
    select datname from pg_database where datname like 'ts_test_%' order by datname
  `);
  console.log('=== SCRATCH DATABASES ===');
  console.log(JSON.stringify(dbs.rows, null, 2));
} finally {
  await client.end();
}

const tradesoft = new pg.Client({ connectionString: 'postgres://postgres@127.0.0.1:5432/tradesoft' });
try {
  await tradesoft.connect();
  const exists = await tradesoft.query(`select to_regclass('ops.schema_migration') as exists`);
  console.log('=== TRADESOFT MIGRATION TABLE ===');
  console.log(JSON.stringify(exists.rows, null, 2));
  if (exists.rows[0]?.exists) {
    const rows = await tradesoft.query(`
      select version, name, checksum, applied_at
        from ops.schema_migration
       order by version
    `);
    console.log(JSON.stringify(rows.rows, null, 2));
  }
} catch (error) {
  console.log('=== TRADESOFT DB INSPECTION FAILED ===');
  console.log(String(error));
} finally {
  await tradesoft.end().catch(() => {});
}

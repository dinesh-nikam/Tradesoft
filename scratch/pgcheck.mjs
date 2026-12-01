import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('file:///D:/mirai/tradesoft/packages/db/package.json');
const pg = require('pg');
const env = Object.fromEntries(readFileSync('D:/mirai/tradesoft/.env','utf8').split(/\r?\n/).filter(l => /^[A-Z0-9_]+=/.test(l)).map(l => { const i = l.indexOf('='); return [l.slice(0,i), l.slice(i+1)]; }));
for (const key of ['DATABASE_URL','MIGRATOR_DATABASE_URL']) {
  const url = env[key];
  if (!url) { console.log(key, 'MISSING'); continue; }
  try {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    const { rows } = await c.query("select current_user as u, r.rolsuper, r.rolcreatedb, r.rolcreaterole from pg_roles r where r.rolname = current_user");
    const u = new URL(url);
    console.log(key, 'host=' + u.hostname, 'port=' + u.port, 'db=' + u.pathname.slice(1), JSON.stringify(rows[0]));
    await c.end();
  } catch (e) { console.log(key, 'CONNECT_FAILED', e.message); }
}

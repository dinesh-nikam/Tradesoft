import { createScratchDatabase } from '../packages/testing/src/database.ts';
import { loadMigrations, migrate } from '../packages/db/src/migrate.ts';

const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/postgres';
const db = await createScratchDatabase(adminUrl);
const client = await db.connect();
try {
  const all = loadMigrations();
  console.log(
    'loaded migrations',
    all.length,
    'first',
    all[0]?.version,
    'last',
    all.at(-1)?.version,
  );

  const upto31 = all.filter((m) => m.version <= 31);
  console.time('migrate<=31');
  await migrate(client, upto31);
  console.timeEnd('migrate<=31');
  console.log('applied <=31');

  const m32 = all.filter((m) => m.version === 32);
  console.time('migrate32');
  await migrate(client, [...upto31, ...m32]);
  console.timeEnd('migrate32');
  console.log('applied 32');

  console.time('migrate33');
  await migrate(client);
  console.timeEnd('migrate33');
  console.log('applied 33');
} finally {
  console.log('closing client');
  await client.end();
  console.log('dropping database');
  await db.drop();
  console.log('done');
}

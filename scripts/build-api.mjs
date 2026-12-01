// Builds the API service for Prisma Compute: one bundled entry plus the
// runtime data file it reads, all inside apps/api/dist (the build output the
// service declaration ships — see apps/api/service.mjs).
import { cp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['apps/api/src/main.ts'],
  outfile: 'apps/api/dist/main.mjs',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  sourcemap: true,
  logLevel: 'info',
});

await mkdir('apps/api/dist/data', { recursive: true });
if (existsSync('packages/domain/data/common-passwords.txt')) {
  await cp('packages/domain/data/common-passwords.txt', 'apps/api/dist/data/common-passwords.txt');
}

await mkdir('apps/api/dist/migrations', { recursive: true });
await cp('packages/db/migrations', 'apps/api/dist/migrations', { recursive: true });

// Composer service declaration for the TradeSoft API. The app root (module.mjs
// at the repository root) provisions it; the app's entry (src/main.ts) imports
// it to read its database dependency, its input and its port.
import { type } from 'arktype';
import node from '@prisma/composer/node';
import { field, secretString } from '@prisma/composer/arktype';
import { compute, rawPostgres } from '@prisma/composer-prisma-cloud';

export default compute({
  name: 'api',
  deps: {
    db: rawPostgres(),
  },
  input: type({
    publicOrigin: field(type('string')),
    jwtSigningKeyCurrent: secretString(),
    'jwtSigningKeyPrevious?': secretString(),
    mfaEncryptionKey: secretString(),
    cursorSecret: secretString(),
    opsMetricsToken: secretString(),
  }),
  build: node({ module: import.meta.url, dir: './dist', entry: 'main.mjs' }),
});

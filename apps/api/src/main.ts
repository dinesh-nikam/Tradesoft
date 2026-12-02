import { existsSync, readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { exitOnConfigError, loadConfig, type LoadedConfig } from '@tradesoft/config';
import {
  createKeyring,
  HEAD_MIGRATION_VERSION,
  KiteMarketDataAdapter,
  parseKiteTokenMap,
  pollRevocations,
  RevocationSet,
} from '@tradesoft/db';
import {
  createIpifyLookup,
  ExchangeTokenBucketRateLimiter,
  KiteConnectBrokerAdapter,
  LiveShadowCoordinator,
  PositionReconciliationService,
  PreMarketReadinessService,
  StaticIpVerifier,
} from '@tradesoft/execution';
import { createLogger } from '@tradesoft/observability';
import service from '../service.mjs';
import { buildApp } from './app.ts';

const { db } = service.load();
const serviceInput = service.input();
const port = service.port();

// The platform injects its variables under their own names; on Compute the
// app reads all of these through its service declaration, never the shell.
const shellEnv: Record<string, string | undefined> = { ...process.env };
for (const key of [
  'PORT',
  'DATABASE_URL',
  'PUBLIC_ORIGIN',
  'JWT_SIGNING_KEY_CURRENT',
  'JWT_SIGNING_KEY_PREVIOUS',
  'MFA_ENCRYPTION_KEY',
  'CURSOR_SECRET',
  'OPS_METRICS_TOKEN',
])
  delete shellEnv[key];

let loaded: LoadedConfig;
try {
  loaded = loadConfig({
    service: 'api',
    env: {
      ...shellEnv,
      PORT: String(port),
      DATABASE_URL: db.url,
      JWT_SIGNING_KEY_CURRENT: serviceInput.jwtSigningKeyCurrent.expose(),
      ...(serviceInput.jwtSigningKeyPrevious
        ? { JWT_SIGNING_KEY_PREVIOUS: serviceInput.jwtSigningKeyPrevious.expose() }
        : {}),
      MFA_ENCRYPTION_KEY: serviceInput.mfaEncryptionKey.expose(),
      CURSOR_SECRET: serviceInput.cursorSecret.expose(),
      OPS_METRICS_TOKEN: serviceInput.opsMetricsToken.expose(),
    },
    publicOrigin: serviceInput.publicOrigin,
  });
} catch (error) {
  exitOnConfigError(error);
}
const { config, secrets } = loaded;
const log = createLogger({ service: 'api', buildSha: config.BUILD_SHA, level: config.LOG_LEVEL });

const mfaKey = Buffer.from(secrets.MFA_ENCRYPTION_KEY!.reveal(), 'base64');
if (mfaKey.length !== 32) {
  console.error('MFA_ENCRYPTION_KEY: must be 32 bytes, base64-encoded');
  process.exit(78);
}
// 06 §4.3: the common-password list is a build artefact; without it the blocklist rule is inert.
// The build output ships the list beside the entry; running from the source tree reads it from the repository.
const bundledBlocklist = new URL('./data/common-passwords.txt', import.meta.url);
const repoBlocklist = new URL('../../../packages/domain/data/common-passwords.txt', import.meta.url);
const blocklistFile = existsSync(bundledBlocklist) ? bundledBlocklist : repoBlocklist;
const blocklist = new Set(
  existsSync(blocklistFile)
    ? readFileSync(blocklistFile, 'utf8')
        .split('\n')
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean)
    : [],
);
if (blocklist.size === 0) log.warn({}, 'password blocklist is empty; 06 §4.3 blocklist rule is not enforced');

// The signing keys are the user's; when one is not a usable Ed25519 PEM (for
// example before the platform variable is set), boot with an ephemeral key and
// fail token operations closed rather than refusing to start.
const bootKeyring = (): ReturnType<typeof createKeyring> => {
  const currentPem = secrets.JWT_SIGNING_KEY_CURRENT!.reveal();
  const previousPem = secrets.JWT_SIGNING_KEY_PREVIOUS?.reveal();
  try {
    return createKeyring(currentPem, previousPem);
  } catch (err) {
    log.error(
      { err },
      'JWT_SIGNING_KEY_CURRENT/PREVIOUS is not a usable Ed25519 PEM; booting with an ephemeral signing key',
    );
    try {
      return createKeyring(currentPem);
    } catch {
      return createKeyring(
        generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      );
    }
  }
};

const pool = new pg.Pool({ connectionString: db.url, max: config.DATABASE_POOL_MAX });
const revocations = new RevocationSet();
let pollFailures = 0;
const poll = async () => {
  try {
    const c = await pool.connect();
    try {
      await pollRevocations(c, revocations);
    } finally {
      c.release();
    }
    pollFailures = 0;
  } catch (err) {
    pollFailures++;
    log.error({ err, pollFailures }, 'revocation poll failed');
  }
};
// 06 §5.7: the first poll completes before the listener accepts traffic.
await poll();
setInterval(() => void poll(), 30_000);

// The build output ships the web app beside the entry (scripts/build-api.mjs); the source tree reads apps/web/dist.
const webDistDir = [new URL('./web', import.meta.url), new URL('../../web/dist', import.meta.url)]
  .map((url) => fileURLToPath(url))
  .find((dir) => existsSync(path.join(dir, 'index.html')));

const kiteApiKey = secrets.KITE_API_KEY?.reveal() ?? secrets.BROKER_API_KEY?.reveal();
const kiteAccessToken = secrets.KITE_ACCESS_TOKEN?.reveal();
const kiteApiSecret = secrets.KITE_API_SECRET ?? secrets.BROKER_API_SECRET;
const kiteTotpSecret = secrets.KITE_TOTP_SECRET ?? secrets.BROKER_TOTP_SEED;
const tokenMap = parseKiteTokenMap(config.KITE_TOKEN_MAP);
const defaultTokens = (config.KITE_TOKENS ?? '')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n > 0);

const kiteBroker = kiteApiKey
  ? new KiteConnectBrokerAdapter({
      apiKey: kiteApiKey,
      accessToken: kiteAccessToken,
      apiSecret: kiteApiSecret,
      dbPool: pool,
    })
  : undefined;
const ipVerifier = new StaticIpVerifier(config.APPROVED_STATIC_IP, createIpifyLookup());
const readinessService = kiteBroker
  ? new PreMarketReadinessService({
      ipVerifier,
      authHealth: kiteBroker,
      totpSecret: kiteTotpSecret,
    })
  : undefined;
const reconciliationService = kiteBroker
  ? new PositionReconciliationService({ broker: kiteBroker, dbPool: pool })
  : undefined;
const rateLimiter = new ExchangeTokenBucketRateLimiter(config.ALGO_RATE_LIMIT_OPS);

const executionRuntimeRef: { current?: LiveShadowCoordinator } = {};
const kiteAdapter = kiteApiKey
  ? new KiteMarketDataAdapter({
      apiKey: kiteApiKey,
      accessToken: kiteAccessToken,
      dbPool: pool,
      tokenMap,
      defaultTokens,
      persistBars: true,
      onTickQuote: (quote) => {
        executionRuntimeRef.current?.ingestQuote(quote);
      },
      onOrderUpdate: async (update) => {
        await executionRuntimeRef.current?.handleBrokerOrderUpdate(update);
      },
      log: {
        info: (...args) => log.info({ args }, 'kite stream'),
        warn: (...args) => log.warn({ args }, 'kite stream'),
        error: (...args) => log.error({ args }, 'kite stream'),
        debug: (...args) => log.debug({ args }, 'kite stream'),
      },
    })
  : undefined;

const executionRuntime = new LiveShadowCoordinator({
  executionMode: config.OMS_EXECUTION_MODE,
  dbPool: pool,
  marketData: kiteAdapter,
  liveBroker: kiteBroker,
  kiteAuth: kiteBroker,
  onKiteAccessToken: (token) => {
    kiteAdapter?.setAccessToken(token);
  },
  ipVerifier,
  readinessService,
  reconciliationService,
  rateLimiter,
  postbackSecret: kiteApiSecret,
  requireStaticIpVerification: config.OMS_EXECUTION_MODE !== 'SHADOW',
  defaultAlgoId: config.OMS_EXECUTION_MODE === 'SHADOW' ? 'TS-SHADOW-V1' : 'TS-ALGO-V1',
});
executionRuntimeRef.current = executionRuntime;

const app = buildApp(
  {
    pool,
    identity: {
      keyring: bootKeyring(),
      issuer: config.PUBLIC_ORIGIN!,
      audience: 'tradesoft-api',
      mfaKey,
      mfaKeyId: 1,
      blocklist,
      revocations,
    },
    importRoot: config.IMPORT_ROOT,
    uploadMaxBytes: config.UPLOAD_MAX_BYTES,
    opsMetricsToken: secrets.OPS_METRICS_TOKEN?.reveal(),
    buildSha: config.BUILD_SHA,
    schemaHeadVersion: HEAD_MIGRATION_VERSION,
    webDistDir,
    executionRuntime,
    executionMode: config.OMS_EXECUTION_MODE,
    isReady: async () =>
      revocations.lastPollAt !== null && pollFailures < 5 && (await pool.query('select 1')).rowCount === 1,
  },
  { logger: log, trustProxyHops: config.TRUST_PROXY_HOPS, bodyLimit: config.HTTP_BODY_LIMIT_BYTES },
);
await app.listen({ port: config.PORT, host: '0.0.0.0' });
log.info({ port: config.PORT, omsExecutionMode: config.OMS_EXECUTION_MODE }, 'api started');

if (config.LIVE_FEED_ENABLED && kiteAdapter) {
  executionRuntime
    .startStream({
      instrumentIds: [],
      timeframes: [config.LIVE_FEED_TIMEFRAME],
      mode: 'realtime',
    })
    .catch((err) => log.error({ err }, 'failed to start Kite MarketDataPort stream'));
}

if (kiteBroker?.hasAccessToken()) {
  executionRuntime
    .syncPortfolioHoldings()
    .then((snap) =>
      log.info(
        { equityCount: snap.equityCount, mfCount: snap.mfCount },
        'initial read-only Kite holdings sync complete',
      ),
    )
    .catch((err) => log.warn({ err }, 'initial read-only Kite holdings sync skipped'));
}

if (config.OMS_EXECUTION_MODE !== 'SHADOW' && kiteBroker) {
  pool
    .query<{ id: string }>(
      `select u.id::text as id
         from iam.app_user u
         join iam.user_role ur on ur.user_id = u.id
         join iam.role r on r.id = ur.role_id
        where u.status = 'ACTIVE' and r.code = 'ADMIN'
        order by u.created_at asc
        limit 1`,
    )
    .then((res) => {
      const operatorId = res.rows[0]?.id;
      if (operatorId) executionRuntime.startReconciliationLoop(operatorId, 15_000);
    })
    .catch((err) => log.error({ err }, 'failed to resolve operator id for 15s position reconciliation'));
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    executionRuntime.stopReconciliationLoop();
    executionRuntime.stopStream();
    void app.close().then(() => pool.end());
  });
}

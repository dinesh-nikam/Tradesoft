import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { registerPlatform, requestId, type ApiDeps } from './platform.ts';
import { registerRoutes } from './routes.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerReferenceRoutes } from './routes-reference.ts';
import { registerIngestionRoutes } from './routes-ingestion.ts';
import { registerMarketDataRoutes } from './routes-market-data.ts';
import { registerAnalyticsRoutes } from './routes-analytics.ts';
import { registerChartRoutes } from './routes-charts.ts';
import { registerSavedViewRoutes } from './routes-saved-views.ts';
import { registerBreadthRoutes } from './routes-breadth.ts';
import { registerRSRoutes } from './routes-rs.ts';
import { registerDashboardRoutes } from './routes-dashboard.ts';
import { registerScannerRoutes } from './routes-scanners.ts';
import { registerTradeRoutes } from './routes-trades.ts';
import { registerBacktestRoutes } from './routes-backtest.ts';
import { registerResearchRoutes } from './routes-research.ts';
import { registerAgentRoutes } from './routes-agents.ts';
import { registerToolsRoutes } from './routes-tools.ts';
import { registerLevelsRoutes } from './routes-levels.ts';
import { registerExecutionRoutes } from './routes-execution.ts';

export interface AppOptions {
  logger?: FastifyBaseLogger;
  trustProxyHops?: number;
  bodyLimit?: number;
  /** Extra registrations before boot, used by tests of the route-enforcement hook. */
  configure?: (app: FastifyInstance) => void;
}

export function buildApp(deps: ApiDeps, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({
    ...(options.logger ? { loggerInstance: options.logger } : { logger: false }),
    // 07 §3.4 TRUST_PROXY_HOPS: trust exactly that many proxies in front of the process.
    trustProxy: (_address: string, hop: number) => hop < (options.trustProxyHops ?? 1),
    bodyLimit: options.bodyLimit ?? 1_048_576,
    genReqId: (req) => requestId(req.headers['x-request-id']),
    disableRequestLogging: true,
  }) as unknown as FastifyInstance;
  registerPlatform(app, deps);
  registerRoutes(app, deps);
  registerAdminRoutes(app, deps);
  registerReferenceRoutes(app, deps);
  registerIngestionRoutes(app, deps);
  registerMarketDataRoutes(app, deps);
  registerAnalyticsRoutes(app, deps);
  registerChartRoutes(app, deps);
  registerSavedViewRoutes(app, deps);
  registerBreadthRoutes(app, deps);
  registerRSRoutes(app, deps);
  registerDashboardRoutes(app, deps);
  registerScannerRoutes(app, deps);
  registerTradeRoutes(app, deps);
  registerBacktestRoutes(app, deps);
  registerResearchRoutes(app, deps);
  registerAgentRoutes(app, deps);
  registerToolsRoutes(app);
  registerLevelsRoutes(app, deps);
  registerExecutionRoutes(app, deps);
  options.configure?.(app);
  return app;
}

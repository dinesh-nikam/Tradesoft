import { Decimal } from 'decimal.js';
import type pg from 'pg';
import type { Secret } from '@tradesoft/config';
import type { DecimalString, OrderRecord, PositionRecord } from '@tradesoft/contracts';
import { replaceBrokerHoldingsSnapshot, replaceMfHoldingsSnapshot } from '@tradesoft/db';
import type {
  BarStreamEvent,
  MarketDataPort,
  SubscribeBarsRequest,
  SubscriptionHandle,
} from '@tradesoft/domain';
import type {
  BrokerExecutionPort,
  BrokerHoldingSnapshot,
  BrokerMfHoldingSnapshot,
  BrokerModifyOrderRequest,
  BrokerPlaceOrderResult,
  L1Quote,
} from './broker-port.ts';
import {
  OrderExecutionService,
  type ExecuteOrderOutcome,
  type ExecuteOrderRequest,
  type OmsExecutionMode,
} from './execution-service.ts';
import {
  applyBrokerOrderUpdate,
  verifyKitePostbackChecksum,
  type KiteOrderPostback,
} from './kite-broker-adapter.ts';
import { PositionReconciliationService, type ReconciliationResult } from './reconciliation-service.ts';
import {
  MultiLegExecutionRouter,
  type MultiLegBasketRequest,
  type MultiLegBasketResult,
} from './multi-leg-router.ts';
import type {
  ExchangeTokenBucketRateLimiter,
  PreMarketReadinessService,
  StaticIpVerifier,
} from './sebi-compliance.ts';
import { ShadowOrderBookSimulator, type ShadowFillMetrics } from './shadow-simulator.ts';

function dec(v: string): DecimalString {
  return v as DecimalString;
}

export interface ShadowPositionSnapshot extends PositionRecord {
  readonly lastPrice: string | null;
  readonly marketValue: string | null;
  readonly unrealizedPnl: string;
}

export interface LiveShadowStreamMetrics {
  readonly ticksReceived: number;
  readonly barsReceived: number;
  readonly gapsDetected: number;
  readonly reconnectAttempts: number;
  readonly streamErrors: number;
  readonly lastHeartbeatAt: string | null;
  readonly lastBarAt: string | null;
}

export interface LiveShadowEventSummary {
  readonly at: string;
  readonly kind: BarStreamEvent['kind'];
  readonly summary: string;
}

export interface PremarketStatusSnapshot {
  readonly ready: boolean;
  readonly egressIp: string;
  readonly reason: string | null;
  readonly checkedAt: string;
}

export interface PortfolioHoldingsSyncSnapshot {
  readonly syncedAt: string | null;
  readonly brokerAdapterId: string;
  readonly equityCount: number;
  readonly mfCount: number;
  readonly equityInvestedValue: string;
  readonly equityCurrentValue: string;
  readonly equityUnrealizedPnl: string;
  readonly mfInvestedValue: string;
  readonly mfCurrentValue: string;
  readonly mfUnrealizedPnl: string;
  readonly totalCurrentValue: string;
  readonly totalUnrealizedPnl: string;
  readonly equityHoldings: readonly BrokerHoldingSnapshot[];
  readonly mfHoldings: readonly BrokerMfHoldingSnapshot[];
}

export function summarizePortfolioHoldings(params: {
  syncedAt: string | null;
  brokerAdapterId: string;
  equityHoldings: readonly BrokerHoldingSnapshot[];
  mfHoldings: readonly BrokerMfHoldingSnapshot[];
}): PortfolioHoldingsSyncSnapshot {
  let equityInvested = new Decimal(0);
  let equityCurrent = new Decimal(0);
  let equityPnl = new Decimal(0);

  for (const h of params.equityHoldings) {
    const qty = new Decimal(h.quantity).plus(h.t1Quantity);
    equityInvested = equityInvested.plus(qty.mul(h.averagePrice));
    equityCurrent = equityCurrent.plus(qty.mul(h.lastPrice));
    equityPnl = equityPnl.plus(h.pnl);
  }

  let mfInvested = new Decimal(0);
  let mfCurrent = new Decimal(0);
  let mfPnl = new Decimal(0);

  for (const m of params.mfHoldings) {
    const units = new Decimal(m.quantity);
    mfInvested = mfInvested.plus(units.mul(m.averagePrice));
    mfCurrent = mfCurrent.plus(units.mul(m.lastPrice));
    mfPnl = mfPnl.plus(m.pnl);
  }

  return {
    syncedAt: params.syncedAt,
    brokerAdapterId: params.brokerAdapterId,
    equityCount: params.equityHoldings.length,
    mfCount: params.mfHoldings.length,
    equityInvestedValue: equityInvested.toFixed(2),
    equityCurrentValue: equityCurrent.toFixed(2),
    equityUnrealizedPnl: equityPnl.toFixed(2),
    mfInvestedValue: mfInvested.toFixed(2),
    mfCurrentValue: mfCurrent.toFixed(2),
    mfUnrealizedPnl: mfPnl.toFixed(2),
    totalCurrentValue: equityCurrent.plus(mfCurrent).toFixed(2),
    totalUnrealizedPnl: equityPnl.plus(mfPnl).toFixed(2),
    equityHoldings: params.equityHoldings,
    mfHoldings: params.mfHoldings,
  };
}

export interface LiveShadowStatusSnapshot {
  readonly executionMode: OmsExecutionMode;
  readonly liveBrokerConfigured: boolean;
  readonly brokerAdapterId: string;
  readonly health: {
    readonly connected: boolean;
    readonly lastEventAt: string | null;
    readonly errorCount: number;
  };
  readonly metrics: LiveShadowStreamMetrics;
  readonly quotes: L1Quote[];
  readonly orders: OrderRecord[];
  readonly positions: ShadowPositionSnapshot[];
  readonly totalUnrealizedPnl: string;
  readonly totalRealizedPnl: string;
  readonly recentEvents: LiveShadowEventSummary[];
  readonly lastPremarketCheck: PremarketStatusSnapshot | null;
  readonly lastReconciliation: ReconciliationResult | null;
}

export interface KiteSessionAuthPort {
  hasAccessToken(): boolean;
  getLoginUrl(): string;
  exchangeRequestToken(requestToken: string): Promise<{
    userId: string;
    accessToken: string;
    publicToken: string | null;
    loginTime: string;
  }>;
}

export interface LiveShadowCoordinatorOptions {
  readonly executionMode?: OmsExecutionMode | undefined;
  readonly dbPool?: pg.Pool | undefined;
  readonly marketData?: MarketDataPort | undefined;
  readonly liveBroker?: BrokerExecutionPort | undefined;
  readonly kiteAuth?: KiteSessionAuthPort | undefined;
  readonly onKiteAccessToken?: ((token: string) => void) | undefined;
  readonly ipVerifier?: StaticIpVerifier | undefined;
  readonly readinessService?: PreMarketReadinessService | undefined;
  readonly reconciliationService?: PositionReconciliationService | undefined;
  readonly rateLimiter?: ExchangeTokenBucketRateLimiter | undefined;
  readonly postbackSecret?: Secret | string | undefined;
  readonly requireStaticIpVerification?: boolean | undefined;
  readonly defaultAlgoId?: string | undefined;
  readonly now?: (() => string) | undefined;
}

const MODE_RANK: Record<OmsExecutionMode, number> = {
  SHADOW: 0,
  CANARY: 1,
  LIVE: 2,
};

/**
 * Coordinates the live Kite market-data stream, L1 quote cache, and ShadowOrderBookSimulator
 * execution loop while enforcing the staged OMS_EXECUTION_MODE gate (SHADOW -> CANARY -> LIVE).
 */
export class LiveShadowCoordinator {
  readonly executionMode: OmsExecutionMode;
  readonly simulator: ShadowOrderBookSimulator;
  readonly executor: OrderExecutionService;
  readonly liveExecutor: OrderExecutionService | undefined;
  readonly shadowRouter: MultiLegExecutionRouter;
  readonly liveRouter: MultiLegExecutionRouter | undefined;
  private readonly dbPool: pg.Pool | undefined;
  private readonly marketData: MarketDataPort | undefined;
  private readonly liveBroker: BrokerExecutionPort | undefined;
  private readonly readinessService: PreMarketReadinessService | undefined;
  private readonly reconciliationService: PositionReconciliationService | undefined;
  private readonly kiteAuth: KiteSessionAuthPort | undefined;
  private readonly onKiteAccessToken: ((token: string) => void) | undefined;
  private readonly postbackSecret: Secret | string | undefined;
  private readonly now: () => string;
  private subscription: SubscriptionHandle | null = null;
  private reconStop: (() => void) | null = null;
  private readonly recentEvents: LiveShadowEventSummary[] = [];
  private ticksReceived = 0;
  private barsReceived = 0;
  private gapsDetected = 0;
  private reconnectAttempts = 0;
  private streamErrors = 0;
  private lastHeartbeatAt: string | null = null;
  private lastBarAt: string | null = null;
  private lastPremarketCheck: PremarketStatusSnapshot | null = null;
  private lastReconciliation: ReconciliationResult | null = null;
  private lastHoldingsSync: PortfolioHoldingsSyncSnapshot | null = null;

  constructor(options: LiveShadowCoordinatorOptions = {}) {
    this.executionMode = options.executionMode ?? 'SHADOW';
    this.dbPool = options.dbPool;
    this.now = options.now ?? (() => new Date().toISOString());
    this.marketData = options.marketData;
    this.liveBroker = options.liveBroker;
    this.kiteAuth = options.kiteAuth;
    this.onKiteAccessToken = options.onKiteAccessToken;
    this.readinessService = options.readinessService;
    this.reconciliationService =
      options.reconciliationService ??
      (options.liveBroker
        ? new PositionReconciliationService({
            broker: options.liveBroker,
            ...(options.dbPool ? { dbPool: options.dbPool } : {}),
          })
        : undefined);
    this.postbackSecret = options.postbackSecret;

    this.simulator = new ShadowOrderBookSimulator({
      dbPool: options.dbPool,
      now: this.now,
    });
    this.executor = new OrderExecutionService({
      broker: this.simulator,
      dbPool: options.dbPool,
      defaultAlgoId: options.defaultAlgoId ?? 'TS-SHADOW-V1',
      executionMode: 'SHADOW',
      enforceExecutionModeGate: true,
    });
    this.liveExecutor =
      options.liveBroker && this.executionMode !== 'SHADOW'
        ? new OrderExecutionService({
            broker: options.liveBroker,
            dbPool: options.dbPool,
            ipVerifier: options.ipVerifier,
            rateLimiter: options.rateLimiter,
            requireStaticIpVerification: options.requireStaticIpVerification ?? true,
            defaultAlgoId: options.defaultAlgoId ?? 'TS-ALGO-V1',
            executionMode: this.executionMode,
            enforceExecutionModeGate: true,
          })
        : undefined;
    this.shadowRouter = new MultiLegExecutionRouter(this.executor, options.dbPool);
    this.liveRouter = this.liveExecutor
      ? new MultiLegExecutionRouter(this.liveExecutor, options.dbPool)
      : undefined;
  }

  assertModeAllows(required: OmsExecutionMode): void {
    if (MODE_RANK[this.executionMode] < MODE_RANK[required]) {
      throw new Error(
        `OMS_EXECUTION_MODE=${this.executionMode} blocks ${required} execution until staged promotion`,
      );
    }
  }

  ingestQuote(quote: L1Quote): void {
    this.ticksReceived++;
    this.simulator.updateQuote(quote);
  }

  async startStream(sub: SubscribeBarsRequest): Promise<SubscriptionHandle> {
    if (!this.marketData) {
      throw new Error('Cannot start live stream: no MarketDataPort adapter configured');
    }
    this.stopStream();
    this.subscription = await this.marketData.subscribeBars(sub, (event) => {
      this.handleStreamEvent(event);
    });
    return this.subscription;
  }

  stopStream(): void {
    if (this.subscription) {
      this.subscription.unsubscribe();
      this.subscription = null;
    }
  }

  private pushEvent(kind: BarStreamEvent['kind'], summary: string): void {
    this.recentEvents.unshift({ at: this.now(), kind, summary });
    if (this.recentEvents.length > 50) {
      this.recentEvents.length = 50;
    }
  }

  handleStreamEvent(event: BarStreamEvent): void {
    switch (event.kind) {
      case 'bar':
        this.barsReceived++;
        this.lastBarAt = event.bar.barTimestamp;
        this.pushEvent(
          'bar',
          `${event.bar.timeframe} ${event.bar.instrumentId.slice(0, 8)} C=${event.bar.close} V=${event.bar.volume}`,
        );
        break;
      case 'heartbeat':
        this.lastHeartbeatAt = event.at;
        break;
      case 'gap_detected':
        this.gapsDetected++;
        this.pushEvent(
          'gap_detected',
          `Gap on ${event.instrumentId.slice(0, 8)} ${event.timeframe}: expected ${event.expectedAt}`,
        );
        break;
      case 'reconnecting':
        this.reconnectAttempts = event.attempt;
        this.pushEvent('reconnecting', `Reconnecting stream (attempt ${event.attempt})`);
        break;
      case 'error':
        this.streamErrors++;
        this.pushEvent('error', `[${event.code}] ${event.message}`);
        break;
    }
  }

  async placeShadowOrder(
    request: ExecuteOrderRequest,
  ): Promise<{ outcome: ExecuteOrderOutcome; metrics: ShadowFillMetrics | undefined }> {
    const outcome = await this.executor.executeOrder(request);
    const metrics = this.simulator.getShadowMetrics(request.clientTag);
    return { outcome, metrics };
  }

  async placeLiveOrder(request: ExecuteOrderRequest): Promise<ExecuteOrderOutcome> {
    this.assertModeAllows('CANARY');
    if (!this.liveExecutor) {
      return {
        ok: false,
        errorCode: 'LIVE_BROKER_UNCONFIGURED',
        errorDetail: 'No live broker adapter is configured for CANARY/LIVE execution',
      };
    }
    return this.liveExecutor.executeOrder(request);
  }

  async executeMultiLegBasket(
    request: MultiLegBasketRequest,
    routeMode: 'SHADOW' | 'LIVE' = 'SHADOW',
  ): Promise<MultiLegBasketResult> {
    if (routeMode === 'LIVE') {
      this.assertModeAllows('CANARY');
      if (!this.liveRouter) {
        return {
          ok: false,
          basketId: request.basketKey,
          status: 'FAILED',
          legOutcomes: [],
          killSwitchEngaged: false,
          reason: 'No live broker adapter is configured for CANARY/LIVE basket execution',
        };
      }
      const result = await this.liveRouter.executeBasket(request);
      this.pushEvent(
        result.ok ? 'bar' : 'error',
        `LIVE basket ${request.basketKey} -> ${result.status} (${result.legOutcomes.length} legs)`,
      );
      return result;
    }

    const result = await this.shadowRouter.executeBasket(request);
    this.pushEvent(
      result.ok ? 'bar' : 'error',
      `SHADOW basket ${request.basketKey} -> ${result.status} (${result.legOutcomes.length} legs)`,
    );
    return result;
  }

  async modifyLiveOrder(request: BrokerModifyOrderRequest): Promise<BrokerPlaceOrderResult> {
    this.assertModeAllows('CANARY');
    if (!this.liveExecutor) {
      throw new Error('No live broker adapter is configured');
    }
    return this.liveExecutor.modifyOrder(request);
  }

  async cancelLiveOrder(brokerOrderId: string): Promise<{ ok: boolean; errorCode?: string }> {
    this.assertModeAllows('CANARY');
    if (!this.liveExecutor) {
      throw new Error('No live broker adapter is configured');
    }
    return this.liveExecutor.cancelOrder(brokerOrderId);
  }

  verifyPostback(orderId: string, orderTimestamp: string, checksum: string): boolean {
    if (!this.postbackSecret) return false;
    return verifyKitePostbackChecksum({
      orderId,
      orderTimestamp,
      checksum,
      apiSecret: this.postbackSecret,
    });
  }

  async handleBrokerOrderUpdate(update: KiteOrderPostback): Promise<{ updated: boolean; status?: string }> {
    this.pushEvent(
      'bar',
      `Order ${update.order_id} ${update.status} (${update.filled_quantity ?? 0} filled)`,
    );
    const res = await applyBrokerOrderUpdate(
      this.dbPool,
      update,
      this.liveBroker?.adapterId ?? 'kite-connect-v3',
    );
    return { updated: res.updated, ...(res.status ? { status: res.status } : {}) };
  }

  async runPremarketReadiness(sessionDate?: string): Promise<PremarketStatusSnapshot> {
    if (!this.readinessService) {
      throw new Error('PreMarketReadinessService is not configured');
    }
    const targetDate =
      sessionDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    let result: { ready: boolean; egressIp: string; reason: string | null };
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        result = await this.readinessService.runReadinessCheck({ sessionDate: targetDate, dbClient: c });
      } finally {
        c.release();
      }
    } else {
      result = await this.readinessService.runReadinessCheck({ sessionDate: targetDate });
    }
    const snap: PremarketStatusSnapshot = {
      ...result,
      checkedAt: this.now(),
    };
    this.lastPremarketCheck = snap;
    return snap;
  }

  async runReconciliation(principalId: string): Promise<ReconciliationResult> {
    if (!this.reconciliationService) {
      throw new Error('PositionReconciliationService is not configured');
    }
    const res = await this.reconciliationService.reconcile(principalId);
    this.lastReconciliation = res;
    if (res.driftDetected) {
      this.pushEvent('error', `Reconciliation drift: ${res.warnings.join('; ')}`);
    }
    return res;
  }

  startReconciliationLoop(principalId: string, intervalMs = 15_000, signal?: AbortSignal): void {
    if (!this.reconciliationService) return;
    this.stopReconciliationLoop();
    this.reconStop = this.reconciliationService.startLoop(
      principalId,
      intervalMs,
      signal,
      (res) => {
        this.lastReconciliation = res;
        if (res.driftDetected) {
          this.pushEvent('error', `Reconciliation drift: ${res.warnings.join('; ')}`);
        }
      },
      (err) => {
        this.pushEvent('error', `Reconciliation error: ${err instanceof Error ? err.message : String(err)}`);
      },
    );
  }

  stopReconciliationLoop(): void {
    if (this.reconStop) {
      this.reconStop();
      this.reconStop = null;
    }
  }

  getLastHoldingsSync(): PortfolioHoldingsSyncSnapshot | null {
    return this.lastHoldingsSync;
  }

  /**
   * Synchronizes demat equity holdings and Coin Mutual Fund holdings in strictly read-only mode
   * (allowed across SHADOW, CANARY, and LIVE because no order endpoints are called).
   */
  async syncPortfolioHoldings(): Promise<PortfolioHoldingsSyncSnapshot> {
    if (!this.liveBroker) {
      throw new Error('No live broker adapter is configured for read-only portfolio sync');
    }
    if (!this.liveBroker.getHoldings || !this.liveBroker.getMfHoldings) {
      throw new Error(
        `Broker adapter ${this.liveBroker.adapterId} does not implement read-only holdings sync`,
      );
    }

    const syncedAt = this.now();
    const [equityHoldings, mfHoldings] = await Promise.all([
      this.liveBroker.getHoldings(),
      this.liveBroker.getMfHoldings(),
    ]);

    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        await c.query('begin');
        await replaceBrokerHoldingsSnapshot(c, this.liveBroker.adapterId, syncedAt, equityHoldings);
        await replaceMfHoldingsSnapshot(c, this.liveBroker.adapterId, syncedAt, mfHoldings);
        await c.query('commit');
      } catch (err) {
        await c.query('rollback');
        throw err;
      } finally {
        c.release();
      }
    }

    const snapshot = summarizePortfolioHoldings({
      syncedAt,
      brokerAdapterId: this.liveBroker.adapterId,
      equityHoldings,
      mfHoldings,
    });
    this.lastHoldingsSync = snapshot;
    this.pushEvent(
      'bar',
      `Synced ${snapshot.equityCount} equity + ${snapshot.mfCount} MF holdings (read-only)`,
    );
    return snapshot;
  }

  getKiteLoginUrl(): { configured: boolean; connected: boolean; loginUrl: string | null } {
    if (!this.kiteAuth) {
      return { configured: false, connected: false, loginUrl: null };
    }
    return {
      configured: true,
      connected: this.kiteAuth.hasAccessToken(),
      loginUrl: this.kiteAuth.getLoginUrl(),
    };
  }

  async exchangeKiteRequestToken(
    requestToken: string,
  ): Promise<{ ok: true; userId: string; loginTime: string }> {
    if (!this.kiteAuth) {
      throw new Error('KITE_API_KEY and KITE_API_SECRET must be configured before connecting Kite session');
    }
    const session = await this.kiteAuth.exchangeRequestToken(requestToken);
    this.onKiteAccessToken?.(session.accessToken);
    this.pushEvent('bar', `Kite session activated for user ${session.userId}`);
    if (this.liveBroker?.getHoldings && this.liveBroker?.getMfHoldings) {
      void this.syncPortfolioHoldings().catch((err) =>
        this.pushEvent(
          'error',
          `Holdings sync after Kite login skipped: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
    return {
      ok: true,
      userId: session.userId,
      loginTime: session.loginTime,
    };
  }

  snapshot(principalId?: string): LiveShadowStatusSnapshot {
    const health = this.subscription?.health() ?? {
      connected: false,
      lastEventAt: this.lastBarAt ?? this.lastHeartbeatAt,
      errorCount: this.streamErrors,
    };
    const quotes = this.simulator.getQuotes();
    const orders = this.simulator.listOrders(principalId);
    const rawPositions = this.simulator
      .listAllPositions()
      .filter((p) => !principalId || p.principalId === principalId);

    let totalUnrealized = new Decimal(0);
    let totalRealized = new Decimal(0);

    const positions: ShadowPositionSnapshot[] = rawPositions.map((pos) => {
      const quote = this.simulator.getQuote(pos.instrumentId);
      const net = new Decimal(pos.netQty);
      const realized = new Decimal(pos.realizedPnl);
      totalRealized = totalRealized.plus(realized);

      let unrealized = new Decimal(0);
      let marketValue: string | null = null;
      if (quote) {
        const ltp = new Decimal(quote.lastPrice);
        marketValue = net.times(ltp).toFixed(4);
        if (net.gt(0) && pos.avgBuyPrice !== null) {
          unrealized = ltp.minus(pos.avgBuyPrice).times(net);
        } else if (net.isNegative() && pos.avgSellPrice !== null) {
          unrealized = new Decimal(pos.avgSellPrice).minus(ltp).times(net.abs());
        }
      }
      totalUnrealized = totalUnrealized.plus(unrealized);

      return {
        ...pos,
        lastPrice: quote?.lastPrice ?? null,
        marketValue: marketValue !== null ? dec(marketValue) : null,
        unrealizedPnl: dec(unrealized.toFixed(4)),
      };
    });

    return {
      executionMode: this.executionMode,
      liveBrokerConfigured: Boolean(this.liveBroker),
      brokerAdapterId: this.liveBroker?.adapterId ?? this.simulator.adapterId,
      health,
      metrics: {
        ticksReceived: this.ticksReceived,
        barsReceived: this.barsReceived,
        gapsDetected: this.gapsDetected,
        reconnectAttempts: this.reconnectAttempts,
        streamErrors: this.streamErrors,
        lastHeartbeatAt: this.lastHeartbeatAt,
        lastBarAt: this.lastBarAt,
      },
      quotes,
      orders,
      positions,
      totalUnrealizedPnl: totalUnrealized.toFixed(4),
      totalRealizedPnl: totalRealized.toFixed(4),
      recentEvents: [...this.recentEvents],
      lastPremarketCheck: this.lastPremarketCheck,
      lastReconciliation: this.lastReconciliation,
    };
  }
}

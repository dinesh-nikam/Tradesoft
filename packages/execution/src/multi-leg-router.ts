import type pg from 'pg';
import type { DecimalString, OrderRecord, PlaceOrderRequest } from '@tradesoft/contracts';
import {
  createMultiLegBasket,
  engageKillSwitch,
  loadExecutionRiskContext,
  updateMultiLegBasketStatus,
} from '@tradesoft/db';
import { evaluateBasketPreTradeRisk } from '@tradesoft/domain';
import type { ExecuteOrderOutcome, ExecuteOrderRequest, OrderExecutionService } from './execution-service.ts';

export interface MultiLegBasketRequest {
  readonly basketKey: string;
  readonly principalId: string;
  readonly strategyId?: string | undefined;
  readonly legs: ReadonlyArray<Omit<ExecuteOrderRequest, 'principalId' | 'clientTag' | 'parentBasketId'>>;
  /** Max allowed recovery window in milliseconds for emergency hedge/flatten (default 250ms). */
  readonly hedgeRecoveryBudgetMs?: number | undefined;
}

export interface MultiLegBasketResult {
  readonly ok: boolean;
  readonly basketId: string | null;
  readonly status: 'HEDGED' | 'FLATTENED' | 'PARTIAL_RECOVERY' | 'FAILED';
  readonly legOutcomes: ExecuteOrderOutcome[];
  readonly recoveryOutcome?: ExecuteOrderOutcome | undefined;
  readonly hedgeRecoveryMs?: number | undefined;
  readonly killSwitchEngaged: boolean;
  readonly reason?: string | undefined;
}

function dec(v: string): DecimalString {
  return v as DecimalString;
}

/**
 * Atomic Multi-Leg & Paired-Hedge Execution Router:
 * 1. Validates cumulative basket pre-trade risk before leg 0 is touched.
 * 2. Executes long protective wings (BUY) BEFORE short margin-intensive legs (SELL).
 * 3. If a short/paired leg fails after protective leg(s) filled, triggers an immediate
 *    emergency flatten within 250ms and engages a STRATEGY kill-switch if recovery fails.
 */
export class MultiLegExecutionRouter {
  private readonly executor: OrderExecutionService;
  private readonly dbPool: pg.Pool | undefined;

  constructor(executor: OrderExecutionService, dbPool?: pg.Pool) {
    this.executor = executor;
    this.dbPool = dbPool;
  }

  async executeBasket(request: MultiLegBasketRequest): Promise<MultiLegBasketResult> {
    if (request.legs.length === 0) {
      return {
        ok: false,
        basketId: null,
        status: 'FAILED',
        legOutcomes: [],
        killSwitchEngaged: false,
        reason: 'Basket requires at least one leg',
      };
    }

    const recoveryBudgetMs = request.hedgeRecoveryBudgetMs ?? 250;

    // 1. Order legs: BUY protective wings first, then SELL margin-intensive legs
    const indexedLegs = request.legs.map((leg, originalIndex) => ({ leg, originalIndex }));
    const orderedLegs = [
      ...indexedLegs.filter((x) => x.leg.side === 'BUY'),
      ...indexedLegs.filter((x) => x.leg.side === 'SELL'),
    ];

    let basketId: string | null = null;
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        const anchorInstrument = orderedLegs[0]!.leg.instrumentId;
        const riskCtx = await loadExecutionRiskContext(
          c,
          request.principalId,
          anchorInstrument,
          request.strategyId,
        );
        const basketCheck = evaluateBasketPreTradeRisk(
          orderedLegs.map(({ leg, originalIndex }): PlaceOrderRequest => ({
            instrumentId: leg.instrumentId,
            exchange: leg.exchange,
            side: leg.side,
            orderType: leg.orderType,
            productType: leg.productType,
            quantity: dec(leg.quantity),
            limitPrice: leg.limitPrice ? dec(leg.limitPrice) : null,
            triggerPrice: leg.triggerPrice ? dec(leg.triggerPrice) : null,
            ...(request.strategyId ? { strategyId: request.strategyId } : {}),
            referenceLtp: dec(leg.referenceLtp),
            clientTag: `${request.basketKey}:leg:${originalIndex}`,
          })),
          {
            policy: riskCtx.policy,
            killSwitches: riskCtx.killSwitches,
            instrumentMeta: riskCtx.instrumentMeta,
            currentPosition: riskCtx.currentPosition,
            dailyPnl: riskCtx.dailyPnl,
          },
          riskCtx.openOrders,
        );

        if (!basketCheck.approved) {
          return {
            ok: false,
            basketId: null,
            status: 'FAILED',
            legOutcomes: [],
            killSwitchEngaged: false,
            reason: basketCheck.violations.map((v) => v.message).join('; '),
          };
        }

        basketId = await createMultiLegBasket(c, {
          clientBasketKey: request.basketKey,
          principalId: request.principalId,
          strategyId: request.strategyId,
          legCount: orderedLegs.length,
        });
      } finally {
        c.release();
      }
    }

    const legOutcomes: ExecuteOrderOutcome[] = [];
    const filledLegs: Array<{ leg: MultiLegBasketRequest['legs'][number]; order: OrderRecord }> = [];

    for (let i = 0; i < orderedLegs.length; i++) {
      const { leg, originalIndex } = orderedLegs[i]!;
      const outcome = await this.executor.executeOrder({
        ...leg,
        principalId: request.principalId,
        ...(request.strategyId ? { strategyId: request.strategyId } : {}),
        ...(basketId ? { parentBasketId: basketId } : {}),
        clientTag: `${request.basketKey}:leg:${originalIndex}`,
      });
      legOutcomes.push(outcome);

      if (outcome.ok && outcome.order && outcome.order.status === 'FILLED') {
        filledLegs.push({ leg, order: outcome.order });
        continue;
      }

      // Subsequent leg failed after earlier protective leg(s) filled -> emergency flatten within 250ms!
      if (filledLegs.length > 0) {
        const started = performance.now();
        let recoveryOutcome: ExecuteOrderOutcome | undefined;
        let flattenedAll = true;

        try {
          const flattenWork = (async () => {
            for (let r = 0; r < filledLegs.length; r++) {
              const filled = filledLegs[r]!;
              const hedgeOut = await this.executor.executeOrder({
                principalId: request.principalId,
                instrumentId: filled.leg.instrumentId,
                exchange: filled.leg.exchange,
                side: filled.leg.side === 'BUY' ? 'SELL' : 'BUY',
                orderType: 'MARKET',
                productType: filled.leg.productType,
                quantity: filled.order.filledQuantity,
                referenceLtp: filled.leg.referenceLtp,
                ...(request.strategyId ? { strategyId: request.strategyId } : {}),
                ...(basketId ? { parentBasketId: basketId } : {}),
                isExitPriority: true,
                clientTag: `${request.basketKey}:hedge-flatten:${r}`,
              });
              recoveryOutcome = hedgeOut;
              if (!hedgeOut.ok) flattenedAll = false;
            }
          })();

          await Promise.race([
            flattenWork,
            new Promise<never>((_, reject) =>
              setTimeout(
                () => reject(new Error(`Hedge flatten exceeded ${recoveryBudgetMs}ms budget`)),
                recoveryBudgetMs,
              ),
            ),
          ]);
        } catch (err) {
          flattenedAll = false;
          recoveryOutcome = {
            ok: false,
            errorCode: 'HEDGE_RECOVERY_TIMEOUT',
            errorDetail: err instanceof Error ? err.message : String(err),
          };
        }

        const elapsedMs = Math.round(performance.now() - started);
        let killSwitchEngaged = false;

        if (!flattenedAll) {
          killSwitchEngaged = true;
          if (this.dbPool) {
            const c = await this.dbPool.connect();
            try {
              await engageKillSwitch(c, {
                scope: 'STRATEGY',
                principalId: request.principalId,
                strategyId: request.strategyId ?? request.basketKey,
                reason: `Paired multi-leg hedge recovery failed for basket ${request.basketKey}`,
              });
            } finally {
              c.release();
            }
          }
        }

        const finalStatus = flattenedAll ? 'FLATTENED' : 'PARTIAL_RECOVERY';
        if (this.dbPool && basketId) {
          const c = await this.dbPool.connect();
          try {
            await updateMultiLegBasketStatus(
              c,
              basketId,
              finalStatus,
              elapsedMs,
              outcome.errorDetail ?? 'Leg 2 rejected; protective leg flattened',
            );
          } finally {
            c.release();
          }
        }

        return {
          ok: false,
          basketId,
          status: finalStatus,
          legOutcomes,
          recoveryOutcome,
          hedgeRecoveryMs: elapsedMs,
          killSwitchEngaged,
          reason: outcome.errorDetail ?? 'Paired leg failed; emergency flatten executed',
        };
      }

      // Leg 0 itself failed before any fill -> clean failure, zero unhedged exposure
      if (this.dbPool && basketId) {
        const c = await this.dbPool.connect();
        try {
          await updateMultiLegBasketStatus(
            c,
            basketId,
            'FAILED',
            null,
            outcome.errorDetail ?? 'Initial leg rejected',
          );
        } finally {
          c.release();
        }
      }
      return {
        ok: false,
        basketId,
        status: 'FAILED',
        legOutcomes,
        killSwitchEngaged: false,
        reason: outcome.errorDetail ?? 'Initial leg rejected',
      };
    }

    if (this.dbPool && basketId) {
      const c = await this.dbPool.connect();
      try {
        await updateMultiLegBasketStatus(c, basketId, 'HEDGED');
      } finally {
        c.release();
      }
    }

    return {
      ok: true,
      basketId,
      status: 'HEDGED',
      legOutcomes,
      killSwitchEngaged: false,
    };
  }
}

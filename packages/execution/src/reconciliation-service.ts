import type pg from 'pg';
import { Decimal } from 'decimal.js';
import type { PositionRecord } from '@tradesoft/contracts';
import { engageKillSwitch, listExecPositions } from '@tradesoft/db';
import type { BrokerExecutionPort } from './broker-port.ts';
import { ShadowOrderBookSimulator } from './shadow-simulator.ts';

export interface ReconciliationResult {
  readonly driftDetected: boolean;
  readonly warnings: string[];
  readonly killSwitchEngaged: boolean;
  readonly checkedAt: string;
}

export class PositionReconciliationService {
  private readonly broker: BrokerExecutionPort;
  private readonly dbPool: pg.Pool | undefined;

  constructor(deps: { broker?: BrokerExecutionPort; dbPool?: pg.Pool } = {}) {
    this.broker = deps.broker ?? new ShadowOrderBookSimulator();
    this.dbPool = deps.dbPool;
  }

  /**
   * Reconciles `exec.position` against broker `/positions` using decimal.js exact comparisons.
   * Engages a `PRINCIPAL` kill-switch on unacknowledged position drift.
   */
  async reconcile(principalId: string): Promise<ReconciliationResult> {
    const brokerPositions = await this.broker.getPositions(principalId);
    let dbPositions: PositionRecord[] = [];

    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        dbPositions = await listExecPositions(c, principalId);
      } finally {
        c.release();
      }
    }

    const warnings: string[] = [];
    const byKey = new Map<string, PositionRecord>();
    for (const dp of dbPositions) {
      byKey.set(`${dp.instrumentId}|${dp.productType}`, dp);
    }

    for (const bp of brokerPositions) {
      const key = `${bp.instrumentId}|${bp.productType}`;
      const dp = byKey.get(key);
      const brokerNet = new Decimal(bp.netQty);

      if (!dp) {
        if (!brokerNet.isZero()) {
          warnings.push(
            `Unrecorded broker position for ${bp.instrumentId} (${bp.productType}): broker=${bp.netQty}`,
          );
        }
        continue;
      }

      const dbNet = new Decimal(dp.netQty);
      if (!dbNet.equals(brokerNet)) {
        warnings.push(
          `Position drift for ${bp.instrumentId} (${bp.productType}): DB=${dp.netQty}, broker=${bp.netQty}`,
        );
      }
      byKey.delete(key);
    }

    for (const leftover of byKey.values()) {
      if (!new Decimal(leftover.netQty).isZero()) {
        warnings.push(
          `Position in DB missing at broker for ${leftover.instrumentId} (${leftover.productType}): DB=${leftover.netQty}`,
        );
      }
    }

    const driftDetected = warnings.length > 0;
    let killSwitchEngaged = false;

    if (driftDetected) {
      killSwitchEngaged = true;
      if (this.dbPool) {
        const c = await this.dbPool.connect();
        try {
          await engageKillSwitch(c, {
            scope: 'PRINCIPAL',
            principalId,
            reason: `Position reconciliation drift: ${warnings.join('; ')}`,
          });
        } finally {
          c.release();
        }
      }
    }

    return {
      driftDetected,
      warnings,
      killSwitchEngaged,
      checkedAt: new Date().toISOString(),
    };
  }

  /** Starts the 15-second continuous position reconciliation loop until signal aborts. */
  startLoop(
    principalId: string,
    intervalMs = 15_000,
    signal?: AbortSignal,
    onResult?: (res: ReconciliationResult) => void,
    onError?: (err: unknown) => void,
  ): () => void {
    const timer = setInterval(() => {
      if (signal?.aborted) return;
      this.reconcile(principalId)
        .then((res) => onResult?.(res))
        .catch((err) => onError?.(err));
    }, intervalMs);

    const stop = () => clearInterval(timer);
    signal?.addEventListener('abort', stop, { once: true });
    return stop;
  }
}

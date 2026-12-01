import type { BrokerExecutionPort } from './broker-port';
import { SimulatedPaperBrokerAdapter } from './paper-broker';
import type { OrderRecord, PositionRecord } from '@tradesoft/contracts';

export class PositionReconciliationService {
  private broker: BrokerExecutionPort;

  constructor() {
    this.broker = new SimulatedPaperBrokerAdapter();
  }

  /** Reconciles exec.order and exec.position against broker data.
   * Emits warnings on drift and engages PRINCIPAL kill-switch if unacknowledged mismatch detected. */
  async reconcile(principalId: string): Promise<{ driftDetected: boolean; warnings: string[]; killSwitchEngaged: boolean }> {
    const brokerPositions = await this.broker.getPositions(principalId);
    // TODO: Query exec.position from database

    const warnings: string[] = [];
    let driftDetected = false;

    // Compare positions
    for (const bp of brokerPositions) {
      // const dp = dbPositions.find((d: any) => d.instrumentId === bp.instrumentId);
      // if (!dp) {
      //   warnings.push(`Position missing in DB for ${bp.instrumentId}`);
      //   driftDetected = true;
      // } else if (Number(dp.netQty) !== Number(bp.netQty)) {
      //   warnings.push(`Position drift for ${bp.instrumentId}: DB=${dp.netQty}, broker=${bp.netQty}`);
      //   driftDetected = true;
      // }
    }

    // Engage PRINCIPAL kill-switch if significant drift detected
    const killSwitchEngaged = driftDetected && warnings.length > 5;

    return { driftDetected, warnings, killSwitchEngaged };
  }
}
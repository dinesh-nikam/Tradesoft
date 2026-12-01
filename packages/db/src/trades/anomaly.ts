import type { PoolClient } from 'pg';
import { computeAnomalySurface, type AnomalySurface } from '@tradesoft/domain';
import { getPnlCalendar } from './mfe.ts';

/**
 * Reads the user's stored daily P&L calendar and derives the anomaly surface.
 * The database supplies only raw days; scoring stays in the pure domain engine.
 */
export async function getAnomalySurfaceForUser(client: PoolClient, userId: string): Promise<AnomalySurface> {
  const days = await getPnlCalendar(client, userId);
  return computeAnomalySurface(days);
}

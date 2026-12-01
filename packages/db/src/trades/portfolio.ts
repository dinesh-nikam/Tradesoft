import type { PoolClient } from 'pg';
import { Decimal } from '@tradesoft/engines';
import { computePortfolioRisk, computeDrawdownSeries, type PositionInput } from '@tradesoft/domain';

export interface PortfolioRiskResult {
  totalExposure: string;
  topConcentrationPct: string;
  maxSinglePositionPct: string;
  sectorExposure: { sector: string; exposure: string; pct: string }[];
  strategyExposure: { strategy: string; exposure: string; pct: string }[];
  positionSizeBuckets: { bucket: string; count: number }[];
  drawdown: { maxDrawdown: string; maxDrawdownPct: string };
  positionCount: number;
}

interface InstrumentAggregate {
  netQty: Decimal;
  absQtySum: Decimal;
  valueSum: Decimal;
  count: number;
  sector: string | null;
  strategy: string | null;
}

/**
 * Aggregates completed trades into current positions.
 * Entry price is value-weighted by absolute traded quantity; net quantity sets the side.
 */
export function aggregatePortfolioPositions(rows: Record<string, unknown>[]): PositionInput[] {
  const byInst = new Map<string, InstrumentAggregate>();
  for (const row of rows) {
    const r = row as Record<string, unknown>;
    const sym = String(r.instrument_symbol);
    const q = new Decimal(String(r.quantity));
    const absQ = q.abs();
    const price = new Decimal(String(r.entry_price));
    const cur: InstrumentAggregate = byInst.get(sym) ?? {
      netQty: new Decimal(0),
      absQtySum: new Decimal(0),
      valueSum: new Decimal(0),
      count: 0,
      sector: r.sector_code != null ? String(r.sector_code) : null,
      strategy: r.setup_code != null ? String(r.setup_code) : null,
    };
    cur.netQty = cur.netQty.plus(r.side === 'LONG' ? q : q.negated());
    cur.absQtySum = cur.absQtySum.plus(absQ);
    cur.valueSum = cur.valueSum.plus(price.mul(absQ));
    cur.count += 1;
    if (!cur.sector && r.sector_code != null) cur.sector = String(r.sector_code);
    if (!cur.strategy && r.setup_code != null) cur.strategy = String(r.setup_code);
    byInst.set(sym, cur);
  }

  return [...byInst.entries()]
    .filter(([, v]) => !v.netQty.isZero())
    .map(([sym, v]) => {
      const entryPrice = v.absQtySum.isZero() ? '0' : v.valueSum.div(v.absQtySum).toString();
      return {
        instrumentSymbol: sym,
        sectorCode: v.sector,
        quantity: v.netQty.abs().toString(),
        entryPrice,
        currentPrice: entryPrice,
        side: (v.netQty.gte(0) ? 'LONG' : 'SHORT') as 'LONG' | 'SHORT',
        strategyCode: v.strategy,
      };
    });
}

export async function computePortfolioRiskForUser(
  client: PoolClient,
  userId: string,
): Promise<PortfolioRiskResult> {
  const { rows } = await client.query(
    `select ct.instrument_symbol, ct.side, ct.quantity, ct.entry_price, ct.net_pnl,
            ct.setup_code, ism.sector_id, s.code as sector_code
       from trd.completed_trade ct
       left join ref.instrument i on i.id = ct.instrument_id
       left join ref.instrument_sector_membership ism
         on ism.instrument_id = i.id
        and ism.effective_from <= ct.entry_timestamp::date
        and (ism.effective_to is null or ism.effective_to >= ct.entry_timestamp::date)
       left join ref.sector s on s.id = ism.sector_id
      where ct.user_id = $1`,
    [userId],
  );

  const positions = aggregatePortfolioPositions(rows as Record<string, unknown>[]);
  const report = computePortfolioRisk(positions);

  // Drawdown from the cumulative net P&L sequence.
  const { rows: pnlRows } = await client.query(
    'select net_pnl, exit_timestamp from trd.completed_trade where user_id = $1 order by exit_timestamp asc',
    [userId],
  );
  let cum = new Decimal(0);
  const equity: string[] = [];
  for (const row of pnlRows) {
    cum = cum.plus(new Decimal(String((row as Record<string, unknown>).net_pnl)));
    equity.push(cum.toString());
  }
  const drawdown = computeDrawdownSeries(equity);

  return {
    totalExposure: report.totalExposure,
    topConcentrationPct: report.topConcentrationPct,
    maxSinglePositionPct: report.maxSinglePositionPct,
    sectorExposure: report.sectorExposure,
    strategyExposure: report.strategyExposure,
    positionSizeBuckets: report.positionSizeBuckets,
    drawdown,
    positionCount: positions.length,
  };
}

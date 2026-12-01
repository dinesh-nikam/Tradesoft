import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { detectBroker, BROKER_ADAPTERS } from './brokers.ts';
import { matchFifoTrades, type FifoLeg } from './fifo.ts';

export interface BrokerImportResult {
  batchId: string;
  brokerCode: string | null;
  acceptedRows: number;
  rejectedRows: number;
  matchedTrades: number;
  errors: string[];
}

function sha256Hex(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

export async function importBrokerCsvTrades(
  client: PoolClient,
  userId: string,
  filename: string,
  csvContent: string,
  brokerHint?: string,
): Promise<BrokerImportResult> {
  const sha = sha256Hex(csvContent);
  const { rows: existing } = await client.query(
    'select id from trd.trade_import_batch where user_id = $1 and sha256 = $2',
    [userId, sha],
  );
  if (existing.length > 0) {
    const { rows: b } = await client.query(
      'select id, accepted_rows, rejected_rows, matched_trades from trd.trade_import_batch where id = $1',
      [existing[0].id],
    );
    const r = b[0];
    return {
      batchId: r.id,
      brokerCode: brokerHint ?? null,
      acceptedRows: r.accepted_rows,
      rejectedRows: r.rejected_rows,
      matchedTrades: r.matched_trades,
      errors: [],
    };
  }

  const adapter =
    (brokerHint ? BROKER_ADAPTERS.find((a) => a.code === brokerHint) : null) ?? detectBroker(csvContent);

  const { rows: batchRows } = await client.query(
    `insert into trd.trade_import_batch
       (user_id, source_kind, original_filename, sha256, byte_size, broker_hint, status, total_rows)
     values ($1,'CSV',$2,$3,$4,$5,'VALIDATING',0) returning id`,
    [userId, filename, sha, Buffer.byteLength(csvContent, 'utf8'), adapter?.code ?? brokerHint ?? null],
  );
  const batchId = batchRows[0].id as string;

  if (!adapter) {
    await client.query(
      `update trd.trade_import_batch set status='VALIDATION_FAILED', error_summary=$2, completed_at=now(), updated_at=now() where id=$1`,
      [batchId, JSON.stringify({ error: 'Unknown broker format' })],
    );
    return {
      batchId,
      brokerCode: null,
      acceptedRows: 0,
      rejectedRows: 0,
      matchedTrades: 0,
      errors: ['Unknown broker format'],
    };
  }

  const { legs, errors } = adapter.parse(csvContent);

  for (const leg of legs) {
    await client.query(
      `insert into trd.normalized_trade_leg
         (batch_id, user_id, instrument_symbol, side, quantity, price, trade_timestamp, brokerage, taxes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        batchId,
        userId,
        leg.instrumentSymbol,
        leg.side,
        leg.quantity,
        leg.price,
        leg.tradeTimestamp,
        leg.brokerage,
        leg.taxes,
      ],
    );
  }

  // match BUY/SELL per symbol FIFO
  const { rows: legRows } = await client.query(
    `select id, instrument_symbol, side, quantity, price, trade_timestamp, brokerage, taxes
       from trd.normalized_trade_leg where batch_id = $1 order by trade_timestamp asc`,
    [batchId],
  );
  const fifoLegs: FifoLeg[] = legRows.map((r) => ({
    id: String(r.id),
    instrumentSymbol: String(r.instrument_symbol),
    side: r.side as 'BUY' | 'SELL',
    quantity: String(r.quantity),
    price: String(r.price),
    tradeTimestamp: String(r.trade_timestamp),
    brokerage: String(r.brokerage ?? '0'),
    taxes: String(r.taxes ?? '0'),
  }));
  const bySymbol = new Map<string, FifoLeg[]>();
  for (const leg of fifoLegs) {
    const arr = bySymbol.get(leg.instrumentSymbol) ?? [];
    arr.push(leg);
    bySymbol.set(leg.instrumentSymbol, arr);
  }

  let matched = 0;
  for (const [symbol, rows] of bySymbol) {
    for (const trade of matchFifoTrades(rows)) {
      await client.query(
        `insert into trd.completed_trade
           (user_id, batch_id, instrument_symbol, entry_leg_id, exit_leg_id, side, quantity,
            entry_price, exit_price, entry_timestamp, exit_timestamp, holding_minutes,
            gross_pnl, charges, net_pnl)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          userId,
          batchId,
          symbol,
          trade.entryLegId,
          trade.exitLegId,
          trade.side,
          trade.quantity,
          trade.entryPrice,
          trade.exitPrice,
          trade.entryTimestamp,
          trade.exitTimestamp,
          trade.holdingMinutes,
          trade.grossPnl,
          trade.charges,
          trade.netPnl,
        ],
      );
      matched += 1;
    }
  }

  await client.query(
    `update trd.trade_import_batch
       set status='COMPLETED', total_rows=$2, accepted_rows=$3, rejected_rows=$4, matched_trades=$5,
           completed_at=now(), updated_at=now()
     where id=$1`,
    [batchId, legs.length, legs.length, errors.length, matched],
  );

  return {
    batchId,
    brokerCode: adapter.code,
    acceptedRows: legs.length,
    rejectedRows: errors.length,
    matchedTrades: matched,
    errors,
  };
}

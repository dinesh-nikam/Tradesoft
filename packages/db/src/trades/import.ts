import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { CsvImportRequest } from '@tradesoft/contracts';
import { matchFifoTrades, parseDecimalString, type FifoLeg } from './fifo.ts';

export interface ImportResult {
  batchId: string;
  totalRows: number;
  acceptedRows: number;
  rejectedRows: number;
  matchedTrades: number;
}

function sha256Hex(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

function chargeDecimal(raw: string | undefined): string {
  return parseDecimalString(raw)?.toString() ?? '0';
}

export async function importCsvTrades(
  client: PoolClient,
  userId: string,
  req: CsvImportRequest,
): Promise<ImportResult> {
  const sha = sha256Hex(req.csvContent);
  // idempotent: if batch exists for this user+sha, return it
  const { rows: existing } = await client.query(
    'select id from trd.trade_import_batch where user_id = $1 and sha256 = $2',
    [userId, sha],
  );
  if (existing.length > 0) {
    const { rows: b } = await client.query(
      'select id, total_rows, accepted_rows, rejected_rows, matched_trades from trd.trade_import_batch where id = $1',
      [existing[0].id],
    );
    const r = b[0];
    return {
      batchId: r.id,
      totalRows: r.total_rows,
      acceptedRows: r.accepted_rows,
      rejectedRows: r.rejected_rows,
      matchedTrades: r.matched_trades,
    };
  }

  // parse CSV
  const lines = req.csvContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const header = (lines[0] ?? '').split(',').map((h) => h.trim().toLowerCase());
  const dataLines = lines.slice(1);

  const { rows: batchRows } = await client.query(
    `insert into trd.trade_import_batch
       (user_id, source_kind, original_filename, sha256, byte_size, broker_hint, status, total_rows)
     values ($1,'CSV',$2,$3,$4,$5,'VALIDATING',$6) returning id`,
    [
      userId,
      req.filename,
      sha,
      Buffer.byteLength(req.csvContent, 'utf8'),
      req.brokerHint ?? null,
      dataLines.length,
    ],
  );
  const batchId = batchRows[0].id as string;

  // index columns
  const idx = (name: string) => header.indexOf(name);
  const symI = idx('symbol');
  const sideI = idx('side');
  const qtyI = idx('quantity');
  const priceI = idx('price');
  const tsI = idx('timestamp');
  const brokerI = idx('brokerage');
  const taxI = idx('taxes');
  const setupI = idx('setup');

  let accepted = 0;
  let rejected = 0;
  const legs: {
    symbol: string;
    side: 'BUY' | 'SELL';
    qty: string;
    price: string;
    ts: string;
    brokerage: string;
    taxes: string;
    setup?: string;
  }[] = [];

  for (let i = 0; i < dataLines.length; i++) {
    const rowNumber = i + 2;
    const cols = dataLines[i]!.split(',').map((c) => c.trim());
    const raw = Object.fromEntries(header.map((h, j) => [h, cols[j] ?? '']));
    // validate
    const symbol = symI >= 0 ? (cols[symI] ?? '') : '';
    const side = sideI >= 0 ? (cols[sideI] ?? '').toUpperCase() : '';
    const qty = qtyI >= 0 ? parseDecimalString(cols[qtyI]) : null;
    const price = priceI >= 0 ? parseDecimalString(cols[priceI]) : null;
    const ts = tsI >= 0 ? (cols[tsI] ?? '') : '';
    const ok =
      symbol.length > 0 &&
      (side === 'BUY' || side === 'SELL') &&
      qty !== null &&
      qty.gt(0) &&
      price !== null &&
      price.gt(0) &&
      ts.length > 0;
    await client.query(
      `insert into trd.raw_trade_row (batch_id, row_number, raw_row, parse_status, error_code, error_message)
       values ($1,$2,$3,$4,$5,$6)`,
      [
        batchId,
        rowNumber,
        JSON.stringify(raw),
        ok ? 'ACCEPTED' : 'REJECTED',
        ok ? null : 'VALIDATION_ERROR',
        ok ? null : 'Missing or invalid required fields',
      ],
    );
    if (!ok) {
      rejected += 1;
      continue;
    }
    accepted += 1;
    const leg: {
      symbol: string;
      side: 'BUY' | 'SELL';
      qty: string;
      price: string;
      ts: string;
      brokerage: string;
      taxes: string;
      setup?: string;
    } = {
      symbol,
      side: side as 'BUY' | 'SELL',
      qty: qty.toString(),
      price: price.toString(),
      ts,
      brokerage: brokerI >= 0 ? chargeDecimal(cols[brokerI]) : '0',
      taxes: taxI >= 0 ? chargeDecimal(cols[taxI]) : '0',
    };
    const setupVal = setupI >= 0 ? cols[setupI] || undefined : undefined;
    if (setupVal) leg.setup = setupVal;
    legs.push(leg);
  }

  // insert normalized legs
  for (const leg of legs) {
    await client.query(
      `insert into trd.normalized_trade_leg
         (batch_id, user_id, instrument_symbol, side, quantity, price, trade_timestamp, brokerage, taxes, setup_code)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        batchId,
        userId,
        leg.symbol,
        leg.side,
        leg.qty,
        leg.price,
        leg.ts,
        leg.brokerage,
        leg.taxes,
        leg.setup ?? null,
      ],
    );
  }

  // match BUY/SELL legs per symbol into completed trades (FIFO)
  const { rows: legRows } = await client.query(
    `select id, instrument_symbol, side, quantity, price, trade_timestamp, brokerage, taxes, setup_code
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
    setupCode: r.setup_code ?? null,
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
            gross_pnl, charges, net_pnl, setup_code)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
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
          trade.setupCode,
        ],
      );
      matched += 1;
    }
  }

  await client.query(
    `update trd.trade_import_batch
       set status='COMPLETED', accepted_rows=$2, rejected_rows=$3, matched_trades=$4,
           completed_at=now(), updated_at=now()
     where id=$1`,
    [batchId, accepted, rejected, matched],
  );

  return {
    batchId,
    totalRows: dataLines.length,
    acceptedRows: accepted,
    rejectedRows: rejected,
    matchedTrades: matched,
  };
}

export { sha256Hex as _sha256Hex };

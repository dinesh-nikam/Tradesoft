import type { PoolClient } from 'pg';

export interface JournalEntry {
  id: string;
  tradeId: string | null;
  instrumentSymbol: string | null;
  entryTimestamp: string | null;
  thesis: string | null;
  entryReasoning: string | null;
  riskPlan: string | null;
  exitReasoning: string | null;
  postTradeReview: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export async function createJournalEntry(
  client: PoolClient,
  userId: string,
  input: Partial<JournalEntry>,
): Promise<JournalEntry> {
  const { rows } = await client.query(
    `insert into trd.trade_journal_entry
       (user_id, trade_id, instrument_symbol, entry_timestamp, thesis, entry_reasoning, risk_plan, exit_reasoning, post_trade_review, tags)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
    [
      userId,
      input.tradeId ?? null,
      input.instrumentSymbol ?? null,
      input.entryTimestamp ?? null,
      input.thesis ?? null,
      input.entryReasoning ?? null,
      input.riskPlan ?? null,
      input.exitReasoning ?? null,
      input.postTradeReview ?? null,
      input.tags ?? [],
    ],
  );
  return rowToEntry(rows[0]);
}

export async function listJournalEntries(
  client: PoolClient,
  userId: string,
  tradeId?: string,
): Promise<JournalEntry[]> {
  const params: unknown[] = [userId];
  let where = 'where user_id = $1';
  if (tradeId) {
    params.push(tradeId);
    where += ' and trade_id = $2';
  }
  const { rows } = await client.query(
    `select * from trd.trade_journal_entry ${where} order by created_at desc`,
    params,
  );
  return rows.map(rowToEntry);
}

export async function updateJournalEntry(
  client: PoolClient,
  userId: string,
  id: string,
  input: Partial<JournalEntry>,
): Promise<JournalEntry | null> {
  const { rows } = await client.query(
    `update trd.trade_journal_entry
       set thesis = coalesce($3, thesis),
           entry_reasoning = coalesce($4, entry_reasoning),
           risk_plan = coalesce($5, risk_plan),
           exit_reasoning = coalesce($6, exit_reasoning),
           post_trade_review = coalesce($7, post_trade_review),
           tags = coalesce($8, tags),
           updated_at = now()
     where id = $1 and user_id = $2
     returning *`,
    [
      id,
      userId,
      input.thesis,
      input.entryReasoning,
      input.riskPlan,
      input.exitReasoning,
      input.postTradeReview,
      input.tags ?? null,
    ],
  );
  if (rows.length === 0) return null;
  return rowToEntry(rows[0]);
}

function rowToEntry(r: Record<string, unknown>): JournalEntry {
  return {
    id: String(r.id),
    tradeId: r.trade_id != null ? String(r.trade_id) : null,
    instrumentSymbol: r.instrument_symbol != null ? String(r.instrument_symbol) : null,
    entryTimestamp: r.entry_timestamp != null ? new Date(String(r.entry_timestamp)).toISOString() : null,
    thesis: r.thesis != null ? String(r.thesis) : null,
    entryReasoning: r.entry_reasoning != null ? String(r.entry_reasoning) : null,
    riskPlan: r.risk_plan != null ? String(r.risk_plan) : null,
    exitReasoning: r.exit_reasoning != null ? String(r.exit_reasoning) : null,
    postTradeReview: r.post_trade_review != null ? String(r.post_trade_review) : null,
    tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

import type { PoolClient } from 'pg';

export interface InsiderTxn {
  id: string;
  instrumentSymbol: string;
  personName: string;
  personRole: string;
  transactionType: string;
  quantity: string;
  price: string | null;
  transactionDate: string;
  disclosureSource: string | null;
  disclosureUrl: string | null;
}

export async function insertInsiderTxn(
  client: PoolClient,
  input: Omit<InsiderTxn, 'id'>,
): Promise<InsiderTxn> {
  const { rows } = await client.query(
    `insert into trd.insider_transaction
       (instrument_symbol, person_name, person_role, transaction_type, quantity, price, transaction_date, disclosure_source, disclosure_url)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [
      input.instrumentSymbol,
      input.personName,
      input.personRole,
      input.transactionType,
      input.quantity,
      input.price,
      input.transactionDate,
      input.disclosureSource,
      input.disclosureUrl,
    ],
  );
  return rowToTxn(rows[0]);
}

export async function listInsiderTxns(
  client: PoolClient,
  symbol?: string,
  limit = 100,
): Promise<InsiderTxn[]> {
  const params: unknown[] = [];
  let where = '';
  if (symbol) {
    params.push(symbol);
    where = 'where instrument_symbol = $1';
  }
  params.push(limit);
  const { rows } = await client.query(
    `select * from trd.insider_transaction ${where} order by transaction_date desc limit $${params.length}`,
    params,
  );
  return rows.map(rowToTxn);
}

function rowToTxn(r: Record<string, unknown>): InsiderTxn {
  return {
    id: String(r.id),
    instrumentSymbol: String(r.instrument_symbol),
    personName: String(r.person_name),
    personRole: String(r.person_role),
    transactionType: String(r.transaction_type),
    quantity: String(r.quantity),
    price: r.price != null ? String(r.price) : null,
    transactionDate: new Date(String(r.transaction_date)).toISOString().slice(0, 10),
    disclosureSource: r.disclosure_source != null ? String(r.disclosure_source) : null,
    disclosureUrl: r.disclosure_url != null ? String(r.disclosure_url) : null,
  };
}

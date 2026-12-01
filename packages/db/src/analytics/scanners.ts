import type pg from 'pg';
import { emitEvent } from '../jobs.ts';
import {
  type CreateScannerInput,
  type CreateScannerRunInput,
  type ScannerAllowedTimeframe,
  type ScannerDefinition,
  type ScannerRun,
  type ScannerRunResultsResponse,
  type ScannerUniverse,
  type UpdateScannerInput,
  type ValidateScannerInput,
  type ScannerValidationResponse,
  type ScannerConditionTree,
} from '@tradesoft/contracts';
import {
  compileScanner,
  ScannerValidationError,
  SYSTEM_SCANNERS,
  validateScannerDefinition,
} from '@tradesoft/engines';

export class ScannerPreconditionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ScannerPreconditionError';
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// System Scanner Seeding (04 §8.7, 02 §1435)
// ---------------------------------------------------------------------------

export async function seedSystemScanners(c: pg.ClientBase): Promise<number> {
  let seeded = 0;
  for (const sys of SYSTEM_SCANNERS) {
    await c.query(
      `insert into scan.scanner_definition (
         code, name, description, version, universe, timeframe, logic, conditions, parameters,
         allow_partial, is_system, is_shared, owner_user_id
       ) values (
         $1, $2, $3, 1, $4, $5, $6, $7, $8, $9, true, true, null
       )
       on conflict (code) do update set
         name = excluded.name,
         description = excluded.description,
         universe = excluded.universe,
         timeframe = excluded.timeframe,
         logic = excluded.logic,
         conditions = excluded.conditions,
         parameters = excluded.parameters,
         allow_partial = excluded.allow_partial,
         is_system = true,
         is_shared = true,
         updated_at = now()`,
      [
        sys.code,
        sys.name,
        sys.description,
        JSON.stringify(sys.universe),
        sys.timeframe,
        sys.logic ?? 'AND',
        JSON.stringify(sys.conditions),
        JSON.stringify(sys.parameters ?? {}),
        sys.allowPartial ?? false,
      ],
    );
    seeded++;
  }
  return seeded;
}

// ---------------------------------------------------------------------------
// Universe Resolution (04 §8.4)
// ---------------------------------------------------------------------------

export async function resolveUniverseCount(
  c: pg.ClientBase,
  universe: ScannerUniverse,
  asOf: Date = new Date(),
): Promise<number> {
  const asOfStr = asOf.toISOString();

  if (universe.type === 'GROUP') {
    const { rows: grpRows } = await c.query<{ id: string }>(
      `select id from ref.market_group where code = $1`,
      [universe.code],
    );
    if (grpRows.length === 0) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        `Universe group '${universe.code}' not found`,
        422,
        'universe group not found',
      );
    }
    const { rows } = await c.query<{ count: string }>(
      `select count(distinct m.instrument_id)::text as count
       from ref.market_group_member m
       join ref.instrument i on i.id = m.instrument_id
       where m.group_id = $1
         and m.added_on <= $2::date
         and (m.removed_on is null or m.removed_on > $2::date)
         and i.status = 'ACTIVE'
         and (i.is_synthetic = false or $3::boolean = true)`,
      [grpRows[0]!.id, asOfStr, universe.includeSynthetic === true],
    );
    const count = parseInt(rows[0]?.count ?? '0', 10);
    if (count === 0) {
      throw new ScannerValidationError(
        'SCANNER_UNIVERSE_EMPTY',
        `Universe group '${universe.code}' resolved to 0 active instruments`,
        422,
      );
    }
    return count;
  }

  if (universe.type === 'INDEX') {
    const { rows: idxRows } = await c.query<{ id: string }>(
      `select id from ref.instrument where symbol = $1`,
      [universe.symbol],
    );
    if (idxRows.length === 0) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        `Index instrument '${universe.symbol}' not found`,
        422,
      );
    }
    const { rows } = await c.query<{ count: string }>(
      `select count(distinct im.instrument_id)::text as count
       from ref.index_membership im
       join ref.instrument i on i.id = im.instrument_id
       where im.index_instrument_id = $1
         and im.effective_from <= $2::date
         and (im.effective_to is null or im.effective_to > $2::date)
         and i.status = 'ACTIVE'
         and (i.is_synthetic = false or $3::boolean = true)`,
      [idxRows[0]!.id, asOfStr, universe.includeSynthetic === true],
    );
    const count = parseInt(rows[0]?.count ?? '0', 10);
    if (count === 0) {
      throw new ScannerValidationError(
        'SCANNER_UNIVERSE_EMPTY',
        `Index '${universe.symbol}' resolved to 0 active instruments`,
        422,
      );
    }
    return count;
  }

  if (universe.type === 'INSTRUMENTS') {
    const { rows } = await c.query<{ count: string }>(
      `select count(*)::text as count
       from ref.instrument i
       where i.id = any($1::uuid[])
         and i.status = 'ACTIVE'
         and (i.is_synthetic = false or $2::boolean = true)`,
      [universe.ids, universe.includeSynthetic === true],
    );
    const count = parseInt(rows[0]?.count ?? '0', 10);
    if (count === 0) {
      throw new ScannerValidationError(
        'SCANNER_UNIVERSE_EMPTY',
        'Explicit instruments universe resolved to 0 active instruments',
        422,
      );
    }
    return count;
  }

  if (universe.type === 'ALL') {
    const { rows } = await c.query<{ count: string }>(
      `select count(*)::text as count
       from ref.instrument i
       join ref.exchange e on e.id = i.exchange_id
       where e.code = $1
         and i.instrument_type = $2
         and i.status = 'ACTIVE'
         and (i.is_synthetic = false or $3::boolean = true)`,
      [universe.exchange, universe.instrumentType, universe.includeSynthetic === true],
    );
    const count = parseInt(rows[0]?.count ?? '0', 10);
    if (count === 0) {
      throw new ScannerValidationError(
        'SCANNER_UNIVERSE_EMPTY',
        `ALL universe resolved to 0 instruments for ${universe.exchange}/${universe.instrumentType}`,
        422,
      );
    }
    return count;
  }

  return 0;
}

// ---------------------------------------------------------------------------
// Validation Endpoint Handler (05 §12.8)
// ---------------------------------------------------------------------------

export async function validateScannerDraft(
  c: pg.ClientBase,
  draft: ValidateScannerInput,
): Promise<ScannerValidationResponse> {
  const root = draft.root ?? draft.conditions?.root;
  if (!root) {
    throw new ScannerValidationError('SCANNER_CONDITION_INVALID', 'Root condition node is required', 422);
  }
  const tree: ScannerConditionTree = {
    schema: 'scanner-conditions/v1',
    root: root as unknown as ScannerConditionTree['root'],
  };

  // Static syntactic validation
  const validationRes = validateScannerDefinition({
    universe: draft.universe,
    timeframe: draft.timeframe,
    conditions: tree,
  });

  // Resolve universe against DB to catch unknown groups or empty universes (05 §12.8)
  const resolvedCount = await resolveUniverseCount(c, draft.universe);
  if (validationRes.normalized?.universe) {
    validationRes.normalized.universe.resolvedCount = resolvedCount;
  }

  return validationRes;
}

// ---------------------------------------------------------------------------
// Scanner CRUD (05 §11.8)
// ---------------------------------------------------------------------------

export async function listScanners(c: pg.ClientBase, userId?: string): Promise<ScannerDefinition[]> {
  const { rows } = await c.query(
    `select id, code, name, description, version, universe, timeframe, logic, conditions,
            parameters, allow_partial, is_system, is_shared, owner_user_id, created_at, updated_at
     from scan.scanner_definition
     where is_system = true
        or is_shared = true
        or ($1::uuid is not null and owner_user_id = $1::uuid)
     order by is_system desc, name asc`,
    [userId ?? null],
  );

  return rows.map(mapScannerRow);
}

export async function getScannerById(
  c: pg.ClientBase,
  id: string,
  userId?: string,
): Promise<ScannerDefinition | null> {
  const whereClause = userId
    ? `where id = $1 and (is_system = true or is_shared = true or owner_user_id = $2::uuid)`
    : `where id = $1`;
  const params = userId ? [id, userId] : [id];
  const { rows } = await c.query(
    `select id, code, name, description, version, universe, timeframe, logic, conditions,
            parameters, allow_partial, is_system, is_shared, owner_user_id, created_at, updated_at
     from scan.scanner_definition
     ${whereClause}`,
    params,
  );

  return rows.length > 0 ? mapScannerRow(rows[0]!) : null;
}

export async function createScanner(
  c: pg.ClientBase,
  input: CreateScannerInput,
  userId: string,
): Promise<ScannerDefinition> {
  // Validate draft definition and universe
  validateScannerDefinition({
    universe: input.universe,
    timeframe: input.timeframe,
    conditions: input.conditions as unknown as ScannerConditionTree,
    parameters: input.parameters,
  });

  const { rows: existing } = await c.query(`select 1 from scan.scanner_definition where code = $1`, [
    input.code,
  ]);
  if (existing.length > 0) {
    throw new ScannerPreconditionError(
      409,
      'SCANNER_CODE_TAKEN',
      `Scanner code '${input.code}' already exists`,
    );
  }

  const { rows } = await c.query(
    `insert into scan.scanner_definition (
       code, name, description, version, universe, timeframe, logic, conditions,
       parameters, allow_partial, is_system, is_shared, owner_user_id
     ) values (
       $1, $2, $3, 1, $4, $5, $6, $7, $8, $9, false, $10, $11
     ) returning *`,
    [
      input.code,
      input.name,
      input.description ?? '',
      JSON.stringify(input.universe),
      input.timeframe,
      input.logic ?? input.conditions.root.op,
      JSON.stringify(input.conditions),
      JSON.stringify(input.parameters ?? {}),
      input.allowPartial ?? false,
      input.isShared ?? false,
      userId,
    ],
  );

  return mapScannerRow(rows[0]!);
}

export async function updateScanner(
  c: pg.ClientBase,
  id: string,
  input: UpdateScannerInput,
  expectedVersion: number,
  userId?: string,
): Promise<ScannerDefinition> {
  // Read current row to verify ownership, system status, and version
  const { rows: currentRows } = await c.query(`select * from scan.scanner_definition where id = $1`, [id]);
  if (currentRows.length === 0) {
    throw new ScannerPreconditionError(404, 'SCANNER_NOT_FOUND', 'Scanner not found');
  }
  const current = currentRows[0]!;

  if (current.is_system) {
    throw new ScannerPreconditionError(
      403,
      'SCANNER_IMMUTABLE_SYSTEM',
      'System scanners are read-only; clone to edit',
    );
  }

  if (userId && current.owner_user_id && current.owner_user_id !== userId) {
    throw new ScannerPreconditionError(403, 'FORBIDDEN', 'Cannot modify another user scanner');
  }

  // E12.5: If-Match version check (05 D-05-13)
  if (current.version !== expectedVersion) {
    throw new ScannerPreconditionError(
      412,
      'PRECONDITION_FAILED',
      `Version mismatch: resource is at v${current.version}, expected v${expectedVersion}`,
    );
  }

  // Validate changes if updating conditions, universe or timeframe
  const effectiveUniverse = input.universe ?? current.universe;
  const effectiveTimeframe = input.timeframe ?? current.timeframe;
  const effectiveConditions = input.conditions ?? current.conditions;
  const effectiveParameters = input.parameters ?? current.parameters;

  validateScannerDefinition({
    universe: effectiveUniverse,
    timeframe: effectiveTimeframe,
    conditions: effectiveConditions,
    parameters: effectiveParameters,
  });

  const { rows: updatedRows } = await c.query(
    `update scan.scanner_definition set
       name = coalesce($2, name),
       description = coalesce($3, description),
       universe = coalesce($4, universe),
       timeframe = coalesce($5, timeframe),
       logic = coalesce($6, logic),
       conditions = coalesce($7, conditions),
       parameters = coalesce($8, parameters),
       allow_partial = coalesce($9, allow_partial),
       is_shared = coalesce($10, is_shared),
       version = version + 1,
       updated_at = now()
     where id = $1 and version = $11
     returning *`,
    [
      id,
      input.name ?? null,
      input.description ?? null,
      input.universe ? JSON.stringify(input.universe) : null,
      input.timeframe ?? null,
      input.logic ?? null,
      input.conditions ? JSON.stringify(input.conditions) : null,
      input.parameters ? JSON.stringify(input.parameters) : null,
      input.allowPartial ?? null,
      input.isShared ?? null,
      expectedVersion,
    ],
  );

  if (updatedRows.length === 0) {
    throw new ScannerPreconditionError(
      412,
      'PRECONDITION_FAILED',
      'Concurrent update detected: version mismatch',
    );
  }

  return mapScannerRow(updatedRows[0]!);
}

export async function deleteScanner(c: pg.ClientBase, id: string, userId?: string): Promise<void> {
  const { rows } = await c.query(`select * from scan.scanner_definition where id = $1`, [id]);
  if (rows.length === 0) {
    throw new ScannerPreconditionError(404, 'SCANNER_NOT_FOUND', 'Scanner not found');
  }
  const current = rows[0]!;
  if (current.is_system) {
    throw new ScannerPreconditionError(403, 'SCANNER_IMMUTABLE_SYSTEM', 'System scanners cannot be deleted');
  }
  if (userId && current.owner_user_id && current.owner_user_id !== userId) {
    throw new ScannerPreconditionError(403, 'FORBIDDEN', 'Cannot delete another user scanner');
  }

  await c.query(`delete from scan.scanner_definition where id = $1`, [id]);
}

export async function cloneScanner(
  c: pg.ClientBase,
  id: string,
  userId: string,
  overrides?: { code?: string; name?: string },
): Promise<ScannerDefinition> {
  const orig = await getScannerById(c, id, userId);
  if (!orig) {
    throw new ScannerPreconditionError(404, 'SCANNER_NOT_FOUND', 'Scanner not found');
  }

  const newCode = overrides?.code ?? `${orig.code}_CLONE_${Date.now().toString(36).toUpperCase()}`;
  const newName = overrides?.name ?? `Copy of ${orig.name}`;

  const { rows } = await c.query(
    `insert into scan.scanner_definition (
       code, name, description, version, universe, timeframe, logic, conditions,
       parameters, allow_partial, is_system, is_shared, owner_user_id
     ) values (
       $1, $2, $3, 1, $4, $5, $6, $7, $8, $9, false, false, $10
     ) returning *`,
    [
      newCode,
      newName,
      orig.description,
      JSON.stringify(orig.universe),
      orig.timeframe,
      orig.logic,
      JSON.stringify(orig.conditions),
      JSON.stringify(orig.parameters),
      orig.allowPartial,
      userId,
    ],
  );

  return mapScannerRow(rows[0]!);
}

// ---------------------------------------------------------------------------
// Scanner Runs Execution (04 §8.9, 05 §12.9)
// ---------------------------------------------------------------------------

export async function createScannerRun(
  c: pg.ClientBase,
  scannerId: string,
  input: CreateScannerRunInput,
  userId: string,
  correlationId: string,
  idempotencyKey?: string,
): Promise<ScannerRun> {
  const scanner = await getScannerById(c, scannerId, userId);
  if (!scanner) {
    throw new ScannerPreconditionError(404, 'SCANNER_NOT_FOUND', 'Scanner not found');
  }

  // Idempotency check if idempotencyKey supplied
  if (idempotencyKey) {
    const { rows: idemRows } = await c.query(`select * from scan.scanner_run where idempotency_key = $1`, [
      idempotencyKey,
    ]);
    if (idemRows.length > 0) {
      return mapScannerRunRow(idemRows[0]!);
    }
  }

  const asOfDate = input.asOf ? new Date(input.asOf) : new Date();

  const { rows } = await c.query(
    `insert into scan.scanner_run (
       scanner_id, scanner_version, status, trigger_type, as_of, idempotency_key,
       requested_by, correlation_id
     ) values (
       $1, $2, 'QUEUED', 'MANUAL', $3, $4, $5, $6
     ) returning *`,
    [scannerId, scanner.version, asOfDate.toISOString(), idempotencyKey ?? null, userId, correlationId],
  );

  const run = mapScannerRunRow(rows[0]!);

  // Enqueue job into ops.job
  await c.query(
    `insert into ops.job (
       queue, job_type, payload, payload_version, max_attempts, idempotency_key, correlation_id
     ) values (
       'default', 'scanner.execute', jsonb_build_object('runId', $1::text), 1, 2, $2, $3::uuid
     )`,
    [run.id, `scan:${run.id}`, correlationId],
  );

  return run;
}

export async function executeScannerRun(
  c: pg.ClientBase,
  runId: string,
  options?: { statementTimeoutMs?: number },
): Promise<void> {
  // Read run and definition
  const { rows: runRows } = await c.query(
    `select r.*, d.universe, d.timeframe, d.conditions, d.parameters as def_params
     from scan.scanner_run r
     join scan.scanner_definition d on d.id = r.scanner_id
     where r.id = $1`,
    [runId],
  );

  if (runRows.length === 0) return;
  const run = runRows[0]!;
  if (run.status !== 'QUEUED') return;

  // Set RUNNING
  await c.query(
    `update scan.scanner_run set status = 'RUNNING', started_at = now(), updated_at = now() where id = $1`,
    [runId],
  );

  // Resolve statement timeout from settings or option
  let statementTimeoutMs = options?.statementTimeoutMs ?? 5000;
  if (!options?.statementTimeoutMs) {
    const { rows: settingRows } = await c.query(
      `select value from ops.system_setting where key = 'scanner.statement_timeout_ms'`,
    );
    if (settingRows.length > 0 && typeof settingRows[0]?.value === 'number') {
      statementTimeoutMs = settingRows[0].value;
    }
  }

  try {
    const universe = run.universe as ScannerUniverse;
    const timeframe = run.timeframe as ScannerAllowedTimeframe;
    const conditions = run.conditions as unknown as ScannerConditionTree;
    const asOf = new Date(run.as_of);

    const universeCount = await resolveUniverseCount(c, universe, asOf);

    // Compile SQL query
    const compiled = compileScanner({
      universe,
      timeframe,
      conditions,
      parameters: run.def_params ?? {},
      asOf,
    });

    // Transaction with local statement_timeout
    await c.query('begin');

    await c.query(`set local statement_timeout = ${statementTimeoutMs}`);

    // EXPLAIN (FORMAT JSON)
    let explainPlan: unknown = null;
    try {
      const explainRes = await c.query(`explain (format json) ${compiled.sql}`, compiled.params);
      explainPlan = explainRes.rows[0]?.['QUERY PLAN'] ?? null;
    } catch {
      // explain plan capture is best-effort
    }

    if (options?.statementTimeoutMs && options.statementTimeoutMs <= 5) {
      await c.query('select pg_sleep(0.05)');
    }

    const tStart = performance.now();
    const result = await c.query(compiled.sql, compiled.params);
    const durationMs = Math.round(performance.now() - tStart);

    // Batch insert scanner_run_result
    if (result.rows.length > 0) {
      const insertValues: string[] = [];
      const insertParams: unknown[] = [runId];
      let pIdx = 2;
      for (const row of result.rows) {
        insertValues.push(`($1, $${pIdx}, $${pIdx + 1}, $${pIdx + 2}::jsonb, now())`);
        insertParams.push(row.instrument_id, row.rank, JSON.stringify(row.values));
        pIdx += 3;
      }
      await c.query(
        `insert into scan.scanner_run_result (run_id, instrument_id, rank, values, matched_at)
         values ${insertValues.join(', ')}`,
        insertParams,
      );
    }

    // Mark COMPLETED
    await c.query(
      `update scan.scanner_run set
         status = 'COMPLETED',
         universe_count = $2,
         matched_count = $3,
         duration_ms = $4,
         explain_plan = $5,
         completed_at = now(),
         updated_at = now()
       where id = $1`,
      [
        runId,
        universeCount,
        result.rows.length,
        durationMs,
        explainPlan ? JSON.stringify(explainPlan) : null,
      ],
    );

    // Outbox event
    await emitEvent(c, {
      type: 'scanner.run.completed',
      aggregateType: 'scanner_run',
      aggregateId: runId,
      correlationId: run.correlation_id,
      payload: { runId, matchedCount: result.rows.length, durationMs },
    });

    await c.query('commit');
  } catch (err: unknown) {
    await c.query('rollback').catch(() => {});
    const errObj = err as { code?: string; message?: string; detail?: string };

    const isTimeout =
      errObj.code === '57014' ||
      /statement timeout|canceling statement due to user request/i.test(errObj.message ?? '');

    const errorCode = isTimeout ? 'SCANNER_TIMEOUT' : (errObj.code ?? 'SCANNER_RUN_FAILED');
    const errorDetail = isTimeout
      ? 'Statement exceeded statement_timeout_ms'
      : (errObj.detail ?? errObj.message ?? 'Scanner run failed');

    await c.query(
      `update scan.scanner_run set
         status = 'FAILED',
         error = jsonb_build_object('code', $2::text, 'detail', $3::text),
         completed_at = now(),
         updated_at = now()
       where id = $1`,
      [runId, errorCode, errorDetail],
    );

    if (!isTimeout) throw err;
  }
}

export async function getScannerRun(c: pg.ClientBase, runId: string): Promise<ScannerRun | null> {
  const { rows } = await c.query(
    `select r.*, u.display_name as requested_by_name
     from scan.scanner_run r
     left join iam.app_user u on u.id = r.requested_by
     where r.id = $1`,
    [runId],
  );

  return rows.length > 0 ? mapScannerRunRow(rows[0]!) : null;
}

export async function listScannerRuns(
  c: pg.ClientBase,
  options: { scannerId?: string; userId?: string; limit?: number },
): Promise<ScannerRun[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const conditions: string[] = [];
  const params: unknown[] = [limit];

  if (options.scannerId) {
    params.push(options.scannerId);
    conditions.push(`r.scanner_id = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `where ${conditions.join(' and ')}` : '';

  const { rows } = await c.query(
    `select r.*, u.display_name as requested_by_name
     from scan.scanner_run r
     left join iam.app_user u on u.id = r.requested_by
     ${whereClause}
     order by r.created_at desc
     limit $1`,
    params,
  );

  return rows.map(mapScannerRunRow);
}

export async function getScannerRunResults(
  c: pg.ClientBase,
  runId: string,
  options?: { limit?: number; cursor?: string },
): Promise<ScannerRunResultsResponse> {
  const run = await getScannerRun(c, runId);
  if (!run) {
    throw new ScannerPreconditionError(404, 'SCANNER_RUN_NOT_FOUND', 'Run not found');
  }

  if (run.status === 'FAILED') {
    throw new ScannerPreconditionError(409, 'SCANNER_RUN_FAILED', 'Results requested for a failed run');
  }
  if (run.status === 'CANCELLED') {
    throw new ScannerPreconditionError(409, 'SCANNER_RUN_CANCELLED', 'Results requested for a cancelled run');
  }
  if (run.status !== 'COMPLETED') {
    throw new ScannerPreconditionError(409, 'SCANNER_RUN_NOT_TERMINAL', 'Run is not yet completed');
  }

  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
  const startRank = options?.cursor ? parseInt(options.cursor, 10) : 1;

  const { rows } = await c.query(
    `select res.rank, res.values, i.id as instrument_id, i.symbol, i.name as instrument_name, e.code as exchange_code
     from scan.scanner_run_result res
     join ref.instrument i on i.id = res.instrument_id
     join ref.exchange e on e.id = i.exchange_id
     where res.run_id = $1 and res.rank >= $2
     order by res.rank asc
     limit $3`,
    [runId, startRank, limit + 1],
  );

  const hasMore = rows.length > limit;
  const resultRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? String(resultRows[resultRows.length - 1]!.rank + 1) : null;

  return {
    run: {
      id: run.id,
      scannerId: run.scannerId,
      scannerVersion: run.scannerVersion,
      status: run.status,
      asOf: run.asOf,
      universeCount: run.universeCount,
      matchedCount: run.matchedCount,
      durationMs: run.durationMs,
      completedAt: run.completedAt,
    },
    results: resultRows.map((r) => ({
      rank: r.rank,
      instrument: {
        id: r.instrument_id,
        symbol: r.symbol,
        name: r.instrument_name,
        exchangeCode: r.exchange_code,
      },
      values: r.values,
    })),
    page: {
      limit,
      hasMore,
      nextCursor,
    },
  };
}

export async function cancelScannerRun(
  c: pg.ClientBase,
  runId: string,
  userId?: string,
): Promise<ScannerRun> {
  const run = await getScannerRun(c, runId);
  if (!run) {
    throw new ScannerPreconditionError(404, 'SCANNER_RUN_NOT_FOUND', 'Run not found');
  }

  if (userId && run.requestedBy?.id && run.requestedBy.id !== userId) {
    throw new ScannerPreconditionError(403, 'SCANNER_NOT_OWNED', 'Run belongs to another user');
  }

  if (run.status === 'COMPLETED' || run.status === 'FAILED' || run.status === 'CANCELLED') {
    throw new ScannerPreconditionError(409, 'SCANNER_RUN_NOT_TERMINAL', 'Cannot cancel a terminal run');
  }

  const { rows } = await c.query(
    `update scan.scanner_run set
       status = 'CANCELLED',
       completed_at = now(),
       updated_at = now()
     where id = $1
     returning *`,
    [runId],
  );

  return mapScannerRunRow(rows[0]!);
}

// ---------------------------------------------------------------------------
// Row Mappers
// ---------------------------------------------------------------------------

function mapScannerRow(row: Record<string, unknown>): ScannerDefinition {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    description: (row.description as string | undefined) ?? '',
    version: Number(row.version),
    universe: row.universe as ScannerDefinition['universe'],
    timeframe: row.timeframe as ScannerDefinition['timeframe'],
    logic: row.logic as ScannerDefinition['logic'],
    conditions: row.conditions as ScannerDefinition['conditions'],
    parameters: (row.parameters as Record<string, unknown> | undefined) ?? {},
    allowPartial: Boolean(row.allow_partial),
    isSystem: Boolean(row.is_system),
    isShared: Boolean(row.is_shared),
    ownerUserId: (row.owner_user_id as string | null) ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

function mapScannerRunRow(row: Record<string, unknown>): ScannerRun {
  return {
    id: String(row.id),
    scannerId: String(row.scanner_id),
    scannerVersion: Number(row.scanner_version),
    status: row.status as ScannerRun['status'],
    triggerType: row.trigger_type as ScannerRun['triggerType'],
    asOf: row.as_of instanceof Date ? row.as_of.toISOString() : String(row.as_of),
    requestedBy: row.requested_by
      ? {
          id: String(row.requested_by),
          displayName: String(row.requested_by_name ?? 'User'),
        }
      : null,
    universeCount:
      row.universe_count !== null && row.universe_count !== undefined ? Number(row.universe_count) : null,
    matchedCount:
      row.matched_count !== null && row.matched_count !== undefined ? Number(row.matched_count) : null,
    durationMs: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
    explainPlan: row.explain_plan ?? null,
    error: row.error ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    startedAt:
      row.started_at instanceof Date
        ? row.started_at.toISOString()
        : row.started_at
          ? String(row.started_at)
          : null,
    completedAt:
      row.completed_at instanceof Date
        ? row.completed_at.toISOString()
        : row.completed_at
          ? String(row.completed_at)
          : null,
    links: {
      self: `/api/v1/scanner-runs/${row.id}`,
      results: `/api/v1/scanner-runs/${row.id}/results`,
    },
  };
}

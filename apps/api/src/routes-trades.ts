import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { csvImportRequest } from '@tradesoft/contracts';
import {
  importCsvTrades,
  importBrokerCsvTrades,
  runEdgeAudit,
  computePortfolioRiskForUser,
  createJournalEntry,
  listJournalEntries,
  getJournalChart,
  updateJournalEntry,
  createAlertRule,
  listAlertRules,
  deleteAlertRule,
  listAlertEvents,
  evaluateAlertSignals,
  insertInsiderTxn,
  listInsiderTxns,
  getAnalystContext,
  enrichMfeForUser,
  getPnlCalendar,
  getAnomalySurfaceForUser,
  getDataQualityForUser,
  getTradingProgressForUser,
  createCohort,
  listCohortsForCoach,
  addCohortMember,
  getCohortReportForCoach,
} from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

// A token whose user was deleted, or an unknown trade/batch id, fails a foreign key: that is a 404, not a fault.
async function notFoundOnMissingRef<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { code?: string }).code === '23503')
      throw new ApiError('RESOURCE_NOT_FOUND', `${what} not found`);
    throw err;
  }
}

function principalUserId(req: FastifyRequest): string {
  if (req.principal?.kind !== 'user') {
    throw new ApiError('AUTHZ_FORBIDDEN', 'Only a user session can access trade audit');
  }
  return req.principal.userId;
}

const auditQuerySchema = z.object({
  batchId: z.string().uuid().optional(),
});

const journalChartParamsSchema = z.object({
  tradeId: z.string().uuid(),
});

const cohortIdSchema = z.object({
  id: z.string().uuid(),
});

const cohortCreateSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullable().optional(),
});

const cohortMemberSchema = z.object({
  userId: z.string().uuid(),
});

export function registerTradeRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // ------------------------------------------------------------- POST /api/v1/trades/import
  app.post(
    '/api/v1/trades/import',
    { config: { permission: 'trade:write' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const body = csvImportRequest.parse(req.body);
      return withClient(deps.pool, async (c) => {
        const res = await importCsvTrades(c, userId, body);
        return res;
      });
    },
  );

  // ------------------------------------------------------------- POST /api/v1/trades/audit
  app.post('/api/v1/trades/audit', { config: { permission: 'trade:write' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    const { batchId } = auditQuerySchema.parse(req.body ?? {});
    return notFoundOnMissingRef('User or import batch', () =>
      withClient(deps.pool, async (c) => runEdgeAudit(c, userId, batchId)),
    );
  });

  // ------------------------------------------------------------- GET /api/v1/trades/audit/latest
  app.get(
    '/api/v1/trades/audit/latest',
    { config: { permission: 'trade:read' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const { batchId } = auditQuerySchema.parse(req.query ?? {});
      return withClient(deps.pool, async (c) => {
        const params: unknown[] = [userId];
        let where = 'where user_id = $1';
        if (batchId) {
          params.push(batchId);
          where += ' and batch_id = $2';
        }
        const { rows } = await c.query(
          `select id, trade_count, win_count, loss_count, win_rate, avg_win, avg_loss,
                  expectancy, profit_factor, payoff_ratio, max_drawdown, avg_r,
                  consecutive_losses, recovery_factor, confidence_level,
                  calculation_version, computed_at, report_json
             from trd.edge_audit ${where} order by computed_at desc limit 1`,
          params,
        );
        return { item: rows[0] ?? null };
      });
    },
  );

  // ------------------------------------------------------------- POST /api/v1/trades/import-broker
  app.post(
    '/api/v1/trades/import-broker',
    { config: { permission: 'trade:write' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const body = z
        .object({
          filename: z.string().min(1),
          csvContent: z.string().min(1),
          brokerHint: z.string().optional(),
        })
        .parse(req.body);
      return withClient(deps.pool, async (c) => {
        return importBrokerCsvTrades(c, userId, body.filename, body.csvContent, body.brokerHint);
      });
    },
  );

  // ------------------------------------------------------------- GET /api/v1/portfolio/risk
  app.get('/api/v1/portfolio/risk', { config: { permission: 'trade:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      return computePortfolioRiskForUser(c, userId);
    });
  });

  // ------------------------------------------------------------- POST /api/v1/alerts
  app.post('/api/v1/alerts', { config: { permission: 'alert:write' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    const body = z
      .object({ symbol: z.string().min(1), condition: z.string().min(1), threshold: z.string() })
      .parse(req.body);
    return withClient(deps.pool, async (c) => {
      return createAlertRule(c, userId, body.symbol, body.condition, body.threshold);
    });
  });

  // ------------------------------------------------------------- GET /api/v1/alerts
  app.get('/api/v1/alerts', { config: { permission: 'alert:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      const items = await listAlertRules(c, userId);
      return { items };
    });
  });

  // ------------------------------------------------------------- DELETE /api/v1/alerts/:id
  app.delete('/api/v1/alerts/:id', { config: { permission: 'alert:write' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    const id = z
      .string()
      .uuid()
      .parse((req.params as { id: string }).id);
    return withClient(deps.pool, async (c) => {
      const ok = await deleteAlertRule(c, userId, id);
      if (!ok) throw new ApiError('RESOURCE_NOT_FOUND', 'Alert rule not found');
      return { deleted: true };
    });
  });

  // ------------------------------------------------------------- GET /api/v1/alerts/events
  app.get('/api/v1/alerts/events', { config: { permission: 'alert:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      const items = await listAlertEvents(c, userId);
      return { items };
    });
  });

  // ------------------------------------------------------------- POST /api/v1/alerts/evaluate
  // Manual evaluation is always scoped to the authenticated principal, never to a body-supplied id.
  app.post(
    '/api/v1/alerts/evaluate',
    { config: { permission: 'alert:write' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const body = z
        .object({
          asOfDate: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        })
        .strict()
        .parse(req.body ?? {});
      return withClient(deps.pool, (c) =>
        evaluateAlertSignals(c, { userId, ...(body.asOfDate ? { asOfDate: body.asOfDate } : {}) }),
      );
    },
  );

  // ------------------------------------------------------------- POST /api/v1/journal
  app.post('/api/v1/journal', { config: { permission: 'journal:write' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    const body = z.record(z.string(), z.unknown()).parse(req.body ?? {});
    return notFoundOnMissingRef('User or completed trade', () =>
      withClient(deps.pool, async (c) =>
        createJournalEntry(c, userId, body as Record<string, unknown> as never),
      ),
    );
  });

  // ------------------------------------------------------------- GET /api/v1/journal
  app.get('/api/v1/journal', { config: { permission: 'journal:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    const tradeId =
      typeof (req.query as Record<string, unknown>)?.tradeId === 'string'
        ? ((req.query as Record<string, unknown>).tradeId as string)
        : undefined;
    return withClient(deps.pool, async (c) => {
      const items = await listJournalEntries(c, userId, tradeId);
      return { items };
    });
  });

  // ------------------------------------------------------------- GET /api/v1/journal/chart/:tradeId
  app.get(
    '/api/v1/journal/chart/:tradeId',
    { config: { permission: 'journal:read' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const { tradeId } = journalChartParamsSchema.parse(req.params);
      return withClient(deps.pool, async (c) => {
        const chart = await getJournalChart(c, userId, tradeId);
        if (!chart) throw new ApiError('RESOURCE_NOT_FOUND', 'Completed trade not found');
        return chart;
      });
    },
  );

  // ------------------------------------------------------------- PATCH /api/v1/journal/:id
  app.patch(
    '/api/v1/journal/:id',
    { config: { permission: 'journal:write' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const id = z
        .string()
        .uuid()
        .parse((req.params as { id: string }).id);
      const body = z.record(z.string(), z.unknown()).parse(req.body ?? {});
      return withClient(deps.pool, async (c) => {
        const res = await updateJournalEntry(c, userId, id, body as Record<string, unknown> as never);
        if (!res) throw new ApiError('RESOURCE_NOT_FOUND', 'Journal entry not found');
        return res;
      });
    },
  );

  // ------------------------------------------------------------- POST /api/v1/insider
  app.post('/api/v1/insider', { config: { permission: 'insider:write' } }, async (req: FastifyRequest) => {
    const body = z
      .object({
        instrumentSymbol: z.string().min(1),
        personName: z.string().min(1),
        personRole: z.string().min(1),
        transactionType: z.enum(['BUY', 'SELL', 'PLEDGE', 'UNPLEDGE', 'GIFT']),
        quantity: z.string(),
        price: z.string().optional(),
        transactionDate: z.string(),
        disclosureSource: z.string().optional(),
        disclosureUrl: z.string().optional(),
      })
      .parse(req.body);
    return withClient(deps.pool, async (c) => {
      return insertInsiderTxn(c, {
        instrumentSymbol: body.instrumentSymbol,
        personName: body.personName,
        personRole: body.personRole,
        transactionType: body.transactionType,
        quantity: body.quantity,
        price: body.price ?? null,
        transactionDate: body.transactionDate,
        disclosureSource: body.disclosureSource ?? null,
        disclosureUrl: body.disclosureUrl ?? null,
      });
    });
  });

  // ------------------------------------------------------------- GET /api/v1/insider
  app.get('/api/v1/insider', { config: { permission: 'insider:read' } }, async (req: FastifyRequest) => {
    const symbol =
      typeof (req.query as Record<string, unknown>)?.symbol === 'string'
        ? ((req.query as Record<string, unknown>).symbol as string)
        : undefined;
    return withClient(deps.pool, async (c) => {
      const items = await listInsiderTxns(c, symbol);
      return { items };
    });
  });

  // ------------------------------------------------------------- GET /api/v1/analyst/context
  app.get(
    '/api/v1/analyst/context',
    { config: { permission: 'analyst:read' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      return withClient(deps.pool, async (c) => {
        return getAnalystContext(c, userId);
      });
    },
  );

  // ------------------------------------------------------------- GET /api/v1/data-quality
  app.get('/api/v1/data-quality', { config: { permission: 'trade:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      return getDataQualityForUser(c, userId);
    });
  });

  // ------------------------------------------------------------- GET /api/v1/trading-progress
  app.get(
    '/api/v1/trading-progress',
    { config: { permission: 'trade:read' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      return withClient(deps.pool, async (c) => {
        return getTradingProgressForUser(c, userId);
      });
    },
  );

  // ------------------------------------------------------------- POST /api/v1/trades/enrich-mfe
  app.post(
    '/api/v1/trades/enrich-mfe',
    { config: { permission: 'trade:write' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      return withClient(deps.pool, async (c) => {
        return enrichMfeForUser(c, userId);
      });
    },
  );

  // ------------------------------------------------------------- GET /api/v1/trades/pnl-calendar
  app.get(
    '/api/v1/trades/pnl-calendar',
    { config: { permission: 'trade:read' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      return withClient(deps.pool, async (c) => {
        const items = await getPnlCalendar(c, userId);
        return { items };
      });
    },
  );

  // ------------------------------------------------------------- GET /api/v1/anomalies
  app.get('/api/v1/anomalies', { config: { permission: 'trade:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      return getAnomalySurfaceForUser(c, userId);
    });
  });

  // ------------------------------------------------------------- GET /api/v1/trades
  app.get('/api/v1/trades', { config: { permission: 'trade:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      const { rows } = await c.query(
        `select id, instrument_symbol, side, quantity, entry_price, exit_price,
                entry_timestamp, exit_timestamp, net_pnl, setup_code,
                mfe, mae, exit_efficiency
           from trd.completed_trade where user_id = $1 order by entry_timestamp desc limit 500`,
        [userId],
      );
      return { items: rows };
    });
  });

  // ------------------------------------------------------------- GET /api/v1/cohorts
  app.get('/api/v1/cohorts', { config: { permission: 'coach:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      const items = await listCohortsForCoach(c, userId);
      return { items };
    });
  });

  // ------------------------------------------------------------- POST /api/v1/cohorts
  app.post('/api/v1/cohorts', { config: { permission: 'coach:write' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    const body = cohortCreateSchema.parse(req.body);
    return withClient(deps.pool, async (c) => {
      return createCohort(c, userId, { name: body.name, description: body.description ?? null });
    });
  });

  // ------------------------------------------------------------- POST /api/v1/cohorts/:id/members
  app.post(
    '/api/v1/cohorts/:id/members',
    { config: { permission: 'coach:write' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const { id } = cohortIdSchema.parse(req.params);
      const { userId: memberUserId } = cohortMemberSchema.parse(req.body);
      return withClient(deps.pool, async (c) => {
        const member = await addCohortMember(c, userId, id, memberUserId);
        if (!member) throw new ApiError('RESOURCE_NOT_FOUND', 'Cohort not found or member already exists');
        return member;
      });
    },
  );

  // ------------------------------------------------------------- GET /api/v1/cohorts/:id/report
  app.get(
    '/api/v1/cohorts/:id/report',
    { config: { permission: 'coach:read' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const { id } = cohortIdSchema.parse(req.params);
      return withClient(deps.pool, async (c) => {
        const report = await getCohortReportForCoach(c, userId, id);
        if (!report) throw new ApiError('RESOURCE_NOT_FOUND', 'Cohort not found');
        return report;
      });
    },
  );
}

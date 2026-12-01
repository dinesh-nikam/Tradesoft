import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  calculateSip,
  calculateLumpSum,
  valueMutualFundHolding,
  calculateXirr,
  compareFunds,
  analyzeSentiment,
  summarizeMarketSentiment,
} from '@tradesoft/domain';

const sipSchema = z.object({
  monthlyAmount: z.string().min(1),
  annualReturnPct: z.string().min(1),
  durationMonths: z.number().int().min(1).max(600),
  annualStepUpPct: z.string().optional(),
});

const lumpSumSchema = z.object({
  principal: z.string().min(1),
  annualReturnPct: z.string().min(1),
  durationYears: z.number().min(0.1).max(50),
});

const mutualFundHoldingSchema = z.object({
  fundName: z.string().min(1),
  units: z.string().min(1),
  purchaseNav: z.string().min(1),
  purchaseDate: z.string().min(1),
  currentNav: z.string().min(1),
});

const xirrSchema = z.object({
  cashFlows: z
    .array(
      z.object({
        amount: z.string(),
        date: z.string(),
      }),
    )
    .min(2),
});

const compareFundsSchema = z.object({
  funds: z
    .array(
      z.object({
        name: z.string(),
        nav: z.string(),
        oneYearReturn: z.string(),
        threeYearReturn: z.string(),
        expenseRatio: z.string(),
      }),
    )
    .min(2),
});

const sentimentSchema = z.object({
  title: z.string().min(1),
  body: z.string().optional(),
  source: z.string().optional(),
  publishedAt: z.string().optional(),
});

const marketSentimentSchema = z.object({
  articles: z
    .array(
      z.object({
        title: z.string().min(1),
        body: z.string().optional(),
        source: z.string().optional(),
        publishedAt: z.string().optional(),
      }),
    )
    .min(1),
});

export function registerToolsRoutes(app: FastifyInstance): void {
  // SIP Calculator
  app.post('/api/v1/tools/sip', { config: { authenticated: true } }, async (req: FastifyRequest) => {
    const body = sipSchema.parse(req.body);
    return calculateSip({
      monthlyAmount: body.monthlyAmount,
      annualReturnPct: body.annualReturnPct,
      durationMonths: body.durationMonths,
      ...(body.annualStepUpPct ? { annualStepUpPct: body.annualStepUpPct } : {}),
    });
  });

  // Lump Sum Calculator
  app.post('/api/v1/tools/lump-sum', { config: { authenticated: true } }, async (req: FastifyRequest) => {
    const body = lumpSumSchema.parse(req.body);
    return calculateLumpSum(body);
  });

  // Mutual Fund Holding Valuation
  app.post(
    '/api/v1/tools/mutual-fund/valuate',
    { config: { authenticated: true } },
    async (req: FastifyRequest) => {
      const body = mutualFundHoldingSchema.parse(req.body);
      return valueMutualFundHolding(body);
    },
  );

  // XIRR Calculator
  app.post('/api/v1/tools/xirr', { config: { authenticated: true } }, async (req: FastifyRequest) => {
    const body = xirrSchema.parse(req.body);
    const result = calculateXirr(body.cashFlows);
    return { xirr: result };
  });

  // Fund Comparison
  app.post(
    '/api/v1/tools/funds/compare',
    { config: { authenticated: true } },
    async (req: FastifyRequest) => {
      const body = compareFundsSchema.parse(req.body);
      return { ranking: compareFunds(body.funds) };
    },
  );

  // News Sentiment Analysis
  app.post('/api/v1/tools/sentiment', { config: { authenticated: true } }, async (req: FastifyRequest) => {
    const body = sentimentSchema.parse(req.body);
    return analyzeSentiment({
      title: body.title,
      ...(body.body ? { body: body.body } : {}),
      ...(body.source ? { source: body.source } : {}),
      ...(body.publishedAt ? { publishedAt: body.publishedAt } : {}),
    });
  });

  // Market Sentiment Summary
  app.post(
    '/api/v1/tools/market-sentiment',
    { config: { authenticated: true } },
    async (req: FastifyRequest) => {
      const body = marketSentimentSchema.parse(req.body);
      return summarizeMarketSentiment(
        body.articles.map((a) => ({
          title: a.title,
          ...(a.body ? { body: a.body } : {}),
          ...(a.source ? { source: a.source } : {}),
          ...(a.publishedAt ? { publishedAt: a.publishedAt } : {}),
        })),
      );
    },
  );
}

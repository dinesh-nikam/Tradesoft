import { describe, expect, it } from 'vitest';
import {
  detectConflicts,
  planResearch,
  runResearchAgent,
  synthesizeResearch,
  type ResearchFacts,
} from '../src/index.ts';

const marketFacts: ResearchFacts = {
  market: {
    indices: [
      {
        symbol: 'NIFTY 50',
        name: 'Nifty 50',
        close: '24000.5000',
        changePct: '0.8500',
        exchangeCode: 'NSE',
      },
      {
        symbol: 'BANKNIFTY',
        name: 'Nifty Bank',
        close: '51000.0000',
        changePct: '1.2000',
        exchangeCode: 'NSE',
      },
      {
        symbol: 'NIFTY IT',
        name: 'Nifty IT',
        close: '38000.0000',
        changePct: '-0.4000',
        exchangeCode: 'NSE',
      },
    ],
    breadth: [
      {
        groupCode: 'NIFTY500',
        groupName: 'Nifty 500',
        sessionDate: '2026-11-27',
        positivePct: '72.0000',
        sma5PositivePct: '68.0000',
        eligibleMembers: 500,
      },
    ],
  },
};

describe('Research orchestrator (04 §10)', () => {
  it('routes an explicit question and always appends data quality', () => {
    const plan = planResearch('Which sectors are strongest and where is RSI overbought?');
    expect(plan.agents).toContain('SECTOR');
    expect(plan.agents).toContain('TECHNICAL');
    expect(plan.agents).toContain('DATA_QUALITY');
    expect(plan.rationale.length).toBeGreaterThan(0);
    expect(planResearch('Which sectors are strongest and where is RSI overbought?')).toEqual(plan);
  });

  it('respects an explicit agent list, deduplicates it and still adds data quality', () => {
    const plan = planResearch('anything', ['SECTOR', 'SECTOR']);
    expect(plan.agents).toEqual(['SECTOR', 'DATA_QUALITY']);
  });

  it('falls back to a default plan when no intent matches', () => {
    const plan = planResearch('tell me something interesting');
    expect(plan.agents).toEqual(['MARKET', 'SECTOR', 'TECHNICAL', 'DATA_QUALITY']);
  });

  it('derives market counts from the supplied facts only', () => {
    const finding = runResearchAgent('MARKET', marketFacts);
    expect(finding.metrics.advancing).toBe('2');
    expect(finding.metrics.declining).toBe('1');
    expect(finding.metrics.averageBreadthPct).toBe('72.00');
    expect(finding.summary).toContain('2 of 3 tracked indices advanced');
    expect(finding.confidence).toBe('HIGH');
    expect(finding.citations.map((c) => c.dataset)).toContain('an.breadth_snapshot');
  });

  it('classifies technical state without inventing missing indicator values', () => {
    const finding = runResearchAgent('TECHNICAL', {
      technical: [
        {
          instrumentId: '11111111-1111-4111-8111-111111111111',
          symbol: 'RELIANCE',
          name: 'Reliance Industries',
          timeframe: '1D',
          sessionDate: '2026-11-27',
          close: '2900.0000',
          sma20: '2850.000000',
          sma50: '2800.000000',
          rsi14: '74.500000',
          adx14: '31.200000',
          diPlus14: '28.000000',
          diMinus14: '12.000000',
          pctFromHigh252: '-2.5000',
          renkoDirection: 'UP',
          computedAt: '2026-11-27T12:00:00.000Z',
        },
        {
          instrumentId: '22222222-2222-4222-8222-222222222222',
          symbol: 'NEWLIST',
          name: 'Recently Listed',
          timeframe: '1D',
          sessionDate: '2026-11-27',
          close: '100.0000',
          sma20: null,
          sma50: null,
          rsi14: null,
          adx14: null,
          diPlus14: null,
          diMinus14: null,
          pctFromHigh252: null,
          renkoDirection: null,
          computedAt: null,
        },
      ],
    });
    expect(finding.metrics.uptrends).toBe('1');
    expect(finding.metrics.insufficientHistory).toBe('1');
    expect(finding.confidence).toBe('MEDIUM');
    expect(finding.bullets[0]).toContain('overbought');
    expect(finding.bullets[0]).toContain('trending');
    expect(finding.bullets[1]).toContain('INSUFFICIENT_HISTORY');
  });

  it('reports LOW confidence and no numbers when a dataset is empty', () => {
    const finding = runResearchAgent('SECTOR', {});
    expect(finding.confidence).toBe('LOW');
    expect(finding.metrics).toEqual({});
    expect(finding.bullets[0]).toContain('Run the relevant analytics job');
  });

  it('detects a contradiction between index breadth and sector breadth', () => {
    const market = runResearchAgent('MARKET', marketFacts);
    const sectors = runResearchAgent('SECTOR', {
      sectors: [
        {
          code: 'IT',
          name: 'Information Technology',
          positiveBreadthPct: '25.0000',
          averageChangePct: '-1.2000',
          advanceDeclineRatio: '0.3',
        },
      ],
    });
    const conflicts = detectConflicts([market, sectors]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toContain('Index breadth is strong');
  });

  it('assembles a deterministic report with provenance and caveats', () => {
    const findings = [
      runResearchAgent('MARKET', marketFacts),
      runResearchAgent('DATA_QUALITY', {
        dataQuality: {
          asOf: '2026-11-27',
          exchanges: [{ exchange: 'NSE', latestBucket: '2026-11-27', isComplete: true }],
          failedJobs: 0,
          queuedJobs: 1,
          quarantinedBars: 0,
          staleDatasets: [],
        },
      }),
    ];
    const a = synthesizeResearch('How broad is the market?', findings);
    const b = synthesizeResearch('How broad is the market?', findings);
    expect(a.markdown).toBe(b.markdown);
    expect(a.headline).toContain('broad participation');
    expect(a.markdown).toContain('### Market overview — MARKET');
    expect(a.markdown).toContain('`an.breadth_snapshot`');
    expect(a.markdown).toContain('Not investment advice');
    expect(a.markdown).toContain('No dataset was flagged stale.');
  });
});

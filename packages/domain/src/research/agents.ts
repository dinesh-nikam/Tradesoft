import { Decimal } from 'decimal.js';
import type { Finding, ResearchAgentCode, ResearchFacts } from './types.ts';

const HUNDRED = new Decimal(100);

const dec = (value: string | null): Decimal | null => {
  if (value === null || value === '') return null;
  const d = new Decimal(value);
  return d.isFinite() ? d : null;
};

const signed = (value: string | null, suffix = '%'): string => {
  const d = dec(value);
  if (d === null) return 'n/a';
  return `${d.greaterThanOrEqualTo(0) ? '+' : ''}${d.toFixed(2)}${suffix}`;
};

const emptyFinding = (agentCode: ResearchAgentCode, title: string, dataset: string): Finding => ({
  agentCode,
  title,
  summary: 'No stored data is available for this agent at the requested date, so it reports nothing.',
  bullets: ['Run the relevant analytics job, then repeat the research request.'],
  metrics: {},
  citations: [{ tool: agentCode.toLowerCase(), dataset, asOf: null, computedAt: null }],
  confidence: 'LOW',
});

function marketAgent(facts: ResearchFacts): Finding {
  const market = facts.market;
  if (!market || (market.indices.length === 0 && market.breadth.length === 0)) {
    return emptyFinding('MARKET', 'Market overview', 'md.instrument_daily_snapshot, an.breadth_snapshot');
  }

  const withChange = market.indices.filter((i) => dec(i.changePct) !== null);
  const advancing = withChange.filter((i) => dec(i.changePct)!.isPositive() && !dec(i.changePct)!.isZero());
  const declining = withChange.filter((i) => dec(i.changePct)!.isNegative());
  const ranked = [...withChange].sort((a, b) => dec(b.changePct)!.comparedTo(dec(a.changePct)!));
  const avgBreadth =
    market.breadth.length > 0
      ? market.breadth
          .reduce((acc, b) => acc.plus(dec(b.positivePct) ?? new Decimal(0)), new Decimal(0))
          .dividedBy(market.breadth.length)
      : null;

  const strongest = ranked[0];
  const weakest = ranked[ranked.length - 1];
  const breadthLabel =
    avgBreadth === null
      ? 'no breadth sample'
      : avgBreadth.greaterThanOrEqualTo(60)
        ? 'broad participation'
        : avgBreadth.lessThanOrEqualTo(40)
          ? 'narrow participation'
          : 'mixed participation';

  const bullets = ranked.map(
    (i) => `${i.symbol} (${i.exchangeCode}) closed ${i.close} at ${signed(i.changePct)}.`,
  );
  for (const b of market.breadth) {
    bullets.push(
      `${b.groupName}: ${new Decimal(b.positivePct).toFixed(2)} % of ${b.eligibleMembers} eligible members on the positive side (${b.sessionDate})${b.sma5PositivePct ? `, 5-day ${new Decimal(b.sma5PositivePct).toFixed(2)} %` : ''}.`,
    );
  }

  return {
    agentCode: 'MARKET',
    title: 'Market overview',
    summary:
      withChange.length === 0
        ? 'Index snapshots exist but none carries a previous close, so direction is undetermined.'
        : `${advancing.length} of ${withChange.length} tracked indices advanced (${breadthLabel}).`,
    bullets,
    metrics: {
      indicesTracked: String(market.indices.length),
      indicesWithChange: String(withChange.length),
      advancing: String(advancing.length),
      declining: String(declining.length),
      averageBreadthPct: avgBreadth === null ? 'n/a' : avgBreadth.toFixed(2),
      ...(strongest ? { strongestIndex: `${strongest.symbol} ${signed(strongest.changePct)}` } : {}),
      ...(weakest ? { weakestIndex: `${weakest.symbol} ${signed(weakest.changePct)}` } : {}),
    },
    citations: [
      {
        tool: 'market',
        dataset: 'md.instrument_daily_snapshot',
        asOf: market.breadth[0]?.sessionDate ?? null,
        computedAt: null,
      },
      {
        tool: 'breadth',
        dataset: 'an.breadth_snapshot',
        asOf: market.breadth[0]?.sessionDate ?? null,
        computedAt: null,
      },
    ],
    confidence: withChange.length >= 3 && market.breadth.length > 0 ? 'HIGH' : 'MEDIUM',
  };
}

function sectorAgent(facts: ResearchFacts): Finding {
  const sectors = facts.sectors;
  if (!sectors || sectors.length === 0) {
    return emptyFinding('SECTOR', 'Sector strength', 'an.breadth_snapshot, ref.sector');
  }

  const scored = sectors.filter((s) => dec(s.positiveBreadthPct) !== null);
  const ranked = [...scored].sort((a, b) =>
    dec(b.positiveBreadthPct)!.comparedTo(dec(a.positiveBreadthPct)!),
  );
  const strong = ranked.filter((s) => dec(s.positiveBreadthPct)!.greaterThanOrEqualTo(60));
  const weak = ranked.filter((s) => dec(s.positiveBreadthPct)!.lessThanOrEqualTo(40));
  const strongest = ranked[0];
  const weakest = ranked[ranked.length - 1];

  const bullets = ranked.map(
    (s) =>
      `${s.name}: breadth ${new Decimal(s.positiveBreadthPct!).toFixed(2)} %, average change ${signed(s.averageChangePct)}, advance/decline ${s.advanceDeclineRatio ?? 'n/a'}.`,
  );

  return {
    agentCode: 'SECTOR',
    title: 'Sector strength',
    summary:
      ranked.length === 0
        ? 'Sector membership exists but no breadth has been computed for it.'
        : `${strong.length} sector(s) show breadth at or above 60 % and ${weak.length} at or below 40 %.`,
    bullets,
    metrics: {
      sectorsRanked: String(ranked.length),
      strongSectors: String(strong.length),
      weakSectors: String(weak.length),
      ...(strongest ? { strongestSector: `${strongest.name} ${strongest.positiveBreadthPct}%` } : {}),
      ...(weakest ? { weakestSector: `${weakest.name} ${weakest.positiveBreadthPct}%` } : {}),
    },
    citations: [
      { tool: 'sector_performance', dataset: 'md.market_bar', asOf: null, computedAt: null },
      { tool: 'breadth', dataset: 'an.breadth_snapshot', asOf: null, computedAt: null },
    ],
    confidence: ranked.length >= 5 ? 'HIGH' : ranked.length > 0 ? 'MEDIUM' : 'LOW',
  };
}

function technicalAgent(facts: ResearchFacts): Finding {
  const rows = facts.technical;
  if (!rows || rows.length === 0) {
    return emptyFinding('TECHNICAL', 'Technical state', 'an.indicator_snapshot, an.renko_brick');
  }

  const classify = (r: (typeof rows)[number]): string => {
    const close = dec(r.close);
    const sma20 = dec(r.sma20);
    const sma50 = dec(r.sma50);
    if (!close || !sma20 || !sma50) return 'INSUFFICIENT_HISTORY';
    if (close.greaterThan(sma20) && sma20.greaterThan(sma50)) return 'UPTREND';
    if (close.lessThan(sma20) && sma20.lessThan(sma50)) return 'DOWNTREND';
    return 'MIXED';
  };

  const bullets = rows.map((r) => {
    const rsi = dec(r.rsi14);
    const adx = dec(r.adx14);
    const rsiZone =
      rsi === null
        ? 'n/a'
        : rsi.greaterThanOrEqualTo(70)
          ? 'overbought'
          : rsi.lessThanOrEqualTo(30)
            ? 'oversold'
            : 'neutral';
    const regime = adx === null ? 'n/a' : adx.greaterThanOrEqualTo(25) ? 'trending' : 'range';
    const dmiBias =
      dec(r.diPlus14) !== null && dec(r.diMinus14) !== null
        ? dec(r.diPlus14)!.greaterThan(dec(r.diMinus14)!)
          ? 'bullish'
          : 'bearish'
        : 'n/a';
    return `${r.symbol} ${r.timeframe}: ${classify(r)}, RSI(14) ${r.rsi14 ?? 'n/a'} (${rsiZone}), ADX ${r.adx14 ?? 'n/a'} (${regime}), DMI ${dmiBias}, Renko ${r.renkoDirection ?? 'none'}, ${r.pctFromHigh252 !== null ? `${new Decimal(r.pctFromHigh252).toFixed(2)} % from the 252-bar high` : '252-bar high unavailable'}.`;
  });

  const counts = { UPTREND: 0, DOWNTREND: 0, MIXED: 0, INSUFFICIENT_HISTORY: 0 };
  for (const r of rows) counts[classify(r) as keyof typeof counts]++;

  return {
    agentCode: 'TECHNICAL',
    title: 'Technical state',
    summary: `${counts.UPTREND} uptrend, ${counts.DOWNTREND} downtrend and ${counts.MIXED} mixed instrument(s); ${counts.INSUFFICIENT_HISTORY} lacked the history the indicators require.`,
    bullets,
    metrics: {
      instruments: String(rows.length),
      uptrends: String(counts.UPTREND),
      downtrends: String(counts.DOWNTREND),
      mixed: String(counts.MIXED),
      insufficientHistory: String(counts.INSUFFICIENT_HISTORY),
    },
    citations: [
      {
        tool: 'indicator_snapshot',
        dataset: 'an.indicator_snapshot',
        asOf: rows[0]?.sessionDate ?? null,
        computedAt: rows[0]?.computedAt ?? null,
      },
      { tool: 'renko', dataset: 'an.renko_brick', asOf: rows[0]?.sessionDate ?? null, computedAt: null },
    ],
    confidence: counts.INSUFFICIENT_HISTORY === 0 ? 'HIGH' : 'MEDIUM',
  };
}

function scannerAgent(facts: ResearchFacts): Finding {
  const scans = facts.scanners;
  if (!scans || scans.length === 0) {
    return emptyFinding('SCANNER', 'Scanner results', 'scan.scanner_run, scan.scanner_result');
  }
  const bullets = scans.map(
    (s) =>
      `${s.scannerName}: ${s.matchedCount} match(es)${s.universeCount !== null ? ` of ${s.universeCount} evaluated` : ''} as of ${s.asOf}${s.topSymbols.length > 0 ? ` — ${s.topSymbols.slice(0, 10).join(', ')}` : ''}.`,
  );
  const total = scans.reduce((acc, s) => acc + s.matchedCount, 0);
  return {
    agentCode: 'SCANNER',
    title: 'Scanner results',
    summary: `${scans.length} saved scanner run(s) matched ${total} instrument result(s) in total.`,
    bullets,
    metrics: { scanners: String(scans.length), totalMatches: String(total) },
    citations: scans.map((s) => ({
      tool: 'scanner',
      dataset: 'scan.scanner_run',
      asOf: s.asOf,
      computedAt: null,
    })),
    confidence: 'HIGH',
  };
}

function relativeStrengthAgent(facts: ResearchFacts): Finding {
  const rs = facts.rs;
  if (!rs) return emptyFinding('RELATIVE_STRENGTH', 'Relative strength', 'an.rs_snapshot, an.rs_value');
  const fmt = (r: (typeof rs.leaders)[number]) =>
    `${r.symbol}${r.score !== null ? ` score ${new Decimal(r.score).toFixed(4)}` : ''}${r.trend ? ` (${r.trend})` : ''}`;
  const bullets = [
    ...rs.leaders.map((r, i) => `Leader ${i + 1}: ${fmt(r)}.`),
    ...rs.laggards.map((r, i) => `Laggard ${i + 1}: ${fmt(r)}.`),
  ];
  const fadingLeaders = rs.leaders.filter((l) => l.trend === 'DOWN').length;
  return {
    agentCode: 'RELATIVE_STRENGTH',
    title: 'Relative strength',
    summary: `${rs.leaders.length} leader(s) and ${rs.laggards.length} laggard(s) versus ${rs.baseSymbol} over ${rs.windowDays} sessions${fadingLeaders > 0 ? `; ${fadingLeaders} leader(s) have a falling RS line` : ''}.`,
    bullets,
    metrics: {
      group: rs.groupCode,
      base: rs.baseSymbol,
      windowDays: String(rs.windowDays),
      leaders: String(rs.leaders.length),
      laggards: String(rs.laggards.length),
      fadingLeaders: String(fadingLeaders),
    },
    citations: [{ tool: 'rs_matrix', dataset: 'an.rs_value', asOf: rs.asOf, computedAt: null }],
    confidence: 'HIGH',
  };
}

function backtestAgent(facts: ResearchFacts): Finding {
  const runs = facts.backtests;
  if (!runs || runs.length === 0) {
    return emptyFinding('BACKTEST', 'Backtest evidence', 'bt.run, bt.trade');
  }
  const completed = runs.filter((r) => r.status === 'COMPLETED');
  const bullets = completed.map(
    (r) =>
      `${r.strategyCode} on ${r.instrumentSymbol} (${r.timeframe}): return ${r.totalReturnPct ?? 'n/a'} %, max drawdown ${r.maxDrawdownPct ?? 'n/a'} %, win rate ${r.winRatePct ?? 'n/a'} % over ${r.tradeCount ?? 0} trades.`,
  );
  const thin = completed.filter((r) => (r.tradeCount ?? 0) < 30).length;
  return {
    agentCode: 'BACKTEST',
    title: 'Backtest evidence',
    summary: `${completed.length} completed backtest(s); ${thin} have fewer than 30 trades, so their metrics are statistically weak.`,
    bullets,
    metrics: {
      runs: String(runs.length),
      completed: String(completed.length),
      thinSamples: String(thin),
    },
    citations: [{ tool: 'backtest', dataset: 'bt.run', asOf: null, computedAt: null }],
    confidence: completed.length > 0 && thin === 0 ? 'HIGH' : 'MEDIUM',
  };
}

function dataQualityAgent(facts: ResearchFacts): Finding {
  const dq = facts.dataQuality;
  if (!dq) return emptyFinding('DATA_QUALITY', 'Data quality', 'ops.job, md.market_bar');
  const complete = dq.exchanges.filter((e) => e.isComplete).length;
  const bullets = [
    ...dq.exchanges.map(
      (e) =>
        `${e.exchange}: latest processed session ${e.latestBucket ?? 'none'}${e.isComplete ? '' : ' (incomplete)'}.`,
    ),
    `${dq.queuedJobs} job(s) queued and ${dq.failedJobs} in the dead-letter queue.`,
    `${dq.quarantinedBars} quarantined bar(s) in the analysed window.`,
    ...(dq.staleDatasets.length > 0
      ? [`Datasets flagged stale: ${dq.staleDatasets.join(', ')}.`]
      : ['No dataset was flagged stale.']),
  ];
  return {
    agentCode: 'DATA_QUALITY',
    title: 'Data quality',
    summary: `${complete} of ${dq.exchanges.length} exchange(s) have a complete latest session; ${dq.failedJobs} job failure(s) require attention.`,
    bullets,
    metrics: {
      exchanges: String(dq.exchanges.length),
      completeExchanges: String(complete),
      failedJobs: String(dq.failedJobs),
      queuedJobs: String(dq.queuedJobs),
      quarantinedBars: String(dq.quarantinedBars),
      staleDatasets: String(dq.staleDatasets.length),
    },
    citations: [
      { tool: 'freshness', dataset: 'md.instrument_daily_snapshot', asOf: dq.asOf, computedAt: null },
      { tool: 'jobs', dataset: 'ops.job', asOf: dq.asOf, computedAt: null },
    ],
    confidence: dq.failedJobs === 0 && dq.staleDatasets.length === 0 ? 'HIGH' : 'MEDIUM',
  };
}

/** Executes one agent over the supplied facts. Pure: same facts, same finding. */
export function runResearchAgent(agent: ResearchAgentCode, facts: ResearchFacts): Finding {
  switch (agent) {
    case 'MARKET':
      return marketAgent(facts);
    case 'SECTOR':
      return sectorAgent(facts);
    case 'TECHNICAL':
      return technicalAgent(facts);
    case 'SCANNER':
      return scannerAgent(facts);
    case 'RELATIVE_STRENGTH':
      return relativeStrengthAgent(facts);
    case 'BACKTEST':
      return backtestAgent(facts);
    case 'DATA_QUALITY':
      return dataQualityAgent(facts);
  }
}

export { HUNDRED };

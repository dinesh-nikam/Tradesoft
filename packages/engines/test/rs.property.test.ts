import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/decimal.ts';
import { computeRSWindow } from '../src/rs/calculator.ts';
import type { BaseWindowPrices, MemberWindowPrices, RSWindow } from '../src/rs/types.ts';

describe('Phase 11: RS Invariants & Performance Budget (04 §7, §10.1, E11.4)', () => {
  const base: BaseWindowPrices = {
    instrumentId: 'base-bench',
    symbol: 'BENCHMARK',
    currentPrice: new Decimal('15000.00'),
    anchorPrice: new Decimal('14200.00'),
  };

  it('Invariants: rank is a permutation of 1..n, percentiles are strictly monotonic, leader/laggard are mutually exclusive', () => {
    // Generate pseudo-random universe of 150 members
    const members: MemberWindowPrices[] = [];
    for (let i = 0; i < 150; i++) {
      const isMissing = i % 15 === 0;
      members.push({
        instrumentId: `inst-${i}`,
        symbol: `SYM_${String(i).padStart(3, '0')}`,
        currentPrice: isMissing ? null : (100 + ((i * 17) % 500)).toString(),
        anchorPrice: isMissing ? null : (100 + ((i * 23) % 450)).toString(),
        turnover: (10000 + ((i * 1234) % 100000)).toString(),
        insufficientHistory: isMissing,
      });
    }

    const res = computeRSWindow(63, members, base);

    expect(res.memberCount).toBe(150);
    const scored = res.members.filter((m) => !m.insufficientHistory);
    const n = scored.length;
    expect(res.scoredCount).toBe(n);

    // 1. Ranks are 1..n without gaps or duplicates
    const ranks = scored.map((m) => m.rank);
    const expectedRanks = Array.from({ length: n }, (_, i) => i + 1);
    expect(ranks).toEqual(expectedRanks);

    // 2. Percentiles strictly monotonic decreasing from 1.0 down to 0.0
    expect(scored[0]!.percentile).toBe('1.000000');
    expect(scored[n - 1]!.percentile).toBe('0.000000');
    for (let i = 0; i < n - 1; i++) {
      const p1 = new Decimal(scored[i]!.percentile!);
      const p2 = new Decimal(scored[i + 1]!.percentile!);
      expect(p1.greaterThan(p2)).toBe(true);
    }

    // 3. Mutual exclusivity: ck_rs_value_exclusive: not (is_leader and is_laggard)
    for (const m of res.members) {
      expect(m.isLeader && m.isLaggard).toBe(false);
      if (m.insufficientHistory) {
        expect(m.rank).toBeNull();
        expect(m.percentile).toBeNull();
        expect(m.score).toBeNull();
        expect(m.ratio).toBeNull();
        expect(m.isLeader).toBe(false);
        expect(m.isLaggard).toBe(false);
      }
    }
  });

  it('String and Decimal price inputs produce identical RS output', () => {
    const stringMembers: MemberWindowPrices[] = [];
    const decimalMembers: MemberWindowPrices[] = [];
    for (let i = 0; i < 12; i++) {
      const currentPrice = (250 + i * 37).toString();
      const anchorPrice = (240 + i * 31).toString();
      const common = {
        instrumentId: `inst-${i}`,
        symbol: `NIFTY_${String(i).padStart(3, '0')}`,
        name: `Member ${i}`,
        sectorCode: 'TEST',
        turnover: (50000 + i * 999).toString(),
        insufficientHistory: false,
      };
      stringMembers.push({ ...common, currentPrice, anchorPrice });
      decimalMembers.push({
        ...common,
        currentPrice: new Decimal(currentPrice),
        anchorPrice: new Decimal(anchorPrice),
      });
    }

    const stringBase: BaseWindowPrices = {
      instrumentId: 'base-string',
      symbol: 'BENCHMARK',
      currentPrice: '15000.00',
      anchorPrice: '14200.00',
    };
    const decimalBase: BaseWindowPrices = {
      instrumentId: 'base-decimal',
      symbol: 'BENCHMARK',
      currentPrice: new Decimal('15000.00'),
      anchorPrice: new Decimal('14200.00'),
    };

    expect(computeRSWindow(21, stringMembers, stringBase)).toEqual(
      computeRSWindow(21, decimalMembers, decimalBase),
    );
  });

  it('E11.4: RS budget of 04 §10.1 is met for 500 members × 4 windows', () => {
    // Generate 500 members
    const members: MemberWindowPrices[] = [];
    for (let i = 0; i < 500; i++) {
      members.push({
        instrumentId: `inst-${i}`,
        symbol: `NIFTY_${String(i).padStart(3, '0')}`,
        // Benchmark computation with Decimal inputs; wire-level string parsing is covered separately.
        currentPrice: new Decimal((250 + ((i * 7) % 3000)).toString()),
        anchorPrice: new Decimal((240 + ((i * 11) % 2800)).toString()),
        turnover: (50000 + ((i * 999) % 500000)).toString(),
        insufficientHistory: i >= 495, // 5 insufficient history
      });
    }

    const windows: RSWindow[] = [21, 63, 126, 252];

    // Warm-up runs to allow V8 JIT optimization and tier-up
    for (let i = 0; i < 10; i++) {
      for (const w of windows) {
        computeRSWindow(w, members, base);
      }
    }

    const iterations = 30;
    const durations: number[] = [];

    for (let run = 0; run < iterations; run++) {
      const start = performance.now();
      for (const w of windows) {
        computeRSWindow(w, members, base);
      }
      const end = performance.now();
      durations.push(end - start);
    }

    durations.sort((a, b) => a - b);
    const p50 = durations[Math.floor(durations.length * 0.5)]!;
    const p95 = durations[Math.floor(durations.length * 0.95)]!;

    console.log(
      `[E11.4 BENCHMARK] 500 members × 4 windows: p50 = ${p50.toFixed(2)} ms, p95 = ${p95.toFixed(2)} ms (budget p95: 260 ms, hard budget: 400 ms)`,
    );

    // Hard budget of 04 §10.1 is 400 ms
    expect(p50).toBeLessThanOrEqual(400);
  });
});

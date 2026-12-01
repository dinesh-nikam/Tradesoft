import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/decimal.ts';
import { computeRatioAndScore, computeRSLineSlopeAndTrend, computeRSWindow } from '../src/rs/calculator.ts';
import type { BaseWindowPrices, MemberWindowPrices } from '../src/rs/types.ts';

describe('Phase 11: Relative Strength Engine (04 §7, 08 Phase 11)', () => {
  describe('E11.1: Worked Example of 04 §7.7', () => {
    it('computes exact ratio-of-returns, outperformance score, rank, percentile, and leader flag', () => {
      // Base: NIFTY50, Member: RELIANCE, W = 63, t = 2026-03-13
      const Pa_t = '2987.40';
      const Pa_t0 = '2741.10';
      const Pb_t = '24118.75';
      const Pb_t0 = '23402.30';

      const { ratio, score } = computeRatioAndScore(Pa_t, Pa_t0, Pb_t, Pb_t0);

      // R_a = 2987.40 / 2741.10 = 1.0898544...
      // R_b = 24118.75 / 23402.30 = 1.0306145...
      // ratio = R_a / R_b = 1.057479...
      // score = (ratio - 1) * 100 = +5.7479...%
      expect(score.toNumber()).toBeCloseTo(5.74, 1);
      expect(ratio.toNumber()).toBeCloseTo(1.057, 2);

      // Now test the printed intermediate approximation of 04 §7.7:
      // If R_a = 1.089819 and R_b = 1.030617:
      const approxRatio = new Decimal('1.089819').dividedBy(new Decimal('1.030617'));
      const approxScore = approxRatio.minus(1).times(100);
      expect(approxRatio.toNumber()).toBeCloseTo(1.05744, 4);
      expect(approxScore.toNumber()).toBeCloseTo(5.744, 2);

      // Now verify 04 §7.7 ranking & percentile worked example:
      // "If RELIANCE ranked 37 of 500 scored members:
      // percentile = (500 − 37) / 499 = 0.927856. leader_count = 50, so is_leader = true, is_laggard = false."
      const base: BaseWindowPrices = {
        instrumentId: 'base-nifty',
        symbol: 'NIFTY50',
        currentPrice: Pb_t,
        anchorPrice: Pb_t0,
      };

      // Create 500 members such that RELIANCE ends up at rank 37
      const members: MemberWindowPrices[] = [];

      // 36 members with higher outperformance score than RELIANCE
      for (let i = 1; i <= 36; i++) {
        members.push({
          instrumentId: `inst-${i}`,
          symbol: `HIGH_${String(i).padStart(3, '0')}`,
          currentPrice: new Decimal(Pa_t).times(new Decimal(1).plus(new Decimal(50 - i).dividedBy(100))),
          anchorPrice: Pa_t0,
        });
      }

      // RELIANCE at rank 37
      members.push({
        instrumentId: 'inst-reliance',
        symbol: 'RELIANCE',
        currentPrice: Pa_t,
        anchorPrice: Pa_t0,
      });

      // 463 members with lower outperformance score
      for (let i = 38; i <= 500; i++) {
        members.push({
          instrumentId: `inst-${i}`,
          symbol: `LOW_${String(i).padStart(3, '0')}`,
          currentPrice: new Decimal(Pa_t).dividedBy(new Decimal(1).plus(new Decimal(i).dividedBy(100))),
          anchorPrice: Pa_t0,
        });
      }

      const res = computeRSWindow(63, members, base);

      expect(res.windowDays).toBe(63);
      expect(res.memberCount).toBe(500);
      expect(res.scoredCount).toBe(500);
      expect(res.leaderCount).toBe(50); // ceil(0.10 * 500) = 50
      expect(res.laggardCount).toBe(50);

      const rel = res.members.find((m) => m.symbol === 'RELIANCE');
      expect(rel).toBeDefined();
      expect(rel!.rank).toBe(37);
      expect(rel!.percentile).toBe('0.927856'); // (500 - 37) / 499 = 463 / 499 = 0.9278557... -> 0.927856
      expect(rel!.isLeader).toBe(true);
      expect(rel!.isLaggard).toBe(false);
      expect(rel!.insufficientHistory).toBe(false);
    });
  });

  describe('Ranking, Percentiles & Deterministic Tie-Breaking (04 §7.5)', () => {
    const base: BaseWindowPrices = {
      instrumentId: 'base-1',
      symbol: 'BASE',
      currentPrice: '100',
      anchorPrice: '100',
    };

    it('breaks ties deterministically using turnover DESC NULLS LAST then symbol ASC', () => {
      // 3 members with identical scores:
      // A: turnover 10,000, symbol 'CHARLIE'
      // B: turnover 50,000, symbol 'BOB'
      // C: turnover null, symbol 'ALICE'
      // D: turnover 10,000, symbol 'ALPHA'
      const members: MemberWindowPrices[] = [
        {
          instrumentId: '1',
          symbol: 'CHARLIE',
          currentPrice: '110',
          anchorPrice: '100', // +10%
          turnover: '10000',
        },
        {
          instrumentId: '2',
          symbol: 'BOB',
          currentPrice: '110',
          anchorPrice: '100', // +10%
          turnover: '50000',
        },
        {
          instrumentId: '3',
          symbol: 'ALICE',
          currentPrice: '110',
          anchorPrice: '100', // +10%
          turnover: undefined,
        },
        {
          instrumentId: '4',
          symbol: 'ALPHA',
          currentPrice: '110',
          anchorPrice: '100', // +10%
          turnover: '10000',
        },
      ];

      const res = computeRSWindow(21, members, base);
      expect(res.scoredCount).toBe(4);

      // Expected order:
      // 1. BOB (turnover 50,000)
      // 2. ALPHA (turnover 10,000, symbol 'ALPHA' < 'CHARLIE')
      // 3. CHARLIE (turnover 10,000, symbol 'CHARLIE')
      // 4. ALICE (turnover null -> last)
      expect(res.members.map((m) => m.symbol)).toEqual(['BOB', 'ALPHA', 'CHARLIE', 'ALICE']);
      expect(res.members.map((m) => m.rank)).toEqual([1, 2, 3, 4]);

      // Percentiles:
      // n = 4
      // rank 1: (4 - 1) / 3 = 1.000000
      // rank 2: (4 - 2) / 3 = 0.666667
      // rank 3: (4 - 3) / 3 = 0.333333
      // rank 4: (4 - 4) / 3 = 0.000000
      expect(res.members[0]!.percentile).toBe('1.000000');
      expect(res.members[1]!.percentile).toBe('0.666667');
      expect(res.members[2]!.percentile).toBe('0.333333');
      expect(res.members[3]!.percentile).toBe('0.000000');
    });

    it('handles n = 1 boundary case (percentile = 1.0, is_leader = false, is_laggard = false)', () => {
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'only-one',
          symbol: 'SOLO',
          currentPrice: '150',
          anchorPrice: '100',
        },
      ];

      const res = computeRSWindow(21, members, base);
      expect(res.scoredCount).toBe(1);
      expect(res.members[0]!.rank).toBe(1);
      expect(res.members[0]!.percentile).toBe('1.000000');
      // n < 2 guard: satisfies ck_rs_value_exclusive and avoids calling the only member both leader & laggard
      expect(res.members[0]!.isLeader).toBe(false);
      expect(res.members[0]!.isLaggard).toBe(false);
    });

    it('handles n = 2 boundary case (rank 1 leader, rank 2 laggard, neither is both)', () => {
      const members: MemberWindowPrices[] = [
        { instrumentId: '1', symbol: 'FIRST', currentPrice: '120', anchorPrice: '100' },
        { instrumentId: '2', symbol: 'SECOND', currentPrice: '80', anchorPrice: '100' },
      ];

      const res = computeRSWindow(21, members, base);
      expect(res.scoredCount).toBe(2);
      expect(res.leaderCount).toBe(1);
      expect(res.laggardCount).toBe(1);

      expect(res.members[0]!.symbol).toBe('FIRST');
      expect(res.members[0]!.isLeader).toBe(true);
      expect(res.members[0]!.isLaggard).toBe(false);

      expect(res.members[1]!.symbol).toBe('SECOND');
      expect(res.members[1]!.isLeader).toBe(false);
      expect(res.members[1]!.isLaggard).toBe(true);
    });
  });

  describe('E11.2: Supported Pairing Types (04 §7.4)', () => {
    it('1. Index vs Index (e.g. Nifty Midcap 150 vs Nifty 50)', () => {
      // Base: NIFTY 50 (20000 -> 24000: Rb = 1.20)
      // Member: NIFTY MIDCAP 150 (12000 -> 18000: Ra = 1.50)
      // Hand-computed: ratio = 1.50 / 1.20 = 1.25000000, score = +25.000000%
      const base: BaseWindowPrices = {
        instrumentId: 'nifty-50',
        symbol: 'NIFTY50',
        currentPrice: '24000',
        anchorPrice: '20000',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'midcap-150',
          symbol: 'NIFTYMIDCAP150',
          currentPrice: '18000',
          anchorPrice: '12000',
        },
      ];
      const res = computeRSWindow(63, members, base);
      expect(res.scoredCount).toBe(1);
      const m = res.members[0]!;
      expect(m.ratio).toBe('1.25000000');
      expect(m.score).toBe('25.000000');
      expect(m.rank).toBe(1);
    });

    it('2. Stock vs Index (e.g. RELIANCE vs NIFTY 50 benchmark)', () => {
      // Base: NIFTY 50 (20000 -> 22000: Rb = 1.10)
      // Member: RELIANCE (2500 -> 3000: Ra = 1.20)
      // Hand-computed: ratio = 1.20 / 1.10 = 1.09090909..., score = +9.090909%
      const base: BaseWindowPrices = {
        instrumentId: 'nifty-50',
        symbol: 'NIFTY50',
        currentPrice: '22000',
        anchorPrice: '20000',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'reliance',
          symbol: 'RELIANCE',
          currentPrice: '3000',
          anchorPrice: '2500',
        },
      ];
      const res = computeRSWindow(63, members, base);
      const m = res.members[0]!;
      expect(m.ratio).toBe('1.09090909');
      expect(m.score).toBe('9.090909');
    });

    it('3. Index vs Gold (e.g. NIFTY 50 vs GOLDBEES ETF proxy)', () => {
      // Base: Gold ETF proxy (50.00 -> 65.00: Rb = 1.30)
      // Member: NIFTY 50 (20000 -> 24000: Ra = 1.20)
      // Hand-computed: ratio = 1.20 / 1.30 = 0.92307692..., score = -7.692308%
      const base: BaseWindowPrices = {
        instrumentId: 'gold-proxy-etf',
        symbol: 'GOLDBEES',
        currentPrice: '65.00',
        anchorPrice: '50.00',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'nifty-50',
          symbol: 'NIFTY50',
          currentPrice: '24000',
          anchorPrice: '20000',
        },
      ];
      const res = computeRSWindow(63, members, base);
      const m = res.members[0]!;
      expect(m.ratio).toBe('0.92307692');
      expect(m.score).toBe('-7.692308');
    });

    it('4. Index vs GS Composite (synthetic gold/silver composite benchmark)', () => {
      // Base: Synthetic GS Composite (1000 -> 1100: Rb = 1.10)
      // Member: BANK NIFTY (40000 -> 52000: Ra = 1.30)
      // Hand-computed: ratio = 1.30 / 1.10 = 1.18181818..., score = +18.181818%
      const base: BaseWindowPrices = {
        instrumentId: 'gs-composite-syn',
        symbol: 'GS_COMPOSITE',
        currentPrice: '1100',
        anchorPrice: '1000',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'bank-nifty',
          symbol: 'BANKNIFTY',
          currentPrice: '52000',
          anchorPrice: '40000',
        },
      ];
      const res = computeRSWindow(126, members, base);
      const m = res.members[0]!;
      expect(m.ratio).toBe('1.18181818');
      expect(m.score).toBe('18.181818');
    });

    it('5. Index vs USD-INR (currency pair benchmark)', () => {
      // Base: USDINR (80.00 -> 84.00: Rb = 1.05)
      // Member: NIFTY 50 (20000 -> 23100: Ra = 1.155)
      // Hand-computed: ratio = 1.155 / 1.05 = 1.10000000, score = +10.000000%
      const base: BaseWindowPrices = {
        instrumentId: 'usdinr',
        symbol: 'USDINR',
        currentPrice: '84.00',
        anchorPrice: '80.00',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'nifty-50',
          symbol: 'NIFTY50',
          currentPrice: '23100',
          anchorPrice: '20000',
        },
      ];
      const res = computeRSWindow(252, members, base);
      const m = res.members[0]!;
      expect(m.ratio).toBe('1.10000000');
      expect(m.score).toBe('10.000000');
    });

    it('6. Index vs Bonds (bond total-return or G-Sec ETF proxy)', () => {
      // Base: 10Y G-Sec ETF (100.00 -> 105.00: Rb = 1.05)
      // Member: NIFTY 50 (20000 -> 24000: Ra = 1.20)
      // Hand-computed: ratio = 1.20 / 1.05 = 1.14285714..., score = +14.285714%
      const base: BaseWindowPrices = {
        instrumentId: 'gsec-etf',
        symbol: 'GSECPB',
        currentPrice: '105.00',
        anchorPrice: '100.00',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'nifty-50',
          symbol: 'NIFTY50',
          currentPrice: '24000',
          anchorPrice: '20000',
        },
      ];
      const res = computeRSWindow(63, members, base);
      const m = res.members[0]!;
      expect(m.ratio).toBe('1.14285714');
      expect(m.score).toBe('14.285714');
    });

    it('7. Intra-group stocks (e.g. HDFC Bank vs ICICI Bank inside BANKNIFTY)', () => {
      // Base: ICICIBANK (1000.00 -> 1200.00: Rb = 1.20)
      // Member: HDFCBANK (1600.00 -> 1700.00: Ra = 1.0625)
      // Hand-computed: ratio = 1.0625 / 1.20 = 0.88541667..., score = -11.458333%
      const base: BaseWindowPrices = {
        instrumentId: 'icici-bank',
        symbol: 'ICICIBANK',
        currentPrice: '1200.00',
        anchorPrice: '1000.00',
      };
      const members: MemberWindowPrices[] = [
        {
          instrumentId: 'hdfc-bank',
          symbol: 'HDFCBANK',
          currentPrice: '1700.00',
          anchorPrice: '1600.00',
        },
      ];
      const res = computeRSWindow(21, members, base);
      const m = res.members[0]!;
      expect(m.ratio).toBe('0.88541667');
      expect(m.score).toBe('-11.458333');
    });
  });

  describe('Insufficient History Handling (04 §7.3)', () => {
    const base: BaseWindowPrices = {
      instrumentId: 'base-1',
      symbol: 'BASE',
      currentPrice: '100',
      anchorPrice: '100',
    };

    it('excludes insufficient history members from ranking and percentiles, sorted last', () => {
      const members: MemberWindowPrices[] = [
        {
          instrumentId: '1',
          symbol: 'VALID_1',
          currentPrice: '120',
          anchorPrice: '100',
        },
        {
          instrumentId: '2',
          symbol: 'NEWLY_LISTED',
          currentPrice: '110',
          anchorPrice: null, // missing anchor
          insufficientHistory: true,
        },
        {
          instrumentId: '3',
          symbol: 'VALID_2',
          currentPrice: '90',
          anchorPrice: '100',
        },
        {
          instrumentId: '4',
          symbol: 'HALTED',
          currentPrice: null, // missing current
          anchorPrice: '100',
          insufficientHistory: true,
        },
      ];

      const res = computeRSWindow(21, members, base);
      expect(res.memberCount).toBe(4);
      expect(res.scoredCount).toBe(2);

      // Scored members
      expect(res.members[0]!.symbol).toBe('VALID_1');
      expect(res.members[0]!.rank).toBe(1);
      expect(res.members[0]!.percentile).toBe('1.000000');

      expect(res.members[1]!.symbol).toBe('VALID_2');
      expect(res.members[1]!.rank).toBe(2);
      expect(res.members[1]!.percentile).toBe('0.000000');

      // Insufficient history members placed last
      const missing1 = res.members[2]!;
      const missing2 = res.members[3]!;
      expect(missing1.insufficientHistory).toBe(true);
      expect(missing1.rank).toBeNull();
      expect(missing1.percentile).toBeNull();
      expect(missing1.score).toBeNull();
      expect(missing1.ratio).toBeNull();

      expect(missing2.insufficientHistory).toBe(true);
      expect(missing2.rank).toBeNull();
      expect(missing2.percentile).toBeNull();
    });
  });

  describe('RS Line Slope & Trend (04 §7.6)', () => {
    it('returns null slope and trend when fewer than 20 samples exist', () => {
      const memberSeries = Array.from({ length: 15 }, (_, i) => ({
        sessionDate: `2026-03-${String(i + 1).padStart(2, '0')}`,
        close: '100',
      }));
      const baseSeries = memberSeries;

      const { slope, trend } = computeRSLineSlopeAndTrend(memberSeries, baseSeries);
      expect(slope).toBeNull();
      expect(trend).toBeNull();
    });

    it('classifies trend as FLAT when slope is within [-0.0005, +0.0005]', () => {
      // 25 sessions where both member and base grow at the exact same pace -> ratio constant at 1.0 -> ln(ratio) = 0
      const memberSeries = Array.from({ length: 25 }, (_, i) => ({
        sessionDate: `2026-03-${String(i + 1).padStart(2, '0')}`,
        close: (100 + i).toString(),
      }));
      const baseSeries = memberSeries;

      const { slope, trend } = computeRSLineSlopeAndTrend(memberSeries, baseSeries);
      expect(slope).toBeDefined();
      expect(slope!.toNumber()).toBeCloseTo(0, 5);
      expect(trend).toBe('FLAT');
    });

    it('classifies trend as UP when member continually outperforms base (slope > 0.0005)', () => {
      // Member grows faster than base:
      // Base: constant 100
      // Member: 100, 101, 102, ... (each session +1%)
      const baseSeries = Array.from({ length: 25 }, (_, i) => ({
        sessionDate: `2026-03-${String(i + 1).padStart(2, '0')}`,
        close: '100',
      }));
      const memberSeries = Array.from({ length: 25 }, (_, i) => ({
        sessionDate: `2026-03-${String(i + 1).padStart(2, '0')}`,
        close: (100 + i * 2).toString(),
      }));

      const { slope, trend } = computeRSLineSlopeAndTrend(memberSeries, baseSeries);
      expect(slope).toBeDefined();
      expect(slope!.toNumber()).toBeGreaterThan(0.0005);
      expect(trend).toBe('UP');
    });

    it('classifies trend as DOWN when member continually underperforms base (slope < -0.0005)', () => {
      const baseSeries = Array.from({ length: 25 }, (_, i) => ({
        sessionDate: `2026-03-${String(i + 1).padStart(2, '0')}`,
        close: (100 + i * 2).toString(),
      }));
      const memberSeries = Array.from({ length: 25 }, (_, i) => ({
        sessionDate: `2026-03-${String(i + 1).padStart(2, '0')}`,
        close: '100',
      }));

      const { slope, trend } = computeRSLineSlopeAndTrend(memberSeries, baseSeries);
      expect(slope).toBeDefined();
      expect(slope!.toNumber()).toBeLessThan(-0.0005);
      expect(trend).toBe('DOWN');
    });
  });
});

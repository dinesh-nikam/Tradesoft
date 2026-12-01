import { describe, expect, it } from 'vitest';
import {
  computeBreadthPoint,
  computeBreadthSMA5,
  isMemberEligible,
  type BreadthMemberInput,
} from '../src/breadth/index.ts';

describe('Breadth Engine (04 §6)', () => {
  describe('E10.1: Worked example of 04 §6.7', () => {
    it('matches the worked example counts and calculations for NIFTY500 on 2026-03-13', () => {
      const sessionDate = '2026-03-13';
      const members: BreadthMemberInput[] = [];

      // 331 UP bricks (eligible)
      for (let i = 0; i < 331; i++) {
        members.push({
          instrumentId: `inst-up-${i}`,
          isGroupMemberActive: true,
          instrumentStatus: 'ACTIVE',
          hasTradedToday: true,
          qualityStatus: 'VALIDATED',
          hasRenkoBrickSet: true,
          latestBrickDirection: 'UP',
          latestBrickSessionDate: sessionDate,
        });
      }

      // 154 DOWN bricks (eligible)
      for (let i = 0; i < 154; i++) {
        members.push({
          instrumentId: `inst-down-${i}`,
          isGroupMemberActive: true,
          instrumentStatus: 'ACTIVE',
          hasTradedToday: true,
          qualityStatus: 'VALIDATED',
          hasRenkoBrickSet: true,
          latestBrickDirection: 'DOWN',
          latestBrickSessionDate: sessionDate,
        });
      }

      // 8 unchanged: eligible members whose latest brick was from an earlier session
      for (let i = 0; i < 8; i++) {
        members.push({
          instrumentId: `inst-unchanged-${i}`,
          isGroupMemberActive: true,
          instrumentStatus: 'ACTIVE',
          hasTradedToday: true,
          qualityStatus: 'VALIDATED',
          hasRenkoBrickSet: true,
          latestBrickDirection: i % 2 === 0 ? 'UP' : 'DOWN', // had a brick earlier, but no brick today
          latestBrickSessionDate: '2026-03-10',
        });
      }

      // Ineligible 1: Halted / no 1D bar (4 members)
      for (let i = 0; i < 4; i++) {
        members.push({
          instrumentId: `inst-halted-${i}`,
          isGroupMemberActive: true,
          instrumentStatus: 'ACTIVE',
          hasTradedToday: false,
          qualityStatus: null,
          hasRenkoBrickSet: true,
          latestBrickDirection: 'UP',
        });
      }

      // Ineligible 2: Quarantined bar (1 member)
      members.push({
        instrumentId: 'inst-quarantined',
        isGroupMemberActive: true,
        instrumentStatus: 'ACTIVE',
        hasTradedToday: true,
        qualityStatus: 'QUARANTINED',
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      });

      // Ineligible 3: No brick set yet (newly included, insufficient history) (2 members)
      for (let i = 0; i < 2; i++) {
        members.push({
          instrumentId: `inst-nobrick-${i}`,
          isGroupMemberActive: true,
          instrumentStatus: 'ACTIVE',
          hasTradedToday: true,
          qualityStatus: 'VALIDATED',
          hasRenkoBrickSet: false,
          latestBrickDirection: null,
        });
      }

      // Total members should be 500
      expect(members.length).toBe(500);

      // Previous 4 sessions from worked example (04 §6.7):
      // 55.9007, 58.0213, 61.8844, 64.2011 (in chronological order)
      const previous4 = ['55.9007', '58.0213', '61.8844', '64.2011'];

      const result = computeBreadthPoint(sessionDate, members, previous4);

      expect(result.totalMembers).toBe(500);
      expect(result.eligibleMembers).toBe(493);
      expect(result.positiveBricks).toBe(331);
      expect(result.negativeBricks).toBe(154);
      expect(result.unchangedBricks).toBe(8);

      // Invariant: positive + negative + unchanged === eligible
      expect(result.positiveBricks + result.negativeBricks + result.unchangedBricks).toBe(
        result.eligibleMembers,
      );

      // 331 / 493 * 100 = 67.139959... rounded half up to 4 decimal places = 67.1400
      expect(result.positivePct).toBe('67.1400');

      // Rolling SMA5 with current 67.1400: (55.9007 + 58.0213 + 61.8844 + 64.2011 + 67.1400) / 5 = 61.4295
      expect(result.sma5PositivePct).toBe('61.4295');

      // Also verify exact SMA5 with the text's printed value 67.1390:
      const smaWithPrintedValue = computeBreadthSMA5('67.1390', previous4);
      expect(smaWithPrintedValue).toBe('61.4293');
    });
  });

  describe('E10.2: Eligibility edge cases of 04 §6.2', () => {
    const sessionDate = '2026-03-13';

    it('excludes member with insufficient history (no Renko brick set)', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-1',
        isGroupMemberActive: true,
        instrumentStatus: 'ACTIVE',
        hasTradedToday: true,
        qualityStatus: 'VALIDATED',
        hasRenkoBrickSet: false,
        latestBrickDirection: null,
      };
      expect(isMemberEligible(member, sessionDate)).toBe(false);
    });

    it('excludes suspended member from both numerator and denominator', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-suspended',
        isGroupMemberActive: true,
        instrumentStatus: 'SUSPENDED',
        hasTradedToday: true,
        qualityStatus: 'VALIDATED',
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      };
      expect(isMemberEligible(member, sessionDate)).toBe(false);
    });

    it('excludes delisted member (delistingDate <= sessionDate)', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-delisted',
        isGroupMemberActive: true,
        instrumentStatus: 'DELISTED',
        delistingDate: '2026-03-01',
        hasTradedToday: true,
        qualityStatus: 'VALIDATED',
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      };
      expect(isMemberEligible(member, sessionDate)).toBe(false);
    });

    it('includes member if delistingDate is in the future (> sessionDate)', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-future-delisted',
        isGroupMemberActive: true,
        instrumentStatus: 'ACTIVE',
        delistingDate: '2026-03-31',
        hasTradedToday: true,
        qualityStatus: 'VALIDATED',
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      };
      expect(isMemberEligible(member, sessionDate)).toBe(true);
    });

    it('excludes member joining mid-window or not active on session_date', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-mid-window',
        isGroupMemberActive: false, // added_on > sessionDate or removed_on <= sessionDate
        instrumentStatus: 'ACTIVE',
        hasTradedToday: true,
        qualityStatus: 'VALIDATED',
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      };
      expect(isMemberEligible(member, sessionDate)).toBe(false);
      const res = computeBreadthPoint(sessionDate, [member]);
      expect(res.totalMembers).toBe(0);
      expect(res.eligibleMembers).toBe(0);
    });

    it('excludes halted member (no 1D bar on session_date)', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-halted',
        isGroupMemberActive: true,
        instrumentStatus: 'ACTIVE',
        hasTradedToday: false,
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      };
      expect(isMemberEligible(member, sessionDate)).toBe(false);
    });

    it('excludes member with quarantined bar', () => {
      const member: BreadthMemberInput = {
        instrumentId: 'inst-quarantine',
        isGroupMemberActive: true,
        instrumentStatus: 'ACTIVE',
        hasTradedToday: true,
        qualityStatus: 'QUARANTINED',
        hasRenkoBrickSet: true,
        latestBrickDirection: 'UP',
      };
      expect(isMemberEligible(member, sessionDate)).toBe(false);
    });
  });

  describe('Edge cases and rolling SMA', () => {
    it('handles zero eligible members with 0.0000 positive_pct and null sma5 (04 §6.3)', () => {
      const sessionDate = '2026-03-13';
      const result = computeBreadthPoint(sessionDate, []);
      expect(result.totalMembers).toBe(0);
      expect(result.eligibleMembers).toBe(0);
      expect(result.positiveBricks).toBe(0);
      expect(result.negativeBricks).toBe(0);
      expect(result.unchangedBricks).toBe(0);
      expect(result.positivePct).toBe('0.0000');
      expect(result.sma5PositivePct).toBeNull();
    });

    it('returns null sma5PositivePct when fewer than 5 observations exist', () => {
      const prev3 = ['50.0000', '52.0000', '54.0000'];
      const sma = computeBreadthSMA5('56.0000', prev3);
      expect(sma).toBeNull();
    });

    it('computes exact rolling SMA5 over 5 sessions', () => {
      const prev4 = ['10.0000', '20.0000', '30.0000', '40.0000'];
      const current = '50.0000';
      // (10 + 20 + 30 + 40 + 50) / 5 = 150 / 5 = 30.0000
      const sma = computeBreadthSMA5(current, prev4);
      expect(sma).toBe('30.0000');
    });
  });
});

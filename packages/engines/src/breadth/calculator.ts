import { Decimal, round4 } from '../decimal.ts';
import { computeBreadthSMA5 } from './sma.ts';
import type { BreadthMemberInput, BreadthPointOutput } from './types.ts';

/**
 * Evaluates whether a member meets all 5 eligibility criteria of 04 §6.2.
 */
export function isMemberEligible(member: BreadthMemberInput, sessionDate: string): boolean {
  // 1. Group membership row active on session_date
  if (!member.isGroupMemberActive) {
    return false;
  }

  // 2. Instrument status is ACTIVE and delisting_date is null or > session_date
  if (member.instrumentStatus !== 'ACTIVE') {
    return false;
  }
  if (member.delistingDate && member.delistingDate <= sessionDate) {
    return false;
  }

  // 3. Traded today (1D bar exists, not halted)
  if (!member.hasTradedToday) {
    return false;
  }

  // 4. Bar quality status is not QUARANTINED
  if (member.qualityStatus === 'QUARANTINED') {
    return false;
  }

  // 5. Renko brick set exists with at least one brick <= session_date
  if (!member.hasRenkoBrickSet || !member.latestBrickDirection) {
    return false;
  }

  return true;
}

/**
 * 04 §6.3: Pure calculation of breadth snapshot point.
 *
 * @param sessionDate The session date ISO string (YYYY-MM-DD)
 * @param members List of candidate member inputs
 * @param previousPositivePcts Optional array of up to 4 previous available positive_pct values [oldest, ..., newest]
 */
export function computeBreadthPoint(
  sessionDate: string,
  members: BreadthMemberInput[],
  previousPositivePcts: (string | Decimal)[] = [],
): BreadthPointOutput {
  // Total active membership rows in the group on session_date
  const totalMembers = members.filter((m) => m.isGroupMemberActive).length;

  let positiveBricks = 0;
  let negativeBricks = 0;
  let eligibleMembers = 0;

  for (const m of members) {
    if (isMemberEligible(m, sessionDate)) {
      eligibleMembers++;
      // A member is positive/negative only if its latest brick was printed in this session (04 §6.1, §6.3, §6.7).
      // If its latest brick is from an earlier session, it has not moved a brick today and is unchanged.
      const isPrintedToday = !m.latestBrickSessionDate || m.latestBrickSessionDate === sessionDate;
      if (isPrintedToday) {
        if (m.latestBrickDirection === 'UP') {
          positiveBricks++;
        } else if (m.latestBrickDirection === 'DOWN') {
          negativeBricks++;
        }
      }
    }
  }

  // Invariant 04 §6.3: unchanged_bricks is the residual
  const unchangedBricks = eligibleMembers - positiveBricks - negativeBricks;

  // Invariant check
  if (positiveBricks + negativeBricks + unchangedBricks !== eligibleMembers) {
    throw new Error(
      `Breadth invariant violated: ${positiveBricks} + ${negativeBricks} + ${unchangedBricks} !== ${eligibleMembers}`,
    );
  }

  // 04 §6.3: eligible_members = 0 (an empty or fully halted group)
  if (eligibleMembers === 0) {
    return {
      sessionDate,
      totalMembers,
      eligibleMembers: 0,
      positiveBricks: 0,
      negativeBricks: 0,
      unchangedBricks: 0,
      positivePct: '0.0000',
      sma5PositivePct: null,
    };
  }

  // positive_pct = round_half_up(positive_bricks / eligible_members * 100, 4)
  const pct = round4(new Decimal(positiveBricks).dividedBy(eligibleMembers).times(100));
  const positivePct = pct.toFixed(4);

  const sma5PositivePct = computeBreadthSMA5(positivePct, previousPositivePcts);

  return {
    sessionDate,
    totalMembers,
    eligibleMembers,
    positiveBricks,
    negativeBricks,
    unchangedBricks,
    positivePct,
    sma5PositivePct,
  };
}

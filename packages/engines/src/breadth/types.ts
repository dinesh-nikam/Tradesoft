export type RenkoDirection = 'UP' | 'DOWN';
export type QualityStatus = 'VALIDATED' | 'CORRECTED' | 'QUARANTINED';
export type InstrumentStatus = 'ACTIVE' | 'SUSPENDED' | 'DELISTED';

/**
 * Member state input for breadth evaluation on a given session_date (04 §6.2).
 */
export interface BreadthMemberInput {
  instrumentId: string;
  /** Active membership window: added_on <= session_date and (removed_on is null or removed_on > session_date) */
  isGroupMemberActive: boolean;
  /** Instrument status: must be ACTIVE */
  instrumentStatus: InstrumentStatus;
  /** Optional delisting date: must be null or > session_date */
  delistingDate?: string | null;
  /** Bar traded on session_date (not halted) */
  hasTradedToday: boolean;
  /** Quality status of bar: must not be QUARANTINED */
  qualityStatus?: QualityStatus | null;
  /** Renko set exists with at least one brick whose source_session_date <= session_date */
  hasRenkoBrickSet: boolean;
  /** Latest brick direction at or before session_date */
  latestBrickDirection?: RenkoDirection | null;
  /** Date of latest brick (used to determine if brick was printed on session_date or earlier) */
  latestBrickSessionDate?: string | null;
}

/**
 * Canonical breadth snapshot point (04 §6.1, §6.3, §6.4).
 */
export interface BreadthPointOutput {
  sessionDate: string;
  totalMembers: number;
  eligibleMembers: number;
  positiveBricks: number;
  negativeBricks: number;
  unchangedBricks: number;
  positivePct: string;
  sma5PositivePct: string | null;
}

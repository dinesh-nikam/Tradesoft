export const CATEGORICAL_CONFIDENCE_METHODOLOGY = 'categorical-v1' as const;

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';
export type EvidenceCoverage = 'COMPLETE' | 'PARTIAL' | 'INSUFFICIENT';
export type EvidenceFreshness = 'FRESH' | 'STALE' | 'UNKNOWN';
export type EvidenceConsistency = 'CONSISTENT' | 'CONFLICTED' | 'UNKNOWN';

export interface ConfidenceEvidence {
  coverage: EvidenceCoverage;
  freshness: EvidenceFreshness;
  consistency: EvidenceConsistency;
  deterministic: boolean;
}

export interface ConfidenceDecision {
  level: ConfidenceLevel;
  methodology: typeof CATEGORICAL_CONFIDENCE_METHODOLOGY;
  reasons: string[];
}

const rank: Readonly<Record<ConfidenceLevel, number>> = Object.freeze({ LOW: 0, MEDIUM: 1, HIGH: 2 });

export function deriveConfidence(evidence: ConfidenceEvidence): ConfidenceDecision {
  const reasons: string[] = [];
  let level: ConfidenceLevel = 'HIGH';

  if (evidence.coverage === 'PARTIAL') {
    level = 'MEDIUM';
    reasons.push('Evidence coverage is partial.');
  } else if (evidence.coverage === 'INSUFFICIENT') {
    level = 'LOW';
    reasons.push('Evidence coverage is insufficient.');
  } else {
    reasons.push('Evidence coverage is complete.');
  }

  if (evidence.freshness === 'STALE') {
    level = 'LOW';
    reasons.push('Evidence is stale.');
  } else if (evidence.freshness === 'UNKNOWN') {
    if (level === 'HIGH') level = 'MEDIUM';
    reasons.push('Evidence freshness is unknown.');
  } else {
    reasons.push('Evidence is fresh.');
  }

  if (evidence.consistency === 'CONFLICTED') {
    level = 'LOW';
    reasons.push('Stored evidence contains conflicts.');
  } else if (evidence.consistency === 'UNKNOWN') {
    if (level === 'HIGH') level = 'MEDIUM';
    reasons.push('Evidence consistency is unknown.');
  } else {
    reasons.push('Stored evidence is consistent.');
  }

  if (!evidence.deterministic) {
    if (level === 'HIGH') level = 'MEDIUM';
    reasons.push('The interpretation is not fully deterministic.');
  } else {
    reasons.push('The evidence path is deterministic.');
  }

  return { level, methodology: CATEGORICAL_CONFIDENCE_METHODOLOGY, reasons };
}

export function capConfidence(
  evidenceLevel: ConfidenceLevel,
  interpretationLevel: ConfidenceLevel,
): ConfidenceLevel {
  return rank[interpretationLevel] <= rank[evidenceLevel] ? interpretationLevel : evidenceLevel;
}

export function assertCategoricalConfidence(value: unknown): asserts value is ConfidenceLevel {
  if (value !== 'HIGH' && value !== 'MEDIUM' && value !== 'LOW') {
    throw new TypeError('Confidence must be HIGH, MEDIUM, or LOW under categorical-v1');
  }
}

import type { Finding, Synthesis } from './types.ts';

const metric = (findings: readonly Finding[], agent: Finding['agentCode'], key: string): string | null => {
  const f = findings.find((x) => x.agentCode === agent);
  return f?.metrics[key] ?? null;
};

const asNumber = (value: string | null): number | null => {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Cross-agent contradiction detection (04 §10, AG-4). A report that silently averages two
 * disagreeing readings is worse than one that names the disagreement.
 */
export function detectConflicts(findings: readonly Finding[]): string[] {
  const conflicts: string[] = [];
  const breadth = asNumber(metric(findings, 'MARKET', 'averageBreadthPct'));
  const strongSectors = asNumber(metric(findings, 'SECTOR', 'strongSectors'));
  const rankedSectors = asNumber(metric(findings, 'SECTOR', 'sectorsRanked'));
  const uptrends = asNumber(metric(findings, 'TECHNICAL', 'uptrends'));
  const downtrends = asNumber(metric(findings, 'TECHNICAL', 'downtrends'));
  const fadingLeaders = asNumber(metric(findings, 'RELATIVE_STRENGTH', 'fadingLeaders'));
  const advancing = asNumber(metric(findings, 'MARKET', 'advancing'));
  const declining = asNumber(metric(findings, 'MARKET', 'declining'));

  if (
    breadth !== null &&
    breadth >= 60 &&
    rankedSectors !== null &&
    rankedSectors > 0 &&
    strongSectors === 0
  ) {
    conflicts.push(
      `Index breadth is strong (${breadth.toFixed(2)} %) while no tracked sector reaches 60 % breadth.`,
    );
  }
  if (
    breadth !== null &&
    breadth <= 40 &&
    uptrends !== null &&
    downtrends !== null &&
    uptrends > downtrends
  ) {
    conflicts.push(
      `Market breadth is weak (${breadth.toFixed(2)} %) while ${uptrends} instrument trend(s) are up against ${downtrends}.`,
    );
  }
  if (
    fadingLeaders !== null &&
    fadingLeaders > 0 &&
    advancing !== null &&
    declining !== null &&
    advancing > declining
  ) {
    conflicts.push(
      `${fadingLeaders} relative-strength leader(s) have a falling RS line while more indices advanced than declined.`,
    );
  }
  return conflicts;
}

function headlineFor(findings: readonly Finding[]): string {
  const breadth = asNumber(metric(findings, 'MARKET', 'averageBreadthPct'));
  const strong = asNumber(metric(findings, 'SECTOR', 'strongSectors'));
  const weak = asNumber(metric(findings, 'SECTOR', 'weakSectors'));

  if (breadth === null && strong === null) {
    return 'Research report: stored data is insufficient for a directional classification.';
  }
  const parts: string[] = [];
  if (breadth !== null) {
    const label = breadth >= 60 ? 'broad' : breadth <= 40 ? 'narrow' : 'mixed';
    parts.push(`${label} participation (average breadth ${breadth.toFixed(2)} %)`);
  }
  if (strong !== null || weak !== null) {
    parts.push(`${strong ?? 0} strong and ${weak ?? 0} weak sector(s)`);
  }
  return `Research report: ${parts.join('; ')}.`;
}

/**
 * Deterministic report assembly. The Markdown is generated from the findings only, so two
 * runs over the same facts produce byte-identical reports.
 */
export function synthesizeResearch(question: string, findings: readonly Finding[]): Synthesis {
  const conflicts = detectConflicts(findings);
  const headline = headlineFor(findings);

  const sections = findings.map((f) => {
    const bullets = f.bullets.length > 0 ? f.bullets.map((b) => `- ${b}`).join('\n') : '- No records.';
    const metrics = Object.entries(f.metrics)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n');
    const citations = f.citations
      .map((c) => `- \`${c.dataset}\`${c.asOf ? ` (as of ${c.asOf})` : ''}`)
      .join('\n');
    return [
      `### ${f.title} — ${f.agentCode}`,
      '',
      f.summary,
      '',
      bullets,
      '',
      '**Measurements**',
      '',
      metrics.length > 0 ? metrics : '- None.',
      '',
      '**Provenance**',
      '',
      citations,
      '',
      `Confidence: **${f.confidence}**`,
    ].join('\n');
  });

  const quality = findings.find((f) => f.agentCode === 'DATA_QUALITY');
  const caveats: string[] = [];
  if (quality) caveats.push(...quality.bullets.slice(1));
  if (conflicts.length > 0) caveats.push(...conflicts.map((c) => `Contradiction: ${c}`));
  const lowConfidence = findings.filter((f) => f.confidence === 'LOW').length;
  if (lowConfidence > 0) {
    caveats.push(`${lowConfidence} agent(s) reported LOW confidence because their dataset was empty.`);
  }

  const markdown = [
    `# ${headline}`,
    '',
    `**Question:** ${question}`,
    '',
    ...sections,
    '',
    '### Caveats',
    '',
    ...(caveats.length > 0 ? caveats.map((c) => `- ${c}`) : ['- None.']),
    '',
    '_Analytical output only. Not investment advice and not a guaranteed trading signal._',
  ].join('\n');

  return { headline, markdown, conflicts };
}

import type { ClientBase } from 'pg';
import {
  createAgentResearchReportSchema,
  type AgentReportEvidence,
  type AgentReportFinding,
  type AgentReportIndicator,
  type AgentReportListQuery,
  type AgentReportProvenance,
  type AgentReportScope,
  type AgentResearchReport,
  type CreateAgentResearchReportInput,
} from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';

interface AgentResearchReportRow {
  id: string;
  executionId: string;
  question: string;
  scope: AgentReportScope;
  dataProvenance: AgentReportProvenance[];
  methodology: AgentResearchReport['methodology'];
  indicators: AgentReportIndicator[];
  findings: AgentReportFinding[];
  evidence: AgentReportEvidence[];
  conflicts: string[];
  risks: string[];
  confidence: AgentResearchReport['confidence'];
  limitations: string[];
  executionIds: string[];
  researchRunId: string | null;
  backtestRunId: string | null;
  markdown: string;
  createdAt: Date;
}

const REPORT_COLUMNS = `
  id::text as id, execution_id::text as "executionId", question, scope,
  data_provenance as "dataProvenance", methodology, indicators, findings, evidence, conflicts, risks,
  confidence, limitations, execution_ids as "executionIds", research_run_id::text as "researchRunId",
  backtest_run_id::text as "backtestRunId", markdown, created_at as "createdAt"`;

function reportDto(row: AgentResearchReportRow): AgentResearchReport {
  return {
    id: row.id,
    executionId: row.executionId,
    question: row.question,
    scope: row.scope,
    dataProvenance: row.dataProvenance,
    methodology: row.methodology,
    indicators: row.indicators,
    findings: row.findings,
    evidence: row.evidence,
    conflicts: row.conflicts,
    risks: row.risks,
    confidence: row.confidence,
    limitations: row.limitations,
    executionIds: row.executionIds,
    researchRunId: row.researchRunId,
    backtestRunId: row.backtestRunId,
    markdown: row.markdown,
    createdAt: row.createdAt.toISOString(),
  };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (typeof value !== 'object' || value === null) throw new Error('invalid cursor');
    const record = value as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.createdAt !== 'string')
      throw new Error('invalid cursor');
    const createdAt = new Date(record.createdAt);
    if (!Number.isFinite(createdAt.getTime())) throw new Error('invalid cursor');
    return { createdAt, id: record.id };
  } catch {
    throw new DomainError('VALIDATION_FAILED', 'Report cursor is invalid');
  }
}

export async function createAgentResearchReport(
  db: ClientBase,
  input: CreateAgentResearchReportInput,
): Promise<AgentResearchReport> {
  const parsed = createAgentResearchReportSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError('VALIDATION_FAILED', 'Agent research report is invalid', {
      issues: parsed.error.issues,
    });
  }
  const report = parsed.data;
  const { rows } = await db.query<{ id: string; createdAt: Date }>(
    `insert into ai.agent_research_report (
       execution_id, question, scope, data_provenance, methodology, indicators, findings, evidence,
       conflicts, risks, confidence, limitations, execution_ids, research_run_id, backtest_run_id, markdown)
     values ($1::uuid, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb,
             $9::text[], $10::text[], $11::jsonb, $12::text[], $13::uuid[], $14::uuid, $15::uuid, $16)
     returning id::text as id, created_at as "createdAt"`,
    [
      report.executionId,
      report.question,
      JSON.stringify(report.scope),
      JSON.stringify(report.dataProvenance),
      JSON.stringify(report.methodology),
      JSON.stringify(report.indicators),
      JSON.stringify(report.findings),
      JSON.stringify(report.evidence),
      report.conflicts,
      report.risks,
      JSON.stringify(report.confidence),
      report.limitations,
      report.executionIds,
      report.researchRunId,
      report.backtestRunId,
      report.markdown,
    ],
  );
  const created = rows[0]!;
  return {
    ...report,
    id: created.id,
    createdAt: created.createdAt.toISOString(),
  };
}

export async function getAgentResearchReport(db: ClientBase, reportId: string): Promise<AgentResearchReport> {
  const { rows } = await db.query<AgentResearchReportRow>(
    `select ${REPORT_COLUMNS} from ai.agent_research_report where id = $1::uuid`,
    [reportId],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent research report');
  return reportDto(row);
}

export async function listAgentResearchReports(
  db: ClientBase,
  query: AgentReportListQuery = {},
): Promise<{ items: AgentResearchReport[]; nextCursor: string | null }> {
  const limit = query.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Report limit must be an integer between 1 and 100');
  }
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.executionId) {
    params.push(query.executionId);
    conditions.push(`r.execution_id = $${params.length}::uuid`);
  }
  if (query.agentCode) {
    params.push(query.agentCode);
    conditions.push(`(
      r.scope->'agentCodes' ? $${params.length}
      or exists (
        select 1
          from ai.agent_execution e
          join ai.agent_workflow_step s on s.workflow_id = e.workflow_id
         where e.id = r.execution_id and s.config->>'agentCode' = $${params.length}
      )
    )`);
  }
  if (query.from) {
    params.push(query.from);
    conditions.push(`r.created_at >= $${params.length}::date`);
  }
  if (query.to) {
    params.push(query.to);
    conditions.push(`r.created_at < ($${params.length}::date + interval '1 day')`);
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    params.push(cursor.createdAt.toISOString(), cursor.id);
    conditions.push(
      `(date_trunc('milliseconds', r.created_at), r.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
    );
  }
  params.push(limit + 1);
  const { rows } = await db.query<AgentResearchReportRow>(
    `select ${REPORT_COLUMNS}
       from ai.agent_research_report r
      ${conditions.length > 0 ? `where ${conditions.join(' and ')}` : ''}
      order by date_trunc('milliseconds', r.created_at) desc, r.id desc
      limit $${params.length}`,
    params,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(reportDto),
    nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

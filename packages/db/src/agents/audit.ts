import type { ClientBase } from 'pg';
import { DomainError } from '@tradesoft/domain';
import { recordAudit } from '../audit.ts';

export interface AgentAuditInput {
  executionId: string;
  agentId?: string | null;
  agentVersionId?: string | null;
  actorId: string;
  action: string;
  entityType?: string;
  metadata?: Record<string, unknown>;
  correlationId?: string;
}

export interface AgentAuditLink {
  auditEventId: string;
  auditEventOccurredAt: string;
  agentAuditLogId: string;
}

export async function recordAgentAudit(db: ClientBase, input: AgentAuditInput): Promise<AgentAuditLink> {
  if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(input.action)) {
    throw new DomainError('VALIDATION_FAILED', 'Agent audit action is invalid');
  }
  const auditEventId = await recordAudit(db, {
    action: input.action,
    entityType: input.entityType ?? 'agent_execution',
    entityId: input.executionId,
    actorType: 'USER',
    actorUserId: input.actorId,
    metadata: input.metadata ?? {},
    correlationId: input.correlationId ?? input.executionId,
  });
  const event = await db.query<{ occurredAt: Date }>(
    'select occurred_at as "occurredAt" from audit.audit_event where id = $1::bigint',
    [auditEventId],
  );
  const occurredAt = event.rows[0]?.occurredAt;
  if (!occurredAt) throw new DomainError('RESOURCE_CONFLICT', 'Agent audit event was not persisted');
  const linked = await db.query<{ id: string }>(
    `insert into ai.agent_audit_log (
       execution_id, agent_id, agent_version_id, action, audit_event_occurred_at, audit_event_id)
     values ($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz, $6::bigint)
     returning id::text as id`,
    [
      input.executionId,
      input.agentId ?? null,
      input.agentVersionId ?? null,
      input.action,
      occurredAt.toISOString(),
      auditEventId,
    ],
  );
  return {
    auditEventId,
    auditEventOccurredAt: occurredAt.toISOString(),
    agentAuditLogId: linked.rows[0]!.id,
  };
}

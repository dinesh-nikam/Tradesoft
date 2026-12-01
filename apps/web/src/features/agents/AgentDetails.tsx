import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentDetails, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgent, getAgentExecutions, getAgentSquads } from './api.ts';
import {
  ExecutionLink,
  JsonBlock,
  SectionCard,
  StatusBadge,
  TextList,
  formatCost,
  formatDuration,
  formatTimestamp,
} from './agent-ui.tsx';
import type { Agent, AgentExecution, AgentSquad } from './types.ts';

export interface AgentDetailsData {
  agent: Agent | null;
  squad: AgentSquad | null;
  executions: AgentExecution[];
  executionsHasMore: boolean;
  errors: { agent?: string; squad?: string; executions?: string };
}

export async function loadAgentDetails(api: Api, agentId: string): Promise<AgentDetailsData> {
  const [agent, squads, executions] = await Promise.allSettled([
    getAgent(api, agentId),
    getAgentSquads(api),
    getAgentExecutions(api, `?agentId=${encodeURIComponent(agentId)}&limit=20`),
  ]);
  const squadList = squads.status === 'fulfilled' ? squads.value.data : [];
  const loadedAgent = agent.status === 'fulfilled' ? agent.value : null;
  return {
    agent: loadedAgent,
    squad: loadedAgent ? (squadList.find((squad) => squad.id === loadedAgent.squadId) ?? null) : null,
    executions: executions.status === 'fulfilled' ? executions.value.data : [],
    executionsHasMore: executions.status === 'fulfilled' ? executions.value.page.hasMore : false,
    errors: {
      ...(agent.status === 'rejected'
        ? { agent: problemMessage(agent.reason, 'Could not load this agent.') }
        : {}),
      ...(squads.status === 'rejected'
        ? { squad: problemMessage(squads.reason, 'Could not load the agent squad.') }
        : {}),
      ...(executions.status === 'rejected'
        ? { executions: problemMessage(executions.reason, 'Could not load agent executions.') }
        : {}),
    },
  };
}

export function AgentDetailsView({
  data,
  onNavigate,
}: {
  data: AgentDetailsData;
  onNavigate?: ((path: string) => void) | undefined;
}) {
  const { agent } = data;
  if (!agent) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHeader
          icon={<IconAgentDetails size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Agent Details"
          subtitle="Pinned version, permissions, tool grants, configuration, and execution history."
        />
        {data.errors.agent ? (
          <ErrorState message={data.errors.agent} />
        ) : (
          <EmptyState
            title="Agent not found"
            detail="The registry did not return an agent for this identifier."
          />
        )}
      </div>
    );
  }

  const version = agent.currentVersion;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentDetails size={24} style={{ color: 'var(--ts-primary)' }} />}
        title={agent.name}
        subtitle={agent.description}
        badge={<StatusBadge status={agent.status} />}
        actions={<span className="ts-badge ts-badge-neutral">{agent.code}</span>}
      />

      {data.errors.squad && <ErrorState message={data.errors.squad} />}
      {data.errors.executions && <ErrorState message={data.errors.executions} />}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: 16,
        }}
      >
        <SectionCard title="Registry identity" subtitle="Stored agent record">
          <div style={{ padding: '16px 20px', display: 'grid', gap: 10, fontSize: 12 }}>
            <DetailRow label="Agent ID" value={agent.id} mono />
            <DetailRow
              label="Squad"
              value={data.squad ? `${data.squad.name} (${data.squad.code})` : agent.squadId}
              mono={!data.squad}
            />
            <DetailRow label="Created" value={formatTimestamp(agent.createdAt)} />
            <DetailRow label="Updated" value={formatTimestamp(agent.updatedAt)} />
            <DetailRow
              label="Current version ID"
              value={agent.currentVersionId ?? 'No published version'}
              mono
            />
          </div>
        </SectionCard>

        <SectionCard title="Pinned executable version" subtitle="Provider and model selection is exact">
          {version ? (
            <div style={{ padding: '16px 20px', display: 'grid', gap: 10, fontSize: 12 }}>
              <DetailRow label="Version" value={`v${version.version}`} />
              <DetailRow label="Provider" value={version.providerCode} />
              <DetailRow label="Model" value={version.modelCode} mono />
              <DetailRow label="Adapter" value={version.adapterKind} mono />
              <DetailRow label="Capability schema" value={version.capabilitySchemaVersion} mono />
              <DetailRow label="Prompt version" value={version.promptVersion} mono />
              <DetailRow label="Definition hash" value={version.definitionHash} mono />
            </div>
          ) : (
            <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
              This agent has no published executable version.
            </div>
          )}
        </SectionCard>

        <SectionCard title="Resource limits" subtitle="Pinned bounds for this agent version">
          {version ? (
            <div style={{ padding: '16px 20px', display: 'grid', gap: 10, fontSize: 12 }}>
              <DetailRow label="Timeout" value={formatDuration(version.limits.timeoutMs)} />
              <DetailRow label="Max retries" value={String(version.limits.maxRetries)} />
              <DetailRow label="Max concurrency" value={String(version.limits.maxConcurrency)} />
              <DetailRow label="Max depth" value={String(version.limits.maxDepth)} />
              <DetailRow label="Max tasks" value={String(version.limits.maxTasks)} />
              <DetailRow
                label="Max cost"
                value={formatCost(version.limits.maxCost, version.limits.currency)}
              />
            </div>
          ) : (
            <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
              Limits become available with a published agent version.
            </div>
          )}
        </SectionCard>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: 16,
        }}
      >
        <SectionCard title="Capabilities" subtitle="Declared analytical capabilities">
          <div style={{ padding: '16px 20px' }}>
            {agent.capabilities.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>No capabilities declared.</span>
            ) : (
              <div style={{ display: 'grid', gap: 12 }}>
                {agent.capabilities.map((capability) => (
                  <details
                    key={capability.code}
                    style={{ borderBottom: '1px solid var(--ts-border-subtle)', paddingBottom: 10 }}
                  >
                    <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                      {capability.code}
                    </summary>
                    <p style={{ fontSize: 12, color: 'var(--ts-text-secondary)', lineHeight: 1.6 }}>
                      {capability.description}
                    </p>
                    <JsonBlock value={capability.parameters} label="Capability parameters" />
                  </details>
                ))}
              </div>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Permissions" subtitle="Permissions held by the pinned agent">
          <div style={{ padding: '16px 20px' }}>
            <TextList items={agent.permissions} emptyText="No permissions declared." />
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Tool grants" subtitle="Exact approved tools granted to the current version">
        {agent.toolGrants.length === 0 ? (
          <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
            No tool grants are attached.
          </div>
        ) : (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Implementation</th>
                  <th>Idempotency</th>
                  <th>Timeout</th>
                  <th>Required permissions</th>
                </tr>
              </thead>
              <tbody>
                {agent.toolGrants.map((grant) => (
                  <tr key={`${grant.agentVersionId}-${grant.toolDefinitionId}`}>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{grant.toolCode}</div>
                      <div style={{ color: 'var(--ts-text-muted)', fontSize: 10 }}>v{grant.toolVersion}</div>
                    </td>
                    <td style={{ fontSize: 11 }}>{grant.implementationKind}</td>
                    <td style={{ fontSize: 11 }}>{grant.idempotencyPolicy}</td>
                    <td style={{ fontSize: 11 }}>{formatDuration(grant.timeoutMs)}</td>
                    <td style={{ fontSize: 11 }}>{grant.requiredPermissions.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: 16,
        }}
      >
        <SectionCard title="Configuration" subtitle="Non-secret agent configuration">
          <div style={{ padding: 16 }}>
            <JsonBlock value={agent.configuration} label="Agent configuration" />
          </div>
        </SectionCard>
        {version && (
          <>
            <SectionCard title="Input schema" subtitle="Versioned structured input contract">
              <div style={{ padding: 16 }}>
                <JsonBlock value={version.inputSchema} label="Input schema" />
              </div>
            </SectionCard>
            <SectionCard title="Output schema" subtitle="Versioned structured output contract">
              <div style={{ padding: 16 }}>
                <JsonBlock value={version.outputSchema} label="Output schema" />
              </div>
            </SectionCard>
          </>
        )}
      </div>

      <SectionCard
        title="Recent executions"
        subtitle="The twenty most recent executions associated with this agent"
        actions={
          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={() => onNavigate?.('/agents/executions')}
          >
            Full history
          </button>
        }
      >
        {data.executions.length === 0 ? (
          <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
            {data.errors.executions
              ? 'Execution history is unavailable.'
              : 'No executions are recorded for this agent.'}
          </div>
        ) : (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Execution</th>
                  <th>Status</th>
                  <th>Remote outcome</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {data.executions.map((execution) => (
                  <tr key={execution.id}>
                    <td>
                      <ExecutionLink executionId={execution.id} onNavigate={onNavigate} />
                    </td>
                    <td>
                      <StatusBadge status={execution.status} />
                    </td>
                    <td>
                      <StatusBadge status={execution.remoteOutcomeState} />
                    </td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(execution.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function DetailRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 0.7fr) minmax(0, 1.3fr)', gap: 12 }}>
      <span style={{ color: 'var(--ts-text-muted)' }}>{label}</span>
      <span
        className={mono ? 'tabular-nums' : undefined}
        style={{
          color: 'var(--ts-text-primary)',
          fontFamily: mono ? 'var(--ts-font-mono)' : undefined,
          fontSize: 11,
          overflowWrap: 'anywhere',
        }}
      >
        {value}
      </span>
    </div>
  );
}

export function AgentDetails({
  api,
  agentId,
  onNavigate,
}: {
  api: Api;
  agentId: string;
  onNavigate?: (path: string) => void;
}) {
  const [data, setData] = useState<AgentDetailsData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loadAgentDetails(api, agentId));
    } finally {
      setLoading(false);
    }
  }, [api, agentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <PageHeader
          icon={<IconAgentDetails size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Agent Details"
          subtitle="Loading the pinned agent version and execution history."
        />
        <div className="ts-card" aria-busy="true" aria-label="Loading agent details">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={6} columns={4} />
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <button
        type="button"
        className="ts-btn ts-btn-secondary ts-btn-sm"
        onClick={() => void load()}
        disabled={loading}
      >
        <IconRefresh size={13} /> {loading ? 'Refreshing…' : 'Refresh'}
      </button>
      <AgentDetailsView data={data} onNavigate={onNavigate} />
    </div>
  );
}

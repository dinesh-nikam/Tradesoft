import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentSquads, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgents, getAgentSquads } from './api.ts';
import { AgentLink, SectionCard, StatusBadge, formatTokens, formatTimestamp } from './agent-ui.tsx';
import type { Agent, AgentSquad } from './types.ts';

export interface SquadManagementData {
  squads: AgentSquad[];
  agents: Agent[];
  agentsHasMore: boolean;
  errors: { squads?: string; agents?: string };
}

export async function loadSquadManagement(api: Api): Promise<SquadManagementData> {
  const [squads, agents] = await Promise.allSettled([getAgentSquads(api), getAgents(api, '?limit=100')]);
  return {
    squads: squads.status === 'fulfilled' ? squads.value.data : [],
    agents: agents.status === 'fulfilled' ? agents.value.data : [],
    agentsHasMore: agents.status === 'fulfilled' ? agents.value.page.hasMore : false,
    errors: {
      ...(squads.status === 'rejected'
        ? { squads: problemMessage(squads.reason, 'Could not load agent squads.') }
        : {}),
      ...(agents.status === 'rejected'
        ? { agents: problemMessage(agents.reason, 'Could not load squad membership.') }
        : {}),
    },
  };
}

export function SquadManagementView({
  data,
  onNavigate,
}: {
  data: SquadManagementData;
  onNavigate?: ((path: string) => void) | undefined;
}) {
  const activeAgents = data.agents.filter((agent) => agent.status === 'ACTIVE').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentSquads size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Squad Management"
        subtitle="Inspect registered squads and their current agent membership. Squad counts come from the registry; no sample memberships are generated."
        badge={<span className="ts-badge ts-badge-info">READ-ONLY REGISTRY</span>}
      />

      {data.errors.squads && <ErrorState message={data.errors.squads} />}
      {data.errors.agents && <ErrorState message={data.errors.agents} />}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 12,
        }}
      >
        <MetricCard
          label="Registered squads"
          value={formatTokens(data.squads.length)}
          detail="From the squad registry"
        />
        <MetricCard
          label="Agents returned"
          value={formatTokens(data.agents.length)}
          detail={
            data.agentsHasMore ? 'Partial membership: more agent records exist' : 'Complete registry page'
          }
        />
        <MetricCard
          label="Active agents"
          value={formatTokens(activeAgents)}
          detail="Only ACTIVE agents are eligible for new executions"
          tone="var(--ts-bullish)"
        />
      </div>

      {data.squads.length === 0 && !data.errors.squads ? (
        <EmptyState
          title="No squads registered"
          detail="The agent squad endpoint returned no records. Squads will appear here after registry seeding."
        />
      ) : (
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16 }}
        >
          {data.squads.map((squad) => {
            const members = data.agents.filter((agent) => agent.squadId === squad.id);
            return (
              <SectionCard
                key={squad.id}
                title={squad.name}
                subtitle={`${squad.code} · created ${formatTimestamp(squad.createdAt)}`}
                actions={
                  <span className="ts-badge ts-badge-neutral">{formatTokens(squad.agentCount)} AGENTS</span>
                }
              >
                <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--ts-text-secondary)' }}>
                    {squad.description}
                  </p>
                  {members.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>
                      {data.errors.agents
                        ? 'Membership is unavailable because the agent registry could not be loaded.'
                        : data.agentsHasMore
                          ? 'No members are present on the loaded agent page.'
                          : 'No agents are currently assigned to this squad.'}
                    </div>
                  ) : (
                    <div className="ts-table-container">
                      <table className="ts-table">
                        <thead>
                          <tr>
                            <th>Agent</th>
                            <th>Status</th>
                            <th>Pinned model</th>
                          </tr>
                        </thead>
                        <tbody>
                          {members.map((agent) => (
                            <tr key={agent.id}>
                              <td style={{ minWidth: 170 }}>
                                <AgentLink agent={agent} onNavigate={onNavigate} />
                              </td>
                              <td>
                                <StatusBadge status={agent.status} />
                              </td>
                              <td style={{ fontSize: 11 }}>
                                {agent.currentVersion ? (
                                  <>
                                    <div style={{ fontWeight: 600 }}>{agent.currentVersion.modelCode}</div>
                                    <div style={{ color: 'var(--ts-text-muted)' }}>
                                      {agent.currentVersion.providerCode} · v{agent.currentVersion.version}
                                    </div>
                                  </>
                                ) : (
                                  <span style={{ color: 'var(--ts-text-muted)' }}>No published version</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </SectionCard>
            );
          })}
        </div>
      )}

      {data.agentsHasMore && (
        <div className="ts-alert ts-alert-warning" role="status">
          <div style={{ fontSize: 12 }}>
            Membership is limited to the first 100 registry records. Open the Agent Directory for filtered
            agent lookups.
          </div>
        </div>
      )}
    </div>
  );
}

export function SquadManagement({ api, onNavigate }: { api: Api; onNavigate?: (path: string) => void }) {
  const [data, setData] = useState<SquadManagementData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loadSquadManagement(api));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <PageHeader
          icon={<IconAgentSquads size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Squad Management"
          subtitle="Loading squads and registry membership."
        />
        <div className="ts-card" aria-busy="true" aria-label="Loading squad management">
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
      <SquadManagementView data={data} onNavigate={onNavigate} />
    </div>
  );
}

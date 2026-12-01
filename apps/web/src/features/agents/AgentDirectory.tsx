import { useCallback, useEffect, useRef, useState } from 'react';
import { AGENT_LIFECYCLE_STATUSES } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentDirectory, IconRefresh, IconSearch } from '../../components/icons.tsx';
import { EmptyState, ErrorState, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgents, getAgentSquads } from './api.ts';
import { AgentLink, StatusBadge, formatTimestamp } from './agent-ui.tsx';
import type { Agent, AgentSquad, ApiPage } from './types.ts';

export interface AgentDirectoryFilters {
  search: string;
  status: string;
  squadCode: string;
}

export interface AgentDirectoryData {
  agents: Agent[];
  squads: AgentSquad[];
  page: ApiPage<Agent>['page'];
  errors: { agents?: string; squads?: string };
}

export function buildAgentDirectoryQuery(filters: AgentDirectoryFilters): string {
  const query = new URLSearchParams();
  if (filters.search.trim()) query.set('search', filters.search.trim());
  if (filters.status) query.set('status', filters.status);
  if (filters.squadCode) query.set('squadCode', filters.squadCode);
  query.set('limit', '100');
  return `?${query.toString()}`;
}

export async function loadAgentDirectory(
  api: Api,
  filters: AgentDirectoryFilters,
): Promise<AgentDirectoryData> {
  const [agents, squads] = await Promise.allSettled([
    getAgents(api, buildAgentDirectoryQuery(filters)),
    getAgentSquads(api),
  ]);
  const errors: AgentDirectoryData['errors'] = {};
  if (agents.status === 'rejected') errors.agents = problemMessage(agents.reason, 'Could not load agents.');
  if (squads.status === 'rejected') errors.squads = problemMessage(squads.reason, 'Could not load squads.');
  return {
    agents: agents.status === 'fulfilled' ? agents.value.data : [],
    squads: squads.status === 'fulfilled' ? squads.value.data : [],
    page:
      agents.status === 'fulfilled' ? agents.value.page : { limit: 100, hasMore: false, nextCursor: null },
    errors,
  };
}

export function AgentDirectoryView({
  data,
  filters,
  onFiltersChange,
  onNavigate,
  loading = false,
}: {
  data: AgentDirectoryData;
  filters: AgentDirectoryFilters;
  onFiltersChange?: (filters: AgentDirectoryFilters) => void;
  onNavigate?: ((path: string) => void) | undefined;
  loading?: boolean;
}) {
  const update = (patch: Partial<AgentDirectoryFilters>) => onFiltersChange?.({ ...filters, ...patch });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentDirectory size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Agent Directory"
        subtitle="Search the versioned analytical agent registry. Every card links to its pinned provider, model, permissions, tool grants, and execution history."
        badge={<span className="ts-badge ts-badge-info">agent:read</span>}
      />

      <div className="ts-card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 240px' }}>
          Search name, code, or description
          <div style={{ position: 'relative' }}>
            <IconSearch
              size={14}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--ts-text-muted)',
              }}
            />
            <input
              type="search"
              className="ts-input"
              value={filters.search}
              maxLength={128}
              onChange={(event) => update({ search: event.target.value })}
              placeholder="Filter agents…"
              style={{ paddingLeft: 32 }}
            />
          </div>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Lifecycle status
          <select
            className="ts-select"
            value={filters.status}
            onChange={(event) => update({ status: event.target.value })}
          >
            <option value="">All statuses</option>
            {AGENT_LIFECYCLE_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Squad
          <select
            className="ts-select"
            value={filters.squadCode}
            onChange={(event) => update({ squadCode: event.target.value })}
            disabled={data.squads.length === 0}
          >
            <option value="">{data.errors.squads ? 'Squads unavailable' : 'All squads'}</option>
            {data.squads.map((squad) => (
              <option key={squad.id} value={squad.code}>
                {squad.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {data.errors.agents && <ErrorState message={data.errors.agents} />}
      {data.errors.squads && <ErrorState message={data.errors.squads} />}

      {loading && data.agents.length === 0 ? (
        <div className="ts-card" aria-busy="true" aria-label="Loading agent directory">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={6} columns={6} />
              </tbody>
            </table>
          </div>
        </div>
      ) : data.agents.length === 0 && !data.errors.agents ? (
        <EmptyState
          title="No agents match these filters"
          detail="Change the search, lifecycle status, or squad selection. The directory never substitutes sample agents."
        />
      ) : (
        <Section agents={data.agents} onNavigate={onNavigate} hasMore={data.page.hasMore} />
      )}
    </div>
  );
}

function Section({
  agents,
  onNavigate,
  hasMore,
}: {
  agents: Agent[];
  onNavigate?: ((path: string) => void) | undefined;
  hasMore: boolean;
}) {
  return (
    <section className="ts-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="ts-card-header ts-panel-header">
        <div>
          <h3 className="ts-card-title" style={{ margin: 0 }}>
            Registry results
          </h3>
          <span className="ts-card-subtitle">
            {agents.length} agent{agents.length === 1 ? '' : 's'} on this page
            {hasMore ? ' · more records are available' : ''}
          </span>
        </div>
      </div>
      <div className="ts-table-container">
        <table className="ts-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Status</th>
              <th>Pinned model</th>
              <th>Capabilities</th>
              <th>Tools</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((agent) => (
              <tr key={agent.id}>
                <td style={{ minWidth: 220 }}>
                  <AgentLink agent={agent} onNavigate={onNavigate} />
                  <div style={{ fontSize: 11, color: 'var(--ts-text-muted)', maxWidth: 360 }}>
                    {agent.description}
                  </div>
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
                <td className="tabular-nums">{agent.capabilities.length}</td>
                <td className="tabular-nums">{agent.toolCodes.length}</td>
                <td className="tabular-nums" style={{ fontSize: 11 }}>
                  {formatTimestamp(agent.updatedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function AgentDirectory({ api, onNavigate }: { api: Api; onNavigate?: (path: string) => void }) {
  const [filters, setFilters] = useState<AgentDirectoryFilters>({ search: '', status: '', squadCode: '' });
  const [data, setData] = useState<AgentDirectoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const requestSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    try {
      const next = await loadAgentDirectory(api, filters);
      if (sequence === requestSequence.current) setData(next);
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [api, filters]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), filters.search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [filters, load]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <button
        type="button"
        className="ts-btn ts-btn-secondary ts-btn-sm"
        onClick={() => void load()}
        disabled={loading}
      >
        <IconRefresh size={13} /> {loading ? 'Loading…' : 'Refresh'}
      </button>
      {data ? (
        <AgentDirectoryView
          data={data}
          filters={filters}
          onFiltersChange={setFilters}
          onNavigate={onNavigate}
          loading={loading}
        />
      ) : (
        <PageHeader
          icon={<IconAgentDirectory size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Agent Directory"
          subtitle="Loading the agent registry and squad filters."
        />
      )}
    </div>
  );
}

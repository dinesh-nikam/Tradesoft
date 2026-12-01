import { useCallback, useEffect, useMemo, useState } from 'react';
import { AGENT_TOOL_IMPLEMENTATION_KINDS } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentTools, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgentTools } from './api.ts';
import { JsonBlock, SectionCard, StatusBadge, formatDuration, formatTokens } from './agent-ui.tsx';
import type { AgentToolDefinition } from './types.ts';

export interface ToolRegistryFilters {
  search: string;
  implementationKind: string;
  enabled: string;
}

export const EMPTY_TOOL_FILTERS: ToolRegistryFilters = { search: '', implementationKind: '', enabled: '' };

export function filterAgentTools(
  tools: AgentToolDefinition[],
  filters: ToolRegistryFilters,
): AgentToolDefinition[] {
  const search = filters.search.trim().toLowerCase();
  return tools.filter((tool) => {
    if (search && !`${tool.code} ${tool.description}`.toLowerCase().includes(search)) return false;
    if (filters.implementationKind && tool.implementationKind !== filters.implementationKind) return false;
    if (filters.enabled === 'enabled' && !tool.isEnabled) return false;
    if (filters.enabled === 'disabled' && tool.isEnabled) return false;
    return true;
  });
}

export function ToolRegistryView({
  tools,
  error,
  filters,
  onFiltersChange,
}: {
  tools: AgentToolDefinition[];
  error?: string | undefined;
  filters: ToolRegistryFilters;
  onFiltersChange?: (filters: ToolRegistryFilters) => void;
}) {
  const visibleTools = useMemo(() => filterAgentTools(tools, filters), [tools, filters]);
  const enabled = tools.filter((tool) => tool.isEnabled).length;
  const deterministic = tools.filter((tool) => tool.implementationKind === 'DETERMINISTIC_ENGINE').length;
  const persisted = tools.filter((tool) => tool.implementationKind === 'PERSISTED_RUN').length;
  const update = (patch: Partial<ToolRegistryFilters>) => onFiltersChange?.({ ...filters, ...patch });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentTools size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Tool Registry"
        subtitle="Inspect the approved, versioned tool catalogue, authorization requirements, schemas, rate limits, and execution policies."
        badge={<span className="ts-badge ts-badge-info">agent:read</span>}
      />

      {error && <ErrorState message={error} />}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
        <MetricCard
          label="Registered tools"
          value={formatTokens(tools.length)}
          detail="Approved catalogue records"
        />
        <MetricCard
          label="Enabled tools"
          value={`${formatTokens(enabled)} / ${formatTokens(tools.length)}`}
          detail="Disabled tools fail closed"
        />
        <MetricCard
          label="Deterministic engines"
          value={formatTokens(deterministic)}
          detail="Pure calculation or stored analytics"
        />
        <MetricCard
          label="Persisted runs"
          value={formatTokens(persisted)}
          detail="Resource-backed side effects"
        />
      </div>

      <div className="ts-card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 260px' }}>
          Search tools
          <input
            className="ts-input"
            type="search"
            value={filters.search}
            maxLength={128}
            onChange={(event) => update({ search: event.target.value })}
            placeholder="Tool code or description"
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Implementation
          <select
            className="ts-select"
            value={filters.implementationKind}
            onChange={(event) => update({ implementationKind: event.target.value })}
          >
            <option value="">All implementations</option>
            {AGENT_TOOL_IMPLEMENTATION_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Status
          <select
            className="ts-select"
            value={filters.enabled}
            onChange={(event) => update({ enabled: event.target.value })}
          >
            <option value="">All statuses</option>
            <option value="enabled">Enabled</option>
            <option value="disabled">Disabled</option>
          </select>
        </label>
      </div>

      {visibleTools.length === 0 && !error ? (
        <EmptyState
          title="No tools match these filters"
          detail="Change the search, implementation, or status filter."
        />
      ) : (
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16 }}
        >
          {visibleTools.map((tool) => (
            <SectionCard
              key={tool.id}
              title={tool.code}
              subtitle={`v${tool.version} · ${tool.implementationKind}`}
              actions={<StatusBadge status={tool.isEnabled ? 'ACTIVE' : 'DISABLED'} />}
            >
              <div style={{ padding: 16, display: 'grid', gap: 12 }}>
                <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--ts-text-secondary)' }}>
                  {tool.description}
                </p>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 10,
                    fontSize: 11,
                  }}
                >
                  <Meta label="Timeout" value={formatDuration(tool.timeoutMs)} />
                  <Meta
                    label="Rate limit"
                    value={`${formatTokens(tool.rateLimit.limit)} / ${tool.rateLimit.windowSeconds}s`}
                  />
                  <Meta label="Scope" value={tool.rateLimit.scope} />
                  <Meta label="Idempotency" value={tool.idempotencyPolicy} />
                  <Meta label="Audit" value={tool.auditPolicy} />
                </div>
                <div>
                  <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)', fontSize: 10 }}>
                    Required permissions
                  </span>
                  <div style={{ fontSize: 12, marginTop: 4 }}>{tool.requiredPermissions.join(', ')}</div>
                </div>
                <details>
                  <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                    Schemas and error contract
                  </summary>
                  <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
                    <JsonBlock value={tool.inputSchema} label="Input schema" />
                    <JsonBlock value={tool.outputSchema} label="Output schema" />
                    <JsonBlock value={tool.errorContract} label="Error contract" />
                  </div>
                </details>
              </div>
            </SectionCard>
          ))}
        </div>
      )}
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ color: 'var(--ts-text-muted)' }}>{label}</span>
      <span style={{ color: 'var(--ts-text-primary)' }}>{value}</span>
    </div>
  );
}

export function ToolRegistry({ api }: { api: Api }) {
  const [tools, setTools] = useState<AgentToolDefinition[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState<ToolRegistryFilters>(EMPTY_TOOL_FILTERS);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const page = await getAgentTools(api);
      setTools(page.data);
    } catch (loadError) {
      setError(problemMessage(loadError, 'Could not load the agent tool registry.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && tools.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <PageHeader
          icon={<IconAgentTools size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Tool Registry"
          subtitle="Loading approved tool definitions."
        />
        <div className="ts-card" aria-busy="true" aria-label="Loading tool registry">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={6} columns={5} />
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
      <ToolRegistryView tools={tools} error={error} filters={filters} onFiltersChange={setFilters} />
    </div>
  );
}

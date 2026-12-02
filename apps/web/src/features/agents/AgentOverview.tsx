import { useCallback, useEffect, useState } from 'react';
import { AGENT_LIFECYCLE_STATUSES } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentOverview, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgentExecutions, getAgents, getAgentSquads, getAiProviders, getAiUsageTotals } from './api.ts';
import {
  ExecutionLink,
  FreshnessBadge,
  ProviderHealthBadge,
  SectionCard,
  StatusBadge,
  formatCost,
  formatTimestamp,
  formatTokens,
  isStaleTimestamp,
} from './agent-ui.tsx';
import type { AgentOverviewResources } from './types.ts';

const RESOURCE_LABELS = {
  agents: 'agent registry',
  squads: 'agent squads',
  executions: 'recent executions',
  providers: 'AI providers',
  usage: 'AI usage',
} as const;

type ResourceKey = keyof typeof RESOURCE_LABELS;

function settledValue<T>(result: PromiseSettledResult<T>, fallback: T): { value: T; error?: string } {
  if (result.status === 'fulfilled') return { value: result.value };
  return { value: fallback, error: problemMessage(result.reason, 'The request failed.') };
}

export async function loadAgentOverview(api: Api, canReadUsage: boolean): Promise<AgentOverviewResources> {
  const requests = [
    getAgents(api, '?limit=100'),
    getAgentSquads(api),
    getAgentExecutions(api, '?limit=20'),
    getAiProviders(api),
    canReadUsage ? getAiUsageTotals(api) : Promise.resolve(null),
  ] as const;
  const [agents, squads, executions, providers, usage] = await Promise.allSettled(requests);
  const errors: AgentOverviewResources['errors'] = {};

  const assignError = (key: ResourceKey, result: { error?: string }) => {
    if (result.error) errors[key] = `${RESOURCE_LABELS[key]}: ${result.error}`;
  };

  const agentResult = settledValue(agents, {
    data: [],
    page: { limit: 100, hasMore: false, nextCursor: null },
  });
  const squadResult = settledValue(squads, {
    data: [],
    page: { limit: 100, hasMore: false, nextCursor: null },
  });
  const executionResult = settledValue(executions, {
    data: [],
    page: { limit: 20, hasMore: false, nextCursor: null },
  });
  const providerResult = settledValue(providers, {
    data: [],
    page: { limit: 100, hasMore: false, nextCursor: null },
  });
  const usageResult = settledValue(usage, null);

  assignError('agents', agentResult);
  assignError('squads', squadResult);
  assignError('executions', executionResult);
  assignError('providers', providerResult);
  if (canReadUsage) assignError('usage', usageResult);

  return {
    agents: agentResult.value.data,
    squads: squadResult.value.data,
    executions: executionResult.value.data,
    providers: providerResult.value.data,
    usage: usageResult.value,
    agentsHasMore: agentResult.value.page.hasMore,
    executionsHasMore: executionResult.value.page.hasMore,
    usageRestricted: !canReadUsage,
    errors,
  };
}

export function AgentOverviewView({
  resources,
  now,
  onNavigate,
}: {
  resources: AgentOverviewResources;
  now: number;
  onNavigate?: ((path: string) => void) | undefined;
}) {
  const { agents, squads, executions, providers, usage, errors } = resources;
  const statusCounts = new Map<string, number>();
  for (const agent of agents) statusCounts.set(agent.status, (statusCounts.get(agent.status) ?? 0) + 1);
  const activeExecutions = executions.filter((execution) =>
    ['QUEUED', 'RUNNING', 'CANCELLING'].includes(execution.status),
  ).length;
  const healthyProviders = providers.filter((provider) => provider.healthState === 'HEALTHY').length;
  const staleProviders = providers.filter((provider) =>
    isStaleTimestamp(provider.lastCheckedAt, now, 300_000),
  );
  const hasRegistryData = agents.length > 0 || squads.length > 0;
  const hasOperationalData = executions.length > 0 || providers.length > 0 || (usage?.recordCount ?? 0) > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentOverview size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Agent Overview"
        subtitle="Live control-plane status composed from the agent registry, durable executions, provider health, and recorded AI usage. No sample or fallback records are shown."
        badge={
          staleProviders.length > 0 ? (
            <span className="ts-badge ts-badge-warning">
              {staleProviders.length} PROVIDER HEALTH CHECK{staleProviders.length === 1 ? '' : 'S'} STALE
            </span>
          ) : providers.length > 0 ? (
            <span className="ts-badge ts-badge-success">PROVIDER HEALTH CURRENT</span>
          ) : undefined
        }
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="ts-btn ts-btn-primary ts-btn-sm"
              onClick={() => onNavigate?.('/execution/funnel')}
            >
              Strategy Funnel & PnL
            </button>
            <button
              type="button"
              className="ts-btn ts-btn-secondary ts-btn-sm"
              onClick={() => onNavigate?.('/agents/directory')}
            >
              Open directory
            </button>
          </div>
        }
      />

      {Object.entries(errors).map(([key, message]) => (
        <ErrorState key={key} message={message ?? RESOURCE_LABELS[key as ResourceKey]} />
      ))}

      {resources.usageRestricted && (
        <div className="ts-alert ts-alert-warning" role="status">
          <div style={{ fontSize: 13 }}>
            AI usage is not available with the current permissions. The <code>ai:usage:read</code> permission
            is required; token, cost, and unknown-cost figures are omitted rather than estimated.
          </div>
        </div>
      )}

      {!hasRegistryData && !hasOperationalData && Object.keys(errors).length === 0 && (
        <EmptyState
          title="No agent platform data yet"
          detail="The registry, execution history, provider registry, and usage endpoints returned no records."
        />
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 12,
        }}
      >
        <MetricCard
          label="Registered agents"
          value={formatTokens(agents.length)}
          detail={
            resources.agentsHasMore
              ? 'Partial count: the registry page has more records.'
              : `${squads.length} squads returned by the registry`
          }
        />
        <MetricCard
          label="Active agents"
          value={formatTokens(statusCounts.get('ACTIVE') ?? 0)}
          detail={`${formatTokens(statusCounts.get('DISABLED') ?? 0)} disabled · ${formatTokens(
            statusCounts.get('ARCHIVED') ?? 0,
          )} archived`}
          tone="var(--ts-bullish)"
        />
        <MetricCard
          label="Active executions"
          value={formatTokens(activeExecutions)}
          detail={
            resources.executionsHasMore
              ? 'Recent page only; more executions exist.'
              : `From the ${executions.length} most recent executions`
          }
        />
        <MetricCard
          label="Healthy providers"
          value={`${formatTokens(healthyProviders)} / ${formatTokens(providers.length)}`}
          detail={
            staleProviders.length > 0 ? `${staleProviders.length} stale health checks` : 'No stale checks'
          }
          {...(healthyProviders === providers.length && providers.length > 0
            ? { tone: 'var(--ts-bullish)' }
            : {})}
        />
      </div>

      <section
        aria-labelledby="agent-status-heading"
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <h3
          id="agent-status-heading"
          className="ts-label-tech"
          style={{ margin: 0, color: 'var(--ts-text-secondary)' }}
        >
          Registry by lifecycle status
        </h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {AGENT_LIFECYCLE_STATUSES.map((status) => (
            <span key={status} className="ts-badge ts-badge-neutral">
              {status}{' '}
              <strong style={{ marginLeft: 6 }}>{formatTokens(statusCounts.get(status) ?? 0)}</strong>
            </span>
          ))}
        </div>
      </section>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: 16,
        }}
      >
        <SectionCard
          title="Squads"
          subtitle="Agent counts are computed from the registry records returned by the API."
        >
          {squads.length === 0 ? (
            <div style={{ padding: 20, color: 'var(--ts-text-muted)', fontSize: 12 }}>
              {errors.squads ? 'Squad counts are unavailable.' : 'No squads have been registered.'}
            </div>
          ) : (
            <div className="ts-table-container">
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Squad</th>
                    <th>Code</th>
                    <th style={{ textAlign: 'right' }}>Agents</th>
                  </tr>
                </thead>
                <tbody>
                  {squads.map((squad) => (
                    <tr key={squad.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{squad.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>{squad.description}</div>
                      </td>
                      <td className="tabular-nums">{squad.code}</td>
                      <td className="tabular-nums" style={{ textAlign: 'right' }}>
                        {formatTokens(agents.filter((agent) => agent.squadId === squad.id).length)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Provider health" subtitle="Only non-secret registry configuration is displayed.">
          {providers.length === 0 ? (
            <div style={{ padding: 20, color: 'var(--ts-text-muted)', fontSize: 12 }}>
              {errors.providers ? 'Provider health is unavailable.' : 'No AI providers are registered.'}
            </div>
          ) : (
            <div className="ts-table-container">
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Health</th>
                    <th>Last checked</th>
                  </tr>
                </thead>
                <tbody>
                  {providers.map((provider) => (
                    <tr key={provider.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{provider.name}</div>
                        <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>
                          {provider.adapterKind}
                        </div>
                      </td>
                      <td>
                        <ProviderHealthBadge status={provider.healthState} />
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 11 }}>
                        <div>{formatTimestamp(provider.lastCheckedAt)}</div>
                        <FreshnessBadge lastCheckedAt={provider.lastCheckedAt} now={now} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      </div>

      <SectionCard
        title="Recent executions"
        subtitle="The twenty most recent durable executions, including partial and reconciliation states."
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
        {executions.length === 0 ? (
          <div style={{ padding: 24, color: 'var(--ts-text-muted)', fontSize: 12 }}>
            {errors.executions
              ? 'Execution history is unavailable.'
              : 'No agent executions have been recorded.'}
          </div>
        ) : (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Execution</th>
                  <th>Workflow</th>
                  <th>Status</th>
                  <th>Remote outcome</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {executions.map((execution) => (
                  <tr key={execution.id}>
                    <td>
                      <ExecutionLink executionId={execution.id} onNavigate={onNavigate} />
                    </td>
                    <td className="tabular-nums" style={{ fontSize: 11 }}>
                      {execution.workflowId}
                      <div style={{ color: 'var(--ts-text-muted)' }}>v{execution.workflowVersion}</div>
                    </td>
                    <td>
                      <StatusBadge status={execution.status} />
                    </td>
                    <td>
                      <StatusBadge status={execution.remoteOutcomeState} />
                    </td>
                    <td className="tabular-nums" style={{ fontSize: 11 }}>
                      {formatTimestamp(execution.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <section
        aria-labelledby="agent-usage-heading"
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <h3
          id="agent-usage-heading"
          className="ts-label-tech"
          style={{ margin: 0, color: 'var(--ts-text-secondary)' }}
        >
          Recorded AI usage
        </h3>
        {errors.usage ? (
          <ErrorState message={errors.usage} />
        ) : resources.usageRestricted ? (
          <div className="ts-card" style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
            Usage totals are hidden because this session does not have <code>ai:usage:read</code>.
          </div>
        ) : usage ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: 12,
            }}
          >
            <MetricCard
              label="Input tokens"
              value={formatTokens(usage.inputTokens)}
              detail={`${formatTokens(usage.recordCount)} usage records`}
            />
            <MetricCard
              label="Output tokens"
              value={formatTokens(usage.outputTokens)}
              detail={`${formatTokens(usage.totalTokens)} total tokens`}
            />
            <MetricCard
              label="Known cost"
              value={formatCost(usage.cost, usage.currency)}
              detail={usage.cost === null ? 'No priced usage records' : 'Sum of recorded decimal USD costs'}
            />
            <MetricCard
              label="Unknown-cost records"
              value={formatTokens(usage.unknownCostRecords)}
              detail="Unknown pricing is never treated as zero"
              {...(usage.unknownCostRecords > 0 ? { tone: 'var(--ts-warning)' } : {})}
            />
          </div>
        ) : (
          <EmptyState
            title="No usage totals returned"
            detail="The usage endpoint did not return a totals object."
          />
        )}
      </section>
    </div>
  );
}

export function AgentOverview({
  api,
  canReadUsage,
  onNavigate,
}: {
  api: Api;
  canReadUsage: boolean;
  onNavigate?: ((path: string) => void) | undefined;
}) {
  const [resources, setResources] = useState<AgentOverviewResources | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    setLoading(true);
    setNow(Date.now());
    try {
      setResources(await loadAgentOverview(api, canReadUsage));
    } finally {
      setLoading(false);
    }
  }, [api, canReadUsage]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (loading && !resources) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <PageHeader
          icon={<IconAgentOverview size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Agent Overview"
          subtitle="Loading registry, execution, provider, and usage state from the API."
        />
        <div className="ts-card" aria-busy="true" aria-label="Loading agent overview">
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
      {resources && <AgentOverviewView resources={resources} now={now} onNavigate={onNavigate} />}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AI_PROVIDER_CODES } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentUsage, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgentExecutions, getAiModels, getAiProviders, getAiUsageTotalsForQuery } from './api.ts';
import {
  FreshnessBadge,
  ProviderHealthBadge,
  SectionCard,
  formatCost,
  formatTokens,
  isStaleTimestamp,
} from './agent-ui.tsx';
import type { AgentExecution, AiModelConfiguration, AiModelProvider, AiUsageTotals } from './types.ts';

export interface UsageFilters {
  providerCode: string;
  modelCode: string;
  executionId: string;
  from: string;
  to: string;
}

export const EMPTY_USAGE_FILTERS: UsageFilters = {
  providerCode: '',
  modelCode: '',
  executionId: '',
  from: '',
  to: '',
};

export function buildUsageQuery(filters: UsageFilters): string {
  const query = new URLSearchParams();
  if (filters.providerCode) query.set('providerCode', filters.providerCode);
  if (filters.modelCode.trim()) query.set('modelCode', filters.modelCode.trim());
  if (filters.executionId.trim()) query.set('executionId', filters.executionId.trim());
  if (filters.from) query.set('from', filters.from);
  if (filters.to) query.set('to', filters.to);
  const value = query.toString();
  return value ? `?${value}` : '';
}

export function validateUsageFilters(filters: UsageFilters): string | null {
  if (
    filters.executionId.trim() &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      filters.executionId.trim(),
    )
  ) {
    return 'Execution ID must be a UUID.';
  }
  if (filters.from && filters.to && filters.from > filters.to) return 'From date must not be after To date.';
  return null;
}

export interface ProviderUsageTotal {
  provider: AiModelProvider;
  totals: AiUsageTotals;
}

export interface UsageMonitoringData {
  usage: AiUsageTotals | null;
  providers: AiModelProvider[];
  models: AiModelConfiguration[];
  executions: AgentExecution[];
  providerUsage: ProviderUsageTotal[];
  usageRestricted: boolean;
  errors: { usage?: string; providers?: string; models?: string; executions?: string };
}

export async function loadUsageMonitoring(
  api: Api,
  canReadUsage: boolean,
  filters: UsageFilters,
): Promise<UsageMonitoringData> {
  const query = buildUsageQuery(filters);
  const [providers, models, executions, usage] = await Promise.allSettled([
    getAiProviders(api),
    getAiModels(api),
    getAgentExecutions(api, '?limit=100'),
    canReadUsage ? getAiUsageTotalsForQuery(api, query) : Promise.resolve(null),
  ]);
  const providerList = providers.status === 'fulfilled' ? providers.value.data : [];
  const providerUsage: ProviderUsageTotal[] = [];
  if (canReadUsage && providers.status === 'fulfilled') {
    const totals = await Promise.allSettled(
      providerList.map((provider) =>
        getAiUsageTotalsForQuery(api, buildUsageQuery({ ...filters, providerCode: provider.code })),
      ),
    );
    totals.forEach((result, index) => {
      const provider = providerList[index];
      if (provider && result.status === 'fulfilled') providerUsage.push({ provider, totals: result.value });
    });
  }

  return {
    usage: usage.status === 'fulfilled' ? usage.value : null,
    providers: providerList,
    models: models.status === 'fulfilled' ? models.value.data : [],
    executions: executions.status === 'fulfilled' ? executions.value.data : [],
    providerUsage,
    usageRestricted: !canReadUsage,
    errors: {
      ...(usage.status === 'rejected'
        ? { usage: problemMessage(usage.reason, 'Could not load AI usage totals.') }
        : {}),
      ...(providers.status === 'rejected'
        ? { providers: problemMessage(providers.reason, 'Could not load AI providers.') }
        : {}),
      ...(models.status === 'rejected'
        ? { models: problemMessage(models.reason, 'Could not load AI models.') }
        : {}),
      ...(executions.status === 'rejected'
        ? { executions: problemMessage(executions.reason, 'Could not load recent executions.') }
        : {}),
    },
  };
}

export function UsageMonitoringView({
  data,
  filters,
  now,
  loading,
  filterError,
  onFiltersChange,
  onApply,
}: {
  data: UsageMonitoringData | null;
  filters: UsageFilters;
  now: number;
  loading: boolean;
  filterError?: string | undefined;
  onFiltersChange?: (filters: UsageFilters) => void;
  onApply?: () => void;
}) {
  const update = (patch: Partial<UsageFilters>) => onFiltersChange?.({ ...filters, ...patch });
  const modelOptions = useMemo(
    () =>
      data?.models.filter((model) => !filters.providerCode || model.providerCode === filters.providerCode) ??
      [],
    [data?.models, filters.providerCode],
  );
  const usage = data?.usage;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentUsage size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Usage Monitoring"
        subtitle="Recorded token and decimal USD totals, provider health, and exact model configuration. Unknown-cost records are never treated as zero."
        badge={<span className="ts-badge ts-badge-info">ai:usage:read</span>}
      />

      {data?.usageRestricted && (
        <div className="ts-alert ts-alert-warning" role="status">
          <div style={{ fontSize: 12 }}>
            AI usage is hidden because this session lacks <code>ai:usage:read</code>. No token, cost, or
            unknown-cost values are requested or estimated.
          </div>
        </div>
      )}

      <div className="ts-card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Provider
          <select
            className="ts-select"
            value={filters.providerCode}
            onChange={(event) => update({ providerCode: event.target.value, modelCode: '' })}
          >
            <option value="">All providers</option>
            {AI_PROVIDER_CODES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, minWidth: 190 }}>
          Model
          <select
            className="ts-select"
            value={filters.modelCode}
            onChange={(event) => update({ modelCode: event.target.value })}
          >
            <option value="">All models</option>
            {modelOptions.map((model) => (
              <option key={model.id} value={model.modelCode}>
                {model.modelCode}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 230px' }}>
          Execution ID
          <input
            className="ts-input"
            value={filters.executionId}
            onChange={(event) => update({ executionId: event.target.value })}
            placeholder="UUID"
            list="usage-execution-ids"
          />
        </label>
        <datalist id="usage-execution-ids">
          {data?.executions.map((execution) => (
            <option key={execution.id} value={execution.id}>
              {execution.status}
            </option>
          ))}
        </datalist>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          From
          <input
            className="ts-input"
            type="date"
            value={filters.from}
            onChange={(event) => update({ from: event.target.value })}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          To
          <input
            className="ts-input"
            type="date"
            value={filters.to}
            onChange={(event) => update({ to: event.target.value })}
          />
        </label>
        <button type="button" className="ts-btn ts-btn-primary" onClick={onApply} disabled={loading}>
          Apply filters
        </button>
      </div>

      {filterError && <ErrorState message={filterError} />}
      {data?.errors.usage && <ErrorState message={data.errors.usage} />}
      {data?.errors.providers && <ErrorState message={data.errors.providers} />}
      {data?.errors.models && <ErrorState message={data.errors.models} />}
      {data?.errors.executions && <ErrorState message={data.errors.executions} />}

      {loading && !data ? (
        <div className="ts-card" aria-busy="true" aria-label="Loading usage monitoring">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={5} columns={4} />
              </tbody>
            </table>
          </div>
        </div>
      ) : usage ? (
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}
        >
          <MetricCard
            label="Usage records"
            value={formatTokens(usage.recordCount)}
            detail="Finalized provider usage records"
          />
          <MetricCard
            label="Input tokens"
            value={formatTokens(usage.inputTokens)}
            detail="Recorded provider input"
          />
          <MetricCard
            label="Output tokens"
            value={formatTokens(usage.outputTokens)}
            detail="Recorded provider output"
          />
          <MetricCard
            label="Total tokens"
            value={formatTokens(usage.totalTokens)}
            detail="Input plus output"
          />
          <MetricCard
            label="Known cost"
            value={formatCost(usage.cost, usage.currency)}
            detail={usage.cost === null ? 'No priced usage records' : 'Sum of recorded decimal USD costs'}
          />
          <MetricCard
            label="Unknown-cost records"
            value={formatTokens(usage.unknownCostRecords)}
            detail="Unknown pricing is not zero"
            {...(usage.unknownCostRecords > 0 ? { tone: 'var(--ts-warning)' } : {})}
          />
        </div>
      ) : !data?.usageRestricted && !data?.errors.usage ? (
        <EmptyState title="No usage totals returned" detail="The usage endpoint returned no totals object." />
      ) : null}

      {data && data.providerUsage.length > 0 && (
        <SectionCard
          title="Usage by provider"
          subtitle="Each row is a separate call to the existing filtered usage endpoint"
        >
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Records</th>
                  <th>Input tokens</th>
                  <th>Output tokens</th>
                  <th>Total tokens</th>
                  <th>Known cost</th>
                  <th>Unknown cost</th>
                </tr>
              </thead>
              <tbody>
                {data.providerUsage.map(({ provider, totals }) => (
                  <tr key={provider.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{provider.name}</div>
                      <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>{provider.code}</div>
                    </td>
                    <td>{formatTokens(totals.recordCount)}</td>
                    <td>{formatTokens(totals.inputTokens)}</td>
                    <td>{formatTokens(totals.outputTokens)}</td>
                    <td>{formatTokens(totals.totalTokens)}</td>
                    <td>{formatCost(totals.cost, totals.currency)}</td>
                    <td>{formatTokens(totals.unknownCostRecords)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {data && (
        <>
          <SectionCard title="Provider health" subtitle="Non-secret provider registry state">
            {data.providers.length === 0 ? (
              <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
                No provider records are available.
              </div>
            ) : (
              <div className="ts-table-container">
                <table className="ts-table">
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Adapter</th>
                      <th>Health</th>
                      <th>Freshness</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.providers.map((provider) => (
                      <tr key={provider.id}>
                        <td>
                          {provider.name}
                          <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>{provider.code}</div>
                        </td>
                        <td style={{ fontSize: 11 }}>{provider.adapterKind}</td>
                        <td>
                          <ProviderHealthBadge status={provider.healthState} />
                        </td>
                        <td>
                          <FreshnessBadge lastCheckedAt={provider.lastCheckedAt} now={now} />
                          {isStaleTimestamp(provider.lastCheckedAt, now, 300_000) && (
                            <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>
                              Health data may be stale
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>

          <SectionCard title="Provider attempts" subtitle="Attempt-level operational records">
            <EmptyState
              title="Attempt details are not exposed by the current API"
              detail="The existing routes expose finalized usage totals but no provider-attempt collection endpoint. This screen does not fabricate attempt rows or call unpublished endpoints."
            />
          </SectionCard>
        </>
      )}
    </div>
  );
}

export function UsageMonitoring({ api, canReadUsage }: { api: Api; canReadUsage: boolean }) {
  const [filters, setFilters] = useState<UsageFilters>(EMPTY_USAGE_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<UsageFilters>(EMPTY_USAGE_FILTERS);
  const [data, setData] = useState<UsageMonitoringData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterError, setFilterError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const [reloadToken, setReloadToken] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setNow(Date.now());
    try {
      setData(await loadUsageMonitoring(api, canReadUsage, appliedFilters));
    } finally {
      setLoading(false);
    }
  }, [api, canReadUsage, appliedFilters]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [load, reloadToken]);

  const applyFilters = () => {
    const validation = validateUsageFilters(filters);
    setFilterError(validation ?? undefined);
    if (validation) return;
    setAppliedFilters({ ...filters });
    setReloadToken((value) => value + 1);
  };

  if (!data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <PageHeader
          icon={<IconAgentUsage size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Usage Monitoring"
          subtitle="Loading recorded usage and provider state."
        />
        <div className="ts-card" aria-busy="true" aria-label="Loading usage monitoring">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={5} columns={4} />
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
      <UsageMonitoringView
        data={data}
        filters={filters}
        now={now}
        loading={loading}
        filterError={filterError}
        onFiltersChange={setFilters}
        onApply={applyFilters}
      />
    </div>
  );
}

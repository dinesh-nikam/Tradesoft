import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentProviders, IconRefresh } from '../../components/icons.tsx';
import { ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAiModels, getAiProviders } from './api.ts';
import {
  FreshnessBadge,
  ProviderHealthBadge,
  SectionCard,
  StatusBadge,
  formatCost,
  formatDuration,
  formatTimestamp,
  formatTokens,
  isStaleTimestamp,
} from './agent-ui.tsx';
import type { AiModelConfiguration, AiModelProvider } from './types.ts';

export interface ProviderSettingsData {
  providers: AiModelProvider[];
  models: AiModelConfiguration[];
  errors: { providers?: string; models?: string };
}

export async function loadProviderSettings(api: Api): Promise<ProviderSettingsData> {
  const [providers, models] = await Promise.allSettled([getAiProviders(api), getAiModels(api)]);
  return {
    providers: providers.status === 'fulfilled' ? providers.value.data : [],
    models: models.status === 'fulfilled' ? models.value.data : [],
    errors: {
      ...(providers.status === 'rejected'
        ? { providers: problemMessage(providers.reason, 'Could not load AI providers.') }
        : {}),
      ...(models.status === 'rejected'
        ? { models: problemMessage(models.reason, 'Could not load AI model configuration.') }
        : {}),
    },
  };
}

export function ProviderSettingsView({
  data,
  now,
  providerCode,
  onProviderCodeChange,
}: {
  data: ProviderSettingsData;
  now: number;
  providerCode: string;
  onProviderCodeChange?: (code: string) => void;
}) {
  const visibleModels = useMemo(
    () => data.models.filter((model) => !providerCode || model.providerCode === providerCode),
    [data.models, providerCode],
  );
  const enabledModels = data.models.filter((model) => model.isEnabled).length;
  const staleProviders = data.providers.filter((provider) =>
    isStaleTimestamp(provider.lastCheckedAt, now, 300_000),
  ).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentProviders size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Provider Settings"
        subtitle="Read-only provider health and pinned model configuration. Credentials are worker-only mounted secrets and are never sent to or accepted by this screen."
        badge={<span className="ts-badge ts-badge-warning">READ-ONLY · NO SECRETS</span>}
      />

      <div className="ts-alert ts-alert-warning" role="status">
        <div style={{ fontSize: 12, lineHeight: 1.6 }}>
          This page intentionally has no credential fields, reveal controls, or mutation actions. Provider
          secret mounting and rotation are handled outside the browser.
        </div>
      </div>

      {data.errors.providers && <ErrorState message={data.errors.providers} />}
      {data.errors.models && <ErrorState message={data.errors.models} />}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
        <MetricCard
          label="Registered providers"
          value={formatTokens(data.providers.length)}
          detail="Non-secret registry records"
        />
        <MetricCard
          label="Enabled models"
          value={`${formatTokens(enabledModels)} / ${formatTokens(data.models.length)}`}
          detail="Exact pinned model configurations"
        />
        <MetricCard
          label="Stale health checks"
          value={formatTokens(staleProviders)}
          detail="Older than five minutes or never checked"
          {...(staleProviders > 0 ? { tone: 'var(--ts-warning)' } : {})}
        />
      </div>

      <SectionCard title="Providers" subtitle="Health and adapter metadata only">
        {data.providers.length === 0 ? (
          <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
            {data.errors.providers ? 'Provider records are unavailable.' : 'No AI providers are registered.'}
          </div>
        ) : (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Adapter</th>
                  <th>Health</th>
                  <th>Endpoint host</th>
                  <th>Last checked</th>
                </tr>
              </thead>
              <tbody>
                {data.providers.map((provider) => (
                  <tr key={provider.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{provider.name}</div>
                      <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>
                        {provider.code} · {provider.capabilitySchemaVersion}
                      </div>
                    </td>
                    <td style={{ fontSize: 11 }}>{provider.adapterKind}</td>
                    <td>
                      <ProviderHealthBadge status={provider.healthState} />
                    </td>
                    <td style={{ fontSize: 11 }}>{provider.endpointHost ?? '—'}</td>
                    <td style={{ fontSize: 11 }}>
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

      <SectionCard
        title="Model configurations"
        subtitle="Pricing is shown as recorded decimal USD strings; unknown pricing remains unknown."
        actions={
          <select
            className="ts-select"
            value={providerCode}
            onChange={(event) => onProviderCodeChange?.(event.target.value)}
            aria-label="Filter models by provider"
          >
            <option value="">All providers</option>
            {data.providers.map((provider) => (
              <option key={provider.id} value={provider.code}>
                {provider.name}
              </option>
            ))}
          </select>
        }
      >
        {visibleModels.length === 0 ? (
          <div style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}>
            {data.errors.models
              ? 'Model configuration is unavailable.'
              : 'No model configurations match this provider.'}
          </div>
        ) : (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Provider</th>
                  <th>Status</th>
                  <th>Capabilities</th>
                  <th>Context / output</th>
                  <th>Input price / 1M</th>
                  <th>Output price / 1M</th>
                  <th>Timeout / retries</th>
                </tr>
              </thead>
              <tbody>
                {visibleModels.map((model) => (
                  <tr key={model.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{model.modelCode}</div>
                      <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>
                        {model.modelVersion} · pricing {model.pricingVersion}
                      </div>
                    </td>
                    <td style={{ fontSize: 11 }}>{model.providerCode}</td>
                    <td>
                      <StatusBadge status={model.isEnabled ? 'ACTIVE' : 'DISABLED'} />
                    </td>
                    <td style={{ fontSize: 11 }}>{model.capabilities.join(', ')}</td>
                    <td style={{ fontSize: 11 }}>
                      {formatTokens(model.contextWindow)} / {formatTokens(model.maxOutputTokens)}
                    </td>
                    <td style={{ fontSize: 11 }}>{formatCost(model.inputPricePerMillion, model.currency)}</td>
                    <td style={{ fontSize: 11 }}>
                      {formatCost(model.outputPricePerMillion, model.currency)}
                    </td>
                    <td style={{ fontSize: 11 }}>
                      {formatDuration(model.timeoutMs)} / {model.maxRetries}
                    </td>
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

export function ProviderSettings({ api }: { api: Api }) {
  const [data, setData] = useState<ProviderSettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [providerCode, setProviderCode] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setNow(Date.now());
    try {
      setData(await loadProviderSettings(api));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (!data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <PageHeader
          icon={<IconAgentProviders size={24} style={{ color: 'var(--ts-primary)' }} />}
          title="Provider Settings"
          subtitle="Loading non-secret provider and model configuration."
          badge={<span className="ts-badge ts-badge-warning">READ-ONLY · NO SECRETS</span>}
        />
        <div className="ts-card" aria-busy="true" aria-label="Loading provider settings">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={6} columns={6} />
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
      <ProviderSettingsView
        data={data}
        now={now}
        providerCode={providerCode}
        onProviderCodeChange={setProviderCode}
      />
    </div>
  );
}

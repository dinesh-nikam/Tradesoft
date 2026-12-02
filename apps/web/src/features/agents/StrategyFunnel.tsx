import { useCallback, useEffect, useState } from 'react';
import type {
  KillSwitchRecord,
  StrategyDeploymentRecord,
  StrategyLifecycleStage,
} from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentExecutions, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import {
  disengageEmergencyKillSwitch,
  engageEmergencyKillSwitch,
  exchangeKiteSession,
  getExecutionFunnel,
  getKiteLoginUrl,
  getLiveExecutionStatus,
  injectShadowQuote,
  placeLiveBrokerOrder,
  placeShadowDeskOrder,
  transitionStrategyDeployment,
  triggerDailyAttribution,
  triggerPositionReconciliation,
  verifyPremarketReadiness,
  type ExecutionFunnelData,
  type LiveExecutionStatus,
} from './api.ts';
import { SectionCard } from './agent-ui.tsx';

const FUNNEL_STAGES: ReadonlyArray<{
  stage: StrategyLifecycleStage;
  label: string;
  subtitle: string;
}> = [
  { stage: 'WFO_VERIFIED', label: 'WFO Verified', subtitle: 'OOS Sharpe >= 1.2 · DSR <= 0.05' },
  { stage: 'SHADOW_LIVE', label: 'Shadow Live', subtitle: 'Live L1 quotes · 0% real capital' },
  { stage: 'CANARY_LIVE', label: 'Canary 10%', subtitle: '10% Kelly allocation · Live fills' },
  { stage: 'PRODUCTION_LIVE', label: 'Production Live', subtitle: '100% Kelly · Auto-watchdog' },
];

function formatInr(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const sign = value.startsWith('-') ? '-' : '';
  const abs = value.replace(/^-/, '');
  const [intPart = '0', decPart = '00'] = abs.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}₹${formattedInt}.${decPart.slice(0, 2).padEnd(2, '0')}`;
}

function ratioMeterPct(ratioStr: string | null): number {
  if (!ratioStr) return 0;
  const parsed = Number(ratioStr);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(100, (parsed / 1.5) * 100);
}

function nextPromotionAction(
  dep: StrategyDeploymentRecord,
): { target: StrategyLifecycleStage; label: string } | null {
  switch (dep.stage) {
    case 'RESEARCH_DRAFT':
      return { target: 'WFO_VERIFIED', label: 'Verify WFO Gate' };
    case 'WFO_VERIFIED':
      return { target: 'SHADOW_LIVE', label: 'Start Shadow Live' };
    case 'SHADOW_LIVE':
      return { target: 'CANARY_LIVE', label: 'Promote to Canary 10%' };
    case 'CANARY_LIVE':
      return { target: 'PRODUCTION_LIVE', label: 'Promote to Production' };
    case 'PAUSED_DRAWDOWN_LOCK':
      return { target: 'SHADOW_LIVE', label: 'Human Unlock -> Shadow' };
    default:
      return null;
  }
}

export function StrategyFunnel({ api, perms }: { api: Api; perms: ReadonlySet<string> }) {
  const [data, setData] = useState<ExecutionFunnelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Two-step persistent Emergency Kill-Switch state
  const [killArmed, setKillArmed] = useState(false);
  const [killReason, setKillReason] = useState('Operator emergency trading halt');
  const [killBusy, setKillBusy] = useState(false);

  // Live Market-Data Stream & Shadow Execution Desk state
  const [liveStatus, setLiveStatus] = useState<LiveExecutionStatus | null>(null);
  const [shadowInstrumentId, setShadowInstrumentId] = useState('');
  const [shadowExchange, setShadowExchange] = useState<'NSE' | 'NFO'>('NSE');
  const [shadowSide, setShadowSide] = useState<'BUY' | 'SELL'>('BUY');
  const [shadowOrderType, setShadowOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [shadowProduct, setShadowProduct] = useState<'MIS' | 'NRML' | 'CNC'>('MIS');
  const [shadowQty, setShadowQty] = useState('1');
  const [shadowLimitPrice, setShadowLimitPrice] = useState('');
  const [shadowDeploymentId, setShadowDeploymentId] = useState('');
  const [shadowBusy, setShadowBusy] = useState(false);
  const [shadowMessage, setShadowMessage] = useState<string | null>(null);
  const [kiteLoginInfo, setKiteLoginInfo] = useState<{
    configured: boolean;
    connected: boolean;
    loginUrl: string | null;
  } | null>(null);
  const [kiteTokenInput, setKiteTokenInput] = useState('');

  const canPromote = perms.has('strategy:promote');
  const canKillSwitch = perms.has('killswitch:manage');
  const canRunAttr = perms.has('execution:write');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [funnel, live, kiteLogin] = await Promise.all([
        getExecutionFunnel(api),
        getLiveExecutionStatus(api).catch(() => null),
        getKiteLoginUrl(api).catch(() => null),
      ]);
      setData(funnel);
      if (live) setLiveStatus(live);
      if (kiteLogin) setKiteLoginInfo(kiteLogin);
    } catch (err) {
      setError(problemMessage(err, 'Unable to load Strategy Graduation & PnL Attribution data.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleTransition = async (dep: StrategyDeploymentRecord, target: StrategyLifecycleStage) => {
    setBusyId(dep.id);
    setError(null);
    try {
      await transitionStrategyDeployment(
        api,
        dep.id,
        target,
        `Operator transition ${dep.stage} -> ${target}`,
      );
      await load();
    } catch (err) {
      setError(problemMessage(err, `Transition to ${target} blocked by lifecycle gate.`));
    } finally {
      setBusyId(null);
    }
  };

  const handleEngageKillSwitch = async () => {
    if (!killArmed) {
      setKillArmed(true);
      return;
    }
    setKillBusy(true);
    setError(null);
    try {
      await engageEmergencyKillSwitch(api, killReason.trim() || 'Emergency halt', 'GLOBAL');
      setKillArmed(false);
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Failed to engage emergency kill-switch.'));
    } finally {
      setKillBusy(false);
    }
  };

  const handleDisengage = async (ks: KillSwitchRecord) => {
    setKillBusy(true);
    setError(null);
    try {
      await disengageEmergencyKillSwitch(api, ks.killSwitchId, 'Operator verified safe to resume');
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Failed to disengage kill-switch.'));
    } finally {
      setKillBusy(false);
    }
  };

  const handleRunAttribution = async () => {
    setBusyId('attribution');
    setError(null);
    try {
      await triggerDailyAttribution(api);
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Failed to run daily post-market attribution.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleSeedQuote = async () => {
    const instId = shadowInstrumentId.trim() || data?.deployments[0]?.instrumentId || '';
    if (!instId) {
      setError('Enter an instrument UUID (or create a deployment) before seeding a Shadow L1 quote.');
      return;
    }
    setShadowBusy(true);
    setError(null);
    setShadowMessage(null);
    try {
      await injectShadowQuote(api, {
        instrumentId: instId,
        bidPrice: '2450.00',
        askPrice: '2450.50',
        lastPrice: '2450.25',
      });
      setShadowInstrumentId(instId);
      setShadowMessage(`Seeded live L1 Shadow quote for ${instId.slice(0, 8)} (2450.00 / 2450.50).`);
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Failed to inject Shadow L1 quote.'));
    } finally {
      setShadowBusy(false);
    }
  };

  const handlePlaceShadowOrder = async () => {
    const instId = shadowInstrumentId.trim() || data?.deployments[0]?.instrumentId || '';
    if (!instId) {
      setError('Instrument UUID is required to place a Shadow order.');
      return;
    }
    setShadowBusy(true);
    setError(null);
    setShadowMessage(null);
    try {
      const res = await placeShadowDeskOrder(api, {
        instrumentId: instId,
        exchange: shadowExchange,
        side: shadowSide,
        orderType: shadowOrderType,
        productType: shadowProduct,
        quantity: shadowQty.trim() || '1',
        ...(shadowOrderType === 'LIMIT' && shadowLimitPrice.trim()
          ? { limitPrice: shadowLimitPrice.trim() }
          : {}),
        ...(shadowDeploymentId.trim() ? { deploymentId: shadowDeploymentId.trim() } : {}),
      });
      const fill = res.metrics?.simulatedFillPrice ?? res.order.averageFillPrice ?? 'resting';
      const slip = res.metrics ? ` · slippage ${res.metrics.slippageBps} bps` : '';
      setShadowMessage(`Shadow order ${res.order.status} @ ${fill}${slip}`);
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Shadow order placement failed.'));
    } finally {
      setShadowBusy(false);
    }
  };

  const handlePlaceLiveBrokerOrder = async () => {
    const instId = shadowInstrumentId.trim() || data?.deployments[0]?.instrumentId || '';
    if (!instId) {
      setError('Instrument UUID is required to place a live broker order.');
      return;
    }
    setShadowBusy(true);
    setError(null);
    setShadowMessage(null);
    try {
      const res = await placeLiveBrokerOrder(api, {
        instrumentId: instId,
        exchange: shadowExchange,
        side: shadowSide,
        orderType: shadowOrderType,
        productType: shadowProduct,
        quantity: shadowQty.trim() || '1',
        ...(shadowOrderType === 'LIMIT' && shadowLimitPrice.trim()
          ? { limitPrice: shadowLimitPrice.trim() }
          : {}),
        ...(shadowDeploymentId.trim() ? { deploymentId: shadowDeploymentId.trim() } : {}),
      });
      setShadowMessage(
        `Live Kite order ${res.order.status} (Broker ID: ${res.order.brokerOrderId ?? 'pending'})`,
      );
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Live broker order failed.'));
    } finally {
      setShadowBusy(false);
    }
  };

  const handlePremarketVerify = async () => {
    setShadowBusy(true);
    setError(null);
    setShadowMessage(null);
    try {
      const res = await verifyPremarketReadiness(api);
      setShadowMessage(
        res.ready
          ? `08:45 IST Pre-Market Ready · Egress IP ${res.egressIp}`
          : `Pre-Market Check Failed: ${res.reason ?? 'Unknown'}`,
      );
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Pre-market readiness check failed.'));
    } finally {
      setShadowBusy(false);
    }
  };

  const handleReconcile = async () => {
    setShadowBusy(true);
    setError(null);
    setShadowMessage(null);
    try {
      const res = await triggerPositionReconciliation(api);
      setShadowMessage(
        res.driftDetected
          ? `Position drift detected (${res.warnings.length}); kill-switch ${res.killSwitchEngaged ? 'ENGAGED' : 'pending'}.`
          : `15s Position Reconciliation clean at ${res.checkedAt.slice(11, 19)}Z.`,
      );
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Position reconciliation failed.'));
    } finally {
      setShadowBusy(false);
    }
  };

  const handleActivateKiteSession = async () => {
    const raw = kiteTokenInput.trim();
    if (!raw) {
      setError('Paste a Kite request_token or full redirect callback URL first.');
      return;
    }
    setShadowBusy(true);
    setError(null);
    setShadowMessage(null);
    try {
      const payload = raw.includes('://') ? { callbackUrl: raw } : { requestToken: raw };
      const res = await exchangeKiteSession(api, payload);
      setKiteTokenInput('');
      setShadowMessage(`Kite Connect daily session activated for ${res.userId} (${res.loginTime}).`);
      await load();
    } catch (err) {
      setError(problemMessage(err, 'Failed to exchange Kite request_token.'));
    } finally {
      setShadowBusy(false);
    }
  };

  const activeKillSwitches = data?.activeKillSwitches ?? [];
  const latestDay = data?.dailyAttribution[0] ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentExecutions size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Strategy Graduation & PnL Attribution"
        subtitle="Four-stage quantitative promotion funnel, live Implementation Shortfall drift monitoring, net-of-2026-STT profit attribution, and emergency kill-switch controls."
        badge={
          activeKillSwitches.length > 0 ? (
            <span className="ts-badge ts-badge-danger">
              KILL-SWITCH ENGAGED ({activeKillSwitches.length})
            </span>
          ) : (
            <span className="ts-badge ts-badge-success">EXECUTION FIREWALL NOMINAL</span>
          )
        }
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            {canRunAttr && (
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={() => void handleRunAttribution()}
                disabled={busyId === 'attribution'}
              >
                {busyId === 'attribution' ? 'Attributing…' : 'Run EOD Attribution'}
              </button>
            )}
            <button
              type="button"
              className="ts-btn ts-btn-secondary ts-btn-sm"
              onClick={() => void load()}
              disabled={loading}
            >
              <IconRefresh size={13} /> {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        }
      />

      {/* Persistent Two-Step Emergency Kill-Switch */}
      <div
        className="ts-card"
        style={{
          borderColor:
            activeKillSwitches.length > 0 || killArmed ? 'var(--ts-bearish)' : 'var(--ts-border-subtle)',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 13 }}>Emergency Kill-Switch (Two-Step Safety Lock)</div>
          <div style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
            Halts all autonomous order routing immediately across GLOBAL, PRINCIPAL, and STRATEGY scopes.
          </div>
        </div>
        {canKillSwitch && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {killArmed && (
              <input
                type="text"
                className="ts-input"
                value={killReason}
                onChange={(e) => setKillReason(e.target.value)}
                placeholder="Reason for emergency halt"
                style={{ width: 260, fontSize: 12 }}
              />
            )}
            <button
              type="button"
              className={killArmed ? 'ts-btn ts-btn-danger ts-btn-sm' : 'ts-btn ts-btn-secondary ts-btn-sm'}
              onClick={() => void handleEngageKillSwitch()}
              disabled={killBusy}
            >
              {killBusy
                ? 'Engaging…'
                : killArmed
                  ? 'Step 2: Confirm GLOBAL Halt'
                  : 'Step 1: Arm Emergency Halt'}
            </button>
            {killArmed && (
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={() => setKillArmed(false)}
              >
                Cancel
              </button>
            )}
          </div>
        )}
      </div>

      {activeKillSwitches.length > 0 && (
        <div className="ts-alert ts-alert-error" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {activeKillSwitches.map((ks) => (
            <div
              key={ks.killSwitchId}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}
            >
              <div style={{ fontSize: 12 }}>
                <strong>[{ks.scope}]</strong> {ks.reason}
              </div>
              {canKillSwitch && (
                <button
                  type="button"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  onClick={() => void handleDisengage(ks)}
                  disabled={killBusy}
                >
                  Disengage
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {error && <ErrorState message={error} />}

      {/* 4-Stage Strategy Graduation Funnel */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 12,
        }}
      >
        {FUNNEL_STAGES.map((item) => (
          <MetricCard
            key={item.stage}
            label={item.label}
            value={String(data?.stageCounts[item.stage] ?? 0)}
            detail={item.subtitle}
          />
        ))}
      </div>

      {/* Strategy Deployment Cards with Implementation Shortfall Drift Meters */}
      <SectionCard
        title="Strategy Graduation Pipeline"
        subtitle="Each promotion validates WFO OOS Sharpe (>= 1.2), Profit Factor (>= 1.35), DSR (p <= 0.05), and live Shadow slippage (<= 1.25x)."
      >
        {loading && !data ? (
          <table className="ts-table">
            <tbody>
              <SkeletonRows rows={4} columns={5} />
            </tbody>
          </table>
        ) : !data || data.deployments.length === 0 ? (
          <EmptyState
            title="No strategy deployments registered"
            detail="Register a WFO-tested strategy via POST /api/v1/execution/deployments to start shadow validation."
          />
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
              gap: 14,
            }}
          >
            {data.deployments.map((dep) => {
              const promo = nextPromotionAction(dep);
              const slipRatio = dep.shadowSlippageRatio ?? dep.rolling10SlippageRatio;
              const meterPct = ratioMeterPct(slipRatio);
              const overLimit = slipRatio !== null && Number(slipRatio) > 1.25;

              return (
                <div
                  key={dep.id}
                  className="ts-card"
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>{dep.strategyName}</div>
                      <div style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
                        {dep.strategyCode} · {dep.segment} · Algo {dep.algoId}
                      </div>
                    </div>
                    <span className="ts-badge ts-badge-neutral">{dep.stage}</span>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: 8,
                      fontSize: 11,
                    }}
                  >
                    <div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>OOS Sharpe</div>
                      <strong className="tabular-nums">{dep.oosNetSharpe ?? '—'}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>Profit Factor</div>
                      <strong className="tabular-nums">{dep.oosProfitFactor ?? '—'}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>DSR p-value</div>
                      <strong className="tabular-nums">{dep.dsrPValue ?? '—'}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>Capital Mult</div>
                      <strong className="tabular-nums">{dep.capitalMultiplier}x</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>Shadow Trades</div>
                      <strong className="tabular-nums">{dep.shadowTrades}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>Signal Parity</div>
                      <strong className="tabular-nums">
                        {dep.signalParityPct ? `${dep.signalParityPct}%` : '—'}
                      </strong>
                    </div>
                  </div>

                  {/* Implementation Shortfall Drift Meter */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11,
                        marginBottom: 4,
                      }}
                    >
                      <span style={{ color: 'var(--ts-text-secondary)' }}>
                        Implementation Shortfall Drift (limit 1.25x)
                      </span>
                      <strong
                        className="tabular-nums"
                        style={{ color: overLimit ? 'var(--ts-bearish)' : 'var(--ts-bullish)' }}
                      >
                        {slipRatio ? `${slipRatio}x` : 'No fills yet'}
                      </strong>
                    </div>
                    <div
                      style={{
                        height: 6,
                        borderRadius: 3,
                        background: 'var(--ts-bg-input)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${meterPct}%`,
                          background: overLimit ? 'var(--ts-bearish)' : 'var(--ts-bullish)',
                        }}
                      />
                    </div>
                  </div>

                  {canPromote && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                      {promo && (
                        <button
                          type="button"
                          className="ts-btn ts-btn-primary ts-btn-sm"
                          disabled={busyId === dep.id}
                          onClick={() => void handleTransition(dep, promo.target)}
                        >
                          {busyId === dep.id ? 'Validating…' : promo.label}
                        </button>
                      )}
                      {(dep.stage === 'CANARY_LIVE' || dep.stage === 'PRODUCTION_LIVE') && (
                        <button
                          type="button"
                          className="ts-btn ts-btn-secondary ts-btn-sm"
                          disabled={busyId === dep.id}
                          onClick={() => void handleTransition(dep, 'SHADOW_LIVE')}
                        >
                          Demote to Shadow
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      {/* Daily Net-of-Tax PnL Attribution Breakdown */}
      <SectionCard
        title="Daily Post-Market Profit & Friction Attribution (15:45 IST)"
        subtitle="Decomposes realized trades into Gross Alpha, Implementation Shortfall, 2026 Indian Statutory Friction, and Net Realized Alpha."
      >
        {latestDay && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 12,
              marginBottom: 16,
            }}
          >
            <MetricCard
              label="Latest Session"
              value={latestDay.sessionDate}
              detail={`${latestDay.tradeCount} trades`}
            />
            <MetricCard label="Gross Alpha" value={formatInr(latestDay.grossAlpha)} />
            <MetricCard
              label="Impl. Shortfall"
              value={formatInr(latestDay.implementationShortfall)}
              tone="var(--ts-warning)"
            />
            <MetricCard
              label="Statutory Friction"
              value={formatInr(latestDay.statutoryFriction)}
              tone="var(--ts-warning)"
            />
            <MetricCard
              label="Net Realized Alpha"
              value={formatInr(latestDay.netRealizedAlpha)}
              tone={latestDay.netRealizedAlpha.startsWith('-') ? 'var(--ts-bearish)' : 'var(--ts-bullish)'}
            />
          </div>
        )}

        {!data || data.recentAttributions.length === 0 ? (
          <EmptyState
            title="No post-market attributions recorded yet"
            detail="Attributions populate automatically at 15:45 IST or when Run EOD Attribution is triggered."
          />
        ) : (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Strategy</th>
                  <th>Symbol</th>
                  <th>Segment</th>
                  <th style={{ textAlign: 'right' }}>Gross Alpha</th>
                  <th style={{ textAlign: 'right' }}>Shortfall</th>
                  <th style={{ textAlign: 'right' }}>STT + Fees</th>
                  <th style={{ textAlign: 'right' }}>Net Alpha</th>
                </tr>
              </thead>
              <tbody>
                {data.recentAttributions.map((row) => (
                  <tr key={row.id}>
                    <td className="tabular-nums">{row.sessionDate}</td>
                    <td>{row.strategyCode}</td>
                    <td>{row.symbol}</td>
                    <td style={{ fontSize: 11 }}>{row.segment}</td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {formatInr(row.grossAlpha)}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {formatInr(row.implementationShortfall)}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {formatInr(row.statutoryFriction)}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{
                        textAlign: 'right',
                        fontWeight: 700,
                        color: row.netRealizedAlpha.startsWith('-')
                          ? 'var(--ts-bearish)'
                          : 'var(--ts-bullish)',
                      }}
                    >
                      {formatInr(row.netRealizedAlpha)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* Live Market-Data Stream & Shadow Execution Desk (Slice 1) */}
      <SectionCard
        title="Live Market Stream & Shadow Execution Desk"
        subtitle="Zero-capital Shadow Live order book driven by live Kite L1 bid/ask quotes under the staged OMS execution mode gate."
        actions={
          <span
            className={liveStatus?.health.connected ? 'ts-badge ts-badge-success' : 'ts-badge ts-badge-info'}
          >
            OMS {liveStatus?.executionMode ?? 'SHADOW'} ·{' '}
            {liveStatus?.health.connected ? 'KITE STREAM LIVE' : 'STREAM STANDBY'}
          </span>
        }
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <MetricCard
            label="Ticks / Bars"
            value={`${liveStatus?.metrics.ticksReceived ?? 0} / ${liveStatus?.metrics.barsReceived ?? 0}`}
            detail={`Gaps: ${liveStatus?.metrics.gapsDetected ?? 0} · Reconnects: ${liveStatus?.metrics.reconnectAttempts ?? 0}`}
          />
          <MetricCard
            label="Live L1 Quotes"
            value={String(liveStatus?.quotes.length ?? 0)}
            detail={
              liveStatus?.metrics.lastHeartbeatAt
                ? `HB ${liveStatus.metrics.lastHeartbeatAt.slice(11, 19)}Z`
                : 'Awaiting heartbeat'
            }
          />
          <MetricCard
            label="Shadow Unrealized PnL"
            value={formatInr(liveStatus?.totalUnrealizedPnl ?? '0')}
            tone={
              (liveStatus?.totalUnrealizedPnl ?? '0').startsWith('-')
                ? 'var(--ts-bearish)'
                : 'var(--ts-bullish)'
            }
          />
          <MetricCard label="Shadow Realized PnL" value={formatInr(liveStatus?.totalRealizedPnl ?? '0')} />
        </div>

        {shadowMessage && (
          <div className="ts-alert ts-alert-success" style={{ marginBottom: 12, fontSize: 12 }}>
            {shadowMessage}
          </div>
        )}

        {/* SEBI-2026 Live Broker Readiness & 15s Reconciliation Bar */}
        <div
          className="ts-card"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            marginBottom: 12,
          }}
        >
          <div style={{ fontSize: 12 }}>
            <strong>Adapter: {liveStatus?.brokerAdapterId ?? 'shadow-order-book-v1'}</strong>
            <span style={{ color: 'var(--ts-text-muted)', marginLeft: 10 }}>
              Pre-Market:{' '}
              {liveStatus?.lastPremarketCheck
                ? liveStatus.lastPremarketCheck.ready
                  ? `READY (${liveStatus.lastPremarketCheck.egressIp})`
                  : `FAILED (${liveStatus.lastPremarketCheck.reason ?? 'blocked'})`
                : (liveStatus?.latestBrokerSession?.status ?? 'UNVERIFIED')}
            </span>
            <span style={{ color: 'var(--ts-text-muted)', marginLeft: 10 }}>
              15s Recon:{' '}
              {liveStatus?.lastReconciliation
                ? liveStatus.lastReconciliation.driftDetected
                  ? 'DRIFT'
                  : 'CLEAN'
                : 'STANDBY'}
            </span>
          </div>
          {canRunAttr && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                disabled={shadowBusy}
                onClick={() => void handlePremarketVerify()}
              >
                Verify 08:45 Readiness
              </button>
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                disabled={shadowBusy}
                onClick={() => void handleReconcile()}
              >
                Reconcile Positions
              </button>
            </div>
          )}
        </div>

        {/* Daily Kite OAuth Session Connect Bar */}
        <div
          className="ts-card"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            marginBottom: 12,
          }}
        >
          <div style={{ fontSize: 12 }}>
            <strong>Daily Kite Session</strong>
            <span
              className={`ts-badge ${kiteLoginInfo?.connected ? 'ts-badge-ok' : 'ts-badge-neutral'}`}
              style={{ marginLeft: 8 }}
            >
              {kiteLoginInfo?.connected
                ? 'CONNECTED'
                : kiteLoginInfo?.configured
                  ? 'LOGIN REQUIRED'
                  : 'API KEY UNSET'}
            </span>
          </div>
          {canRunAttr && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {kiteLoginInfo?.loginUrl && (
                <a
                  href={kiteLoginInfo.loginUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                >
                  Open Kite Login
                </a>
              )}
              <input
                type="text"
                aria-label="Kite request_token or redirect URL"
                className="ts-input"
                style={{ width: 240 }}
                value={kiteTokenInput}
                onChange={(e) => setKiteTokenInput(e.target.value)}
                placeholder="Paste request_token or callback URL"
              />
              <button
                type="button"
                className="ts-btn ts-btn-primary ts-btn-sm"
                disabled={shadowBusy || !kiteLoginInfo?.configured}
                onClick={() => void handleActivateKiteSession()}
              >
                Activate Kite Session
              </button>
            </div>
          )}
        </div>

        {canRunAttr && (
          <div
            className="ts-card"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 10,
              marginBottom: 16,
              alignItems: 'end',
            }}
          >
            <div>
              <label
                style={{ display: 'block', fontSize: 11, color: 'var(--ts-text-muted)', marginBottom: 4 }}
              >
                Instrument UUID
              </label>
              <input
                type="text"
                className="ts-input"
                value={shadowInstrumentId}
                onChange={(e) => setShadowInstrumentId(e.target.value)}
                placeholder={data?.deployments[0]?.instrumentId ?? 'Instrument UUID'}
              />
            </div>
            <div>
              <label
                style={{ display: 'block', fontSize: 11, color: 'var(--ts-text-muted)', marginBottom: 4 }}
              >
                Exchange / Side
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  className="ts-select"
                  value={shadowExchange}
                  onChange={(e) => setShadowExchange(e.target.value as 'NSE' | 'NFO')}
                >
                  <option value="NSE">NSE</option>
                  <option value="NFO">NFO</option>
                </select>
                <select
                  className="ts-select"
                  value={shadowSide}
                  onChange={(e) => setShadowSide(e.target.value as 'BUY' | 'SELL')}
                >
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
              </div>
            </div>
            <div>
              <label
                style={{ display: 'block', fontSize: 11, color: 'var(--ts-text-muted)', marginBottom: 4 }}
              >
                Type / Product
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  className="ts-select"
                  value={shadowOrderType}
                  onChange={(e) => setShadowOrderType(e.target.value as 'MARKET' | 'LIMIT')}
                >
                  <option value="MARKET">MARKET</option>
                  <option value="LIMIT">LIMIT</option>
                </select>
                <select
                  className="ts-select"
                  value={shadowProduct}
                  onChange={(e) => setShadowProduct(e.target.value as 'MIS' | 'NRML' | 'CNC')}
                >
                  <option value="MIS">MIS</option>
                  <option value="NRML">NRML</option>
                  <option value="CNC">CNC</option>
                </select>
              </div>
            </div>
            <div>
              <label
                style={{ display: 'block', fontSize: 11, color: 'var(--ts-text-muted)', marginBottom: 4 }}
              >
                Qty {shadowOrderType === 'LIMIT' ? '/ Limit' : ''}
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="ts-input"
                  value={shadowQty}
                  onChange={(e) => setShadowQty(e.target.value)}
                  placeholder="Qty"
                />
                {shadowOrderType === 'LIMIT' && (
                  <input
                    type="text"
                    className="ts-input"
                    value={shadowLimitPrice}
                    onChange={(e) => setShadowLimitPrice(e.target.value)}
                    placeholder="Limit"
                  />
                )}
              </div>
            </div>
            <div>
              <label
                style={{ display: 'block', fontSize: 11, color: 'var(--ts-text-muted)', marginBottom: 4 }}
              >
                Deployment (Optional)
              </label>
              <select
                className="ts-select"
                value={shadowDeploymentId}
                onChange={(e) => setShadowDeploymentId(e.target.value)}
              >
                <option value="">Manual Desk</option>
                {(data?.deployments ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.strategyCode} ({d.stage})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ts-btn ts-btn-primary ts-btn-sm"
                disabled={shadowBusy}
                onClick={() => void handlePlaceShadowOrder()}
              >
                {shadowBusy ? 'Routing…' : 'Place Shadow Order'}
              </button>
              {liveStatus?.executionMode !== 'SHADOW' && liveStatus?.liveBrokerConfigured && (
                <button
                  type="button"
                  className="ts-btn ts-btn-danger ts-btn-sm"
                  disabled={shadowBusy}
                  onClick={() => void handlePlaceLiveBrokerOrder()}
                >
                  {liveStatus.executionMode === 'CANARY' ? 'Route Canary (10%)' : 'Route Live Kite'}
                </button>
              )}
              {liveStatus?.executionMode !== 'LIVE' && (
                <button
                  type="button"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  disabled={shadowBusy}
                  onClick={() => void handleSeedQuote()}
                >
                  Seed L1 Tick
                </button>
              )}
            </div>
          </div>
        )}

        {(liveStatus?.quotes.length ?? 0) > 0 && (
          <div className="ts-table-container" style={{ marginBottom: 14 }}>
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Instrument</th>
                  <th style={{ textAlign: 'right' }}>Bid</th>
                  <th style={{ textAlign: 'right' }}>Ask</th>
                  <th style={{ textAlign: 'right' }}>LTP</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {liveStatus!.quotes.map((q) => (
                  <tr key={q.instrumentId}>
                    <td className="tabular-nums">{q.instrumentId.slice(0, 8)}</td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {q.bidPrice} ({q.bidSize})
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {q.askPrice} ({q.askSize})
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {q.lastPrice}
                    </td>
                    <td className="tabular-nums">{q.timestamp.slice(11, 19)}Z</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(liveStatus?.recentShadowOrders.length ?? 0) > 0 && (
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th style={{ textAlign: 'right' }}>Qty</th>
                  <th style={{ textAlign: 'right' }}>Arrival</th>
                  <th style={{ textAlign: 'right' }}>Shadow Fill</th>
                  <th style={{ textAlign: 'right' }}>Slippage</th>
                  <th style={{ textAlign: 'right' }}>Shortfall</th>
                </tr>
              </thead>
              <tbody>
                {liveStatus!.recentShadowOrders.map((o) => (
                  <tr key={o.shadowOrderId}>
                    <td>{o.strategyCode}</td>
                    <td>{o.symbol}</td>
                    <td>{o.side}</td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {o.quantity}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {o.arrivalPrice}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {o.simulatedFillPrice}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {o.slippageBps} bps
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {formatInr(o.implementationShortfall)}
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

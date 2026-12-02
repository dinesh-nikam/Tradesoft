import { useCallback, useEffect, useMemo, useState } from 'react';
import type { OrderSide, OrderType, ProductType } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { SectionCard } from '../agents/agent-ui.tsx';
import {
  getFoOptionChain,
  placeFoBasket,
  type FoBasketLegPayload,
  type FoBasketResponse,
  type OptionChainLeg,
  type OptionChainRow,
  type OptionChainSnapshot,
} from './api.ts';

interface BasketLegDraft {
  readonly key: string;
  readonly instrumentId: string;
  readonly symbol: string;
  readonly strikePrice: string;
  readonly optionType: 'C' | 'P';
  readonly side: OrderSide;
  readonly lotSize: number;
  readonly lots: number;
  readonly orderType: OrderType;
  readonly productType: ProductType;
  readonly limitPrice: string;
  readonly referenceLtp: string;
}

const PRESETS: ReadonlyArray<{ id: 'bull_call' | 'bear_put' | 'straddle' | 'iron_condor'; label: string }> = [
  { id: 'bull_call', label: 'Bull Call Spread' },
  { id: 'bear_put', label: 'Bear Put Spread' },
  { id: 'straddle', label: 'Long Straddle' },
  { id: 'iron_condor', label: 'Iron Condor' },
];

function toMicrosBigInt(value: string): bigint | null {
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const neg = trimmed.startsWith('-');
  const unsigned = neg ? trimmed.slice(1) : trimmed;
  const [intPart = '0', decPart = ''] = unsigned.split('.');
  const paddedDec = decPart.slice(0, 6).padEnd(6, '0');
  const raw = BigInt(`${intPart}${paddedDec}`);
  return neg ? -raw : raw;
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function formatPrice(value: string | null | undefined): string {
  if (!value) return '—';
  const [intPart = '0', decPart = '00'] = value.split('.');
  return `${intPart}.${decPart.slice(0, 2).padEnd(2, '0')}`;
}

function formatOi(value: string | null | undefined): string {
  if (!value) return '—';
  const [intPart = '0'] = value.split('.');
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function defaultLegPrice(leg: OptionChainLeg, side: OrderSide): string {
  if (side === 'BUY' && leg.askPrice) return leg.askPrice;
  if (side === 'SELL' && leg.bidPrice) return leg.bidPrice;
  return leg.midPrice ?? leg.ltp ?? '1.00';
}

function buildDraftLeg(
  leg: OptionChainLeg,
  strikePrice: string,
  optionType: 'C' | 'P',
  side: OrderSide,
  lots = 1,
): BasketLegDraft {
  const price = defaultLegPrice(leg, side);
  return {
    key: `${leg.instrumentId}-${side}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    instrumentId: leg.instrumentId,
    symbol: leg.symbol,
    strikePrice,
    optionType,
    side,
    lotSize: Math.max(1, leg.lotSize),
    lots: Math.max(1, lots),
    orderType: 'LIMIT',
    productType: 'MIS',
    limitPrice: price,
    referenceLtp: leg.ltp ?? leg.midPrice ?? price,
  };
}

function findAtmIndex(rows: readonly OptionChainRow[], spotPrice: string | null): number {
  if (rows.length === 0) return -1;
  const spotMicros = spotPrice ? toMicrosBigInt(spotPrice) : null;
  if (spotMicros === null) return Math.floor(rows.length / 2);

  let bestIndex = 0;
  let bestDistance: bigint | null = null;
  rows.forEach((row, index) => {
    const strikeMicros = toMicrosBigInt(row.strikePrice);
    if (strikeMicros === null) return;
    const dist = absBigInt(strikeMicros - spotMicros);
    if (bestDistance === null || dist < bestDistance) {
      bestDistance = dist;
      bestIndex = index;
    }
  });
  return bestIndex;
}

export function FoDesk({ api, perms }: { api: Api; perms: ReadonlySet<string> }) {
  const canWrite = perms.has('execution:write');
  const [selectedUnderlying, setSelectedUnderlying] = useState<string>('');
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [riskFreeRatePct, setRiskFreeRatePct] = useState<string>('6.50');
  const [snapshot, setSnapshot] = useState<OptionChainSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [legs, setLegs] = useState<BasketLegDraft[]>([]);
  const [strategyId, setStrategyId] = useState<string>('FO-SPREAD-DESK');
  const [submittingMode, setSubmittingMode] = useState<'SHADOW' | 'LIVE' | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [lastBasket, setLastBasket] = useState<FoBasketResponse | null>(null);

  const loadOptionChain = useCallback(
    async (underlying?: string, expiryDate?: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await getFoOptionChain(api, {
          ...(underlying ? { underlying } : {}),
          ...(expiryDate ? { expiryDate } : {}),
          riskFreeRatePct,
        });
        setSnapshot(res);
        if (res.underlying && res.underlying !== selectedUnderlying) {
          setSelectedUnderlying(res.underlying);
        }
        if (res.expiryDate && res.expiryDate !== selectedExpiry) {
          setSelectedExpiry(res.expiryDate);
        }
      } catch (err) {
        setError(problemMessage(err, 'Unable to load live F&O option chain.'));
      } finally {
        setLoading(false);
      }
    },
    [api, riskFreeRatePct, selectedExpiry, selectedUnderlying],
  );

  useEffect(() => {
    void loadOptionChain();
  }, [loadOptionChain]);

  const rows = useMemo(() => snapshot?.rows ?? [], [snapshot]);
  const atmIndex = useMemo(
    () => findAtmIndex(rows, snapshot?.spotPrice ?? null),
    [rows, snapshot?.spotPrice],
  );

  // Display BUY wings before SELL legs matching MultiLegExecutionRouter protection order.
  const orderedLegs = useMemo(() => {
    const buys = legs.filter((l) => l.side === 'BUY');
    const sells = legs.filter((l) => l.side === 'SELL');
    return [...buys, ...sells];
  }, [legs]);

  const addSingleLeg = (leg: OptionChainLeg, strikePrice: string, optionType: 'C' | 'P', side: OrderSide) => {
    setActionMessage(null);
    setLegs((prev) => [...prev, buildDraftLeg(leg, strikePrice, optionType, side, 1)]);
  };

  const applyPreset = (preset: 'bull_call' | 'bear_put' | 'straddle' | 'iron_condor') => {
    if (rows.length === 0 || atmIndex < 0) {
      setActionMessage({
        kind: 'err',
        text: 'Load option chain strikes before building a multi-leg spread.',
      });
      return;
    }

    const rowAt = (idx: number): OptionChainRow | undefined =>
      rows[Math.min(rows.length - 1, Math.max(0, idx))];
    const nextLegs: BasketLegDraft[] = [];

    if (preset === 'bull_call') {
      const longRow = rowAt(atmIndex);
      const shortRow = rowAt(atmIndex + 2);
      if (longRow?.call) nextLegs.push(buildDraftLeg(longRow.call, longRow.strikePrice, 'C', 'BUY'));
      if (shortRow?.call && shortRow.strikePrice !== longRow?.strikePrice) {
        nextLegs.push(buildDraftLeg(shortRow.call, shortRow.strikePrice, 'C', 'SELL'));
      }
    } else if (preset === 'bear_put') {
      const longRow = rowAt(atmIndex);
      const shortRow = rowAt(atmIndex - 2);
      if (longRow?.put) nextLegs.push(buildDraftLeg(longRow.put, longRow.strikePrice, 'P', 'BUY'));
      if (shortRow?.put && shortRow.strikePrice !== longRow?.strikePrice) {
        nextLegs.push(buildDraftLeg(shortRow.put, shortRow.strikePrice, 'P', 'SELL'));
      }
    } else if (preset === 'straddle') {
      const atmRow = rowAt(atmIndex);
      if (atmRow?.call) nextLegs.push(buildDraftLeg(atmRow.call, atmRow.strikePrice, 'C', 'BUY'));
      if (atmRow?.put) nextLegs.push(buildDraftLeg(atmRow.put, atmRow.strikePrice, 'P', 'BUY'));
    } else {
      const longPutWing = rowAt(atmIndex - 3);
      const shortPut = rowAt(atmIndex - 1);
      const shortCall = rowAt(atmIndex + 1);
      const longCallWing = rowAt(atmIndex + 3);
      if (longPutWing?.put)
        nextLegs.push(buildDraftLeg(longPutWing.put, longPutWing.strikePrice, 'P', 'BUY'));
      if (longCallWing?.call)
        nextLegs.push(buildDraftLeg(longCallWing.call, longCallWing.strikePrice, 'C', 'BUY'));
      if (shortPut?.put) nextLegs.push(buildDraftLeg(shortPut.put, shortPut.strikePrice, 'P', 'SELL'));
      if (shortCall?.call) nextLegs.push(buildDraftLeg(shortCall.call, shortCall.strikePrice, 'C', 'SELL'));
    }

    if (nextLegs.length === 0) {
      setActionMessage({ kind: 'err', text: 'Selected strikes are missing Call or Put contracts.' });
      return;
    }

    setActionMessage({
      kind: 'ok',
      text: `Loaded ${nextLegs.length}-leg spread (protective BUY wings first).`,
    });
    setLegs(nextLegs);
  };

  const updateLeg = (key: string, patch: Partial<BasketLegDraft>) => {
    setLegs((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  };

  const removeLeg = (key: string) => {
    setLegs((prev) => prev.filter((item) => item.key !== key));
  };

  const submitBasket = async (mode: 'SHADOW' | 'LIVE') => {
    if (!canWrite || orderedLegs.length === 0) return;
    setSubmittingMode(mode);
    setActionMessage(null);
    try {
      const payloadLegs: FoBasketLegPayload[] = orderedLegs.map((leg) => ({
        instrumentId: leg.instrumentId,
        exchange: 'NFO',
        side: leg.side,
        orderType: leg.orderType,
        productType: leg.productType,
        quantity: String(leg.lots * leg.lotSize),
        ...(leg.orderType === 'LIMIT' ? { limitPrice: leg.limitPrice } : {}),
        referenceLtp: leg.referenceLtp,
      }));
      const res = await placeFoBasket(api, {
        mode,
        ...(strategyId.trim() ? { strategyId: strategyId.trim() } : {}),
        legs: payloadLegs,
      });
      setLastBasket(res);
      setActionMessage({
        kind: 'ok',
        text: `${mode} basket ${res.basket.basketId} completed with status ${res.basket.status}.`,
      });
    } catch (err) {
      setActionMessage({ kind: 'err', text: problemMessage(err, 'Multi-leg basket routing failed.') });
    } finally {
      setSubmittingMode(null);
    }
  };

  const executionMode = snapshot?.executionMode ?? 'SHADOW';

  return (
    <div className="ts-page">
      <PageHeader
        title="F&amp;O &amp; Option Chain"
        subtitle="Live NFO option-chain ladder (OI, IV, Black-Scholes Greeks, L1 bid/ask spreads) wired into protective MultiLegExecutionRouter baskets."
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span className={`ts-badge ${executionMode === 'SHADOW' ? 'ts-badge-neutral' : 'ts-badge-warn'}`}>
              OMS {executionMode}
            </span>
            <select
              aria-label="Underlying symbol"
              className="ts-select"
              value={selectedUnderlying}
              onChange={(e) => {
                const nextSym = e.target.value;
                setSelectedUnderlying(nextSym);
                setSelectedExpiry('');
                void loadOptionChain(nextSym, undefined);
              }}
            >
              {(snapshot?.availableUnderlyings ?? []).length === 0 ? (
                <option value="">No NFO underlyings</option>
              ) : (
                snapshot!.availableUnderlyings.map((u) => (
                  <option key={u.underlyingId} value={u.symbol}>
                    {u.symbol}
                  </option>
                ))
              )}
            </select>
            <select
              aria-label="Expiry date"
              className="ts-select"
              value={selectedExpiry}
              onChange={(e) => {
                const nextExp = e.target.value;
                setSelectedExpiry(nextExp);
                void loadOptionChain(selectedUnderlying || undefined, nextExp || undefined);
              }}
            >
              {(snapshot?.availableExpiries ?? []).length === 0 ? (
                <option value="">Nearest Expiry</option>
              ) : (
                snapshot!.availableExpiries.map((exp) => (
                  <option key={exp} value={exp}>
                    {exp}
                  </option>
                ))
              )}
            </select>
            <input
              aria-label="Risk-free rate percent"
              className="ts-input"
              style={{ width: 84 }}
              value={riskFreeRatePct}
              onChange={(e) => setRiskFreeRatePct(e.target.value)}
              placeholder="6.50"
              title="Risk-free rate % for Black-Scholes IV/Greeks"
            />
            <button
              type="button"
              className="ts-btn ts-btn-secondary"
              onClick={() =>
                void loadOptionChain(selectedUnderlying || undefined, selectedExpiry || undefined)
              }
              disabled={loading}
            >
              <IconRefresh /> Refresh
            </button>
          </div>
        }
      />

      {error ? (
        <ErrorState
          message={error}
          onRetry={() => void loadOptionChain(selectedUnderlying || undefined, selectedExpiry || undefined)}
        />
      ) : null}

      <div className="ts-grid-4">
        <MetricCard
          label="Spot Price"
          value={snapshot?.spotPrice ? `₹${formatPrice(snapshot.spotPrice)}` : '—'}
          detail={snapshot?.underlying ?? 'NFO Underlying'}
        />
        <MetricCard label="PCR (OI)" value={snapshot?.pcrOi ?? '—'} detail="Total Put OI / Call OI" />
        <MetricCard
          label="Max Pain Strike"
          value={snapshot?.maxPainStrike ? formatPrice(snapshot.maxPainStrike) : '—'}
          detail="Minimum expiry intrinsic payout"
        />
        <MetricCard
          label="Basket Legs"
          value={String(orderedLegs.length)}
          detail="Protective BUY wings routed first"
        />
      </div>

      <SectionCard
        title="One-Click Multi-Leg Spread Builder"
        subtitle="Construct multi-leg NFO option spreads around ATM; protective BUY legs route before short SELL legs with 250ms emergency unwind."
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={() => applyPreset(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        }
      >
        {actionMessage ? (
          <div
            className="ts-card"
            style={{
              marginBottom: 12,
              padding: '8px 12px',
              borderColor:
                actionMessage.kind === 'err' ? 'var(--ts-red, #e5484d)' : 'var(--ts-green, #30a46c)',
            }}
          >
            {actionMessage.text}
          </div>
        ) : null}

        {orderedLegs.length === 0 ? (
          <EmptyState
            title="No legs in spread basket"
            detail="Choose a one-click preset above or click [+B] / [+S] on any Call or Put strike in the option-chain ladder."
          />
        ) : (
          <div>
            <div style={{ overflowX: 'auto' }}>
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Contract</th>
                    <th>Side</th>
                    <th>Lots</th>
                    <th>Qty</th>
                    <th>Type</th>
                    <th>Product</th>
                    <th>Limit ₹</th>
                    <th>Ref LTP</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {orderedLegs.map((leg, idx) => (
                    <tr key={leg.key}>
                      <td>{idx + 1}</td>
                      <td>
                        <strong>{leg.symbol}</strong>{' '}
                        <span className="ts-muted">
                          ({formatPrice(leg.strikePrice)} {leg.optionType === 'C' ? 'CE' : 'PE'})
                        </span>
                      </td>
                      <td>
                        <span className={`ts-badge ${leg.side === 'BUY' ? 'ts-badge-ok' : 'ts-badge-warn'}`}>
                          {leg.side}
                        </span>
                      </td>
                      <td>
                        <input
                          type="number"
                          min={1}
                          className="ts-input"
                          style={{ width: 68 }}
                          value={leg.lots}
                          onChange={(e) =>
                            updateLeg(leg.key, {
                              lots: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                            })
                          }
                        />
                      </td>
                      <td>{leg.lots * leg.lotSize}</td>
                      <td>
                        <select
                          className="ts-select"
                          value={leg.orderType}
                          onChange={(e) => updateLeg(leg.key, { orderType: e.target.value as OrderType })}
                        >
                          <option value="LIMIT">LIMIT</option>
                          <option value="MARKET">MARKET</option>
                        </select>
                      </td>
                      <td>
                        <select
                          className="ts-select"
                          value={leg.productType}
                          onChange={(e) => updateLeg(leg.key, { productType: e.target.value as ProductType })}
                        >
                          <option value="MIS">MIS</option>
                          <option value="NRML">NRML</option>
                        </select>
                      </td>
                      <td>
                        <input
                          className="ts-input"
                          style={{ width: 92 }}
                          disabled={leg.orderType !== 'LIMIT'}
                          value={leg.limitPrice}
                          onChange={(e) => updateLeg(leg.key, { limitPrice: e.target.value })}
                        />
                      </td>
                      <td>{formatPrice(leg.referenceLtp)}</td>
                      <td>
                        <button
                          type="button"
                          className="ts-btn ts-btn-secondary ts-btn-sm"
                          onClick={() => removeLeg(leg.key)}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12, alignItems: 'center' }}>
              <input
                aria-label="Strategy ID"
                className="ts-input"
                style={{ width: 200 }}
                value={strategyId}
                onChange={(e) => setStrategyId(e.target.value)}
                placeholder="Strategy ID"
              />
              <button type="button" className="ts-btn ts-btn-secondary" onClick={() => setLegs([])}>
                Clear Basket
              </button>
              <button
                type="button"
                className="ts-btn ts-btn-primary"
                disabled={!canWrite || submittingMode !== null}
                onClick={() => void submitBasket('SHADOW')}
              >
                {submittingMode === 'SHADOW' ? 'Routing Shadow...' : 'Execute Shadow Basket'}
              </button>
              <button
                type="button"
                className="ts-btn ts-btn-secondary"
                disabled={!canWrite || executionMode === 'SHADOW' || submittingMode !== null}
                title={
                  executionMode === 'SHADOW'
                    ? 'Promote OMS_EXECUTION_MODE to CANARY or LIVE to route live capital'
                    : 'Route basket through KiteConnectBrokerAdapter'
                }
                onClick={() => void submitBasket('LIVE')}
              >
                {submittingMode === 'LIVE' ? 'Routing Live...' : 'Execute Live Basket'}
              </button>
            </div>
          </div>
        )}

        {lastBasket ? (
          <div className="ts-card" style={{ marginTop: 12, padding: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <strong>Basket {lastBasket.basket.basketId}</strong>
              <span className={`ts-badge ${lastBasket.basket.ok ? 'ts-badge-ok' : 'ts-badge-warn'}`}>
                {lastBasket.basket.status}
              </span>
              <span className="ts-muted">Route: {lastBasket.routeMode}</span>
              {lastBasket.basket.hedgeRecoveryMs !== undefined ? (
                <span className="ts-muted">Hedge Latency: {lastBasket.basket.hedgeRecoveryMs}ms</span>
              ) : null}
            </div>
          </div>
        ) : null}
      </SectionCard>

      <SectionCard
        title={`Option-Chain Ladder${snapshot?.underlying ? ` — ${snapshot.underlying}` : ''}${snapshot?.expiryDate ? ` (${snapshot.expiryDate})` : ''}`}
        subtitle="Calls on left, Strikes centered (ATM highlighted), Puts on right. IV & Greeks computed from live L1 bid/ask mid."
      >
        {loading && !snapshot ? (
          <SkeletonRows rows={6} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No active NFO option strikes found"
            detail="Ingest or seed active NFO OPTION contracts in ref.instrument and stream live quotes to populate the ladder."
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="ts-table">
              <thead>
                <tr>
                  <th>CE Legs</th>
                  <th>CE OI</th>
                  <th>CE IV%</th>
                  <th>CE Δ</th>
                  <th>CE Θ/d</th>
                  <th>CE Bid / Ask (Spr)</th>
                  <th>CE LTP</th>
                  <th>Strike</th>
                  <th>PE LTP</th>
                  <th>PE Bid / Ask (Spr)</th>
                  <th>PE Θ/d</th>
                  <th>PE Δ</th>
                  <th>PE IV%</th>
                  <th>PE OI</th>
                  <th>PE Legs</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => {
                  const isAtm = idx === atmIndex;
                  const ce = row.call;
                  const pe = row.put;
                  return (
                    <tr
                      key={row.strikePrice}
                      style={isAtm ? { backgroundColor: 'rgba(59, 130, 246, 0.12)' } : undefined}
                    >
                      <td>
                        {ce ? (
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              onClick={() => addSingleLeg(ce, row.strikePrice, 'C', 'BUY')}
                            >
                              +B
                            </button>
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              onClick={() => addSingleLeg(ce, row.strikePrice, 'C', 'SELL')}
                            >
                              +S
                            </button>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{formatOi(ce?.openInterest)}</td>
                      <td>{ce?.ivPct ? `${ce.ivPct}%` : '—'}</td>
                      <td>{ce?.delta ?? '—'}</td>
                      <td>{ce?.thetaPerDay ?? '—'}</td>
                      <td>
                        {ce?.bidPrice && ce?.askPrice
                          ? `${formatPrice(ce.bidPrice)} / ${formatPrice(ce.askPrice)} (${ce.bidAskSpread ?? '—'})`
                          : '—'}
                      </td>
                      <td>{formatPrice(ce?.ltp)}</td>
                      <td>
                        <strong>{formatPrice(row.strikePrice)}</strong>
                        {isAtm ? (
                          <span className="ts-badge ts-badge-neutral" style={{ marginLeft: 4 }}>
                            ATM
                          </span>
                        ) : null}
                      </td>
                      <td>{formatPrice(pe?.ltp)}</td>
                      <td>
                        {pe?.bidPrice && pe?.askPrice
                          ? `${formatPrice(pe.bidPrice)} / ${formatPrice(pe.askPrice)} (${pe.bidAskSpread ?? '—'})`
                          : '—'}
                      </td>
                      <td>{pe?.thetaPerDay ?? '—'}</td>
                      <td>{pe?.delta ?? '—'}</td>
                      <td>{pe?.ivPct ? `${pe.ivPct}%` : '—'}</td>
                      <td>{formatOi(pe?.openInterest)}</td>
                      <td>
                        {pe ? (
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              onClick={() => addSingleLeg(pe, row.strikePrice, 'P', 'BUY')}
                            >
                              +B
                            </button>
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              onClick={() => addSingleLeg(pe, row.strikePrice, 'P', 'SELL')}
                            >
                              +S
                            </button>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

import { useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';

interface PivotSet {
  method: 'CLASSIC' | 'FIBONACCI' | 'CAMARILLA';
  pivot: string;
  r1: string;
  r2: string;
  r3: string;
  s1: string;
  s2: string;
  s3: string;
}

interface SwingZone {
  kind: 'SUPPORT' | 'RESISTANCE';
  price: string;
  low: string;
  high: string;
  touches: number;
  lastSessionDate: string;
}

interface SizePlan {
  direction: 'LONG' | 'SHORT';
  units: number;
  notional: string;
  riskAmount: string;
  stopDistance: string;
  targetDistance: string | null;
  rewardRiskRatio: string | null;
}

interface LevelsResponse {
  instrumentId: string;
  symbol: string;
  timeframe: string;
  sessionDate: string;
  close: string;
  atr: string | null;
  atrMultiple: string;
  pivots: PivotSet[];
  support: SwingZone[];
  resistance: SwingZone[];
  bias: 'LONG' | 'SHORT' | 'NEUTRAL';
  sizePlan: SizePlan | null;
  notes: string[];
}

const inr = (value: string) =>
  `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Levels({ api }: { api: Api }) {
  const [instrument, setInstrument] = useState('');
  const [capital, setCapital] = useState('100000');
  const [riskPct, setRiskPct] = useState('1');
  const [atrMultiple, setAtrMultiple] = useState('1.5');
  const [targetMultiple, setTargetMultiple] = useState('2');
  const [timeframe, setTimeframe] = useState('1D');
  const [plan, setPlan] = useState<LevelsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (!instrument.trim()) {
      setError('Enter an instrument id or symbol.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ timeframe, atrMultiple, targetMultiple });
      if (capital.trim()) query.set('capital', capital.trim());
      if (riskPct.trim()) query.set('riskPct', riskPct.trim());
      const res = await api.request<LevelsResponse>(
        'GET',
        `/instruments/${encodeURIComponent(instrument.trim())}/levels?${query.toString()}`,
      );
      setPlan(res);
    } catch (e) {
      setError(problemMessage(e, 'Could not compute a levels plan'));
      setPlan(null);
    } finally {
      setLoading(false);
    }
  }

  const biasTone =
    plan?.bias === 'LONG'
      ? 'var(--ts-success)'
      : plan?.bias === 'SHORT'
        ? 'var(--ts-danger)'
        : 'var(--ts-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 className="ts-section-heading" style={{ marginBottom: 6 }}>
          Levels &amp; Position Sizing
        </h2>
        <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
          Pivot points, fractal support/resistance zones and a risk-based position size, all computed from
          stored end-of-day bars. Informational only — not investment advice.
        </p>
      </div>

      <section className="ts-card" aria-labelledby="levels-form-heading">
        <div className="ts-card-header">
          <h3 className="ts-card-title" id="levels-form-heading">
            Instrument &amp; Risk Inputs
          </h3>
          <div className="ts-card-subtitle">Leave capital or risk empty to skip position sizing.</div>
        </div>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}
        >
          <div>
            <label className="ts-label" htmlFor="levels-instrument">
              Instrument id or symbol
            </label>
            <input
              className="ts-input"
              id="levels-instrument"
              value={instrument}
              onChange={(e) => setInstrument(e.target.value)}
              placeholder="RELIANCE"
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="levels-timeframe">
              Timeframe
            </label>
            <input
              className="ts-input"
              id="levels-timeframe"
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value)}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="levels-capital">
              Capital (₹)
            </label>
            <input
              className="ts-input"
              id="levels-capital"
              value={capital}
              onChange={(e) => setCapital(e.target.value)}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="levels-risk">
              Risk per trade (%)
            </label>
            <input
              className="ts-input"
              id="levels-risk"
              value={riskPct}
              onChange={(e) => setRiskPct(e.target.value)}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="levels-atr">
              ATR stop multiple
            </label>
            <input
              className="ts-input"
              id="levels-atr"
              value={atrMultiple}
              onChange={(e) => setAtrMultiple(e.target.value)}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="levels-target">
              Target multiple (R)
            </label>
            <input
              className="ts-input"
              id="levels-target"
              value={targetMultiple}
              onChange={(e) => setTargetMultiple(e.target.value)}
            />
          </div>
        </div>
        <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            className="ts-btn ts-btn-primary"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? 'Computing…' : 'Compute plan'}
          </button>
          {error && (
            <span role="alert" style={{ color: 'var(--ts-danger)', fontSize: 12 }}>
              {error}
            </span>
          )}
        </div>
      </section>

      {plan && (
        <>
          <section className="ts-card">
            <div className="ts-card-header">
              <h3 className="ts-card-title">
                {plan.symbol} · {plan.sessionDate}
              </h3>
              <div className="ts-card-subtitle">
                {plan.timeframe} · close {inr(plan.close)} · ATR {plan.atr ? inr(plan.atr) : 'n/a'} ·{' '}
                <span style={{ color: biasTone, fontWeight: 600 }}>{plan.bias}</span>
              </div>
            </div>
            {plan.notes.length > 0 && (
              <ul
                style={{
                  margin: '8px 0 0',
                  paddingLeft: 18,
                  color: 'var(--ts-text-secondary)',
                  fontSize: 12,
                }}
              >
                {plan.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
          </section>

          <section className="ts-card">
            <div className="ts-card-header">
              <h3 className="ts-card-title">Pivot Points</h3>
              <div className="ts-card-subtitle">Computed from the previous completed bar.</div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>S3</th>
                    <th>S2</th>
                    <th>S1</th>
                    <th>Pivot</th>
                    <th>R1</th>
                    <th>R2</th>
                    <th>R3</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.pivots.map((set) => (
                    <tr key={set.method}>
                      <td>{set.method}</td>
                      <td className="tabular-nums">{set.s3}</td>
                      <td className="tabular-nums">{set.s2}</td>
                      <td className="tabular-nums">{set.s1}</td>
                      <td className="tabular-nums" style={{ fontWeight: 600 }}>
                        {set.pivot}
                      </td>
                      <td className="tabular-nums">{set.r1}</td>
                      <td className="tabular-nums">{set.r2}</td>
                      <td className="tabular-nums">{set.r3}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}
          >
            {(['support', 'resistance'] as const).map((side) => (
              <section className="ts-card" key={side}>
                <div className="ts-card-header">
                  <h3 className="ts-card-title">{side === 'support' ? 'Support' : 'Resistance'}</h3>
                  <div className="ts-card-subtitle">Nearest clustered swing zones.</div>
                </div>
                {plan[side].length === 0 ? (
                  <p style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>
                    No confirmed swing zone on this side.
                  </p>
                ) : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                    {plan[side].map((zone) => (
                      <li
                        key={`${zone.kind}-${zone.price}`}
                        style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}
                      >
                        <span className="tabular-nums" style={{ fontWeight: 600 }}>
                          {zone.price}
                        </span>
                        <span style={{ color: 'var(--ts-text-tertiary)', fontSize: 12 }}>
                          band {zone.low}–{zone.high} · {zone.touches} touch{zone.touches === 1 ? '' : 'es'} ·{' '}
                          {zone.lastSessionDate}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>

          <section className="ts-card">
            <div className="ts-card-header">
              <h3 className="ts-card-title">Position Size</h3>
              <div className="ts-card-subtitle">
                Stop distance is {plan.atrMultiple}× ATR; the target uses the configured multiple.
              </div>
            </div>
            {plan.sizePlan === null ? (
              <p style={{ fontSize: 13, color: 'var(--ts-text-secondary)' }}>
                No sizing plan: supply capital and risk, and have a directional bias.
              </p>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                  gap: 14,
                }}
              >
                {[
                  ['Direction', plan.sizePlan.direction],
                  ['Units', String(plan.sizePlan.units)],
                  ['Notional', inr(plan.sizePlan.notional)],
                  ['Risk budget', inr(plan.sizePlan.riskAmount)],
                  ['Stop distance', plan.sizePlan.stopDistance],
                  ['Target distance', plan.sizePlan.targetDistance ?? '—'],
                  ['Reward / risk', plan.sizePlan.rewardRiskRatio ?? '—'],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div className="ts-label">{label}</div>
                    <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 650 }}>
                      {value}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

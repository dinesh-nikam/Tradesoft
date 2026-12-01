import { useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';

export function Tools({ api }: { api: Api }) {
  const [sipResult, setSipResult] = useState<Record<string, unknown> | null>(null);
  const [sipLoading, setSipLoading] = useState(false);
  const [sipError, setSipError] = useState<string | null>(null);

  const [sentimentResult, setSentimentResult] = useState<Record<string, unknown> | null>(null);
  const [sentimentLoading, setSentimentLoading] = useState(false);
  const [sentimentError, setSentimentError] = useState<string | null>(null);

  const [sipForm, setSipForm] = useState({
    monthlyAmount: '10000',
    annualReturnPct: '12',
    durationMonths: '120',
    annualStepUpPct: '10',
  });

  const [sentimentForm, setSentimentForm] = useState({
    title: '',
    body: '',
  });

  async function handleSip() {
    setSipLoading(true);
    setSipError(null);
    try {
      const res = await api.request<Record<string, unknown>>('POST', '/tools/sip', {
        monthlyAmount: sipForm.monthlyAmount,
        annualReturnPct: sipForm.annualReturnPct,
        durationMonths: Number(sipForm.durationMonths),
        ...(sipForm.annualStepUpPct ? { annualStepUpPct: sipForm.annualStepUpPct } : {}),
      });
      setSipResult(res);
    } catch (e) {
      setSipError(problemMessage(e, 'SIP calculation failed'));
    } finally {
      setSipLoading(false);
    }
  }

  async function handleSentiment() {
    setSentimentLoading(true);
    setSentimentError(null);
    try {
      const res = await api.request<Record<string, unknown>>('POST', '/tools/sentiment', {
        title: sentimentForm.title,
        ...(sentimentForm.body ? { body: sentimentForm.body } : {}),
      });
      setSentimentResult(res);
    } catch (e) {
      setSentimentError(problemMessage(e, 'Sentiment analysis failed'));
    } finally {
      setSentimentLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, padding: 20 }}>
      <h2 className="ts-section-heading">Financial Tools</h2>
      <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
        Calculators and analysis tools. SIP and mutual fund calculations are estimates based on assumed
        returns — actual results will vary. News sentiment is keyword-based, not AI.
      </p>

      {/* SIP Calculator */}
      <section className="ts-card" aria-labelledby="sip-heading">
        <div className="ts-card-header">
          <h3 className="ts-card-title" id="sip-heading">
            SIP Calculator
          </h3>
          <div className="ts-card-subtitle">
            Systematic Investment Plan — estimate future value with optional annual step-up.
          </div>
        </div>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}
        >
          <div>
            <label className="ts-label" htmlFor="sip-amount">
              Monthly Amount (₹)
            </label>
            <input
              className="ts-input"
              id="sip-amount"
              type="text"
              value={sipForm.monthlyAmount}
              onChange={(e) => setSipForm((f) => ({ ...f, monthlyAmount: e.target.value }))}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="sip-return">
              Expected Annual Return (%)
            </label>
            <input
              className="ts-input"
              id="sip-return"
              type="text"
              value={sipForm.annualReturnPct}
              onChange={(e) => setSipForm((f) => ({ ...f, annualReturnPct: e.target.value }))}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="sip-months">
              Duration (months)
            </label>
            <input
              className="ts-input"
              id="sip-months"
              type="text"
              value={sipForm.durationMonths}
              onChange={(e) => setSipForm((f) => ({ ...f, durationMonths: e.target.value }))}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="sip-stepup">
              Annual Step-Up (%)
            </label>
            <input
              className="ts-input"
              id="sip-stepup"
              type="text"
              value={sipForm.annualStepUpPct}
              onChange={(e) => setSipForm((f) => ({ ...f, annualStepUpPct: e.target.value }))}
            />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button className="ts-btn ts-btn-primary" onClick={handleSip} disabled={sipLoading}>
            {sipLoading ? 'Calculating...' : 'Calculate SIP'}
          </button>
        </div>
        {sipError && (
          <p className="ts-alert ts-alert-error" role="alert" style={{ marginTop: 12 }}>
            {sipError}
          </p>
        )}
        {sipResult && (
          <div
            style={{
              marginTop: 16,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: 12,
            }}
          >
            <div className="ts-metric-card">
              <span className="ts-metric-label">Total Invested</span>
              <span className="ts-metric-value">₹{String(sipResult.totalInvested)}</span>
            </div>
            <div className="ts-metric-card">
              <span className="ts-metric-label">Estimated Value</span>
              <span className="ts-metric-value">₹{String(sipResult.estimatedValue)}</span>
            </div>
            <div className="ts-metric-card">
              <span className="ts-metric-label">Estimated Returns</span>
              <span className="ts-metric-value">₹{String(sipResult.estimatedReturns)}</span>
            </div>
            <div className="ts-metric-card">
              <span className="ts-metric-label">Absolute Return</span>
              <span className="ts-metric-value">{String(sipResult.absoluteReturnPct)}%</span>
            </div>
          </div>
        )}
      </section>

      {/* News Sentiment Analyzer */}
      <section className="ts-card" aria-labelledby="sentiment-heading">
        <div className="ts-card-header">
          <h3 className="ts-card-title" id="sentiment-heading">
            News Sentiment Analyzer
          </h3>
          <div className="ts-card-subtitle">
            Keyword-based sentiment analysis. Not AI — cannot understand context or sarcasm.
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="ts-label" htmlFor="sentiment-title">
              Headline / Title
            </label>
            <input
              className="ts-input"
              id="sentiment-title"
              value={sentimentForm.title}
              onChange={(e) => setSentimentForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="Enter a news headline..."
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="sentiment-body">
              Article Body (optional)
            </label>
            <textarea
              className="ts-textarea"
              id="sentiment-body"
              value={sentimentForm.body}
              onChange={(e) => setSentimentForm((f) => ({ ...f, body: e.target.value }))}
              rows={4}
              placeholder="Paste article text for deeper analysis..."
            />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button
            className="ts-btn ts-btn-primary"
            onClick={handleSentiment}
            disabled={sentimentLoading || !sentimentForm.title.trim()}
          >
            {sentimentLoading ? 'Analyzing...' : 'Analyze Sentiment'}
          </button>
        </div>
        {sentimentError && (
          <p className="ts-alert ts-alert-error" role="alert" style={{ marginTop: 12 }}>
            {sentimentError}
          </p>
        )}
        {sentimentResult && (
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
              <span
                className={`ts-badge ${
                  sentimentResult.label === 'bullish'
                    ? 'ts-badge-success'
                    : sentimentResult.label === 'bearish'
                      ? 'ts-badge-danger'
                      : 'ts-badge-neutral'
                }`}
                style={{ fontSize: 14, padding: '4px 12px' }}
              >
                {String(sentimentResult.label).toUpperCase()}
              </span>
              <span className="ts-num" style={{ fontSize: 16 }}>
                Score: {String(sentimentResult.score)}
              </span>
              <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
                Confidence: {String(sentimentResult.confidence)}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span className="ts-label-tech" style={{ color: 'var(--ts-bullish-text)' }}>
                  Positive keywords ({String(sentimentResult.positiveCount)})
                </span>
                <p style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
                  {(sentimentResult.matchedPositive as string[])?.join(', ') || 'None'}
                </p>
              </div>
              <div>
                <span className="ts-label-tech" style={{ color: 'var(--ts-bearish-text)' }}>
                  Negative keywords ({String(sentimentResult.negativeCount)})
                </span>
                <p style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
                  {(sentimentResult.matchedNegative as string[])?.join(', ') || 'None'}
                </p>
              </div>
            </div>
            <p style={{ fontSize: 11, color: 'var(--ts-text-tertiary)', marginTop: 8 }}>
              {String(sentimentResult.caveat)}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

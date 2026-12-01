import { useEffect, useState } from 'react';
import { problemMessage, type Api } from '../lib/api.ts';
import { formatPct, formatPrice, DASH } from './ui.tsx';

interface QuoteItem {
  instrumentId: string;
  symbol: string;
  close: string;
  changePct: string | null;
}

interface QuotesResponse {
  asOfDate: string | null;
  items: QuoteItem[];
}

/**
 * The market tape reads the same session-dated quotes endpoint as the market screen. It renders nothing
 * when no session has been processed: an empty tape is honest, placeholder prices are not.
 */
export function TickerTape({
  api,
  onSelectInstrument,
}: {
  api: Api;
  onSelectInstrument?: (instrumentId: string, symbol: string) => void;
}) {
  const [items, setItems] = useState<QuoteItem[]>([]);
  const [asOfDate, setAsOfDate] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.request<QuotesResponse>('GET', '/market/quotes?limit=24');
        if (cancelled) return;
        setItems(res.items ?? []);
        setAsOfDate(res.asOfDate ?? null);
      } catch (err) {
        if (!cancelled) setFailed(true);
        void problemMessage(err, 'Quotes unavailable');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  if (items.length === 0) {
    if (!failed) return null;
    return (
      <div className="ts-ticker-empty" role="status">
        Market tape unavailable — no quote session was returned.
      </div>
    );
  }

  const list = [...items, ...items];

  return (
    <div
      className="ts-ticker-tape"
      aria-label={`End-of-day market tape${asOfDate ? ` for ${asOfDate}` : ''}`}
    >
      <span className="ts-ticker-tag" title="End-of-day session data, not live intraday prices">
        EOD {asOfDate ?? DASH}
      </span>
      <div className="ts-ticker-viewport">
        <div className="ts-ticker-track">
          {list.map((t, idx) => {
            const pct = t.changePct === null ? null : Number(t.changePct);
            const color =
              pct === null
                ? 'var(--ts-text-muted)'
                : pct > 0
                  ? 'var(--ts-bullish)'
                  : pct < 0
                    ? 'var(--ts-bearish)'
                    : 'var(--ts-text-secondary)';
            return (
              <button
                key={`${t.instrumentId}-${idx}`}
                type="button"
                className="ts-ticker-item"
                onClick={() => onSelectInstrument?.(t.instrumentId, t.symbol)}
                title={`Open ${t.symbol} chart`}
                tabIndex={idx < items.length ? 0 : -1}
                aria-hidden={idx >= items.length ? true : undefined}
              >
                <span style={{ fontWeight: 600 }}>{t.symbol}</span>
                <span className="tabular-nums" style={{ color: 'var(--ts-text-secondary)' }}>
                  {formatPrice(t.close)}
                </span>
                <span className="tabular-nums" style={{ color, fontWeight: 600 }}>
                  {formatPct(t.changePct)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

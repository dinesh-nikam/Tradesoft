import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Decimal } from '@tradesoft/engines';
import type {
  BarSink,
  MarketDataPort,
  StreamBar,
  SubscribeBarsRequest,
  SubscriptionHandle,
} from '@tradesoft/domain';
import { detectGap, validateStreamBar } from '@tradesoft/domain';
import { emitEvent } from '../jobs.ts';
import { KiteBinaryProtocol, LiveBarAggregator, type LiveBar, type LiveTick } from './live-feed.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface KiteWebSocketLike {
  binaryType: string;
  readonly readyState: number;
  readonly OPEN?: number | undefined;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
}

export interface KiteTickQuote {
  readonly instrumentId: string;
  readonly bidPrice: string;
  readonly askPrice: string;
  readonly bidSize: string;
  readonly askSize: string;
  readonly lastPrice: string;
  readonly barVolume?: string | undefined;
  readonly timestamp: string;
}

export interface KiteWsOrderUpdate {
  readonly order_id: string;
  readonly status: string;
  readonly status_message?: string | null | undefined;
  readonly filled_quantity?: number | string | undefined;
  readonly pending_quantity?: number | string | undefined;
  readonly average_price?: number | string | undefined;
  readonly exchange?: string | undefined;
  readonly tradingsymbol?: string | undefined;
  readonly transaction_type?: string | undefined;
  readonly product?: string | undefined;
  readonly order_timestamp?: string | undefined;
  readonly tag?: string | null | undefined;
}

export interface KiteStreamConfig {
  readonly apiKey: string;
  readonly accessToken?: string | undefined;
  readonly dbPool?: pg.Pool | undefined;
  /** Mapping from Kite numeric token -> instrument UUID, `EXCHANGE:SYMBOL`, or `SYMBOL`. */
  readonly tokenMap?: Readonly<Record<number, string>> | undefined;
  readonly defaultTokens?: ReadonlyArray<number> | undefined;
  readonly persistBars?: boolean | undefined;
  readonly flushIntervalMs?: number | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly staleTimeoutMs?: number | undefined;
  readonly initialBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly wsFactory?: ((url: string) => KiteWebSocketLike) | undefined;
  readonly onTickQuote?: ((quote: KiteTickQuote) => void) | undefined;
  readonly onOrderUpdate?: ((update: KiteWsOrderUpdate) => void | Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
  readonly log?:
    | {
        info: (...args: unknown[]) => void;
        warn: (...args: unknown[]) => void;
        error: (...args: unknown[]) => void;
        debug: (...args: unknown[]) => void;
      }
    | undefined;
}

/**
 * Parses `KITE_TOKEN_MAP` strings of the form:
 *   `256265:NSE:NIFTY 50,408065:NSE:INFY` or `256265:<uuid>`
 */
export function parseKiteTokenMap(raw: string | undefined): Record<number, string> {
  const out: Record<number, string> = {};
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const tokenNum = Number(trimmed.slice(0, colon).trim());
    const target = trimmed.slice(colon + 1).trim();
    if (Number.isInteger(tokenNum) && tokenNum > 0 && target.length > 0) {
      out[tokenNum] = target;
    }
  }
  return out;
}

function toStreamBar(bar: LiveBar, sourceId: string): StreamBar {
  return {
    instrumentId: bar.instrumentId,
    timeframe: bar.timeframe,
    barTimestamp: bar.bucketStart.toISOString(),
    sessionDate: bar.sessionDate,
    open: new Decimal(bar.open).toFixed(4),
    high: new Decimal(bar.high).toFixed(4),
    low: new Decimal(bar.low).toFixed(4),
    close: new Decimal(bar.close).toFixed(4),
    volume: String(Math.max(1, bar.volume)),
    isPartial: bar.isPartial,
    sourceId,
    revision: 1,
  };
}

function toTickQuote(instrumentId: string, tick: LiveTick, fallbackNowMs: number): KiteTickQuote {
  const ltp = new Decimal(tick.lastPrice);
  const bid = tick.bidPrice !== undefined && tick.bidPrice > 0 ? new Decimal(tick.bidPrice) : ltp;
  const ask = tick.askPrice !== undefined && tick.askPrice > 0 ? new Decimal(tick.askPrice) : ltp;
  const bidSize =
    tick.bidSize !== undefined && tick.bidSize > 0
      ? String(tick.bidSize)
      : String(Math.max(1, tick.buyQuantity ?? tick.lastQuantity ?? 1));
  const askSize =
    tick.askSize !== undefined && tick.askSize > 0
      ? String(tick.askSize)
      : String(Math.max(1, tick.sellQuantity ?? tick.lastQuantity ?? 1));
  const ts = (tick.timestamp ?? new Date(fallbackNowMs)).toISOString();

  return {
    instrumentId,
    bidPrice: bid.toFixed(4),
    askPrice: ask.toFixed(4),
    bidSize,
    askSize,
    lastPrice: ltp.toFixed(4),
    ...(tick.volume !== undefined ? { barVolume: String(tick.volume) } : {}),
    timestamp: ts,
  };
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Production MarketDataPort adapter backed by Zerodha Kite Ticker WebSocket binary frames.
 * Handles NSE/NFO token resolution, exponential-backoff reconnect, stale heartbeat recovery,
 * gap detection, bar validation, L1 quote emission, and optional PostgreSQL bar persistence.
 */
export class KiteMarketDataAdapter implements MarketDataPort {
  private readonly cfg: KiteStreamConfig;
  private readonly now: () => number;
  private currentAccessToken: string;
  private nextSubId = 0;

  constructor(config: KiteStreamConfig) {
    this.cfg = config;
    this.now = config.now ?? Date.now;
    this.currentAccessToken = config.accessToken ?? '';
  }

  setAccessToken(token: string): void {
    this.currentAccessToken = token.trim();
  }

  hasAccessToken(): boolean {
    return this.currentAccessToken.length > 0;
  }

  async resolveTokenMap(requestedInstrumentIds: ReadonlyArray<string>): Promise<Map<number, string>> {
    const requested = new Set(requestedInstrumentIds);
    const resolved = new Map<number, string>();
    const configured = this.cfg.tokenMap ?? {};

    // 1. Direct UUID entries in tokenMap work even without a DB query
    const unresolvedTargets = new Map<number, string>();
    for (const [rawToken, target] of Object.entries(configured)) {
      const token = Number(rawToken);
      if (!Number.isInteger(token) || token <= 0) continue;
      if (UUID_RE.test(target)) {
        if (requested.size === 0 || requested.has(target)) resolved.set(token, target);
      } else {
        unresolvedTargets.set(token, target.toUpperCase());
      }
    }

    if (this.cfg.dbPool) {
      const client = await this.cfg.dbPool.connect();
      try {
        const instRows = await client.query<{ id: string; symbol: string; exchange_code: string }>(
          `select i.id::text as id, upper(i.symbol) as symbol, upper(e.code) as exchange_code
             from ref.instrument i
             join ref.exchange e on e.id = i.exchange_id
            where i.status = 'ACTIVE'`,
        );

        const byExchangeSymbol = new Map<string, string>();
        const bySymbol = new Map<string, string>();
        for (const r of instRows.rows) {
          byExchangeSymbol.set(`${r.exchange_code}:${r.symbol}`, r.id);
          if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol, r.id);
        }

        for (const [token, target] of unresolvedTargets.entries()) {
          const instId = byExchangeSymbol.get(target) ?? bySymbol.get(target);
          if (instId && (requested.size === 0 || requested.has(instId))) {
            resolved.set(token, instId);
          }
        }

        const aliasRows = await client.query<{ instrument_id: string; alias_symbol: string }>(
          `select sa.instrument_id::text as instrument_id, sa.alias_symbol
             from ref.symbol_alias sa
             join ref.instrument i on i.id = sa.instrument_id
            where sa.valid_to is null
              and i.status = 'ACTIVE'
              and (sa.reason = 'KITE_TOKEN' or sa.alias_symbol like 'KITE:%')`,
        );
        for (const row of aliasRows.rows) {
          const token = Number(row.alias_symbol.replace(/^KITE:/i, '').trim());
          if (!Number.isInteger(token) || token <= 0) continue;
          if (requested.size === 0 || requested.has(row.instrument_id)) {
            if (!resolved.has(token)) resolved.set(token, row.instrument_id);
          }
        }

        if (this.cfg.defaultTokens) {
          for (const token of this.cfg.defaultTokens) {
            if (resolved.has(token)) continue;
            const instId = bySymbol.get(String(token));
            if (instId && (requested.size === 0 || requested.has(instId))) {
              resolved.set(token, instId);
            }
          }
        }
      } finally {
        client.release();
      }
    }

    return resolved;
  }

  async subscribeBars(sub: SubscribeBarsRequest, sink: BarSink): Promise<SubscriptionHandle> {
    const id = `kite-${++this.nextSubId}`;
    const controller = new AbortController();
    const state = {
      connected: false,
      lastEventAt: null as string | null,
      errorCount: 0,
    };

    const tokenToInstrument = await this.resolveTokenMap(sub.instrumentIds);
    const tokens = Array.from(tokenToInstrument.keys());

    if (tokens.length === 0) {
      state.errorCount++;
      await sink({
        kind: 'error',
        code: 'NO_TOKENS_MAPPED',
        message: 'No Kite instrument tokens resolved for subscription',
        fatal: false,
      });
      return {
        id,
        unsubscribe: () => {
          controller.abort();
        },
        health: () => ({ ...state }),
      };
    }

    void this.runLoop(sub, tokens, tokenToInstrument, sink, controller.signal, state);

    return {
      id,
      unsubscribe: () => {
        controller.abort();
        state.connected = false;
      },
      health: () => ({ ...state }),
    };
  }

  private async flushBars(pendingBars: Map<string, LiveBar>): Promise<number> {
    if (!this.cfg.persistBars || !this.cfg.dbPool || pendingBars.size === 0) return 0;
    const bars = Array.from(pendingBars.values());
    pendingBars.clear();

    const client = await this.cfg.dbPool.connect();
    let written = 0;
    try {
      await client.query('begin');
      for (const b of bars) {
        await client.query(
          `insert into md.market_bar (
             instrument_id, timeframe, bucket_start, session_date,
             open, high, low, close, volume, delivery_volume, delivery_pct,
             open_interest, turnover, is_partial, quality_status, revision,
             created_at, updated_at
           ) values (
             $1::uuid, $2, $3, $4::date,
             $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9, null, null,
             $10, $11::numeric, $12, 'VALIDATED', 1,
             now(), now()
           )
           on conflict (instrument_id, timeframe, bucket_start) do update set
             high = greatest(md.market_bar.high, excluded.high),
             low = least(md.market_bar.low, excluded.low),
             close = excluded.close,
             volume = excluded.volume,
             open_interest = coalesce(excluded.open_interest, md.market_bar.open_interest),
             turnover = coalesce(excluded.turnover, md.market_bar.turnover),
             is_partial = excluded.is_partial,
             updated_at = now()`,
          [
            b.instrumentId,
            b.timeframe,
            b.bucketStart,
            b.sessionDate,
            b.open,
            b.high,
            b.low,
            b.close,
            b.volume,
            b.openInterest,
            b.turnover,
            b.isPartial,
          ],
        );

        await emitEvent(client, {
          type: 'bars.changed',
          aggregateType: 'market_bar',
          aggregateId: b.instrumentId,
          aggregateVersion: 1,
          correlationId: randomUUID(),
          payload: {
            instrumentId: b.instrumentId,
            timeframe: b.timeframe,
            bucketStart: b.bucketStart.toISOString(),
            sessionDate: b.sessionDate,
            isPartial: b.isPartial,
            close: b.close,
            volume: b.volume,
          },
        });
        written++;
      }
      await client.query('commit');
      return written;
    } catch (err) {
      await client.query('rollback');
      this.cfg.log?.error('Failed to flush Kite stream bars to database:', err);
      throw err;
    } finally {
      client.release();
    }
  }

  private async runLoop(
    sub: SubscribeBarsRequest,
    tokens: number[],
    tokenToInstrument: Map<number, string>,
    sink: BarSink,
    signal: AbortSignal,
    state: { connected: boolean; lastEventAt: string | null; errorCount: number },
  ): Promise<void> {
    const timeframes = sub.timeframes.length > 0 ? sub.timeframes : ['15m'];
    const aggregators = new Map<string, LiveBarAggregator>();
    for (const tf of timeframes) {
      aggregators.set(tf, new LiveBarAggregator(tf));
    }

    const previousClose = new Map<string, string>();
    const previousTimestamp = new Map<string, string>();
    const pendingBars = new Map<string, LiveBar>();

    const flushTimer = setInterval(() => {
      void this.flushBars(pendingBars).catch(() => {
        state.errorCount++;
      });
    }, this.cfg.flushIntervalMs ?? 1_000);

    const buildWsUrl = () =>
      `wss://ws.kite.trade?api_key=${encodeURIComponent(this.cfg.apiKey)}&access_token=${encodeURIComponent(this.currentAccessToken)}`;
    const initialBackoff = this.cfg.initialBackoffMs ?? 1_000;
    const maxBackoff = this.cfg.maxBackoffMs ?? 30_000;
    const heartbeatIntervalMs = this.cfg.heartbeatIntervalMs ?? 5_000;
    const staleTimeoutMs = this.cfg.staleTimeoutMs ?? 30_000;

    let backoff = initialBackoff;
    let attempt = 0;

    const emit = async (ev: Parameters<BarSink>[0]) => {
      state.lastEventAt = new Date(this.now()).toISOString();
      await sink(ev);
    };

    const processTickFrame = async (buf: ArrayBuffer | Buffer) => {
      const ticks = KiteBinaryProtocol.parseFrame(buf);
      const nowMs = this.now();
      const nowDate = new Date(nowMs);

      for (const tick of ticks) {
        const instrumentId = tokenToInstrument.get(tick.instrumentToken);
        if (!instrumentId) continue;

        if (tick.lastPrice > 0) {
          this.cfg.onTickQuote?.(toTickQuote(instrumentId, tick, nowMs));
        }

        for (const [tf, aggregator] of aggregators.entries()) {
          const seriesKey = `${instrumentId}|${tf}`;
          const { finalizedBar, currentBar } = aggregator.processTick(instrumentId, tick, nowDate);

          if (finalizedBar) {
            const finStreamBar = toStreamBar(finalizedBar, 'kite-ws');
            const prevTs = previousTimestamp.get(seriesKey) ?? null;
            const prevClose = previousClose.get(seriesKey) ?? null;

            if (prevTs !== null) {
              const gap = detectGap(prevTs, finStreamBar.barTimestamp, tf);
              if (gap.gap && gap.expectedAt) {
                await emit({
                  kind: 'gap_detected',
                  instrumentId,
                  timeframe: tf,
                  expectedAt: gap.expectedAt,
                  lastAt: prevTs,
                });
              }
            }

            const verdict = validateStreamBar(finStreamBar, prevClose);
            if (!verdict.valid && verdict.code !== 'GAP_DETECTED') {
              state.errorCount++;
              await emit({
                kind: 'error',
                code: verdict.code ?? 'BAR_INVALID',
                message: verdict.message ?? 'Invalid streamed bar',
                fatal: false,
              });
            } else {
              previousClose.set(seriesKey, finStreamBar.close);
              previousTimestamp.set(seriesKey, finStreamBar.barTimestamp);
              pendingBars.set(`${instrumentId}:${tf}:${finalizedBar.bucketStart.getTime()}`, finalizedBar);
              await emit({ kind: 'bar', bar: finStreamBar });
            }
          }

          const curStreamBar = toStreamBar(currentBar, 'kite-ws');
          const curVerdict = validateStreamBar(curStreamBar, previousClose.get(seriesKey) ?? null);
          if (curVerdict.valid || curVerdict.code === 'GAP_DETECTED') {
            await emit({ kind: 'bar', bar: curStreamBar });
            pendingBars.set(`${instrumentId}:${tf}:${currentBar.bucketStart.getTime()}`, currentBar);
          }
        }
      }
    };

    try {
      while (!signal.aborted) {
        try {
          if (!this.currentAccessToken) {
            throw new Error('KITE_ACCESS_TOKEN is not set; connect daily Kite session first');
          }
          const wsUrl = buildWsUrl();
          await new Promise<void>((resolve, reject) => {
            const ws = this.cfg.wsFactory
              ? this.cfg.wsFactory(wsUrl)
              : (new globalThis.WebSocket(wsUrl) as unknown as KiteWebSocketLike);
            ws.binaryType = 'arraybuffer';

            let lastActivityMs = this.now();
            let heartbeatTimer: NodeJS.Timeout | null = null;
            let frameQueue: Promise<void> = Promise.resolve();
            let settled = false;

            const cleanup = () => {
              state.connected = false;
              if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = null;
              }
              signal.removeEventListener('abort', onAbort);
              try {
                ws.close();
              } catch {
                // ignore close errors during teardown
              }
            };

            const onAbort = () => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve();
            };

            signal.addEventListener('abort', onAbort, { once: true });

            ws.onopen = () => {
              state.connected = true;
              backoff = initialBackoff;
              attempt = 0;
              lastActivityMs = this.now();
              ws.send(JSON.stringify({ a: 'subscribe', v: tokens }));
              ws.send(JSON.stringify({ a: 'mode', v: ['full', tokens] }));

              heartbeatTimer = setInterval(() => {
                if (signal.aborted) return;
                const nowMs = this.now();
                if (nowMs - lastActivityMs > staleTimeoutMs) {
                  state.errorCount++;
                  if (!settled) {
                    settled = true;
                    cleanup();
                    reject(new Error('Kite WebSocket heartbeat timeout'));
                  }
                  return;
                }
                if (ws.readyState === (ws.OPEN ?? 1)) {
                  try {
                    ws.send(JSON.stringify({ a: 'ping' }));
                  } catch {
                    // ignore send failures; onclose handles reconnect
                  }
                }
                void emit({ kind: 'heartbeat', at: new Date(nowMs).toISOString() });
              }, heartbeatIntervalMs);
            };

            ws.onmessage = (event) => {
              lastActivityMs = this.now();
              if (event.data instanceof ArrayBuffer || Buffer.isBuffer(event.data)) {
                const payload = event.data;
                frameQueue = frameQueue
                  .then(() => processTickFrame(payload))
                  .catch((err) => {
                    state.errorCount++;
                    this.cfg.log?.error('Error processing Kite tick frame:', err);
                  });
              } else if (typeof event.data === 'string' && this.cfg.onOrderUpdate) {
                try {
                  const parsed = JSON.parse(event.data) as { type?: unknown; data?: unknown };
                  if (
                    parsed &&
                    parsed.type === 'order' &&
                    parsed.data &&
                    typeof parsed.data === 'object' &&
                    typeof (parsed.data as { order_id?: unknown }).order_id === 'string'
                  ) {
                    const orderUpdate = parsed.data as KiteWsOrderUpdate;
                    frameQueue = frameQueue
                      .then(() => this.cfg.onOrderUpdate?.(orderUpdate))
                      .catch((err) => {
                        state.errorCount++;
                        this.cfg.log?.error('Error processing Kite WS order update:', err);
                      });
                  }
                } catch {
                  // ignore non-JSON control text frames
                }
              }
            };

            ws.onerror = () => {
              state.errorCount++;
            };

            ws.onclose = (ev) => {
              cleanup();
              if (settled) return;
              settled = true;
              if (signal.aborted) {
                resolve();
              } else {
                reject(new Error(`Kite WebSocket closed (${ev.code ?? 'unknown'})`));
              }
            };
          });
        } catch (err) {
          if (signal.aborted) break;
          state.errorCount++;
          attempt++;
          await emit({
            kind: 'error',
            code: 'STREAM_DISCONNECTED',
            message: err instanceof Error ? err.message : String(err),
            fatal: false,
          });
          await emit({ kind: 'reconnecting', attempt });
          await sleepAbortable(backoff, signal);
          backoff = Math.min(backoff * 2, maxBackoff);
        }
      }
    } finally {
      clearInterval(flushTimer);
      state.connected = false;
      await this.flushBars(pendingBars).catch(() => {
        state.errorCount++;
      });
    }
  }
}

import type pg from 'pg';
import type {
  MarketDataPort,
  SubscribeBarsRequest,
  BarSink,
  SubscriptionHandle,
  StreamBar,
} from '@tradesoft/domain';
import { detectGap, validateStreamBar } from '@tradesoft/domain';

export class ReplayStreamAdapter implements MarketDataPort {
  private readonly client: pg.ClientBase;
  private readonly sinks = new Map<string, { sink: BarSink; controller: AbortController }>();
  private nextId = 0;

  constructor(client: pg.ClientBase) {
    this.client = client;
  }

  async subscribeBars(sub: SubscribeBarsRequest, sink: BarSink): Promise<SubscriptionHandle> {
    const id = `replay-${++this.nextId}`;
    const controller = new AbortController();
    this.sinks.set(id, { sink, controller });
    void this.runStream(id, sub, sink, controller.signal);
    return {
      id,
      unsubscribe: () => {
        controller.abort();
        this.sinks.delete(id);
      },
      health: () => {
        return {
          connected: !controller.signal.aborted,
          lastEventAt: null,
          errorCount: 0,
        };
      },
    };
  }

  private async runStream(
    id: string,
    sub: SubscribeBarsRequest,
    sink: BarSink,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const { rows } = await this.client.query<{
        instrument_id: string;
        timeframe: string;
        bucket_start: Date;
        session_date: string;
        open: string;
        high: string;
        low: string;
        close: string;
        volume: string;
        is_partial: boolean;
        source_id: string;
        revision: number;
      }>(
        `select instrument_id::text as instrument_id, timeframe,
                bucket_start::timestamptz at time zone 'UTC' as bucket_start,
                session_date::text as session_date,
                open::text as open, high::text as high, low::text as low,
                close::text as close, volume::text as volume,
                is_partial as is_partial, source_id::text as source_id,
                revision
           from md.market_bar
          where instrument_id = any($1::text[]) and timeframe = any($2::text[])
          order by instrument_id, timeframe, bucket_start asc`,
        [sub.instrumentIds, sub.timeframes],
      );

      const previousClose: Record<string, string | null> = {};
      const previousTimestamp: Record<string, string | null> = {};
      const speedMs = sub.speedMultiplier && sub.speedMultiplier > 0 ? 1000 / sub.speedMultiplier : 0;

      for (const row of rows) {
        if (signal.aborted) return;
        const key = `${row.instrument_id}|${row.timeframe}`;
        const prevClose = previousClose[key] ?? null;
        const prevTs = previousTimestamp[key] ?? null;

        if (prevTs !== null) {
          const gap = detectGap(prevTs, row.bucket_start.toISOString(), row.timeframe);
          if (gap.gap && gap.expectedAt) {
            sink({
              kind: 'gap_detected',
              instrumentId: row.instrument_id,
              timeframe: row.timeframe,
              expectedAt: gap.expectedAt,
              lastAt: prevTs,
            });
          }
        }

        const verdict = validateStreamBar(
          {
            instrumentId: row.instrument_id,
            timeframe: row.timeframe,
            barTimestamp: row.bucket_start.toISOString(),
            sessionDate: row.session_date,
            open: row.open,
            high: row.high,
            low: row.low,
            close: row.close,
            volume: row.volume,
            isPartial: row.is_partial,
            sourceId: row.source_id,
            revision: row.revision,
          },
          prevClose,
        );

        if (!verdict.valid && verdict.code !== 'GAP_DETECTED') {
          sink({
            kind: 'error',
            code: verdict.code ?? 'BAR_INVALID',
            message: verdict.message ?? 'Invalid bar',
            fatal: false,
          });
          continue;
        }

        const bar: StreamBar = {
          instrumentId: row.instrument_id,
          timeframe: row.timeframe,
          barTimestamp: row.bucket_start.toISOString(),
          sessionDate: row.session_date,
          open: row.open,
          high: row.high,
          low: row.low,
          close: row.close,
          volume: row.volume,
          isPartial: row.is_partial,
          sourceId: row.source_id,
          revision: row.revision,
        };
        sink({ kind: 'bar', bar });
        previousClose[key] = bar.close;
        previousTimestamp[key] = bar.barTimestamp;

        if (speedMs > 0 && prevTs !== null) {
          await sleep(speedMs, signal);
          if (signal.aborted) return;
        }
      }

      if (!signal.aborted) sink({ kind: 'heartbeat', at: new Date().toISOString() });
    } catch (error) {
      sink({
        kind: 'error',
        code: 'STREAM_ERROR',
        message: error instanceof Error ? error.message : String(error),
        fatal: true,
      });
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });
}

// 07 §4.6: OpenTelemetry tracing contract and span context propagation.
// Spans exist at three points: HTTP server spans, Database client spans, and Job spans.
// Export is disabled by default when OTEL_EXPORTER_OTLP_ENDPOINT is unset,
// while span context (trace_id, span_id) is always generated for log correlation (07 §4.2, §4.3).

import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

export interface SpanContext {
  traceId: string;
  spanId: string;
  parentId?: string | undefined;
}

export interface Span {
  name: string;
  context: SpanContext;
  startTime: number;
  attributes: Record<string, string | number | boolean>;
  status?: { code: 'OK' | 'ERROR'; message?: string | undefined } | undefined;
  durationMs?: number | undefined;
  end: (status?: { code: 'OK' | 'ERROR'; message?: string | undefined }) => void;
}

const spanStorage = new AsyncLocalStorage<Span>();

export function generateTraceId(): string {
  return randomBytes(16).toString('hex');
}

export function generateSpanId(): string {
  return randomBytes(8).toString('hex');
}

export class Tracer {
  readonly #service: string;
  readonly #otlpEndpoint?: string | undefined;
  readonly #spans: Span[] = [];

  constructor(service: string, otlpEndpoint?: string | undefined) {
    this.#service = service;
    this.#otlpEndpoint = otlpEndpoint;
  }

  get service(): string {
    return this.#service;
  }

  get isExportEnabled(): boolean {
    return Boolean(this.#otlpEndpoint);
  }

  getCurrentSpan(): Span | undefined {
    return spanStorage.getStore();
  }

  getCurrentTraceContext(): SpanContext | undefined {
    return spanStorage.getStore()?.context;
  }

  /**
   * Starts a span, runs fn inside its async local storage context, and finishes the span.
   */
  async withSpan<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: (span: Span) => Promise<T>,
    parentContext?: SpanContext,
  ): Promise<T> {
    const parent = parentContext ?? this.getCurrentTraceContext();
    const traceId = parent?.traceId ?? generateTraceId();
    const spanId = generateSpanId();
    const startTime = performance.now();

    const span: Span = {
      name,
      context: {
        traceId,
        spanId,
        parentId: parent?.spanId,
      },
      startTime,
      attributes: {
        service: this.#service,
        ...attributes,
      },
      end: (status = { code: 'OK' }) => {
        span.durationMs = performance.now() - startTime;
        span.status = status;
        this.#recordSpan(span);
      },
    };

    try {
      const result = await spanStorage.run(span, () => fn(span));
      span.end({ code: 'OK' });
      return result;
    } catch (err) {
      span.end({
        code: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  // 1. HTTP Server Spans (07 §4.6 #1)
  async withHttpSpan<T>(
    routeTemplate: string,
    method: string,
    userId: string | undefined,
    fn: (span: Span) => Promise<T>,
    incomingTraceParent?: string,
  ): Promise<T> {
    let parentContext: SpanContext | undefined;
    if (incomingTraceParent) {
      const parts = incomingTraceParent.split('-');
      if (parts.length >= 3 && parts[1] && parts[2]) {
        parentContext = { traceId: parts[1], spanId: parts[2] };
      }
    }

    return this.withSpan(
      `HTTP ${method} ${routeTemplate}`,
      {
        'http.method': method,
        'http.route': routeTemplate,
        'user.id': userId ?? 'anonymous',
      },
      fn,
      parentContext,
    );
  }

  // 2. Database Client Spans (07 §4.6 #2)
  async withDbSpan<T>(statementName: string, fn: (span: Span) => Promise<T>): Promise<T> {
    return this.withSpan(
      `DB ${statementName}`,
      {
        'db.system': 'postgresql',
        'db.statement_name': statementName,
      },
      fn,
    );
  }

  // 3. Job Spans (07 §4.6 #3)
  async withJobSpan<T>(jobType: string, correlationId: string, fn: (span: Span) => Promise<T>): Promise<T> {
    return this.withSpan(
      `JOB ${jobType}`,
      {
        'job.type': jobType,
        'job.correlation_id': correlationId,
      },
      fn,
    );
  }

  #recordSpan(span: Span): void {
    if (this.#spans.length < 500) {
      this.#spans.push(span);
    }
    // When OTLP export is enabled in future or during canary investigation (07 §4.6 D-07-03),
    // batching exporter posts payload to this.#otlpEndpoint.
  }

  getRecordedSpans(): readonly Span[] {
    return this.#spans;
  }

  clearRecordedSpans(): void {
    this.#spans.length = 0;
  }
}

export const defaultTracer = new Tracer('tradesoft');

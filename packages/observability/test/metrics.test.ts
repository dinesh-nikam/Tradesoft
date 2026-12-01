import { describe, expect, it } from 'vitest';
import {
  authzUnprotectedRoutes,
  HTTP_DURATION_BUCKETS,
  httpRequestsTotal,
  JOB_DURATION_BUCKETS,
  metrics,
  MetricsRegistry,
} from '../src/index.ts';

describe('Phase 14: Prometheus Metrics Catalogue (07 §4.4)', () => {
  it('Counter: increments value, tracks labels, and serializes to Prometheus format', () => {
    const reg = new MetricsRegistry();
    const c = reg.registerCounter({
      name: 'test_counter_total',
      type: 'counter',
      help: 'Test counter metric',
      labelNames: ['method', 'status'],
    });

    c.inc({ method: 'GET', status: '200' }, 1);
    c.inc({ method: 'GET', status: '200' }, 2);
    c.inc({ method: 'POST', status: '500' }, 1);

    expect(c.get({ method: 'GET', status: '200' })).toBe(3);
    expect(c.get({ method: 'POST', status: '500' })).toBe(1);
    expect(c.get({ method: 'DELETE', status: '404' })).toBe(0);

    const text = reg.exportPrometheusText();
    expect(text).toContain('# HELP test_counter_total Test counter metric');
    expect(text).toContain('# TYPE test_counter_total counter');
    expect(text).toContain('test_counter_total{method="GET",status="200"} 3');
    expect(text).toContain('test_counter_total{method="POST",status="500"} 1');
  });

  it('Gauge: sets, increments, and decrements values with labels', () => {
    const reg = new MetricsRegistry();
    const g = reg.registerGauge({
      name: 'test_gauge',
      type: 'gauge',
      help: 'Test gauge metric',
      labelNames: ['service'],
    });

    g.set({ service: 'api' }, 10);
    expect(g.get({ service: 'api' })).toBe(10);

    g.inc({ service: 'api' }, 5);
    expect(g.get({ service: 'api' })).toBe(15);

    g.dec({ service: 'api' }, 3);
    expect(g.get({ service: 'api' })).toBe(12);

    const text = reg.exportPrometheusText();
    expect(text).toContain('# HELP test_gauge Test gauge metric');
    expect(text).toContain('# TYPE test_gauge gauge');
    expect(text).toContain('test_gauge{service="api"} 12');
  });

  it('Histogram: observes values into exact declared buckets with sum and count', () => {
    const reg = new MetricsRegistry();
    const h = reg.registerHistogram({
      name: 'test_duration_seconds',
      type: 'histogram',
      help: 'Test duration histogram',
      labelNames: ['route'],
      buckets: [0.05, 0.1, 0.25, 0.5, 1.0],
    });

    h.observe({ route: '/api/v1/charts' }, 0.04);
    h.observe({ route: '/api/v1/charts' }, 0.08);
    h.observe({ route: '/api/v1/charts' }, 0.22);
    h.observe({ route: '/api/v1/charts' }, 0.9);
    h.observe({ route: '/api/v1/charts' }, 1.5);

    const state = h.get({ route: '/api/v1/charts' })!;
    expect(state.count).toBe(5);
    expect(state.sum).toBeCloseTo(2.74, 2);

    const text = reg.exportPrometheusText();
    expect(text).toContain('# HELP test_duration_seconds Test duration histogram');
    expect(text).toContain('# TYPE test_duration_seconds histogram');
    expect(text).toContain('test_duration_seconds_bucket{route="/api/v1/charts",le="0.05"} 1');
    expect(text).toContain('test_duration_seconds_bucket{route="/api/v1/charts",le="0.1"} 2');
    expect(text).toContain('test_duration_seconds_bucket{route="/api/v1/charts",le="0.25"} 3');
    expect(text).toContain('test_duration_seconds_bucket{route="/api/v1/charts",le="0.5"} 3');
    expect(text).toContain('test_duration_seconds_bucket{route="/api/v1/charts",le="1"} 4');
    expect(text).toContain('test_duration_seconds_bucket{route="/api/v1/charts",le="+Inf"} 5');
    expect(text).toContain('test_duration_seconds_count{route="/api/v1/charts"} 5');
  });

  it('Canonical Metrics Registry: initializes all 39 metrics with correct specifications', () => {
    expect(HTTP_DURATION_BUCKETS).toEqual([0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.4, 0.75, 1, 2.5, 5]);
    expect(JOB_DURATION_BUCKETS).toEqual([0.1, 0.5, 1, 5, 15, 30, 60, 300, 900, 1800]);

    expect(authzUnprotectedRoutes.get()).toBe(0);

    httpRequestsTotal.inc({ method: 'GET', route: '/healthz', status_class: '2xx' }, 1);
    expect(httpRequestsTotal.get({ method: 'GET', route: '/healthz', status_class: '2xx' })).toBe(1);

    const exportText = metrics.exportPrometheusText();
    expect(exportText).toContain('tradesoft_authz_unprotected_routes 0');
    expect(exportText).toContain('tradesoft_http_requests_total');
    expect(exportText).toContain('tradesoft_pipeline_lag_seconds');
    expect(exportText).toContain('tradesoft_analytics_invariant_violations');
  });
});

/* global __ENV */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

/**
 * TradeSoft A3 Load Test Profile (07 §6.9, PRG-12)
 * Profile:
 * - 20 concurrent users sustained at 50 rps
 * - 70/20/10 mix: Read / Chart / Scanner
 * - Morning Rush scenario: 40 users opening dashboard within 60s
 * Hard Budgets:
 * - 5xx ratio < 0.1%
 * - Charts p95 <= 250ms
 * - RS matrix p95 <= 400ms
 * - Scanners p95 <= 2000ms
 * - Dashboard p95 <= 150ms
 */

const errorRate = new Rate('tradesoft_5xx_rate');
const chartDuration = new Trend('tradesoft_chart_duration_ms');
const rsDuration = new Trend('tradesoft_rs_duration_ms');
const scannerDuration = new Trend('tradesoft_scanner_duration_ms');
const dashboardDuration = new Trend('tradesoft_dashboard_duration_ms');
const metadataDuration = new Trend('tradesoft_metadata_duration_ms');

export const options = {
  scenarios: {
    // Sustained 50 rps with 20 VUs for 30 minutes (or configurable via K6_DURATION)
    sustained_load: {
      executor: 'constant-arrival-rate',
      rate: 50,
      timeUnit: '1s',
      duration: __ENV.K6_DURATION || '30m',
      preAllocatedVUs: 20,
      maxVUs: 40,
    },
    // Morning rush scenario: 40 concurrent users hitting dashboard within 60s
    morning_rush: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: 40 },
        { duration: '30s', target: 40 },
        { duration: '15s', target: 0 },
      ],
      startTime: '5m', // triggered 5m into test run
    },
  },
  thresholds: {
    // PRG-12 exit criteria: 5xx ratio below 0.1%
    tradesoft_5xx_rate: ['rate<0.001'],
    http_req_failed: ['rate<0.001'],

    // Per-route hard latency budgets (05 §15, 04 §10.1)
    tradesoft_chart_duration_ms: ['p(95)<250'],
    tradesoft_rs_duration_ms: ['p(95)<400'],
    tradesoft_scanner_duration_ms: ['p(95)<2000'],
    tradesoft_dashboard_duration_ms: ['p(95)<150'],
    tradesoft_metadata_duration_ms: ['p(95)<100'],
  },
};

const BASE_URL = __ENV.API_BASE_URL || 'http://localhost:3000';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || 'test-analyst-bearer-token';

const defaultHeaders = {
  'Content-Type': 'application/json',
  Authorization: `Bearer ${AUTH_TOKEN}`,
};

export default function () {
  const rand = Math.random();

  if (rand < 0.7) {
    // 70% Read / Metadata / Dashboard
    if (Math.random() < 0.5) {
      // Dashboard Summary
      const res = http.get(`${BASE_URL}/api/v1/dashboard/summary`, { headers: defaultHeaders });
      dashboardDuration.add(res.timings.duration);
      errorRate.add(res.status >= 500);
      check(res, {
        'dashboard status 200': (r) => r.status === 200,
        'dashboard under 150ms': (r) => r.timings.duration < 150,
      });
    } else {
      // Instrument / Groups Metadata
      const res = http.get(`${BASE_URL}/api/v1/instruments?limit=50`, { headers: defaultHeaders });
      metadataDuration.add(res.timings.duration);
      errorRate.add(res.status >= 500);
      check(res, {
        'instruments status 200': (r) => r.status === 200,
        'metadata under 100ms': (r) => r.timings.duration < 100,
      });
    }
  } else if (rand < 0.9) {
    // 20% Chart / RS analytics
    if (Math.random() < 0.6) {
      // Chart bundle
      const res = http.get(`${BASE_URL}/api/v1/charts/series?symbol=RELIANCE&timeframe=1D&range=1Y`, {
        headers: defaultHeaders,
      });
      chartDuration.add(res.timings.duration);
      errorRate.add(res.status >= 500);
      check(res, {
        'chart status 200': (r) => r.status === 200,
        'chart under 250ms': (r) => r.timings.duration < 250,
      });
    } else {
      // RS Matrix
      const res = http.get(`${BASE_URL}/api/v1/rs/matrix?group=NIFTY50&benchmark=NIFTY50`, {
        headers: defaultHeaders,
      });
      rsDuration.add(res.timings.duration);
      errorRate.add(res.status >= 500);
      check(res, {
        'rs matrix status 200': (r) => r.status === 200,
        'rs under 400ms': (r) => r.timings.duration < 400,
      });
    }
  } else {
    // 10% Scanner Run
    const res = http.post(
      `${BASE_URL}/api/v1/scanners/runs`,
      JSON.stringify({
        universe: { type: 'INDEX', code: 'NIFTY50' },
        timeframe: '1D',
        conditions: {
          operator: 'AND',
          children: [
            { field: 'close', op: 'GT', value: 100 },
            { indicator: 'RSI', params: { period: 14 }, op: 'LT', value: 70 },
          ],
        },
      }),
      { headers: defaultHeaders },
    );
    scannerDuration.add(res.timings.duration);
    errorRate.add(res.status >= 500);
    check(res, {
      'scanner status 200 or 201': (r) => r.status === 200 || r.status === 201,
      'scanner under 2000ms': (r) => r.timings.duration < 2000,
    });
  }

  // Inter-request pacing to maintain target arrival rate
  sleep(0.02);
}

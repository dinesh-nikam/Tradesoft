import { createHmac } from 'node:crypto';
import type pg from 'pg';
import type { Secret } from '@tradesoft/config';
import { engageKillSwitch, upsertBrokerSession } from '@tradesoft/db';
import type { BrokerPlaceOrderRequest } from './broker-port.ts';

export interface IpLookupPort {
  getOutboundPublicIp(): Promise<string>;
}

export interface BrokerAuthHealthPort {
  readonly adapterId: string;
  verifySession(totpCode: string): Promise<{ healthy: boolean; message?: string }>;
}

export interface StaticIpCheckResult {
  readonly verified: boolean;
  readonly observedIp: string | null;
  readonly approvedIp: string | null;
  readonly reason: string | null;
}

/**
 * SEBI-2026 Static IP Egress Verifier.
 * Fails closed whenever `approvedStaticIp` is configured and outbound IP mismatches or lookup fails.
 */
export class StaticIpVerifier {
  private readonly approvedIp: string | null;
  private readonly lookup: IpLookupPort;

  constructor(approvedIp: string | undefined, lookup: IpLookupPort) {
    this.approvedIp = approvedIp?.trim() || null;
    this.lookup = lookup;
  }

  async verify(dbClient?: pg.ClientBase): Promise<StaticIpCheckResult> {
    if (!this.approvedIp) {
      return {
        verified: false,
        observedIp: null,
        approvedIp: null,
        reason: 'APPROVED_STATIC_IP is not configured; live routing blocked (fail closed)',
      };
    }

    let observedIp: string;
    try {
      observedIp = (await this.lookup.getOutboundPublicIp()).trim();
    } catch (err) {
      const reason = `Static IP lookup failed: ${err instanceof Error ? err.message : String(err)}`;
      if (dbClient) {
        await engageKillSwitch(dbClient, { scope: 'GLOBAL', reason });
      }
      return { verified: false, observedIp: null, approvedIp: this.approvedIp, reason };
    }

    if (observedIp !== this.approvedIp) {
      const reason = `Outbound egress IP ${observedIp} drifted from APPROVED_STATIC_IP ${this.approvedIp}`;
      if (dbClient) {
        await engageKillSwitch(dbClient, { scope: 'GLOBAL', reason });
      }
      return { verified: false, observedIp, approvedIp: this.approvedIp, reason };
    }

    return { verified: true, observedIp, approvedIp: this.approvedIp, reason: null };
  }
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Pure RFC 6238 HMAC-SHA1 TOTP generator for pre-market broker session renewal. */
export function generateTotp(
  secret: Secret | string,
  epochMs: number = Date.now(),
  stepSeconds = 30,
  digits = 6,
): string {
  const raw = typeof secret === 'string' ? secret : secret.reveal();
  const key = decodeBase32(raw);
  const counter = Math.floor(epochMs / 1000 / stepSeconds);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(code % 10 ** digits).padStart(digits, '0');
}

/**
 * 08:45 AM IST Pre-Market Session & TOTP Readiness service.
 * Verifies Static IP + TOTP broker auth 30 mins before NSE open (09:15 IST).
 */
export class PreMarketReadinessService {
  private readonly ipVerifier: StaticIpVerifier;
  private readonly authHealth: BrokerAuthHealthPort;
  private readonly totpSecret: Secret | string | undefined;

  constructor(deps: {
    ipVerifier: StaticIpVerifier;
    authHealth: BrokerAuthHealthPort;
    totpSecret?: Secret | string | undefined;
  }) {
    this.ipVerifier = deps.ipVerifier;
    this.authHealth = deps.authHealth;
    this.totpSecret = deps.totpSecret;
  }

  async runReadinessCheck(params: {
    sessionDate: string;
    nowMs?: number;
    dbClient?: pg.ClientBase;
  }): Promise<{ ready: boolean; egressIp: string; reason: string | null }> {
    const ipRes = await this.ipVerifier.verify(params.dbClient);
    if (!ipRes.verified || !ipRes.observedIp) {
      if (params.dbClient) {
        await upsertBrokerSession(params.dbClient, {
          brokerAdapterId: this.authHealth.adapterId,
          sessionDate: params.sessionDate,
          egressIp: ipRes.observedIp ?? 'UNKNOWN',
          status: 'FAILED',
          errorMessage: ipRes.reason ?? 'Static IP verification failed',
        });
      }
      return { ready: false, egressIp: ipRes.observedIp ?? 'UNKNOWN', reason: ipRes.reason };
    }

    if (!this.totpSecret) {
      const reason = 'BROKER_TOTP_SEED missing; pre-market session renewal blocked';
      if (params.dbClient) {
        await upsertBrokerSession(params.dbClient, {
          brokerAdapterId: this.authHealth.adapterId,
          sessionDate: params.sessionDate,
          egressIp: ipRes.observedIp,
          status: 'FAILED',
          errorMessage: reason,
        });
      }
      return { ready: false, egressIp: ipRes.observedIp, reason };
    }

    const totp = generateTotp(this.totpSecret, params.nowMs);
    const health = await this.authHealth.verifySession(totp);
    if (params.dbClient) {
      await upsertBrokerSession(params.dbClient, {
        brokerAdapterId: this.authHealth.adapterId,
        sessionDate: params.sessionDate,
        egressIp: ipRes.observedIp,
        status: health.healthy ? 'READY' : 'FAILED',
        errorMessage: health.message ?? null,
      });
    }

    return {
      ready: health.healthy,
      egressIp: ipRes.observedIp,
      reason: health.healthy ? null : (health.message ?? 'Broker auth verification failed'),
    };
  }
}

interface QueuedPermit {
  priority: number; // 0 = EXIT / HEDGE_RECOVERY, 1 = ENTRY
  seq: number;
  resolve: () => void;
}

/**
 * Per-exchange token-bucket rate limiter capped strictly below 8 orders/sec
 * (safe margin under SEBI's 10 OPS registration threshold) with priority queuing
 * so exit and stop-loss orders preempt new entries.
 */
export class ExchangeTokenBucketRateLimiter {
  private readonly maxOpsPerSec: number;
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, { tokens: number; lastRefillMs: number }>();
  private readonly queues = new Map<string, QueuedPermit[]>();
  private readonly draining = new Set<string>();
  private nextSeq = 0;

  constructor(maxOpsPerSec = 8, nowMs: () => number = () => Date.now()) {
    if (!Number.isFinite(maxOpsPerSec) || maxOpsPerSec <= 0 || maxOpsPerSec >= 10) {
      throw new RangeError('maxOpsPerSec must be in (0, 10) for SEBI OPS compliance');
    }
    this.maxOpsPerSec = Math.min(8, maxOpsPerSec);
    this.nowMs = nowMs;
  }

  private refill(exchange: string): { tokens: number; lastRefillMs: number } {
    const now = this.nowMs();
    const existing = this.buckets.get(exchange) ?? { tokens: this.maxOpsPerSec, lastRefillMs: now };
    const elapsedSec = Math.max(0, (now - existing.lastRefillMs) / 1000);
    const tokens = Math.min(this.maxOpsPerSec, existing.tokens + elapsedSec * this.maxOpsPerSec);
    const updated = { tokens, lastRefillMs: now };
    this.buckets.set(exchange, updated);
    return updated;
  }

  async acquire(exchange: string, isExitPriority = false): Promise<void> {
    const priority = isExitPriority ? 0 : 1;
    const state = this.refill(exchange);
    const q = this.queues.get(exchange) ?? [];

    // Immediate grant only if no higher/equal priority waiters and >= 1 token available
    if (q.length === 0 && state.tokens >= 1) {
      state.tokens -= 1;
      return;
    }

    await new Promise<void>((resolve) => {
      q.push({ priority, seq: ++this.nextSeq, resolve });
      q.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.queues.set(exchange, q);
      this.scheduleDrain(exchange);
    });
  }

  private scheduleDrain(exchange: string): void {
    if (this.draining.has(exchange)) return;
    this.draining.add(exchange);

    const step = () => {
      const q = this.queues.get(exchange);
      if (!q || q.length === 0) {
        this.draining.delete(exchange);
        return;
      }
      const state = this.refill(exchange);
      while (q.length > 0 && state.tokens >= 1) {
        state.tokens -= 1;
        const waiter = q.shift()!;
        waiter.resolve();
      }
      if (q.length > 0) {
        const waitMs = Math.max(5, Math.ceil(((1 - state.tokens) / this.maxOpsPerSec) * 1000));
        setTimeout(step, waitMs);
      } else {
        this.draining.delete(exchange);
      }
    };

    const waitMs = Math.max(5, Math.ceil((1 / this.maxOpsPerSec) * 1000));
    setTimeout(step, waitMs);
  }
}

/** Attaches SEBI registered/strategy algoId metadata to outbound broker payloads. */
export function attachAlgoMetadata(
  order: BrokerPlaceOrderRequest,
  defaultAlgoId: string,
): BrokerPlaceOrderRequest {
  const algoId = order.algoId?.trim() || defaultAlgoId.trim();
  if (!algoId) {
    throw new Error('SEBI compliance violation: algoId metadata is mandatory on every order payload');
  }
  return { ...order, algoId };
}

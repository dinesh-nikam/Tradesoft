import { createHash } from 'node:crypto';
import type { ClientBase } from 'pg';
import { DomainError } from '@tradesoft/domain';

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

export function canonicalizeJson(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new DomainError('VALIDATION_FAILED', 'Values must be finite');
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new DomainError('VALIDATION_FAILED', 'Values must be JSON-serializable');
  }
  if (seen.has(value)) throw new DomainError('VALIDATION_FAILED', 'Values must be acyclic');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => canonicalizeJson(entry, seen));
    if (!isPlainRecord(value)) {
      throw new DomainError('VALIDATION_FAILED', 'Values must be plain JSON objects');
    }
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) output[key] = canonicalizeJson(value[key], seen);
    return output;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeJson(value));
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function jsonb(value: unknown): string {
  return canonicalJson(value);
}

export async function runInTransaction<T>(db: ClientBase, operation: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    const result = await operation();
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    throw error;
  }
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new DomainError('VALIDATION_FAILED', `${label} must be an object`);
  return value;
}

import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

/**
 * 05 §6.3 & 06 §17.3 Cursor Codec
 *
 * cursor   = base64url(payloadJson) + "." + base64url(hmacSha256(payloadJson, CURSOR_SECRET))
 * payload  = {"v":1,"q":"<8 hex chars>","k":[<sort key values>]}
 *
 * - q is the first 8 hex characters of SHA-256 over the endpoint template plus canonicalised filter/sort parameters.
 * - HMAC is truncated to 16 bytes.
 */

export interface CursorPayload {
  v: number;
  q: string;
  k: unknown[];
}

export class CursorError extends Error {
  readonly code = 'PAGE_CURSOR_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'CursorError';
  }
}

export function computeQueryHash(endpoint: string, canonicalParams: Record<string, unknown> = {}): string {
  const sortedKeys = Object.keys(canonicalParams).sort();
  const canonicalEntries = sortedKeys
    .map((key) => `${key}=${JSON.stringify(canonicalParams[key])}`)
    .join('&');
  const canonicalString = `${endpoint}?${canonicalEntries}`;
  return createHash('sha256').update(canonicalString).digest('hex').slice(0, 8);
}

export function encodeCursor(cursorSecret: string, queryHashOrEndpoint: string, sortKeys: unknown[]): string {
  const q =
    queryHashOrEndpoint.length === 8 && /^[0-9a-f]{8}$/i.test(queryHashOrEndpoint)
      ? queryHashOrEndpoint.toLowerCase()
      : computeQueryHash(queryHashOrEndpoint);

  const payload: CursorPayload = {
    v: 1,
    q,
    k: sortKeys,
  };

  const payloadJson = JSON.stringify(payload);
  const payloadBase64 = Buffer.from(payloadJson, 'utf8').toString('base64url');

  const hmac = createHmac('sha256', cursorSecret).update(payloadJson).digest().subarray(0, 16);
  const hmacBase64 = hmac.toString('base64url');

  return `${payloadBase64}.${hmacBase64}`;
}

export function decodeCursor(
  cursorSecret: string,
  cursorString: string,
  expectedQueryHashOrEndpoint: string,
): unknown[] {
  if (!cursorString || typeof cursorString !== 'string') {
    throw new CursorError('Cursor must be a non-empty string');
  }

  const parts = cursorString.split('.');
  if (parts.length !== 2) {
    throw new CursorError('Cursor format must be payload.mac');
  }

  const payloadBase64 = parts[0]!;
  const macBase64 = parts[1]!;
  let payloadBuffer: Buffer;
  let macBuffer: Buffer;

  try {
    payloadBuffer = Buffer.from(payloadBase64, 'base64url');
    macBuffer = Buffer.from(macBase64, 'base64url');
  } catch {
    throw new CursorError('Cursor parts must be valid base64url');
  }

  // Canonical base64url check: prevent encoding malleability via unused bits
  if (
    payloadBuffer.toString('base64url') !== payloadBase64 ||
    macBuffer.toString('base64url') !== macBase64
  ) {
    throw new CursorError('Non-canonical base64url cursor encoding');
  }

  if (macBuffer.length !== 16) {
    throw new CursorError('Cursor MAC length invalid');
  }

  const expectedMac = createHmac('sha256', cursorSecret).update(payloadBuffer).digest().subarray(0, 16);
  if (!timingSafeEqual(macBuffer, expectedMac)) {
    throw new CursorError('Cursor signature mismatch');
  }

  let payload: CursorPayload;
  try {
    payload = JSON.parse(payloadBuffer.toString('utf8'));
  } catch {
    throw new CursorError('Cursor payload is not valid JSON');
  }

  if (payload.v !== 1) {
    throw new CursorError(`Unsupported cursor version: ${payload.v}`);
  }

  if (!Array.isArray(payload.k)) {
    throw new CursorError('Cursor keys must be an array');
  }

  const expectedQ =
    expectedQueryHashOrEndpoint.length === 8 && /^[0-9a-f]{8}$/i.test(expectedQueryHashOrEndpoint)
      ? expectedQueryHashOrEndpoint.toLowerCase()
      : computeQueryHash(expectedQueryHashOrEndpoint);

  if (payload.q !== expectedQ) {
    throw new CursorError(`Cursor query binding mismatch: expected ${expectedQ}, got ${payload.q}`);
  }

  return payload.k;
}

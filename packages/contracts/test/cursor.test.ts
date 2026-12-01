import { describe, expect, it } from 'vitest';
import { encodeCursor, decodeCursor, CursorError, computeQueryHash } from '../src/cursor.ts';

describe('05 §6.3 & 06 §17.3 Cursor Codec Property Suite', () => {
  const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const ENDPOINT = '/api/v1/instruments';
  const PARAMS = { exchange: 'NSE', type: 'EQUITY' };
  const queryHash = computeQueryHash(ENDPOINT, PARAMS);

  it('encodes and decodes valid cursors round-trip', () => {
    const keys = ['INFY', '00000000-0000-0000-0000-000000000001'];
    const cursor = encodeCursor(SECRET, queryHash, keys);

    const decoded = decodeCursor(SECRET, cursor, queryHash);
    expect(decoded).toEqual(keys);
  });

  it('rejects 1,000 single-byte mutations of a valid cursor with PAGE_CURSOR_INVALID', () => {
    const keys = ['TCS', '00000000-0000-0000-0000-000000000002'];
    const validCursor = encodeCursor(SECRET, queryHash, keys);

    for (let i = 0; i < 1000; i++) {
      const mutateIndex = Math.floor(Math.random() * validCursor.length);
      const originalChar = validCursor[mutateIndex];
      const replacement = originalChar === 'A' ? 'B' : 'A';
      const mutatedCursor =
        validCursor.slice(0, mutateIndex) + replacement + validCursor.slice(mutateIndex + 1);

      expect(() => {
        decodeCursor(SECRET, mutatedCursor, queryHash);
      }).toThrowError(CursorError);
    }
  });

  it('rejects truncated or stripped MAC with PAGE_CURSOR_INVALID', () => {
    const keys = ['SBIN', 100];
    const validCursor = encodeCursor(SECRET, queryHash, keys);
    const [payload, mac] = validCursor.split('.');

    // Truncated MAC
    const shortMac = mac!.slice(0, 10);
    expect(() => {
      decodeCursor(SECRET, `${payload}.${shortMac}`, queryHash);
    }).toThrowError(CursorError);

    // Missing MAC entirely
    expect(() => {
      decodeCursor(SECRET, payload!, queryHash);
    }).toThrowError(CursorError);
  });

  it('rejects cursor presented to a different query or endpoint binding', () => {
    const keys = ['RELIANCE', 'uuid-123'];
    const cursorForEndpointA = encodeCursor(SECRET, computeQueryHash('/api/v1/instruments'), keys);

    // Replaying against /api/v1/charts or different query filters
    const differentQueryHash = computeQueryHash('/api/v1/charts');
    expect(() => {
      decodeCursor(SECRET, cursorForEndpointA, differentQueryHash);
    }).toThrowError(CursorError);
  });
});

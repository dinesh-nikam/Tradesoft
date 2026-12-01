import { describe, expect, it } from 'vitest';
import { BAR_TIME_KEYS, payloadUtc } from '../src/features/alerts/Alerts.tsx';

describe('alert event payload display', () => {
  it('shows a signal session date in the dedicated bar-time column', () => {
    expect(payloadUtc({ sessionDate: '2024-02-02' }, BAR_TIME_KEYS)).toBe('2024-02-02');
  });
});

import { describe, expect, it } from 'vitest';
import { ALERT_CONDITIONS, evaluateAlertCondition, type AlertSnapshotValues } from '../src/alerts.ts';

const snapshot: AlertSnapshotValues = {
  close: '105.123456789',
  prevClose: '100',
  rsi14: '70.123456',
  volume: '3000',
  avgVolume20: '1000',
};

describe('evaluateAlertCondition', () => {
  it('exposes all seven stored condition codes', () => {
    expect(ALERT_CONDITIONS).toEqual([
      'PRICE_ABOVE',
      'PRICE_BELOW',
      'CHANGE_PCT_ABOVE',
      'CHANGE_PCT_BELOW',
      'RSI_ABOVE',
      'RSI_BELOW',
      'VOLUME_SPIKE',
    ]);
  });

  it('evaluates price thresholds with exact decimal strings', () => {
    expect(evaluateAlertCondition('PRICE_ABOVE', '105.123456789', snapshot)).toEqual({
      condition: 'PRICE_ABOVE',
      threshold: '105.123456789',
      value: '105.1235',
      triggered: false,
    });
    expect(evaluateAlertCondition('PRICE_ABOVE', '105.123456788', snapshot).triggered).toBe(true);
    expect(evaluateAlertCondition('PRICE_BELOW', '105.123456790', snapshot).triggered).toBe(true);
    expect(evaluateAlertCondition('PRICE_BELOW', '105.123456789', snapshot).triggered).toBe(false);
  });

  it('evaluates signed change percentages, including declines', () => {
    const above = evaluateAlertCondition('CHANGE_PCT_ABOVE', '5', snapshot);
    expect(above.value).toBe('5.1235');
    expect(above.triggered).toBe(true);
    expect(evaluateAlertCondition('CHANGE_PCT_ABOVE', '5.1235', snapshot).triggered).toBe(false);

    const falling = { ...snapshot, close: '94.5', prevClose: '100' };
    const below = evaluateAlertCondition('CHANGE_PCT_BELOW', '5', falling);
    expect(below.value).toBe('-5.5000');
    expect(below.triggered).toBe(true);
    expect(evaluateAlertCondition('CHANGE_PCT_BELOW', '5.5', falling).triggered).toBe(false);
    expect(evaluateAlertCondition('CHANGE_PCT_BELOW', '6', falling).triggered).toBe(false);
  });

  it('evaluates RSI comparators', () => {
    expect(evaluateAlertCondition('RSI_ABOVE', '70', snapshot).triggered).toBe(true);
    expect(evaluateAlertCondition('RSI_ABOVE', '70.123456', snapshot).triggered).toBe(false);
    expect(evaluateAlertCondition('RSI_BELOW', '71', snapshot).triggered).toBe(true);
    expect(evaluateAlertCondition('RSI_BELOW', '70.123456', snapshot).triggered).toBe(false);
  });

  it('evaluates volume spikes as an inclusive multiple of the 20-period average', () => {
    const spike = evaluateAlertCondition('VOLUME_SPIKE', '3', snapshot);
    expect(spike.value).toBe('3.0000');
    expect(spike.triggered).toBe(true);
    expect(evaluateAlertCondition('VOLUME_SPIKE', '3.0001', snapshot).triggered).toBe(false);
    expect(evaluateAlertCondition('VOLUME_SPIKE', '2.5', snapshot).triggered).toBe(true);
  });

  it('excludes rules whose required snapshot inputs are missing', () => {
    const missing: AlertSnapshotValues = {
      close: '105',
      prevClose: null,
      rsi14: null,
      volume: null,
      avgVolume20: null,
    };
    expect(evaluateAlertCondition('PRICE_ABOVE', '100', missing).triggered).toBe(true);
    for (const condition of [
      'CHANGE_PCT_ABOVE',
      'CHANGE_PCT_BELOW',
      'RSI_ABOVE',
      'RSI_BELOW',
      'VOLUME_SPIKE',
    ]) {
      const resultForCondition = evaluateAlertCondition(condition, '1', missing);
      expect(resultForCondition.value).toBeNull();
      expect(resultForCondition.triggered).toBe(false);
    }
    expect(evaluateAlertCondition('VOLUME_SPIKE', '1', { ...snapshot, avgVolume20: '0' }).triggered).toBe(
      false,
    );
    expect(evaluateAlertCondition('CHANGE_PCT_ABOVE', '1', { ...snapshot, prevClose: '0' }).triggered).toBe(
      false,
    );
  });

  it('rejects unknown conditions and non-decimal thresholds', () => {
    expect(() => evaluateAlertCondition('CLOSE_ABOVE_SMA', '50', snapshot)).toThrow(
      /Unsupported alert condition/,
    );
    expect(() => evaluateAlertCondition('PRICE_ABOVE', 'NaN', snapshot)).toThrow(
      /Not a plain decimal literal/,
    );
  });
});

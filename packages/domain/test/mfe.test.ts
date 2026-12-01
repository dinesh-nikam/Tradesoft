import { describe, expect, it } from 'vitest';
import { computeMfeMetrics } from '../src/index.ts';

describe('computeMfeMetrics', () => {
  it('computes MFE, MAE and captured exit efficiency for a profitable LONG', () => {
    expect(
      computeMfeMetrics({
        side: 'LONG',
        entryPrice: '100',
        exitPrice: '105',
        bars: [
          { high: '106', low: '99' },
          { high: '107', low: '98' },
        ],
      }),
    ).toEqual({ mfe: '7.0000', mae: '2.0000', exitEfficiency: '71.4286' });
  });

  it('computes MFE, MAE and captured exit efficiency for a profitable SHORT', () => {
    expect(
      computeMfeMetrics({
        side: 'SHORT',
        entryPrice: '100',
        exitPrice: '90',
        bars: [
          { high: '102', low: '95' },
          { high: '101', low: '94' },
        ],
      }),
    ).toEqual({ mfe: '6.0000', mae: '2.0000', exitEfficiency: '166.6667' });
  });

  it('reports adverse excursion and negative efficiency for a losing LONG', () => {
    expect(
      computeMfeMetrics({
        side: 'LONG',
        entryPrice: '100',
        exitPrice: '95',
        bars: [{ high: '101', low: '90' }],
      }),
    ).toEqual({ mfe: '1.0000', mae: '10.0000', exitEfficiency: '-500.0000' });
  });

  it('returns nulls when there are no bars', () => {
    expect(computeMfeMetrics({ side: 'LONG', entryPrice: '100', exitPrice: '105', bars: [] })).toEqual({
      mfe: null,
      mae: null,
      exitEfficiency: null,
    });
  });

  it('returns null efficiency when MFE is zero', () => {
    expect(
      computeMfeMetrics({
        side: 'LONG',
        entryPrice: '100',
        exitPrice: '100',
        bars: [{ high: '100', low: '99' }],
      }),
    ).toEqual({ mfe: '0.0000', mae: '1.0000', exitEfficiency: null });
  });

  it('keeps high-precision decimal inputs exact', () => {
    expect(
      computeMfeMetrics({
        side: 'LONG',
        entryPrice: '100.123456789',
        exitPrice: '101.123456789',
        bars: [{ high: '103.123456789', low: '99.123456789' }],
      }),
    ).toEqual({ mfe: '3.0000', mae: '1.0000', exitEfficiency: '33.3333' });
  });

  it('finds max high and min low when they are neither first nor last', () => {
    expect(
      computeMfeMetrics({
        side: 'LONG',
        entryPrice: '100',
        exitPrice: '103',
        bars: [
          { high: '101', low: '99' },
          { high: '100', low: '95' },
          { high: '108', low: '97' },
          { high: '104', low: '98' },
        ],
      }),
    ).toEqual({ mfe: '8.0000', mae: '5.0000', exitEfficiency: '37.5000' });
  });
});

import type {
  ScannerAllowedTimeframe,
  ScannerConditionTree,
  ScannerLogicOp,
  ScannerUniverse,
} from './types.ts';

export interface SystemScannerSeedDef {
  code: string;
  name: string;
  description: string;
  timeframe: ScannerAllowedTimeframe;
  logic: ScannerLogicOp;
  universe: ScannerUniverse;
  conditions: ScannerConditionTree;
  parameters: Record<string, unknown>;
  allowPartial: boolean;
  isShared: true;
  isSystem: true;
}

export const SYSTEM_SCANNERS: SystemScannerSeedDef[] = [
  {
    code: 'SYS_52W_HIGH_BREAKOUT',
    name: '52-week high breakout',
    description: 'New 252-session high accompanied by 1.5x volume expansion.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'NEW_52W_HIGH' }, { type: 'VOLUME_SPIKE', multiple: '1.5', reference: 'AVG_20' }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_52W_LOW_BREAKDOWN',
    name: '52-week low breakdown',
    description: 'New 252-session low accompanied by 1.5x volume expansion.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'NEW_52W_LOW' }, { type: 'VOLUME_SPIKE', multiple: '1.5', reference: 'AVG_20' }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_NEAR_52W_HIGH',
    name: 'Within 3 % of 52-week high',
    description: 'Instruments trading within 3% of their 52-week high.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'NEAR_52W_HIGH', within_pct: '3' }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_VOLUME_SPIKE',
    name: 'Volume spike',
    description: 'Volume at least 3x the 20-session average while closing above SMA 50.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'VOLUME_SPIKE', multiple: '3.0', reference: 'AVG_20' },
          { type: 'CLOSE_ABOVE_SMA', period: 50 },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_GOLDEN_CROSS',
    name: 'Golden cross (50/200)',
    description: 'SMA 50 crosses above SMA 200 with trending ADX > 20.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'SMA_CROSS_ABOVE', fast: 50, slow: 200 },
          { type: 'ADX_ABOVE', value: '20' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_DEATH_CROSS',
    name: 'Death cross (50/200)',
    description: 'SMA 50 crosses below SMA 200 with trending ADX > 20.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'SMA_CROSS_BELOW', fast: 50, slow: 200 },
          { type: 'ADX_ABOVE', value: '20' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_OPEN_EQ_LOW',
    name: 'Open equals low',
    description: 'Session open equals low with above-average volume.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'OPEN_EQUALS_LOW', tolerance_ticks: 0 },
          { type: 'VOLUME_SPIKE', multiple: '1.2', reference: 'AVG_20' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_OPEN_EQ_HIGH',
    name: 'Open equals high',
    description: 'Session open equals high with zero tick tolerance.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'OPEN_EQUALS_HIGH', tolerance_ticks: 0 }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_OVERSOLD_UPTREND',
    name: 'Oversold in an uptrend',
    description: 'Close above 200-day moving average with short-term RSI below 35.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'CLOSE_ABOVE_SMA', period: 200 },
          { type: 'RSI_BELOW', value: '35' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_BREAKOUT_52W_MTF',
    name: '52-week breakout confirmed weekly',
    description: 'Daily 52-week high confirmed by weekly uptrend.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'NEW_52W_HIGH' }, { type: 'MTF_ALIGN', other_timeframe: '1W', rule: 'UP_TREND' }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_RENKO_BULL_REVERSAL',
    name: 'Renko bullish reversal',
    description: '1% Renko 2-brick reversal up while closing above SMA 50.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'RENKO_REVERSAL', brick_pct: 1, reversal_bricks: 2, direction: 'UP' },
          { type: 'CLOSE_ABOVE_SMA', period: 50 },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_RENKO_BEAR_REVERSAL',
    name: 'Renko bearish reversal',
    description: '1% Renko 2-brick reversal down while closing below SMA 50.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'RENKO_REVERSAL', brick_pct: 1, reversal_bricks: 2, direction: 'DOWN' },
          { type: 'CLOSE_BELOW_SMA', period: 50 },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_RENKO_5_UP',
    name: 'Five consecutive up bricks',
    description: 'Five consecutive 1% Renko up bricks.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'RENKO_CONSECUTIVE', brick_pct: 1, count: 5, direction: 'UP' }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_SQUEEZE_EXPANSION',
    name: 'Volatility squeeze',
    description: 'Bollinger bandwidth < 4% and ATR% < 2% indicating extreme volatility squeeze.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'BB_SQUEEZE', max_bandwidth_pct: '4' },
          { type: 'ATR_PCT_BELOW', value: '2' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_DELIVERY_ACCUMULATION',
    name: 'High-delivery accumulation',
    description: 'Delivery > 60%, positive price change > 1%, and 1.5x volume expansion.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'DELIVERY_ABOVE', value: '60' },
          { type: 'CHANGE_PCT_ABOVE', value: '1' },
          { type: 'VOLUME_SPIKE', multiple: '1.5', reference: 'AVG_20' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_MTF_UPTREND',
    name: 'Multi-timeframe uptrend',
    description: 'Close above daily SMA 200 confirmed by weekly close above weekly SMA 200.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'CLOSE_ABOVE_SMA', period: 200 },
          { type: 'MTF_ALIGN', other_timeframe: '1W', rule: 'ABOVE_SMA200' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_BREADTH_THRUST',
    name: 'Breadth thrust',
    description: 'Group Renko positive breadth exceeds 75%.',
    timeframe: '1D',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [{ type: 'BREADTH_ABOVE', group_code: 'NIFTY500', brick_pct: 1, value: '75' }],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
  {
    code: 'SYS_INTRADAY_MOMENTUM',
    name: 'Intraday momentum',
    description: '15m close above SMA 50, RSI > 60, and 2x volume expansion.',
    timeframe: '15m',
    logic: 'AND',
    universe: { type: 'GROUP', code: 'NIFTY500' },
    conditions: {
      schema: 'scanner-conditions/v1',
      root: {
        op: 'AND',
        children: [
          { type: 'CLOSE_ABOVE_SMA', period: 50 },
          { type: 'RSI_ABOVE', value: '60' },
          { type: 'VOLUME_SPIKE', multiple: '2.0', reference: 'AVG_20' },
        ],
      },
    },
    parameters: {},
    allowPartial: false,
    isShared: true,
    isSystem: true,
  },
];

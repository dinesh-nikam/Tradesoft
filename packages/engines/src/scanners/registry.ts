import type {
  ScannerAllowedTimeframe,
  ScannerConditionGroup,
  ScannerConditionMeta,
  ScannerConditionsRegistryResponse,
} from './types.ts';

export interface BindCollector {
  add(value: unknown): string;
}

export interface ConditionCompileContext {
  binds: BindCollector;
  params: Record<string, unknown>;
  baseTableAlias: string; // 's'
  instrumentTableAlias: string; // 'i'
  mtfTableAlias?: string | undefined; // 'mtf'
  conditionTimeframe?: ScannerAllowedTimeframe | undefined;
}

export interface ConditionDefinition {
  type: string;
  group: ScannerConditionGroup;
  label: string;
  description: string;
  params: ScannerConditionMeta['params'];
  fixedParams?: Record<string, unknown>;
  supportedTimeframes: ScannerAllowedTimeframe[];
  displayColumns: string[];
  compile: (ctx: ConditionCompileContext) => string;
}

export const SCANNER_LIMITS = {
  maxDepth: 6,
  maxNodes: 25,
  maxMtfAlign: 1,
  maxUniverseIds: 5000,
} as const;

export const SCANNER_REGISTRY_VERSION = '2026-02-01.3';

export const ALL_SCANNER_TIMEFRAMES: ScannerAllowedTimeframe[] = ['15m', '60m', '75m', '1D', '1W', '1M'];

const SMA_COLS: Record<number, string> = {
  20: 'sma_20',
  50: 'sma_50',
  200: 'sma_200',
};

const PREV_SMA_COLS: Record<number, string> = {
  50: 'prev_sma_50',
  200: 'prev_sma_200',
};

const VOLUME_REF_COLS: Record<string, string> = {
  AVG_5: 'avg_volume_5',
  AVG_10: 'avg_volume_10',
  AVG_20: 'avg_volume_20',
  AVG_50: 'avg_volume_50',
};

export const SCANNER_CONDITION_REGISTRY: Record<string, ConditionDefinition> = {
  // -------------------------------------------------------------------------
  // TREND
  // -------------------------------------------------------------------------
  CLOSE_ABOVE_SMA: {
    type: 'CLOSE_ABOVE_SMA',
    group: 'TREND',
    label: 'Close above SMA',
    description: 'Current closing price is strictly above the selected SMA.',
    params: [
      {
        name: 'period',
        kind: 'INTEGER',
        required: true,
        default: 200,
        values: ['20', '50', '200'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'sma_20', 'sma_50', 'sma_200'],
    compile({ params, baseTableAlias, conditionTimeframe, mtfTableAlias }) {
      const alias = conditionTimeframe && mtfTableAlias ? mtfTableAlias : baseTableAlias;
      const period = Number(params.period ?? 200);
      const col = SMA_COLS[period];
      if (!col) throw new Error(`Invalid SMA period: ${period}`);
      return `${alias}.close is not null and ${alias}.${col} is not null and ${alias}.close > ${alias}.${col}`;
    },
  },

  CLOSE_BELOW_SMA: {
    type: 'CLOSE_BELOW_SMA',
    group: 'TREND',
    label: 'Close below SMA',
    description: 'Current closing price is strictly below the selected SMA.',
    params: [
      {
        name: 'period',
        kind: 'INTEGER',
        required: true,
        default: 200,
        values: ['20', '50', '200'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'sma_20', 'sma_50', 'sma_200'],
    compile({ params, baseTableAlias, conditionTimeframe, mtfTableAlias }) {
      const alias = conditionTimeframe && mtfTableAlias ? mtfTableAlias : baseTableAlias;
      const period = Number(params.period ?? 200);
      const col = SMA_COLS[period];
      if (!col) throw new Error(`Invalid SMA period: ${period}`);
      return `${alias}.close is not null and ${alias}.${col} is not null and ${alias}.close < ${alias}.${col}`;
    },
  },

  SMA_CROSS_ABOVE: {
    type: 'SMA_CROSS_ABOVE',
    group: 'TREND',
    label: 'SMA cross above',
    description: 'Faster SMA crosses above slower SMA (Golden Cross when fast=50, slow=200).',
    params: [
      {
        name: 'fast',
        kind: 'INTEGER',
        required: true,
        default: 50,
        values: ['20', '50'],
      },
      {
        name: 'slow',
        kind: 'INTEGER',
        required: true,
        default: 200,
        values: ['50', '200'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'sma_20', 'sma_50', 'sma_200', 'prev_sma_50', 'prev_sma_200'],
    compile({ params, baseTableAlias }) {
      const fast = Number(params.fast ?? 50);
      const slow = Number(params.slow ?? 200);
      const fastCol = SMA_COLS[fast];
      const slowCol = SMA_COLS[slow];
      const prevFastCol = PREV_SMA_COLS[fast];
      const prevSlowCol = PREV_SMA_COLS[slow];
      if (!fastCol || !slowCol || !prevFastCol || !prevSlowCol) {
        throw new Error(`Invalid SMA cross periods: fast=${fast}, slow=${slow}`);
      }
      return `${baseTableAlias}.${prevFastCol} is not null and ${baseTableAlias}.${prevSlowCol} is not null and ${baseTableAlias}.${fastCol} is not null and ${baseTableAlias}.${slowCol} is not null and ${baseTableAlias}.${prevFastCol} <= ${baseTableAlias}.${prevSlowCol} and ${baseTableAlias}.${fastCol} > ${baseTableAlias}.${slowCol}`;
    },
  },

  SMA_CROSS_BELOW: {
    type: 'SMA_CROSS_BELOW',
    group: 'TREND',
    label: 'SMA cross below',
    description: 'Faster SMA crosses below slower SMA (Death Cross when fast=50, slow=200).',
    params: [
      {
        name: 'fast',
        kind: 'INTEGER',
        required: true,
        default: 50,
        values: ['20', '50'],
      },
      {
        name: 'slow',
        kind: 'INTEGER',
        required: true,
        default: 200,
        values: ['50', '200'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'sma_20', 'sma_50', 'sma_200', 'prev_sma_50', 'prev_sma_200'],
    compile({ params, baseTableAlias }) {
      const fast = Number(params.fast ?? 50);
      const slow = Number(params.slow ?? 200);
      const fastCol = SMA_COLS[fast];
      const slowCol = SMA_COLS[slow];
      const prevFastCol = PREV_SMA_COLS[fast];
      const prevSlowCol = PREV_SMA_COLS[slow];
      if (!fastCol || !slowCol || !prevFastCol || !prevSlowCol) {
        throw new Error(`Invalid SMA cross periods: fast=${fast}, slow=${slow}`);
      }
      return `${baseTableAlias}.${prevFastCol} is not null and ${baseTableAlias}.${prevSlowCol} is not null and ${baseTableAlias}.${fastCol} is not null and ${baseTableAlias}.${slowCol} is not null and ${baseTableAlias}.${prevFastCol} >= ${baseTableAlias}.${prevSlowCol} and ${baseTableAlias}.${fastCol} < ${baseTableAlias}.${slowCol}`;
    },
  },

  EMA_CROSS_ABOVE: {
    type: 'EMA_CROSS_ABOVE',
    group: 'TREND',
    label: 'EMA cross above',
    description: 'Faster EMA crosses above slower EMA.',
    params: [
      {
        name: 'fast',
        kind: 'INTEGER',
        required: true,
        default: 20,
        values: ['20'],
      },
      {
        name: 'slow',
        kind: 'INTEGER',
        required: true,
        default: 50,
        values: ['50'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'ema_20', 'ema_50', 'prev_ema_20'],
    compile({ params, baseTableAlias }) {
      const fast = Number(params.fast ?? 20);
      const slow = Number(params.slow ?? 50);
      if (fast !== 20 || slow !== 50) {
        throw new Error(`Unsupported EMA periods: fast=${fast}, slow=${slow}`);
      }
      return `${baseTableAlias}.prev_ema_20 is not null and ${baseTableAlias}.ema_50 is not null and ${baseTableAlias}.ema_20 is not null and ${baseTableAlias}.prev_ema_20 <= ${baseTableAlias}.ema_50 and ${baseTableAlias}.ema_20 > ${baseTableAlias}.ema_50`;
    },
  },

  EMA_CROSS_BELOW: {
    type: 'EMA_CROSS_BELOW',
    group: 'TREND',
    label: 'EMA cross below',
    description: 'Faster EMA crosses below slower EMA.',
    params: [
      {
        name: 'fast',
        kind: 'INTEGER',
        required: true,
        default: 20,
        values: ['20'],
      },
      {
        name: 'slow',
        kind: 'INTEGER',
        required: true,
        default: 50,
        values: ['50'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'ema_20', 'ema_50', 'prev_ema_20'],
    compile({ params, baseTableAlias }) {
      const fast = Number(params.fast ?? 20);
      const slow = Number(params.slow ?? 50);
      if (fast !== 20 || slow !== 50) {
        throw new Error(`Unsupported EMA periods: fast=${fast}, slow=${slow}`);
      }
      return `${baseTableAlias}.prev_ema_20 is not null and ${baseTableAlias}.ema_50 is not null and ${baseTableAlias}.ema_20 is not null and ${baseTableAlias}.prev_ema_20 >= ${baseTableAlias}.ema_50 and ${baseTableAlias}.ema_20 < ${baseTableAlias}.ema_50`;
    },
  },

  ADX_ABOVE: {
    type: 'ADX_ABOVE',
    group: 'TREND',
    label: 'ADX above',
    description: 'ADX trend strength exceeds threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '25',
        min: '0',
        max: '100',
        scale: 2,
      },
    ],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['adx_14'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '25'));
      return `${baseTableAlias}.adx_14 is not null and ${baseTableAlias}.adx_14 > ${p}::numeric`;
    },
  },

  MTF_ALIGN: {
    type: 'MTF_ALIGN',
    group: 'TREND',
    label: 'Multi-timeframe align',
    description: 'Secondary timeframe confirms higher timeframe trend or momentum.',
    params: [
      {
        name: 'other_timeframe',
        kind: 'ENUM',
        required: true,
        default: '1W',
        values: ['15m', '60m', '75m', '1D', '1W', '1M'],
      },
      {
        name: 'rule',
        kind: 'ENUM',
        required: true,
        default: 'ABOVE_SMA200',
        values: ['ABOVE_SMA200', 'RSI_ABOVE_50', 'UP_TREND', 'VOLUME_SPIKE'],
      },
      {
        name: 'multiple',
        kind: 'DECIMAL',
        required: false,
        default: '2.0',
        min: '0.1',
        max: '100',
        scale: 2,
      },
      {
        name: 'reference',
        kind: 'ENUM',
        required: false,
        default: 'AVG_20',
        values: ['AVG_5', 'AVG_10', 'AVG_20', 'AVG_50', 'PREV'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'sma_200', 'rsi_14', 'volume'],
    compile({ binds, params, mtfTableAlias }) {
      const alias = mtfTableAlias ?? 'mtf';
      const rule = String(params.rule ?? 'ABOVE_SMA200');
      if (rule === 'ABOVE_SMA200') {
        return `${alias}.close is not null and ${alias}.sma_200 is not null and ${alias}.close > ${alias}.sma_200`;
      }
      if (rule === 'RSI_ABOVE_50') {
        return `${alias}.rsi_14 is not null and ${alias}.rsi_14 > 50`;
      }
      if (rule === 'UP_TREND') {
        return `${alias}.close is not null and ${alias}.sma_50 is not null and ${alias}.sma_200 is not null and ${alias}.close > ${alias}.sma_50 and ${alias}.sma_50 > ${alias}.sma_200`;
      }
      if (rule === 'VOLUME_SPIKE') {
        const multiple = binds.add(String(params.multiple ?? '2.0'));
        const ref = String(params.reference ?? 'AVG_20');
        if (ref === 'PREV') {
          return `${alias}.volume is not null and ${alias}.prev_volume is not null and ${alias}.prev_volume > 0 and ${alias}.volume >= ${multiple}::numeric * ${alias}.prev_volume`;
        }
        const col = VOLUME_REF_COLS[ref] ?? 'avg_volume_20';
        return `${alias}.volume is not null and ${alias}.${col} is not null and ${alias}.volume >= ${multiple}::numeric * ${alias}.${col}`;
      }
      throw new Error(`Unsupported MTF_ALIGN rule: ${rule}`);
    },
  },

  // -------------------------------------------------------------------------
  // MOMENTUM
  // -------------------------------------------------------------------------
  RSI_ABOVE: {
    type: 'RSI_ABOVE',
    group: 'MOMENTUM',
    label: 'RSI above',
    description: 'Relative Strength Index exceeds threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '60',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['rsi_14'],
    compile({ binds, params, baseTableAlias, conditionTimeframe, mtfTableAlias }) {
      const alias = conditionTimeframe && mtfTableAlias ? mtfTableAlias : baseTableAlias;
      const p = binds.add(String(params.value ?? '60'));
      return `${alias}.rsi_14 is not null and ${alias}.rsi_14 > ${p}::numeric`;
    },
  },

  RSI_BELOW: {
    type: 'RSI_BELOW',
    group: 'MOMENTUM',
    label: 'RSI below',
    description: 'Relative Strength Index is below threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '40',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['rsi_14'],
    compile({ binds, params, baseTableAlias, conditionTimeframe, mtfTableAlias }) {
      const alias = conditionTimeframe && mtfTableAlias ? mtfTableAlias : baseTableAlias;
      const p = binds.add(String(params.value ?? '40'));
      return `${alias}.rsi_14 is not null and ${alias}.rsi_14 < ${p}::numeric`;
    },
  },

  RSI_BETWEEN: {
    type: 'RSI_BETWEEN',
    group: 'MOMENTUM',
    label: 'RSI between',
    description: 'Relative Strength Index is bounded within range [low, high].',
    params: [
      {
        name: 'low',
        kind: 'DECIMAL',
        required: true,
        default: '40',
        min: '0',
        max: '100',
        scale: 4,
      },
      {
        name: 'high',
        kind: 'DECIMAL',
        required: true,
        default: '60',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['rsi_14'],
    compile({ binds, params, baseTableAlias }) {
      const pLow = binds.add(String(params.low ?? '40'));
      const pHigh = binds.add(String(params.high ?? '60'));
      return `${baseTableAlias}.rsi_14 is not null and ${baseTableAlias}.rsi_14 between ${pLow}::numeric and ${pHigh}::numeric`;
    },
  },

  DI_BULLISH: {
    type: 'DI_BULLISH',
    group: 'MOMENTUM',
    label: 'DI bullish cross',
    description: 'Directional Indicator +DI is greater than -DI.',
    params: [],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['di_plus_14', 'di_minus_14'],
    compile({ baseTableAlias }) {
      return `${baseTableAlias}.di_plus_14 is not null and ${baseTableAlias}.di_minus_14 is not null and ${baseTableAlias}.di_plus_14 > ${baseTableAlias}.di_minus_14`;
    },
  },

  DI_BEARISH: {
    type: 'DI_BEARISH',
    group: 'MOMENTUM',
    label: 'DI bearish cross',
    description: 'Directional Indicator -DI is greater than +DI.',
    params: [],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['di_plus_14', 'di_minus_14'],
    compile({ baseTableAlias }) {
      return `${baseTableAlias}.di_plus_14 is not null and ${baseTableAlias}.di_minus_14 is not null and ${baseTableAlias}.di_minus_14 > ${baseTableAlias}.di_plus_14`;
    },
  },

  CHANGE_PCT_ABOVE: {
    type: 'CHANGE_PCT_ABOVE',
    group: 'MOMENTUM',
    label: 'Change % above',
    description: 'Session percentage change is greater than threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '2.0',
        min: '-100',
        max: '1000',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'prev_close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '2.0'));
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.prev_close is not null and ${baseTableAlias}.prev_close > 0 and ${baseTableAlias}.close > ${baseTableAlias}.prev_close * (1 + ${p}::numeric / 100)`;
    },
  },

  CHANGE_PCT_BELOW: {
    type: 'CHANGE_PCT_BELOW',
    group: 'MOMENTUM',
    label: 'Change % below',
    description: 'Session percentage change is less than threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '-2.0',
        min: '-100',
        max: '1000',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'prev_close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '-2.0'));
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.prev_close is not null and ${baseTableAlias}.prev_close > 0 and ${baseTableAlias}.close < ${baseTableAlias}.prev_close * (1 + ${p}::numeric / 100)`;
    },
  },

  // -------------------------------------------------------------------------
  // VOLATILITY
  // -------------------------------------------------------------------------
  ATR_PCT_ABOVE: {
    type: 'ATR_PCT_ABOVE',
    group: 'VOLATILITY',
    label: 'ATR % above',
    description: 'Average True Range as percentage of close exceeds threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '3.0',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['atr_14', 'close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '3.0'));
      return `${baseTableAlias}.atr_14 is not null and ${baseTableAlias}.close is not null and ${baseTableAlias}.close > 0 and (${baseTableAlias}.atr_14 / ${baseTableAlias}.close * 100) > ${p}::numeric`;
    },
  },

  ATR_PCT_BELOW: {
    type: 'ATR_PCT_BELOW',
    group: 'VOLATILITY',
    label: 'ATR % below',
    description: 'Average True Range as percentage of close is below threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '1.5',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    fixedParams: { period: 14 },
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['atr_14', 'close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '1.5'));
      return `${baseTableAlias}.atr_14 is not null and ${baseTableAlias}.close is not null and ${baseTableAlias}.close > 0 and (${baseTableAlias}.atr_14 / ${baseTableAlias}.close * 100) < ${p}::numeric`;
    },
  },

  BB_SQUEEZE: {
    type: 'BB_SQUEEZE',
    group: 'VOLATILITY',
    label: 'Bollinger bandwidth squeeze',
    description: 'Bollinger Bandwidth % is below threshold, indicating volatility contraction.',
    params: [
      {
        name: 'max_bandwidth_pct',
        kind: 'DECIMAL',
        required: true,
        default: '4.0',
        min: '0.1',
        max: '50',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['bb_upper_20_2', 'bb_middle_20_2', 'bb_lower_20_2'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.max_bandwidth_pct ?? '4.0'));
      return `${baseTableAlias}.bb_upper_20_2 is not null and ${baseTableAlias}.bb_lower_20_2 is not null and ${baseTableAlias}.bb_middle_20_2 is not null and ${baseTableAlias}.bb_middle_20_2 > 0 and ((${baseTableAlias}.bb_upper_20_2 - ${baseTableAlias}.bb_lower_20_2) / ${baseTableAlias}.bb_middle_20_2 * 100) < ${p}::numeric`;
    },
  },

  BB_BREAKOUT_UP: {
    type: 'BB_BREAKOUT_UP',
    group: 'VOLATILITY',
    label: 'Bollinger breakout up',
    description: 'Closing price is above the upper Bollinger Band.',
    params: [],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'bb_upper_20_2'],
    compile({ baseTableAlias }) {
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.bb_upper_20_2 is not null and ${baseTableAlias}.close > ${baseTableAlias}.bb_upper_20_2`;
    },
  },

  BB_BREAKDOWN: {
    type: 'BB_BREAKDOWN',
    group: 'VOLATILITY',
    label: 'Bollinger breakdown',
    description: 'Closing price is below the lower Bollinger Band.',
    params: [],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close', 'bb_lower_20_2'],
    compile({ baseTableAlias }) {
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.bb_lower_20_2 is not null and ${baseTableAlias}.close < ${baseTableAlias}.bb_lower_20_2`;
    },
  },

  // -------------------------------------------------------------------------
  // VOLUME
  // -------------------------------------------------------------------------
  VOLUME_SPIKE: {
    type: 'VOLUME_SPIKE',
    group: 'VOLUME',
    label: 'Volume spike',
    description: 'Volume exceeds a multiple of the moving average or previous volume.',
    params: [
      {
        name: 'multiple',
        kind: 'DECIMAL',
        required: true,
        default: '2.0',
        min: '0.1',
        max: '100',
        scale: 2,
      },
      {
        name: 'reference',
        kind: 'ENUM',
        required: true,
        default: 'AVG_20',
        values: ['AVG_5', 'AVG_10', 'AVG_20', 'AVG_50', 'PREV'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: [
      'volume',
      'prev_volume',
      'avg_volume_5',
      'avg_volume_10',
      'avg_volume_20',
      'avg_volume_50',
    ],
    compile({ binds, params, baseTableAlias, conditionTimeframe, mtfTableAlias }) {
      const alias = conditionTimeframe && mtfTableAlias ? mtfTableAlias : baseTableAlias;
      const multiple = binds.add(String(params.multiple ?? '2.0'));
      const ref = String(params.reference ?? 'AVG_20');
      if (ref === 'PREV') {
        return `${alias}.volume is not null and ${alias}.prev_volume is not null and ${alias}.prev_volume > 0 and ${alias}.volume >= ${multiple}::numeric * ${alias}.prev_volume`;
      }
      const col = VOLUME_REF_COLS[ref] ?? 'avg_volume_20';
      return `${alias}.volume is not null and ${alias}.${col} is not null and ${alias}.volume >= ${multiple}::numeric * ${alias}.${col}`;
    },
  },

  DELIVERY_ABOVE: {
    type: 'DELIVERY_ABOVE',
    group: 'VOLUME',
    label: 'Delivery % above',
    description: 'Delivery percentage of traded quantity exceeds threshold.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '50.0',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ['1D'],
    displayColumns: ['delivery_pct', 'volume'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '50.0'));
      return `${baseTableAlias}.delivery_pct is not null and ${baseTableAlias}.delivery_pct > ${p}::numeric`;
    },
  },

  // -------------------------------------------------------------------------
  // PRICE ACTION
  // -------------------------------------------------------------------------
  PRICE_ABOVE: {
    type: 'PRICE_ABOVE',
    group: 'PRICE_ACTION',
    label: 'Price above',
    description: 'Current closing price is strictly above value.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '100',
        min: '0.01',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '100'));
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.close > ${p}::numeric`;
    },
  },

  PRICE_BELOW: {
    type: 'PRICE_BELOW',
    group: 'PRICE_ACTION',
    label: 'Price below',
    description: 'Current closing price is strictly below value.',
    params: [
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '1000',
        min: '0.01',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.value ?? '1000'));
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.close < ${p}::numeric`;
    },
  },

  NEAR_52W_HIGH: {
    type: 'NEAR_52W_HIGH',
    group: 'PRICE_ACTION',
    label: 'Near 52-week high',
    description: 'Close is within percentage of 252-session high (e.g. within 3%).',
    params: [
      {
        name: 'within_pct',
        kind: 'DECIMAL',
        required: true,
        default: '3.0',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ['1D'],
    displayColumns: ['close', 'high_252', 'pct_from_high_252'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.within_pct ?? '3.0'));
      return `${baseTableAlias}.pct_from_high_252 is not null and ${baseTableAlias}.pct_from_high_252 >= -(${p}::numeric)`;
    },
  },

  NEAR_52W_LOW: {
    type: 'NEAR_52W_LOW',
    group: 'PRICE_ACTION',
    label: 'Near 52-week low',
    description: 'Close is within percentage of 252-session low.',
    params: [
      {
        name: 'within_pct',
        kind: 'DECIMAL',
        required: true,
        default: '3.0',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ['1D'],
    displayColumns: ['close', 'low_252', 'pct_from_low_252'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.within_pct ?? '3.0'));
      return `${baseTableAlias}.pct_from_low_252 is not null and ${baseTableAlias}.pct_from_low_252 <= ${p}::numeric`;
    },
  },

  NEW_52W_HIGH: {
    type: 'NEW_52W_HIGH',
    group: 'PRICE_ACTION',
    label: 'New 52-week high',
    description: 'Close is at or above the 252-session high.',
    params: [],
    supportedTimeframes: ['1D'],
    displayColumns: ['close', 'high_252'],
    compile({ baseTableAlias }) {
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.high_252 is not null and ${baseTableAlias}.close >= ${baseTableAlias}.high_252`;
    },
  },

  NEW_52W_LOW: {
    type: 'NEW_52W_LOW',
    group: 'PRICE_ACTION',
    label: 'New 52-week low',
    description: 'Close is at or below the 252-session low.',
    params: [],
    supportedTimeframes: ['1D'],
    displayColumns: ['close', 'low_252'],
    compile({ baseTableAlias }) {
      return `${baseTableAlias}.close is not null and ${baseTableAlias}.low_252 is not null and ${baseTableAlias}.close <= ${baseTableAlias}.low_252`;
    },
  },

  OPEN_EQUALS_LOW: {
    type: 'OPEN_EQUALS_LOW',
    group: 'PRICE_ACTION',
    label: 'Open equals low',
    description: 'Session open equals low within tick tolerance (bullish rejection).',
    params: [
      {
        name: 'tolerance_ticks',
        kind: 'INTEGER',
        required: false,
        default: 0,
        min: '0',
        max: '10',
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['open', 'low', 'close'],
    compile({ binds, params, baseTableAlias, instrumentTableAlias }) {
      const ticks = binds.add(Number(params.tolerance_ticks ?? 0));
      return `${baseTableAlias}.open is not null and ${baseTableAlias}.low is not null and ${baseTableAlias}.open <= ${baseTableAlias}.low + (${ticks}::numeric * ${instrumentTableAlias}.tick_size)`;
    },
  },

  OPEN_EQUALS_HIGH: {
    type: 'OPEN_EQUALS_HIGH',
    group: 'PRICE_ACTION',
    label: 'Open equals high',
    description: 'Session open equals high within tick tolerance (bearish rejection).',
    params: [
      {
        name: 'tolerance_ticks',
        kind: 'INTEGER',
        required: false,
        default: 0,
        min: '0',
        max: '10',
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['open', 'high', 'close'],
    compile({ binds, params, baseTableAlias, instrumentTableAlias }) {
      const ticks = binds.add(Number(params.tolerance_ticks ?? 0));
      return `${baseTableAlias}.open is not null and ${baseTableAlias}.high is not null and ${baseTableAlias}.open >= ${baseTableAlias}.high - (${ticks}::numeric * ${instrumentTableAlias}.tick_size)`;
    },
  },

  GAP_UP: {
    type: 'GAP_UP',
    group: 'PRICE_ACTION',
    label: 'Gap up %',
    description: 'Session open is at least min_pct above previous close.',
    params: [
      {
        name: 'min_pct',
        kind: 'DECIMAL',
        required: true,
        default: '1.0',
        min: '0.1',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['open', 'prev_close', 'close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.min_pct ?? '1.0'));
      return `${baseTableAlias}.prev_close is not null and ${baseTableAlias}.open is not null and ${baseTableAlias}.prev_close > 0 and ((${baseTableAlias}.open - ${baseTableAlias}.prev_close) / ${baseTableAlias}.prev_close * 100) >= ${p}::numeric`;
    },
  },

  GAP_DOWN: {
    type: 'GAP_DOWN',
    group: 'PRICE_ACTION',
    label: 'Gap down %',
    description: 'Session open is at least min_pct below previous close.',
    params: [
      {
        name: 'min_pct',
        kind: 'DECIMAL',
        required: true,
        default: '1.0',
        min: '0.1',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['open', 'prev_close', 'close'],
    compile({ binds, params, baseTableAlias }) {
      const p = binds.add(String(params.min_pct ?? '1.0'));
      return `${baseTableAlias}.prev_close is not null and ${baseTableAlias}.open is not null and ${baseTableAlias}.prev_close > 0 and ((${baseTableAlias}.open - ${baseTableAlias}.prev_close) / ${baseTableAlias}.prev_close * 100) <= -(${p}::numeric)`;
    },
  },

  ZIGZAG_RETRACE_NEAR: {
    type: 'ZIGZAG_RETRACE_NEAR',
    group: 'PRICE_ACTION',
    label: 'ZigZag retrace near',
    description: 'Last ZigZag wave retracement ratio is within tolerance of target ratio (e.g. 0.618 Fib).',
    params: [
      {
        name: 'ratio',
        kind: 'DECIMAL',
        required: true,
        default: '0.618',
        min: '0.01',
        max: '5.0',
        scale: 4,
      },
      {
        name: 'tolerance_pct',
        kind: 'DECIMAL',
        required: true,
        default: '5.0',
        min: '0.1',
        max: '50.0',
        scale: 4,
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const targetRatio = binds.add(String(params.ratio ?? '0.618'));
      const tolPct = binds.add(String(params.tolerance_pct ?? '5.0'));
      return `${baseTableAlias}.extra->'zigzag'->>'last_retrace_ratio' is not null and abs(((${baseTableAlias}.extra->'zigzag'->>'last_retrace_ratio')::numeric - ${targetRatio}::numeric)) <= (${targetRatio}::numeric * ${tolPct}::numeric / 100)`;
    },
  },

  // -------------------------------------------------------------------------
  // RELATIVE STRENGTH & BREADTH & RENKO
  // -------------------------------------------------------------------------
  RENKO_REVERSAL: {
    type: 'RENKO_REVERSAL',
    group: 'RELATIVE_STRENGTH',
    label: 'Renko reversal',
    description: 'Latest Renko brick is a reversal in the specified direction.',
    params: [
      {
        name: 'brick_pct',
        kind: 'DECIMAL',
        required: true,
        default: '1.0',
        values: ['0.1', '0.15', '0.25', '0.5', '1', '2', '3', '5'],
      },
      {
        name: 'reversal_bricks',
        kind: 'INTEGER',
        required: true,
        default: 2,
        values: ['1', '2', '3', '4', '5'],
      },
      {
        name: 'direction',
        kind: 'ENUM',
        required: true,
        default: 'UP',
        values: ['UP', 'DOWN'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const bp = binds.add(Number(params.brick_pct ?? 1.0));
      const rb = binds.add(Number(params.reversal_bricks ?? 2));
      const dir = binds.add(String(params.direction ?? 'UP'));
      return `exists (
        select 1 from an.renko_brick_set rbs
        join lateral (
          select rb.is_reversal, rb.direction
          from an.renko_brick rb
          where rb.brick_set_id = rbs.id
          order by rb.seq desc
          limit 1
        ) lb on true
        where rbs.instrument_id = ${baseTableAlias}.instrument_id
          and rbs.source_timeframe = ${baseTableAlias}.timeframe
          and rbs.brick_pct = ${bp}::numeric
          and rbs.reversal_bricks = ${rb}::smallint
          and lb.is_reversal = true
          and lb.direction = ${dir}
      )`;
    },
  },

  RENKO_CONSECUTIVE: {
    type: 'RENKO_CONSECUTIVE',
    group: 'RELATIVE_STRENGTH',
    label: 'Renko consecutive bricks',
    description: 'Last N Renko bricks are all in the specified direction.',
    params: [
      {
        name: 'brick_pct',
        kind: 'DECIMAL',
        required: true,
        default: '1.0',
        values: ['0.1', '0.15', '0.25', '0.5', '1', '2', '3', '5'],
      },
      {
        name: 'count',
        kind: 'INTEGER',
        required: true,
        default: 5,
        min: '2',
        max: '20',
      },
      {
        name: 'direction',
        kind: 'ENUM',
        required: true,
        default: 'UP',
        values: ['UP', 'DOWN'],
      },
    ],
    supportedTimeframes: ALL_SCANNER_TIMEFRAMES,
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const bp = binds.add(Number(params.brick_pct ?? 1.0));
      const cnt = Number(params.count ?? 5);
      const cntParam = binds.add(cnt);
      const dir = binds.add(String(params.direction ?? 'UP'));
      return `exists (
        select 1 from an.renko_brick_set rbs
        where rbs.instrument_id = ${baseTableAlias}.instrument_id
          and rbs.source_timeframe = ${baseTableAlias}.timeframe
          and rbs.brick_pct = ${bp}::numeric
          and rbs.brick_count >= ${cntParam}
          and (
            select count(*)
            from (
              select rb.direction
              from an.renko_brick rb
              where rb.brick_set_id = rbs.id
              order by rb.seq desc
              limit ${cnt}
            ) sub
            where sub.direction = ${dir}
          ) = ${cntParam}
      )`;
    },
  },

  BREADTH_ABOVE: {
    type: 'BREADTH_ABOVE',
    group: 'RELATIVE_STRENGTH',
    label: 'Market breadth % above',
    description: 'Group Renko breadth positive percentage is above threshold (breadth thrust).',
    params: [
      {
        name: 'group_code',
        kind: 'STRING',
        required: true,
        default: 'NIFTY500',
      },
      {
        name: 'brick_pct',
        kind: 'DECIMAL',
        required: true,
        default: '1.0',
        values: ['0.1', '0.15', '0.25', '0.5', '1', '2', '3', '5'],
      },
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '75.0',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ['1D'],
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const grp = binds.add(String(params.group_code ?? 'NIFTY500'));
      const bp = binds.add(Number(params.brick_pct ?? 1.0));
      const val = binds.add(String(params.value ?? '75.0'));
      return `exists (
        select 1 from an.breadth_snapshot bs
        join ref.market_group g on g.id = bs.group_id
        where g.code = ${grp}
          and bs.timeframe = ${baseTableAlias}.timeframe
          and bs.brick_pct = ${bp}::numeric
          and bs.session_date = ${baseTableAlias}.session_date
          and bs.positive_pct > ${val}::numeric
      )`;
    },
  },

  BREADTH_BELOW: {
    type: 'BREADTH_BELOW',
    group: 'RELATIVE_STRENGTH',
    label: 'Market breadth % below',
    description: 'Group Renko breadth positive percentage is below threshold.',
    params: [
      {
        name: 'group_code',
        kind: 'STRING',
        required: true,
        default: 'NIFTY500',
      },
      {
        name: 'brick_pct',
        kind: 'DECIMAL',
        required: true,
        default: '1.0',
        values: ['0.1', '0.15', '0.25', '0.5', '1', '2', '3', '5'],
      },
      {
        name: 'value',
        kind: 'DECIMAL',
        required: true,
        default: '25.0',
        min: '0',
        max: '100',
        scale: 4,
      },
    ],
    supportedTimeframes: ['1D'],
    displayColumns: ['close'],
    compile({ binds, params, baseTableAlias }) {
      const grp = binds.add(String(params.group_code ?? 'NIFTY500'));
      const bp = binds.add(Number(params.brick_pct ?? 1.0));
      const val = binds.add(String(params.value ?? '25.0'));
      return `exists (
        select 1 from an.breadth_snapshot bs
        join ref.market_group g on g.id = bs.group_id
        where g.code = ${grp}
          and bs.timeframe = ${baseTableAlias}.timeframe
          and bs.brick_pct = ${bp}::numeric
          and bs.session_date = ${baseTableAlias}.session_date
          and bs.positive_pct < ${val}::numeric
      )`;
    },
  },
};

export function getScannerConditionsRegistry(): ScannerConditionsRegistryResponse {
  return {
    schema: 'scanner-conditions/v1',
    registryVersion: SCANNER_REGISTRY_VERSION,
    limits: {
      maxDepth: SCANNER_LIMITS.maxDepth,
      maxNodes: SCANNER_LIMITS.maxNodes,
      maxMtfAlign: SCANNER_LIMITS.maxMtfAlign,
      maxUniverseIds: SCANNER_LIMITS.maxUniverseIds,
    },
    timeframes: ALL_SCANNER_TIMEFRAMES,
    groups: [
      { key: 'TREND', label: 'Trend' },
      { key: 'MOMENTUM', label: 'Momentum' },
      { key: 'VOLATILITY', label: 'Volatility' },
      { key: 'VOLUME', label: 'Volume' },
      { key: 'RELATIVE_STRENGTH', label: 'Relative strength' },
      { key: 'PRICE_ACTION', label: 'Price action' },
    ],
    conditions: Object.values(SCANNER_CONDITION_REGISTRY).map((def) => ({
      type: def.type,
      group: def.group,
      label: def.label,
      description: def.description,
      params: def.params,
      ...(def.fixedParams ? { fixedParams: def.fixedParams } : {}),
      supportedTimeframes: def.supportedTimeframes,
    })),
  };
}

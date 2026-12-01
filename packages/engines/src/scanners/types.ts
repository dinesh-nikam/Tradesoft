export const SCANNER_ALLOWED_TIMEFRAMES = ['15m', '60m', '75m', '1D', '1W', '1M'] as const;
export type ScannerAllowedTimeframe = (typeof SCANNER_ALLOWED_TIMEFRAMES)[number];

export const SCANNER_CONDITION_GROUPS = [
  'TREND',
  'MOMENTUM',
  'VOLATILITY',
  'VOLUME',
  'RELATIVE_STRENGTH',
  'PRICE_ACTION',
] as const;
export type ScannerConditionGroup = (typeof SCANNER_CONDITION_GROUPS)[number];

export const SCANNER_LOGIC_OPS = ['AND', 'OR'] as const;
export type ScannerLogicOp = (typeof SCANNER_LOGIC_OPS)[number];

export type ScannerUniverse =
  | { type: 'GROUP'; code: string; includeSynthetic?: boolean | undefined }
  | { type: 'INDEX'; symbol: string; includeSynthetic?: boolean | undefined }
  | { type: 'INSTRUMENTS'; ids: string[]; includeSynthetic?: boolean | undefined }
  | { type: 'ALL'; exchange: string; instrumentType: string; includeSynthetic?: boolean | undefined };

export interface ScannerLeafCondition {
  type: string;
  timeframe?: ScannerAllowedTimeframe | undefined;
  [key: string]: unknown;
}

export interface ScannerLogicalNode {
  op: ScannerLogicOp;
  children: ScannerNode[];
}

export type ScannerNode = ScannerLeafCondition | ScannerLogicalNode;

export interface ScannerConditionTree {
  schema: 'scanner-conditions/v1';
  root: ScannerLogicalNode;
}

export type ScannerParamKind = 'DECIMAL' | 'INTEGER' | 'ENUM' | 'STRING';

export interface ScannerParamMeta {
  name: string;
  kind: ScannerParamKind;
  required: boolean;
  default?: unknown | undefined;
  min?: string | undefined;
  max?: string | undefined;
  scale?: number | undefined;
  values?: string[] | undefined;
}

export interface ScannerConditionMeta {
  type: string;
  group: ScannerConditionGroup;
  label: string;
  description?: string | undefined;
  params: ScannerParamMeta[];
  fixedParams?: Record<string, unknown> | undefined;
  supportedTimeframes: ScannerAllowedTimeframe[];
}

export interface ScannerValidationWarning {
  code: string;
  count?: number | undefined;
  message: string;
}

export interface ScannerValidationResponse {
  valid: boolean;
  normalized?:
    | {
        schema: 'scanner-conditions/v1';
        logic: ScannerLogicOp;
        universe: Record<string, unknown>;
        timeframe: ScannerAllowedTimeframe;
        nodeCount: number;
        depth: number;
        conditions: Record<string, unknown>[];
      }
    | undefined;
  warnings: ScannerValidationWarning[];
}

export interface ScannerConditionsRegistryResponse {
  schema: 'scanner-conditions/v1';
  registryVersion: string;
  limits: {
    maxDepth: number;
    maxNodes: number;
    maxMtfAlign: number;
    maxUniverseIds: number;
  };
  timeframes: ScannerAllowedTimeframe[];
  groups: { key: ScannerConditionGroup; label: string }[];
  conditions: ScannerConditionMeta[];
}

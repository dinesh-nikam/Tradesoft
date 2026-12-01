import { z } from 'zod';
import { SCANNER_RUN_STATUSES } from './enums.ts';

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

export const SCANNER_TRIGGER_TYPES = ['MANUAL', 'SCHEDULED', 'API'] as const;
export type ScannerTriggerType = (typeof SCANNER_TRIGGER_TYPES)[number];

// ---------------------------------------------------------------------------
// Universe Schema
// ---------------------------------------------------------------------------

export const scannerUniverseSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('GROUP'),
    code: z.string().min(1),
    includeSynthetic: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('INDEX'),
    symbol: z.string().min(1),
    includeSynthetic: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('INSTRUMENTS'),
    ids: z.array(z.string().uuid()).min(1).max(5000),
    includeSynthetic: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('ALL'),
    exchange: z.string().min(1),
    instrumentType: z.string().min(1),
    includeSynthetic: z.boolean().optional(),
  }),
]);
export type ScannerUniverse = z.infer<typeof scannerUniverseSchema>;

// ---------------------------------------------------------------------------
// Condition Tree AST Schema
// ---------------------------------------------------------------------------

export const scannerLeafConditionSchema = z
  .object({
    type: z.string().min(1),
    timeframe: z.enum(SCANNER_ALLOWED_TIMEFRAMES).optional(),
  })
  .passthrough();
export type ScannerLeafCondition = z.infer<typeof scannerLeafConditionSchema>;

export type ScannerNode =
  | ScannerLeafCondition
  | {
      op: ScannerLogicOp;
      children: ScannerNode[];
    };

export const scannerNodeSchema: z.ZodType<ScannerNode> = z.lazy(() =>
  z.union([
    z.object({
      op: z.enum(SCANNER_LOGIC_OPS),
      children: z.array(scannerNodeSchema).min(1),
    }),
    scannerLeafConditionSchema,
  ]),
);

export const scannerLogicalNodeSchema = z.object({
  op: z.enum(SCANNER_LOGIC_OPS),
  children: z.array(scannerNodeSchema).min(1),
});
export type ScannerLogicalNode = z.infer<typeof scannerLogicalNodeSchema>;

export const scannerConditionTreeSchema = z.object({
  schema: z.literal('scanner-conditions/v1'),
  root: scannerLogicalNodeSchema,
});
export type ScannerConditionTree = z.infer<typeof scannerConditionTreeSchema>;

// ---------------------------------------------------------------------------
// Scanner Definition CRUD DTOs
// ---------------------------------------------------------------------------

export const scannerDefinitionSchema = z.object({
  id: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  version: z.number().int().min(1),
  universe: scannerUniverseSchema,
  timeframe: z.enum(SCANNER_ALLOWED_TIMEFRAMES),
  logic: z.enum(SCANNER_LOGIC_OPS),
  conditions: scannerConditionTreeSchema,
  parameters: z.record(z.string(), z.unknown()),
  allowPartial: z.boolean(),
  isSystem: z.boolean(),
  isShared: z.boolean(),
  ownerUserId: z.string().uuid().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ScannerDefinition = z.infer<typeof scannerDefinitionSchema>;

export const createScannerSchema = z.object({
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  description: z.string().max(1024).optional().default(''),
  universe: scannerUniverseSchema,
  timeframe: z.enum(SCANNER_ALLOWED_TIMEFRAMES),
  logic: z.enum(SCANNER_LOGIC_OPS).optional().default('AND'),
  conditions: scannerConditionTreeSchema,
  parameters: z.record(z.string(), z.unknown()).optional().default({}),
  allowPartial: z.boolean().optional().default(false),
  isShared: z.boolean().optional().default(false),
});
export type CreateScannerInput = z.input<typeof createScannerSchema>;

export const updateScannerSchema = z.object({
  name: z.string().min(1).max(128).optional(),
  description: z.string().max(1024).optional(),
  universe: scannerUniverseSchema.optional(),
  timeframe: z.enum(SCANNER_ALLOWED_TIMEFRAMES).optional(),
  logic: z.enum(SCANNER_LOGIC_OPS).optional(),
  conditions: scannerConditionTreeSchema.optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  allowPartial: z.boolean().optional(),
  isShared: z.boolean().optional(),
});
export type UpdateScannerInput = z.input<typeof updateScannerSchema>;

export const validateScannerSchema = z.object({
  universe: scannerUniverseSchema,
  timeframe: z.enum(SCANNER_ALLOWED_TIMEFRAMES),
  allowPartial: z.boolean().optional().default(false),
  root: scannerLogicalNodeSchema.optional(),
  conditions: scannerConditionTreeSchema.optional(),
});
export type ValidateScannerInput = z.input<typeof validateScannerSchema>;

export const scannerValidationWarningSchema = z.object({
  code: z.string(),
  count: z.number().int().optional(),
  message: z.string(),
});
export type ScannerValidationWarning = z.infer<typeof scannerValidationWarningSchema>;

export const scannerValidationResponseSchema = z.object({
  valid: z.boolean(),
  normalized: z
    .object({
      schema: z.literal('scanner-conditions/v1'),
      logic: z.enum(SCANNER_LOGIC_OPS),
      universe: z.record(z.string(), z.unknown()),
      timeframe: z.enum(SCANNER_ALLOWED_TIMEFRAMES),
      nodeCount: z.number().int(),
      depth: z.number().int(),
      conditions: z.array(z.record(z.string(), z.unknown())),
    })
    .optional(),
  warnings: z.array(scannerValidationWarningSchema),
});
export type ScannerValidationResponse = z.infer<typeof scannerValidationResponseSchema>;

// ---------------------------------------------------------------------------
// Scanner Run DTOs
// ---------------------------------------------------------------------------

export const createScannerRunSchema = z.object({
  asOf: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});
export type CreateScannerRunInput = z.infer<typeof createScannerRunSchema>;

export const scannerRunSchema = z.object({
  id: z.string().uuid(),
  scannerId: z.string().uuid(),
  scannerVersion: z.number().int(),
  status: z.enum(SCANNER_RUN_STATUSES),
  triggerType: z.enum(SCANNER_TRIGGER_TYPES),
  asOf: z.string(),
  requestedBy: z
    .object({
      id: z.string().uuid(),
      displayName: z.string(),
    })
    .nullable(),
  universeCount: z.number().int().nullable(),
  matchedCount: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  explainPlan: z.unknown().nullable(),
  error: z.unknown().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  links: z.object({
    self: z.string(),
    results: z.string(),
  }),
});
export type ScannerRun = z.infer<typeof scannerRunSchema>;

export const scannerRunResultItemSchema = z.object({
  rank: z.number().int().min(1),
  instrument: z.object({
    id: z.string().uuid(),
    symbol: z.string(),
    name: z.string(),
    exchangeCode: z.string(),
  }),
  values: z.record(z.string(), z.string().nullable()),
});
export type ScannerRunResultItem = z.infer<typeof scannerRunResultItemSchema>;

export const scannerRunResultsResponseSchema = z.object({
  run: z.object({
    id: z.string().uuid(),
    scannerId: z.string().uuid(),
    scannerVersion: z.number().int(),
    status: z.enum(SCANNER_RUN_STATUSES),
    asOf: z.string(),
    universeCount: z.number().int().nullable(),
    matchedCount: z.number().int().nullable(),
    durationMs: z.number().int().nullable(),
    completedAt: z.string().nullable(),
  }),
  results: z.array(scannerRunResultItemSchema),
  page: z.object({
    limit: z.number().int(),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable(),
  }),
});
export type ScannerRunResultsResponse = z.infer<typeof scannerRunResultsResponseSchema>;

// ---------------------------------------------------------------------------
// Condition Registry Metadata DTOs (GET /scanner-conditions)
// ---------------------------------------------------------------------------

export const scannerParamKindSchema = z.enum(['DECIMAL', 'INTEGER', 'ENUM', 'STRING']);
export type ScannerParamKind = z.infer<typeof scannerParamKindSchema>;

export const scannerParamMetaSchema = z.object({
  name: z.string(),
  kind: scannerParamKindSchema,
  required: z.boolean(),
  default: z.unknown().optional(),
  min: z.string().optional(),
  max: z.string().optional(),
  scale: z.number().int().optional(),
  values: z.array(z.string()).optional(),
});
export type ScannerParamMeta = z.infer<typeof scannerParamMetaSchema>;

export const scannerConditionMetaSchema = z.object({
  type: z.string(),
  group: z.enum(SCANNER_CONDITION_GROUPS),
  label: z.string(),
  description: z.string().optional(),
  params: z.array(scannerParamMetaSchema),
  fixedParams: z.record(z.string(), z.unknown()).optional(),
  supportedTimeframes: z.array(z.enum(SCANNER_ALLOWED_TIMEFRAMES)),
});
export type ScannerConditionMeta = z.infer<typeof scannerConditionMetaSchema>;

export const scannerConditionsRegistryResponseSchema = z.object({
  schema: z.literal('scanner-conditions/v1'),
  registryVersion: z.string(),
  limits: z.object({
    maxDepth: z.number().int(),
    maxNodes: z.number().int(),
    maxMtfAlign: z.number().int(),
    maxUniverseIds: z.number().int(),
  }),
  timeframes: z.array(z.enum(SCANNER_ALLOWED_TIMEFRAMES)),
  groups: z.array(
    z.object({
      key: z.enum(SCANNER_CONDITION_GROUPS),
      label: z.string(),
    }),
  ),
  conditions: z.array(scannerConditionMetaSchema),
});
export type ScannerConditionsRegistryResponse = z.infer<typeof scannerConditionsRegistryResponseSchema>;

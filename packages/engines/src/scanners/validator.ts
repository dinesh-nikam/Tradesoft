import type {
  ScannerAllowedTimeframe,
  ScannerConditionTree,
  ScannerLogicalNode,
  ScannerNode,
  ScannerUniverse,
  ScannerValidationResponse,
  ScannerValidationWarning,
} from './types.ts';
import { ALL_SCANNER_TIMEFRAMES, SCANNER_CONDITION_REGISTRY, SCANNER_LIMITS } from './registry.ts';

export class ScannerValidationError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail?: string | undefined;

  constructor(code: string, message: string, status = 422, detail?: string) {
    super(message);
    this.name = 'ScannerValidationError';
    this.code = code;
    this.status = status;
    if (detail !== undefined) {
      this.detail = detail;
    }
  }
}

export interface ValidateDefinitionOptions {
  universe: ScannerUniverse;
  timeframe: ScannerAllowedTimeframe;
  conditions: ScannerConditionTree;
  parameters?: Record<string, unknown> | undefined;
}

export function validateConditionTree(
  tree: ScannerConditionTree,
  baseTimeframe: ScannerAllowedTimeframe,
): { nodeCount: number; maxDepth: number; leafCount: number; leafConditions: Record<string, unknown>[] } {
  if (tree.schema !== 'scanner-conditions/v1') {
    throw new ScannerValidationError(
      'SCANNER_CONDITION_INVALID',
      'Schema must be scanner-conditions/v1',
      422,
      'Invalid condition tree schema version',
    );
  }

  if (!ALL_SCANNER_TIMEFRAMES.includes(baseTimeframe)) {
    throw new ScannerValidationError(
      'SCANNER_TIMEFRAME_NOT_SCANNABLE',
      `Timeframe '${baseTimeframe}' is not scannable. Allowed: ${ALL_SCANNER_TIMEFRAMES.join(', ')}`,
      422,
    );
  }

  let totalNodes = 0;
  let maxDepth = 0;
  let mtfCount = 0;
  const leafConditions: Record<string, unknown>[] = [];

  function walk(node: ScannerNode, depth: number): void {
    totalNodes++;
    if (depth > maxDepth) maxDepth = depth;

    if (depth > SCANNER_LIMITS.maxDepth) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_DEPTH_EXCEEDED',
        `Condition tree depth ${depth} exceeds maximum allowed depth of ${SCANNER_LIMITS.maxDepth}`,
        422,
      );
    }

    if (totalNodes > SCANNER_LIMITS.maxNodes) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_COUNT_EXCEEDED',
        `Condition tree node count exceeds maximum allowed of ${SCANNER_LIMITS.maxNodes}`,
        422,
      );
    }

    // Logical branch node
    if ('op' in node && Array.isArray((node as ScannerLogicalNode).children)) {
      const logical = node as ScannerLogicalNode;
      if (logical.op !== 'AND' && logical.op !== 'OR') {
        throw new ScannerValidationError(
          'SCANNER_CONDITION_INVALID',
          `Unknown logical operator: ${String((logical as unknown as Record<string, unknown>).op)}`,
          422,
        );
      }
      if (!logical.children || logical.children.length === 0) {
        throw new ScannerValidationError(
          'SCANNER_CONDITION_INVALID',
          'Logical operator node must have at least one child',
          422,
        );
      }
      for (const child of logical.children) {
        walk(child, depth + 1);
      }
      return;
    }

    // Leaf condition node
    const leaf = node as Record<string, unknown>;
    const type = String(leaf.type ?? '');
    if (!type) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        'Leaf condition is missing required type',
        422,
      );
    }

    const def = SCANNER_CONDITION_REGISTRY[type];
    if (!def) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        `Unknown condition type: '${type}'`,
        422,
        `Node condition type '${type}' not found in registry`,
      );
    }

    // Check MTF alignment counts
    const isMtfNode =
      type === 'MTF_ALIGN' || (typeof leaf.timeframe === 'string' && leaf.timeframe !== baseTimeframe);
    if (isMtfNode) {
      mtfCount++;
      if (mtfCount > SCANNER_LIMITS.maxMtfAlign) {
        throw new ScannerValidationError(
          'SCANNER_MTF_LIMIT_EXCEEDED',
          `Condition tree contains ${mtfCount} MTF alignment conditions, exceeding the maximum allowed of ${SCANNER_LIMITS.maxMtfAlign}`,
          422,
        );
      }
    }

    // Check supported timeframe
    const effectiveTimeframe = (
      typeof leaf.timeframe === 'string' ? leaf.timeframe : baseTimeframe
    ) as ScannerAllowedTimeframe;
    if (!ALL_SCANNER_TIMEFRAMES.includes(effectiveTimeframe)) {
      throw new ScannerValidationError(
        'SCANNER_TIMEFRAME_NOT_SCANNABLE',
        `Timeframe '${effectiveTimeframe}' is not scannable`,
        422,
      );
    }
    if (!def.supportedTimeframes.includes(effectiveTimeframe)) {
      throw new ScannerValidationError(
        'SCANNER_TIMEFRAME_NOT_SCANNABLE',
        `Condition '${type}' does not support timeframe '${effectiveTimeframe}' (supported: ${def.supportedTimeframes.join(', ')})`,
        422,
      );
    }

    // Validate parameters
    for (const p of def.params) {
      const val = leaf[p.name];
      if (val === undefined || val === null) {
        if (p.required && p.default === undefined) {
          throw new ScannerValidationError(
            'SCANNER_CONDITION_INVALID',
            `Condition '${type}' is missing required parameter '${p.name}'`,
            422,
          );
        }
      } else {
        // Check allowed enum values / discrete values
        if (p.values && p.values.length > 0) {
          const strVal = String(val);
          if (!p.values.includes(strVal)) {
            throw new ScannerValidationError(
              'SCANNER_PARAM_INVALID',
              `Parameter '${p.name}' value '${strVal}' is not in allowed set: [${p.values.join(', ')}]`,
              422,
            );
          }
        }

        // Numeric bounds check
        if (p.kind === 'DECIMAL' || p.kind === 'INTEGER') {
          const num = Number(val);
          if (isNaN(num)) {
            throw new ScannerValidationError(
              'SCANNER_PARAM_INVALID',
              `Parameter '${p.name}' must be numeric`,
              422,
            );
          }
          if (p.min !== undefined && num < Number(p.min)) {
            throw new ScannerValidationError(
              'SCANNER_PARAM_INVALID',
              `Parameter '${p.name}' (${num}) is less than minimum allowed (${p.min})`,
              422,
            );
          }
          if (p.max !== undefined && num > Number(p.max)) {
            throw new ScannerValidationError(
              'SCANNER_PARAM_INVALID',
              `Parameter '${p.name}' (${num}) is greater than maximum allowed (${p.max})`,
              422,
            );
          }
        }
      }
    }

    leafConditions.push(leaf);
  }

  // Root must be logical node
  walk(tree.root, 1);

  return {
    nodeCount: totalNodes,
    maxDepth,
    leafCount: leafConditions.length,
    leafConditions,
  };
}

export function validateUniverse(universe: ScannerUniverse): void {
  if (!universe || typeof universe !== 'object' || !('type' in universe)) {
    throw new ScannerValidationError('SCANNER_UNIVERSE_EMPTY', 'Universe specification is required', 422);
  }

  if (universe.type === 'INSTRUMENTS') {
    if (!Array.isArray(universe.ids) || universe.ids.length === 0) {
      throw new ScannerValidationError(
        'SCANNER_UNIVERSE_EMPTY',
        'INSTRUMENTS universe must provide at least one instrument ID',
        422,
      );
    }
    if (universe.ids.length > SCANNER_LIMITS.maxUniverseIds) {
      throw new ScannerValidationError(
        'SCANNER_UNIVERSE_TOO_LARGE',
        `INSTRUMENTS universe contains ${universe.ids.length} instruments, exceeding limit of ${SCANNER_LIMITS.maxUniverseIds}`,
        422,
      );
    }
  } else if (universe.type === 'GROUP') {
    if (!universe.code || typeof universe.code !== 'string') {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        'GROUP universe requires valid group code',
        422,
      );
    }
  } else if (universe.type === 'INDEX') {
    if (!universe.symbol || typeof universe.symbol !== 'string') {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        'INDEX universe requires valid index symbol',
        422,
      );
    }
  } else if (universe.type === 'ALL') {
    if (!universe.exchange || !universe.instrumentType) {
      throw new ScannerValidationError(
        'SCANNER_CONDITION_INVALID',
        'ALL universe requires exchange and instrumentType',
        422,
      );
    }
  }
}

export function validateScannerDefinition(options: ValidateDefinitionOptions): ScannerValidationResponse {
  validateUniverse(options.universe);
  const treeSummary = validateConditionTree(options.conditions, options.timeframe);

  const warnings: ScannerValidationWarning[] = [];

  return {
    valid: true,
    normalized: {
      schema: 'scanner-conditions/v1',
      logic: options.conditions.root.op,
      universe: options.universe as unknown as Record<string, unknown>,
      timeframe: options.timeframe,
      nodeCount: treeSummary.nodeCount,
      depth: treeSummary.maxDepth,
      conditions: treeSummary.leafConditions,
    },
    warnings,
  };
}

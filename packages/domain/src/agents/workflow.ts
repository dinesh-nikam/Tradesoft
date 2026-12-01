import { Decimal } from 'decimal.js';
import type {
  AgentExecutionStepStatus,
  AgentWorkflowBudget,
  AgentWorkflowCondition,
  AgentWorkflowDefinition,
  AgentWorkflowStep,
} from '@tradesoft/contracts';

export const AGENT_PLATFORM_LIMITS = Object.freeze({
  maxDepth: 3,
  maxTasks: 20,
  maxDurationMs: 900_000,
  maxCost: '5.000000',
  currency: 'USD',
});

export type WorkflowIssueCode =
  | 'DUPLICATE_STEP_KEY'
  | 'UNKNOWN_DEPENDENCY'
  | 'SELF_DEPENDENCY'
  | 'DEPENDENCY_CYCLE'
  | 'UNKNOWN_CONDITION_STEP'
  | 'BUDGET_REQUIRED'
  | 'BUDGET_INVALID'
  | 'BUDGET_EXCEEDED'
  | 'TASK_LIMIT_EXCEEDED'
  | 'DEPTH_LIMIT_EXCEEDED';

export interface WorkflowValidationIssue {
  code: WorkflowIssueCode;
  message: string;
  path: string;
}

export interface WorkflowBudgetInput {
  budget: AgentWorkflowBudget;
  depth: number;
  taskCount: number;
  elapsedMs: number;
  costSpent: string;
  currency: string;
}

export type WorkflowBudgetReason =
  | 'DEPTH_EXHAUSTED'
  | 'TASKS_EXHAUSTED'
  | 'DEADLINE_EXHAUSTED'
  | 'COST_EXHAUSTED'
  | 'CURRENCY_MISMATCH'
  | 'COST_UNKNOWN';

function issue(code: WorkflowIssueCode, message: string, path: string): WorkflowValidationIssue {
  return { code, message, path };
}

function validateConditionReferences(
  condition: AgentWorkflowCondition,
  keys: ReadonlySet<string>,
  path: string,
): WorkflowValidationIssue[] {
  if (condition.type === 'STEP_STATUS') {
    return keys.has(condition.stepKey)
      ? []
      : [issue('UNKNOWN_CONDITION_STEP', `Unknown condition step: ${condition.stepKey}`, path)];
  }
  if (condition.type === 'ALL_OF' || condition.type === 'ANY_OF') {
    return condition.conditions.flatMap((child, index) =>
      validateConditionReferences(child, keys, `${path}.conditions[${index}]`),
    );
  }
  return [];
}

function findCycle(definition: AgentWorkflowDefinition): string[] | null {
  const byKey = new Map(definition.steps.map((step) => [step.key, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (key: string): string[] | null => {
    if (visiting.has(key)) {
      const start = stack.indexOf(key);
      return [...stack.slice(start), key];
    }
    if (visited.has(key)) return null;
    const step = byKey.get(key);
    if (!step) return null;
    visiting.add(key);
    stack.push(key);
    for (const dependency of step.dependsOn) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(key);
    visited.add(key);
    return null;
  };

  for (const step of definition.steps) {
    const cycle = visit(step.key);
    if (cycle) return cycle;
  }
  return null;
}

export function calculateWorkflowDepth(definition: AgentWorkflowDefinition): number {
  const byKey = new Map(definition.steps.map((step) => [step.key, step]));
  const memo = new Map<string, number>();
  const visiting = new Set<string>();

  const depth = (key: string): number => {
    const known = memo.get(key);
    if (known !== undefined) return known;
    if (visiting.has(key)) return 0;
    const step = byKey.get(key);
    if (!step) return 0;
    visiting.add(key);
    const value = 1 + Math.max(0, ...step.dependsOn.map((dependency) => depth(dependency)));
    visiting.delete(key);
    memo.set(key, value);
    return value;
  };

  return Math.max(0, ...definition.steps.map((step) => depth(step.key)));
}

export function validateWorkflowBudget(
  budget: AgentWorkflowBudget | null | undefined,
): WorkflowValidationIssue[] {
  if (!budget) return [issue('BUDGET_REQUIRED', 'A workflow budget is required', 'budget')];
  const issues: WorkflowValidationIssue[] = [];
  if (
    !Number.isInteger(budget.maxDepth) ||
    !Number.isInteger(budget.maxTasks) ||
    !Number.isInteger(budget.maxDurationMs) ||
    budget.maxDepth < 1 ||
    budget.maxTasks < 1 ||
    budget.maxDurationMs < 1 ||
    budget.currency !== AGENT_PLATFORM_LIMITS.currency ||
    !Number.isFinite(new Decimal(budget.maxCost).toNumber())
  ) {
    issues.push(issue('BUDGET_INVALID', 'Workflow budget values are invalid', 'budget'));
    return issues;
  }
  const cost = new Decimal(budget.maxCost);
  if (!cost.isFinite() || cost.lte(0)) {
    issues.push(issue('BUDGET_INVALID', 'Workflow cost budget must be positive', 'budget.maxCost'));
  }
  if (cost.gt(AGENT_PLATFORM_LIMITS.maxCost)) {
    issues.push(
      issue('BUDGET_EXCEEDED', 'Workflow cost budget exceeds the platform maximum', 'budget.maxCost'),
    );
  }
  if (budget.maxDepth > AGENT_PLATFORM_LIMITS.maxDepth) {
    issues.push(
      issue('BUDGET_EXCEEDED', 'Workflow depth budget exceeds the platform maximum', 'budget.maxDepth'),
    );
  }
  if (budget.maxTasks > AGENT_PLATFORM_LIMITS.maxTasks) {
    issues.push(
      issue('BUDGET_EXCEEDED', 'Workflow task budget exceeds the platform maximum', 'budget.maxTasks'),
    );
  }
  if (budget.maxDurationMs > AGENT_PLATFORM_LIMITS.maxDurationMs) {
    issues.push(
      issue(
        'BUDGET_EXCEEDED',
        'Workflow duration budget exceeds the platform maximum',
        'budget.maxDurationMs',
      ),
    );
  }
  return issues;
}

export function validateWorkflowDefinition(definition: AgentWorkflowDefinition): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  const keys = new Set<string>();
  for (const [index, step] of definition.steps.entries()) {
    if (keys.has(step.key)) {
      issues.push(issue('DUPLICATE_STEP_KEY', `Duplicate step key: ${step.key}`, `steps[${index}].key`));
    }
    keys.add(step.key);
  }

  for (const [index, step] of definition.steps.entries()) {
    for (const dependency of step.dependsOn) {
      if (dependency === step.key) {
        issues.push(
          issue('SELF_DEPENDENCY', `Step ${step.key} cannot depend on itself`, `steps[${index}].dependsOn`),
        );
      } else if (!keys.has(dependency)) {
        issues.push(
          issue('UNKNOWN_DEPENDENCY', `Unknown dependency: ${dependency}`, `steps[${index}].dependsOn`),
        );
      }
    }
    if (step.kind === 'CONDITION') {
      issues.push(...validateConditionReferences(step.condition, keys, `steps[${index}].condition`));
    }
  }

  const cycle = findCycle(definition);
  if (cycle) {
    issues.push(issue('DEPENDENCY_CYCLE', `Dependency cycle: ${cycle.join(' -> ')}`, 'steps'));
  }

  issues.push(...validateWorkflowBudget(definition.budget));
  if (definition.steps.length > definition.budget.maxTasks) {
    issues.push(issue('TASK_LIMIT_EXCEEDED', 'Workflow step count exceeds its task budget', 'steps'));
  }
  if (definition.steps.length > AGENT_PLATFORM_LIMITS.maxTasks) {
    issues.push(issue('TASK_LIMIT_EXCEEDED', 'Workflow step count exceeds the platform maximum', 'steps'));
  }
  const depth = calculateWorkflowDepth(definition);
  if (depth > definition.budget.maxDepth) {
    issues.push(issue('DEPTH_LIMIT_EXCEEDED', 'Workflow depth exceeds its depth budget', 'steps'));
  }
  if (depth > AGENT_PLATFORM_LIMITS.maxDepth) {
    issues.push(issue('DEPTH_LIMIT_EXCEEDED', 'Workflow depth exceeds the platform maximum', 'steps'));
  }
  return issues;
}

export function evaluateWorkflowCondition(
  condition: AgentWorkflowCondition,
  states: Readonly<Record<string, AgentExecutionStepStatus>>,
): boolean {
  switch (condition.type) {
    case 'ALWAYS':
      return true;
    case 'STEP_STATUS':
      return states[condition.stepKey] === condition.status;
    case 'ALL_OF':
      return condition.conditions.every((child) => evaluateWorkflowCondition(child, states));
    case 'ANY_OF':
      return condition.conditions.some((child) => evaluateWorkflowCondition(child, states));
  }
}

function dependenciesSatisfied(
  step: AgentWorkflowStep,
  states: Readonly<Record<string, AgentExecutionStepStatus>>,
): boolean {
  return step.dependsOn.every((dependency) => {
    const status = states[dependency];
    return status === 'SUCCEEDED' || status === 'SKIPPED';
  });
}

export function readyWorkflowSteps(
  definition: AgentWorkflowDefinition,
  states: Readonly<Record<string, AgentExecutionStepStatus>>,
): AgentWorkflowStep[] {
  return definition.steps.filter((step) => {
    const status = states[step.key] ?? 'PENDING';
    if (status !== 'PENDING' && status !== 'READY') return false;
    if (!dependenciesSatisfied(step, states)) return false;
    if (step.kind === 'CONDITION') return evaluateWorkflowCondition(step.condition, states);
    return true;
  });
}

export function checkWorkflowBudget(input: WorkflowBudgetInput): {
  allowed: boolean;
  reasons: WorkflowBudgetReason[];
} {
  const reasons: WorkflowBudgetReason[] = [];
  if (input.currency !== input.budget.currency) reasons.push('CURRENCY_MISMATCH');
  if (input.depth >= input.budget.maxDepth) reasons.push('DEPTH_EXHAUSTED');
  if (input.taskCount >= input.budget.maxTasks) reasons.push('TASKS_EXHAUSTED');
  if (input.elapsedMs >= input.budget.maxDurationMs) reasons.push('DEADLINE_EXHAUSTED');
  const spent = new Decimal(input.costSpent);
  if (!spent.isFinite()) {
    reasons.push('COST_UNKNOWN');
  } else if (spent.gte(input.budget.maxCost)) {
    reasons.push('COST_EXHAUSTED');
  }
  return { allowed: reasons.length === 0, reasons };
}

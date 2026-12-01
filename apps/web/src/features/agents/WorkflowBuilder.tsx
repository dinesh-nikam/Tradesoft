import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AGENT_EXECUTION_STEP_STATUSES,
  APPROVED_AGENT_TOOL_CODES,
  type AgentWorkflowCondition,
  type AgentWorkflowStep,
  type CreateAgentWorkflowInput,
  type DecimalString,
} from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { ApiProblem, problemMessage } from '../../lib/api.ts';
import { IconAgentWorkflows } from '../../components/icons.tsx';
import { ErrorState, PageHeader } from '../../components/ui.tsx';
import { createAgentWorkflow, getAgents } from './api.ts';
import { ExecutionLink, JsonBlock, SectionCard, StatusBadge } from './agent-ui.tsx';
import type { Agent, CreateAgentWorkflowResponse } from './types.ts';

export type WorkflowStepKind = 'AGENT' | 'TOOL' | 'CONDITION';

export interface WorkflowStepDraft {
  key: string;
  kind: WorkflowStepKind;
  dependsOn: string;
  timeoutMs: string;
  maxRetries: string;
  agentCode: string;
  toolCode: string;
  input: string;
  arguments: string;
  condition: string;
}

export interface WorkflowDraft {
  code: string;
  name: string;
  description: string;
  maxDepth: string;
  maxTasks: string;
  maxDurationMs: string;
  maxCost: string;
  input: string;
  steps: WorkflowStepDraft[];
}

export interface WorkflowIssue {
  path: string;
  message: string;
}

export interface WorkflowSubmissionResult {
  response: CreateAgentWorkflowResponse;
  idempotencyKey: string;
}

export function createEmptyStep(index = 0): WorkflowStepDraft {
  return {
    key: `step_${index + 1}`,
    kind: 'AGENT',
    dependsOn: '',
    timeoutMs: '60000',
    maxRetries: '0',
    agentCode: '',
    toolCode: APPROVED_AGENT_TOOL_CODES[0],
    input: '{}',
    arguments: '{}',
    condition: '{"type":"ALWAYS"}',
  };
}

export function createEmptyWorkflowDraft(): WorkflowDraft {
  return {
    code: '',
    name: '',
    description: '',
    maxDepth: '3',
    maxTasks: '20',
    maxDurationMs: '900000',
    maxCost: '5.000000',
    input: '{}',
    steps: [createEmptyStep()],
  };
}

function addIssue(issues: WorkflowIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

function parseObject(value: string, path: string, issues: WorkflowIssue[]): Record<string, unknown> | null {
  if (!value.trim()) {
    addIssue(issues, path, 'A JSON object is required.');
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      addIssue(issues, path, 'Enter a JSON object, not an array or scalar.');
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    addIssue(issues, path, 'Enter valid JSON.');
    return null;
  }
}

function parseBoundedInteger(
  value: string,
  path: string,
  min: number,
  max: number,
  issues: WorkflowIssue[],
): number | null {
  if (!value.trim()) {
    addIssue(issues, path, 'A value is required.');
    return null;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    addIssue(issues, path, `Enter a whole number from ${min} to ${max}.`);
    return null;
  }
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateCondition(value: unknown, path: string, issues: WorkflowIssue[]): void {
  if (!isRecord(value) || typeof value.type !== 'string') {
    addIssue(issues, path, 'A structured condition with a type is required.');
    return;
  }
  if (value.type === 'ALWAYS') return;
  if (value.type === 'STEP_STATUS') {
    if (typeof value.stepKey !== 'string' || !value.stepKey.trim()) {
      addIssue(issues, `${path}.stepKey`, 'stepKey is required for STEP_STATUS.');
    }
    if (
      typeof value.status !== 'string' ||
      !AGENT_EXECUTION_STEP_STATUSES.includes(value.status as (typeof AGENT_EXECUTION_STEP_STATUSES)[number])
    ) {
      addIssue(issues, `${path}.status`, 'Choose a valid execution step status.');
    }
    return;
  }
  if (value.type === 'ALL_OF' || value.type === 'ANY_OF') {
    if (!Array.isArray(value.conditions) || value.conditions.length === 0 || value.conditions.length > 20) {
      addIssue(issues, `${path}.conditions`, `${value.type} requires 1 to 20 conditions.`);
      return;
    }
    value.conditions.forEach((condition, index) =>
      validateCondition(condition, `${path}.conditions[${index}]`, issues),
    );
    return;
  }
  addIssue(issues, `${path}.type`, 'Condition type must be ALWAYS, STEP_STATUS, ALL_OF, or ANY_OF.');
}

function dependencyKeys(value: string, path: string, issues: WorkflowIssue[]): string[] {
  if (!value.trim()) return [];
  const keys = value
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  if (keys.some((key) => !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(key))) {
    addIssue(
      issues,
      path,
      'Dependency keys must start with a letter and contain only letters, numbers, underscores, dots, or hyphens.',
    );
  }
  return keys;
}

function hasCycle(steps: AgentWorkflowStep[]): boolean {
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (key: string): boolean => {
    if (visiting.has(key)) return true;
    if (visited.has(key)) return false;
    visiting.add(key);
    const step = byKey.get(key);
    if (step && step.dependsOn.some((dependency) => visit(dependency))) return true;
    visiting.delete(key);
    visited.add(key);
    return false;
  };
  return steps.some((step) => visit(step.key));
}

export function buildWorkflowPayload(draft: WorkflowDraft): {
  payload: CreateAgentWorkflowInput | null;
  issues: WorkflowIssue[];
} {
  const issues: WorkflowIssue[] = [];
  if (!/^[A-Z][A-Z0-9_]*$/.test(draft.code.trim())) {
    addIssue(issues, 'workflow.code', 'Use an uppercase code starting with a letter, such as MARKET_REVIEW.');
  }
  if (!draft.name.trim()) addIssue(issues, 'workflow.name', 'Workflow name is required.');
  if (!draft.description.trim())
    addIssue(issues, 'workflow.description', 'Workflow description is required.');
  if (draft.steps.length === 0 || draft.steps.length > 20) {
    addIssue(issues, 'workflow.steps', 'A workflow requires between 1 and 20 steps.');
  }

  const maxDepth = parseBoundedInteger(draft.maxDepth, 'workflow.budget.maxDepth', 1, 3, issues);
  const maxTasks = parseBoundedInteger(draft.maxTasks, 'workflow.budget.maxTasks', 1, 20, issues);
  const maxDurationMs = parseBoundedInteger(
    draft.maxDurationMs,
    'workflow.budget.maxDurationMs',
    1_000,
    900_000,
    issues,
  );
  if (
    !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(draft.maxCost.trim()) ||
    /^0(?:\.0+)?$/.test(draft.maxCost.trim())
  ) {
    addIssue(
      issues,
      'workflow.budget.maxCost',
      'Enter a positive USD decimal with at most six fractional digits.',
    );
  }
  const input = parseObject(draft.input, 'input', issues);

  const stepKeys = new Set<string>();
  draft.steps.forEach((step, index) => {
    const path = `workflow.steps[${index}]`;
    if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(step.key.trim())) {
      addIssue(
        issues,
        `${path}.key`,
        'Step key must start with a letter and contain only letters, numbers, underscores, dots, or hyphens.',
      );
    } else if (stepKeys.has(step.key.trim())) {
      addIssue(issues, `${path}.key`, 'Step keys must be unique.');
    } else {
      stepKeys.add(step.key.trim());
    }
    dependencyKeys(step.dependsOn, `${path}.dependsOn`, issues);
    parseBoundedInteger(step.timeoutMs, `${path}.timeoutMs`, 1_000, 900_000, issues);
    parseBoundedInteger(step.maxRetries, `${path}.maxRetries`, 0, 5, issues);
    if (step.kind === 'AGENT') {
      if (!/^[A-Z][A-Z0-9_]*$/.test(step.agentCode.trim())) {
        addIssue(issues, `${path}.agentCode`, 'Choose an active agent.');
      }
      parseObject(step.input, `${path}.input`, issues);
    } else if (step.kind === 'TOOL') {
      if (!/^[A-Z][A-Z0-9_]*$/.test(step.agentCode.trim())) {
        addIssue(issues, `${path}.agentCode`, 'Agent context is required for a tool step.');
      }
      if (!APPROVED_AGENT_TOOL_CODES.includes(step.toolCode as (typeof APPROVED_AGENT_TOOL_CODES)[number])) {
        addIssue(issues, `${path}.toolCode`, 'Choose an approved tool.');
      }
      parseObject(step.arguments, `${path}.arguments`, issues);
    } else {
      try {
        validateCondition(JSON.parse(step.condition), `${path}.condition`, issues);
      } catch {
        addIssue(issues, `${path}.condition`, 'Enter a valid JSON condition.');
      }
    }
  });

  const steps: AgentWorkflowStep[] = [];
  draft.steps.forEach((step, index) => {
    const path = `workflow.steps[${index}]`;
    const timeoutMs = parseBoundedInteger(step.timeoutMs, `${path}.timeoutMs`, 1_000, 900_000, issues);
    const maxRetries = parseBoundedInteger(step.maxRetries, `${path}.maxRetries`, 0, 5, issues);
    const dependsOn = dependencyKeys(step.dependsOn, `${path}.dependsOn`, issues);
    if (timeoutMs === null || maxRetries === null) return;
    const base = { key: step.key.trim(), dependsOn, timeoutMs, maxRetries };
    if (step.kind === 'AGENT') {
      const stepInput = parseObject(step.input, `${path}.input`, issues);
      if (stepInput)
        steps.push({ ...base, kind: 'AGENT', agentCode: step.agentCode.trim(), input: stepInput });
    } else if (step.kind === 'TOOL') {
      const args = parseObject(step.arguments, `${path}.arguments`, issues);
      if (args) {
        steps.push({
          ...base,
          kind: 'TOOL',
          agentCode: step.agentCode.trim(),
          toolCode: step.toolCode as (typeof APPROVED_AGENT_TOOL_CODES)[number],
          arguments: args,
        });
      }
    } else {
      try {
        const condition = JSON.parse(step.condition) as AgentWorkflowCondition;
        validateCondition(condition, `${path}.condition`, issues);
        steps.push({ ...base, kind: 'CONDITION', condition });
      } catch {
        // The validation pass above already reports malformed JSON.
      }
    }
  });

  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!stepKeys.has(dependency)) {
        addIssue(issues, 'workflow.steps.dependsOn', `Unknown dependency: ${dependency}.`);
      }
      if (dependency === step.key) {
        addIssue(issues, 'workflow.steps.dependsOn', `Step ${step.key} cannot depend on itself.`);
      }
    }
  }
  if (steps.length === draft.steps.length && hasCycle(steps)) {
    addIssue(issues, 'workflow.steps.dependsOn', 'Step dependencies must form an acyclic graph.');
  }

  if (
    issues.length > 0 ||
    maxDepth === null ||
    maxTasks === null ||
    maxDurationMs === null ||
    input === null ||
    steps.length !== draft.steps.length
  ) {
    return { payload: null, issues };
  }

  return {
    payload: {
      workflow: {
        code: draft.code.trim(),
        name: draft.name.trim(),
        description: draft.description.trim(),
        steps,
        budget: {
          maxDepth,
          maxTasks,
          maxDurationMs,
          maxCost: draft.maxCost.trim() as DecimalString,
          currency: 'USD',
        },
      },
      input,
    },
    issues,
  };
}

export function describeWorkflowError(error: unknown): { message: string; fields: WorkflowIssue[] } {
  if (error instanceof ApiProblem) {
    return {
      message: error.problem.detail,
      fields: (error.problem.errors ?? []).map((field) => ({ path: field.path, message: field.message })),
    };
  }
  return { message: problemMessage(error, 'The workflow request failed.'), fields: [] };
}

export async function submitWorkflow(
  api: Api,
  draft: WorkflowDraft,
  idempotencyKey: string,
): Promise<WorkflowSubmissionResult> {
  const { payload, issues } = buildWorkflowPayload(draft);
  if (!payload) throw new Error(issues[0]?.message ?? 'The workflow is invalid.');
  const response = await createAgentWorkflow(api, payload, idempotencyKey);
  return { response, idempotencyKey };
}

export function WorkflowBuilderView({
  draft,
  agents,
  issues,
  submitting,
  result,
  submissionError,
  agentLoadError,
  onChange,
  onStepChange,
  onAddStep,
  onRemoveStep,
  onValidate,
  onSubmit,
  onNavigate,
}: {
  draft: WorkflowDraft;
  agents: Agent[];
  issues: WorkflowIssue[];
  submitting: boolean;
  result: WorkflowSubmissionResult | null;
  submissionError: ReturnType<typeof describeWorkflowError> | null;
  agentLoadError?: string | undefined;
  onChange: (patch: Partial<WorkflowDraft>) => void;
  onStepChange: (index: number, patch: Partial<WorkflowStepDraft>) => void;
  onAddStep: () => void;
  onRemoveStep: (index: number) => void;
  onValidate: () => void;
  onSubmit: () => void;
  onNavigate?: ((path: string) => void) | undefined;
}) {
  const payloadPreview = useMemo(() => buildWorkflowPayload(draft).payload, [draft]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentWorkflows size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Workflow Builder"
        subtitle="Compose a validated agent DAG and submit its structured definition to the durable workflow API."
        badge={<span className="ts-badge ts-badge-info">agent:execute</span>}
      />

      <div className="ts-alert ts-alert-warning" role="status">
        <div style={{ fontSize: 12, lineHeight: 1.6 }}>
          The current <code>POST /agent-workflows</code> endpoint atomically publishes the workflow and starts
          an execution; it does not expose a create-only operation. Use <strong>Validate only</strong> to
          inspect the payload without writing, or <strong>Create &amp; execute</strong> to persist and run it.
        </div>
      </div>

      {agentLoadError && <ErrorState message={agentLoadError} />}
      {submissionError && (
        <div className="ts-alert ts-alert-error" role="alert" style={{ alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>{submissionError.message}</strong>
            {submissionError.fields.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
                {submissionError.fields.map((field, index) => (
                  <li key={`${field.path}-${index}`}>
                    <code>{field.path}</code>: {field.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {issues.length > 0 && (
        <div className="ts-alert ts-alert-error" role="alert" style={{ alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <strong style={{ fontSize: 13 }}>Fix the workflow validation errors</strong>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
              {issues.map((issue, index) => (
                <li key={`${issue.path}-${index}`}>
                  <code>{issue.path}</code>: {issue.message}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {result && (
        <SectionCard title="Workflow accepted" subtitle="The API returned a durable execution">
          <div style={{ padding: '16px 20px', display: 'grid', gap: 10, fontSize: 12 }}>
            <div>
              <strong>{result.response.workflow.name}</strong> · {result.response.workflow.code} v
              {result.response.workflow.version}
            </div>
            <div>
              Execution: <ExecutionLink executionId={result.response.execution.id} onNavigate={onNavigate} />
            </div>
            <div>
              Job ID: <code>{result.response.jobId}</code>
            </div>
            <div>
              Status: <StatusBadge status={result.response.execution.status} />{' '}
              {result.response.replayed ? 'Idempotent replay' : 'New execution'}
            </div>
            <div style={{ color: 'var(--ts-text-muted)' }}>
              Idempotency key: <code>{result.idempotencyKey}</code>
            </div>
          </div>
        </SectionCard>
      )}

      <SectionCard title="Workflow definition" subtitle="Required identity and execution budget">
        <div
          style={{
            padding: 16,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 12,
          }}
        >
          <Field label="Workflow code">
            <input
              className="ts-input"
              value={draft.code}
              maxLength={64}
              onChange={(event) => onChange({ code: event.target.value.toUpperCase() })}
              placeholder="MARKET_REVIEW"
            />
          </Field>
          <Field label="Workflow name">
            <input
              className="ts-input"
              value={draft.name}
              maxLength={128}
              onChange={(event) => onChange({ name: event.target.value })}
              placeholder="Market review workflow"
            />
          </Field>
          <Field label="Description" wide>
            <textarea
              className="ts-input"
              value={draft.description}
              maxLength={4000}
              rows={3}
              onChange={(event) => onChange({ description: event.target.value })}
              placeholder="Describe the analytical objective and boundaries."
            />
          </Field>
          <Field label="Max depth">
            <input
              className="ts-input"
              type="number"
              min={1}
              max={3}
              value={draft.maxDepth}
              onChange={(event) => onChange({ maxDepth: event.target.value })}
            />
          </Field>
          <Field label="Max tasks">
            <input
              className="ts-input"
              type="number"
              min={1}
              max={20}
              value={draft.maxTasks}
              onChange={(event) => onChange({ maxTasks: event.target.value })}
            />
          </Field>
          <Field label="Max duration (ms)">
            <input
              className="ts-input"
              type="number"
              min={1000}
              max={900000}
              value={draft.maxDurationMs}
              onChange={(event) => onChange({ maxDurationMs: event.target.value })}
            />
          </Field>
          <Field label="Max cost (USD)">
            <input
              className="ts-input"
              value={draft.maxCost}
              inputMode="decimal"
              onChange={(event) => onChange({ maxCost: event.target.value })}
            />
          </Field>
          <Field label="Execution input (JSON object)" wide>
            <textarea
              className="ts-input"
              value={draft.input}
              rows={5}
              onChange={(event) => onChange({ input: event.target.value })}
              spellCheck={false}
            />
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="Workflow steps"
        subtitle="Steps form a directed acyclic graph. Dependencies are comma-separated step keys."
        actions={
          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={onAddStep}
            disabled={draft.steps.length >= 20}
          >
            Add step
          </button>
        }
      >
        <div style={{ padding: 16, display: 'grid', gap: 12 }}>
          {draft.steps.map((step, index) => (
            <div
              key={index}
              className="ts-card"
              style={{ padding: 16, border: '1px solid var(--ts-border-subtle)' }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 12,
                }}
              >
                <strong style={{ fontSize: 13 }}>Step {index + 1}</strong>
                <button
                  type="button"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  onClick={() => onRemoveStep(index)}
                  disabled={draft.steps.length === 1}
                >
                  Remove
                </button>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 12,
                }}
              >
                <Field label="Step key">
                  <input
                    className="ts-input"
                    value={step.key}
                    maxLength={64}
                    onChange={(event) => onStepChange(index, { key: event.target.value })}
                  />
                </Field>
                <Field label="Kind">
                  <select
                    className="ts-select"
                    value={step.kind}
                    onChange={(event) =>
                      onStepChange(index, { kind: event.target.value as WorkflowStepKind })
                    }
                  >
                    <option value="AGENT">AGENT</option>
                    <option value="TOOL">TOOL</option>
                    <option value="CONDITION">CONDITION</option>
                  </select>
                </Field>
                <Field label="Depends on">
                  <input
                    className="ts-input"
                    value={step.dependsOn}
                    onChange={(event) => onStepChange(index, { dependsOn: event.target.value })}
                    placeholder="step_1, step_2"
                  />
                </Field>
                <Field label="Timeout (ms)">
                  <input
                    className="ts-input"
                    type="number"
                    min={1000}
                    max={900000}
                    value={step.timeoutMs}
                    onChange={(event) => onStepChange(index, { timeoutMs: event.target.value })}
                  />
                </Field>
                <Field label="Max retries">
                  <input
                    className="ts-input"
                    type="number"
                    min={0}
                    max={5}
                    value={step.maxRetries}
                    onChange={(event) => onStepChange(index, { maxRetries: event.target.value })}
                  />
                </Field>
                {step.kind !== 'CONDITION' && (
                  <Field label="Agent code">
                    <input
                      className="ts-input"
                      list="active-agent-codes"
                      value={step.agentCode}
                      maxLength={64}
                      onChange={(event) =>
                        onStepChange(index, { agentCode: event.target.value.toUpperCase() })
                      }
                      placeholder="MARKET_RESEARCH"
                    />
                  </Field>
                )}
                {step.kind === 'TOOL' && (
                  <Field label="Approved tool">
                    <select
                      className="ts-select"
                      value={step.toolCode}
                      onChange={(event) => onStepChange(index, { toolCode: event.target.value })}
                    >
                      {APPROVED_AGENT_TOOL_CODES.map((toolCode) => (
                        <option key={toolCode} value={toolCode}>
                          {toolCode}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {step.kind === 'AGENT' && (
                  <Field label="Agent input (JSON object)" wide>
                    <textarea
                      className="ts-input"
                      rows={4}
                      value={step.input}
                      onChange={(event) => onStepChange(index, { input: event.target.value })}
                      spellCheck={false}
                    />
                  </Field>
                )}
                {step.kind === 'TOOL' && (
                  <Field label="Tool arguments (JSON object)" wide>
                    <textarea
                      className="ts-input"
                      rows={4}
                      value={step.arguments}
                      onChange={(event) => onStepChange(index, { arguments: event.target.value })}
                      spellCheck={false}
                    />
                  </Field>
                )}
                {step.kind === 'CONDITION' && (
                  <Field label="Condition (structured JSON)" wide>
                    <textarea
                      className="ts-input"
                      rows={4}
                      value={step.condition}
                      onChange={(event) => onStepChange(index, { condition: event.target.value })}
                      spellCheck={false}
                    />
                  </Field>
                )}
              </div>
            </div>
          ))}
          <datalist id="active-agent-codes">
            {agents.map((agent) => (
              <option key={agent.id} value={agent.code}>
                {agent.name}
              </option>
            ))}
          </datalist>
        </div>
      </SectionCard>

      <SectionCard
        title="Request preview"
        subtitle="Generated from the current form; validation runs before submission"
      >
        <div style={{ padding: 16 }}>
          {payloadPreview ? (
            <JsonBlock value={payloadPreview} label="POST /agent-workflows payload" />
          ) : (
            <div style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>
              Resolve validation errors to preview the API payload.
            </div>
          )}
        </div>
      </SectionCard>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="ts-btn ts-btn-secondary" onClick={onValidate} disabled={submitting}>
          Validate only
        </button>
        <button type="button" className="ts-btn ts-btn-primary" onClick={onSubmit} disabled={submitting}>
          {submitting ? 'Submitting…' : 'Create & execute'}
        </button>
      </div>
    </div>
  );
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        fontSize: 12,
        gridColumn: wide ? '1 / -1' : undefined,
      }}
    >
      {label}
      {children}
    </label>
  );
}

export function WorkflowBuilder({ api, onNavigate }: { api: Api; onNavigate?: (path: string) => void }) {
  const [draft, setDraft] = useState<WorkflowDraft>(createEmptyWorkflowDraft);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentLoadError, setAgentLoadError] = useState<string>();
  const [issues, setIssues] = useState<WorkflowIssue[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<WorkflowSubmissionResult | null>(null);
  const [submissionError, setSubmissionError] = useState<ReturnType<typeof describeWorkflowError> | null>(
    null,
  );

  useEffect(() => {
    let alive = true;
    void getAgents(api, '?limit=100&status=ACTIVE')
      .then((page) => {
        if (alive) setAgents(page.data);
      })
      .catch((error: unknown) => {
        if (alive) setAgentLoadError(problemMessage(error, 'Could not load active agents.'));
      });
    return () => {
      alive = false;
    };
  }, [api]);

  const updateStep = (index: number, patch: Partial<WorkflowStepDraft>) => {
    setDraft((current) => ({
      ...current,
      steps: current.steps.map((step, stepIndex) => (stepIndex === index ? { ...step, ...patch } : step)),
    }));
  };

  const validate = () => {
    const next = buildWorkflowPayload(draft);
    setIssues(next.issues);
    setSubmissionError(null);
  };

  const submit = async () => {
    const built = buildWorkflowPayload(draft);
    setIssues(built.issues);
    setSubmissionError(null);
    setResult(null);
    if (!built.payload) return;
    setSubmitting(true);
    try {
      const idempotencyKey = crypto.randomUUID();
      setResult(await submitWorkflow(api, draft, idempotencyKey));
    } catch (error) {
      setSubmissionError(describeWorkflowError(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <WorkflowBuilderView
      draft={draft}
      agents={agents}
      issues={issues}
      submitting={submitting}
      result={result}
      submissionError={submissionError}
      agentLoadError={agentLoadError}
      onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
      onStepChange={updateStep}
      onAddStep={() =>
        setDraft((current) => ({
          ...current,
          steps: [...current.steps, createEmptyStep(current.steps.length)],
        }))
      }
      onRemoveStep={(index) =>
        setDraft((current) => ({
          ...current,
          steps: current.steps.filter((_, stepIndex) => stepIndex !== index),
        }))
      }
      onValidate={validate}
      onSubmit={() => void submit()}
      onNavigate={onNavigate}
    />
  );
}

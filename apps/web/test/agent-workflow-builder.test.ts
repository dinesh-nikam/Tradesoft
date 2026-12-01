import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiProblem, type Api } from '../src/lib/api.ts';
import {
  WorkflowBuilder,
  buildWorkflowPayload,
  createEmptyStep,
  createEmptyWorkflowDraft,
  describeWorkflowError,
  submitWorkflow,
  type WorkflowDraft,
} from '../src/features/agents/WorkflowBuilder.tsx';

function validDraft(): WorkflowDraft {
  return {
    ...createEmptyWorkflowDraft(),
    code: 'MARKET_REVIEW',
    name: 'Market Review',
    description: 'Review stored market breadth with a pinned agent.',
    steps: [{ ...createEmptyStep(), agentCode: 'MARKET_RESEARCH', input: '{"question":"What changed?"}' }],
  };
}

const idleApi: Api = {
  request: async <T>() => ({}) as T,
  refresh: async () => false,
  setToken: () => {},
};

describe('agent workflow builder', () => {
  it('renders the validated form and explains the atomic create-and-execute API', () => {
    const html = renderToStaticMarkup(React.createElement(WorkflowBuilder, { api: idleApi }));

    expect(html).toContain('Workflow Builder');
    expect(html).toContain('Validate only');
    expect(html).toContain('Create &amp; execute');
    expect(html).toContain('atomically publishes the workflow and starts an execution');
    expect(html).toContain('Resolve validation errors to preview the API payload.');
  });

  it('reports required workflow and agent fields before calling the API', async () => {
    const request = vi.fn(async () => ({}));
    const api = { request, refresh: async () => false, setToken: () => {} } as unknown as Api;
    const built = buildWorkflowPayload(createEmptyWorkflowDraft());

    expect(built.payload).toBeNull();
    expect(built.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'workflow.code',
        'workflow.name',
        'workflow.description',
        'workflow.steps[0].agentCode',
      ]),
    );
    await expect(submitWorkflow(api, createEmptyWorkflowDraft(), 'unused-key')).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('builds the real contract payload with structured steps and a decimal budget', () => {
    const built = buildWorkflowPayload(validDraft());

    expect(built.issues).toEqual([]);
    expect(built.payload).toMatchObject({
      workflow: {
        code: 'MARKET_REVIEW',
        budget: { maxDepth: 3, maxTasks: 20, maxCost: '5.000000', currency: 'USD' },
        steps: [
          {
            kind: 'AGENT',
            key: 'step_1',
            agentCode: 'MARKET_RESEARCH',
            input: { question: 'What changed?' },
          },
        ],
      },
      input: {},
    });
  });

  it('rejects malformed JSON, unknown dependencies, and dependency cycles', () => {
    const malformed = validDraft();
    malformed.steps[0]!.input = '{';
    expect(buildWorkflowPayload(malformed).issues.map((issue) => issue.path)).toContain(
      'workflow.steps[0].input',
    );

    const unknownDependency = validDraft();
    unknownDependency.steps[0]!.dependsOn = 'missing_step';
    expect(buildWorkflowPayload(unknownDependency).issues.map((issue) => issue.message)).toContain(
      'Unknown dependency: missing_step.',
    );

    const cyclic: WorkflowDraft = {
      ...validDraft(),
      steps: [
        { ...createEmptyStep(0), agentCode: 'MARKET_RESEARCH', dependsOn: 'step_2' },
        { ...createEmptyStep(1), agentCode: 'MARKET_RESEARCH', dependsOn: 'step_1' },
      ],
    };
    expect(buildWorkflowPayload(cyclic).issues.map((issue) => issue.message)).toContain(
      'Step dependencies must form an acyclic graph.',
    );
  });

  it('validates structured condition variants', () => {
    const invalidCondition: WorkflowDraft = {
      ...validDraft(),
      steps: [{ ...createEmptyStep(), kind: 'CONDITION', condition: '{"type":"ALL_OF","conditions":[]}' }],
    };
    expect(buildWorkflowPayload(invalidCondition).issues.map((issue) => issue.path)).toContain(
      'workflow.steps[0].condition.conditions',
    );

    const validCondition: WorkflowDraft = {
      ...validDraft(),
      steps: [
        {
          ...createEmptyStep(),
          kind: 'CONDITION',
          condition: '{"type":"STEP_STATUS","stepKey":"step_1","status":"SUCCEEDED"}',
        },
      ],
    };
    expect(buildWorkflowPayload(validCondition).payload?.workflow.steps[0]).toMatchObject({
      kind: 'CONDITION',
      condition: { type: 'STEP_STATUS', stepKey: 'step_1', status: 'SUCCEEDED' },
    });
  });

  it('submits through api.request with the idempotency header', async () => {
    const response = {
      workflow: { code: 'MARKET_REVIEW' },
      execution: { id: 'execution-1' },
      jobId: 'job-1',
      replayed: false,
    };
    const request = vi.fn(async () => response);
    const api = { request, refresh: async () => false, setToken: () => {} } as unknown as Api;

    const result = await submitWorkflow(api, validDraft(), 'idempotency-1');

    expect(request).toHaveBeenCalledWith(
      'POST',
      '/agent-workflows',
      buildWorkflowPayload(validDraft()).payload,
      { 'idempotency-key': 'idempotency-1' },
    );
    expect(result).toEqual({ response, idempotencyKey: 'idempotency-1' });
  });

  it('surfaces structured API problem fields', () => {
    const error = new ApiProblem({
      status: 422,
      code: 'VALIDATION_ERROR',
      detail: 'Workflow validation failed.',
      errors: [{ path: 'workflow.code', message: 'Code already exists.' }],
    });

    expect(describeWorkflowError(error)).toEqual({
      message: 'Workflow validation failed.',
      fields: [{ path: 'workflow.code', message: 'Code already exists.' }],
    });
  });
});

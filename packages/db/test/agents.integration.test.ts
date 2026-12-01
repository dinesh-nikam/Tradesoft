import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentWorkflowDefinitionSchema,
  createAgentResearchReportSchema,
  type AgentWorkflowDefinition,
  type CreateAgentResearchReportInput,
} from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  createAgentResearchReport,
  createAgentWorkflow,
  getAgent,
  getAgentConfiguration,
  getAgentExecution,
  getAgentResearchReport,
  getAgentVersion,
  getAgentWorkflow,
  getAiModelConfiguration,
  getAiProvider,
  listAgentCapabilities,
  listAgentPermissions,
  listAgentResearchReports,
  listAgentSquads,
  listAgentToolGrants,
  listAgentVersions,
  listAgentWorkflows,
  listAiModelConfigurations,
  listAiProviderHealth,
  listAiProviders,
  loadMigrations,
  migrate,
  recordProviderAttempt,
  startAgentWorkflowExecution,
  transitionAgent,
  updateAiProviderHealth,
  getExecutionUsageSummary,
  type AgentWorkflowDto,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();
const STEP_KEY = 'research';
const WORKFLOW_CODE = 'TEST_AGENT_WORKFLOW';

function workflowDefinition(code = WORKFLOW_CODE): AgentWorkflowDefinition {
  return agentWorkflowDefinitionSchema.parse({
    code,
    name: 'Test Agent Workflow',
    description: 'Exercises the agent repository foundation.',
    steps: [
      {
        key: STEP_KEY,
        kind: 'AGENT',
        agentCode: 'MARKET_RESEARCH',
        input: {},
        dependsOn: [],
        timeoutMs: 60_000,
        maxRetries: 1,
      },
    ],
    budget: {
      maxDepth: 3,
      maxTasks: 20,
      maxDurationMs: 900_000,
      maxCost: '5.000000',
      currency: 'USD',
    },
  });
}

describe.skipIf(!adminUrl)('agent repository foundation', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let client: pg.Client;
  let userId: string;
  let workflow: AgentWorkflowDto;
  let executionId: string;
  let jobId: string;
  let providerId: string;
  let modelId: string;
  let localProviderId: string;
  let localModelId: string;

  beforeAll(async () => {
    db = await createScratchDatabase(adminUrl!);
    client = await db.connect();
    await migrate(client);

    const seededWorkflows = await client.query<{ count: number }>(
      'select count(*)::integer as count from ai.agent_workflow',
    );
    expect(seededWorkflows.rows[0]!.count).toBe(0);

    const user = await client.query<{ id: string }>(
      `insert into iam.app_user (email, password_hash, display_name, status)
       values ('agents@test.local', 'not-used-for-login', 'Agent Test', 'ACTIVE')
       returning id::text as id`,
    );
    userId = user.rows[0]!.id;

    const provider = await getAiProvider(client, 'OPENAI');
    providerId = provider.id;
    const model = (await listAiModelConfigurations(client, { providerCode: 'OPENAI' })).find(
      (candidate) => candidate.modelCode === 'gpt-4.1-mini',
    );
    if (!model) throw new Error('OpenAI test model was not seeded');
    modelId = model.id;
    const localProvider = await getAiProvider(client, 'LOCAL');
    localProviderId = localProvider.id;
    const localModel = (await listAiModelConfigurations(client, { providerCode: 'LOCAL' }))[0];
    if (!localModel) throw new Error('Local test model was not seeded');
    localModelId = localModel.id;

    const agent = await getAgent(client, 'MARKET_RESEARCH');
    await transitionAgent(client, {
      agentId: agent.id,
      event: 'ACTIVATE',
      expectedUpdatedAt: agent.updatedAt,
    });
    workflow = await createAgentWorkflow(client, {
      workflow: workflowDefinition(),
      createdBy: userId,
    });
    const started = await startAgentWorkflowExecution(client, {
      workflowIdOrCode: workflow.id,
      initiatedBy: userId,
      input: { question: 'What does stored breadth show?' },
      idempotencyKey: 'base-execution',
    });
    executionId = started.execution.id;
    jobId = started.jobId;
  });

  afterAll(async () => {
    await client?.end();
    await db?.drop();
  });

  it('migrates an empty database, preserves the twelve-tool catalogue, and keeps unknown pricing null', async () => {
    const tools = await client.query<{ count: number }>(
      'select count(*)::integer as count from ai.agent_tool_definition where version = 1',
    );
    expect(tools.rows[0]!.count).toBe(12);
    const local = await getAiModelConfiguration(client, localModelId);
    expect(local).toMatchObject({
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      currency: null,
      isEnabled: false,
    });
    expect(await listAiProviders(client)).toHaveLength(4);
  });

  it('seeds three distinct built-in workflows when an operator exists before migration 0032', async () => {
    const seedDb = await createScratchDatabase(adminUrl!);
    const seedClient = await seedDb.connect();
    try {
      await migrate(
        seedClient,
        loadMigrations().filter((migration) => migration.version <= 31),
      );
      const seededUser = await seedClient.query<{ id: string }>(
        `insert into iam.app_user (email, password_hash, display_name, status)
         values ('seed@test.local', 'not-used-for-login', 'Seed Test', 'ACTIVE')
         returning id::text as id`,
      );
      await migrate(seedClient);
      const { rows } = await seedClient.query<{ id: string; status: string }>(
        'select id::text as id, status from ai.agent_workflow order by code',
      );
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((row) => row.id)).size).toBe(3);
      expect(rows.every((row) => row.status === 'PUBLISHED')).toBe(true);
      const steps = await seedClient.query<{ count: number }>(
        'select count(*)::integer as count from ai.agent_workflow_step',
      );
      expect(steps.rows[0]!.count).toBe(3);

      const agent = await getAgent(seedClient, 'MARKET_RESEARCH');
      await transitionAgent(seedClient, {
        agentId: agent.id,
        event: 'ACTIVATE',
        expectedUpdatedAt: agent.updatedAt,
      });
      const started = await startAgentWorkflowExecution(seedClient, {
        workflowIdOrCode: 'MARKET_RESEARCH_DAILY',
        initiatedBy: seededUser.rows[0]!.id,
        input: { question: 'Run the seeded workflow.' },
      });
      expect(started.replayed).toBe(false);
      expect(started.execution.workflowVersion).toBe(1);
    } finally {
      await seedClient.end();
      await seedDb.drop();
    }
  });

  it('lists and hydrates squads, agents, versions, capabilities, permissions, configuration, and tool grants', async () => {
    expect(await listAgentSquads(client)).toHaveLength(5);
    const agent = await getAgent(client, 'MARKET_RESEARCH');
    expect(agent.status).toBe('ACTIVE');
    expect(agent.currentVersion).not.toBeNull();
    expect(agent.toolCodes).toEqual(['get_market_overview', 'get_sector_breadth']);
    expect(agent.capabilities.map((capability) => capability.code)).toContain('MARKET_OVERVIEW');
    expect(agent.permissions).toEqual(['breadth:read', 'dashboard:read']);
    expect(agent.configuration).toMatchObject({
      implementationStage: 'INITIAL',
      deterministicFactsRequired: true,
      liveOrderPlacement: false,
    });
    expect(await listAgentVersions(client, agent.id)).toHaveLength(1);
    expect(await getAgentVersion(client, agent.currentVersionId!)).toMatchObject({ version: 1 });
    expect(await listAgentCapabilities(client, agent.currentVersionId!)).not.toHaveLength(0);
    expect(await listAgentPermissions(client, agent.currentVersionId!)).toContain('dashboard:read');
    expect(await listAgentToolGrants(client, agent.currentVersionId!)).toHaveLength(2);
    expect(await getAgentConfiguration(client, agent.currentVersionId!)).toEqual(agent.configuration);
  });

  it('enforces optimistic lifecycle updates and ACTIVE execution eligibility', async () => {
    const agent = await getAgent(client, 'DATA_QUALITY');
    const active = await transitionAgent(client, {
      agentId: agent.id,
      event: 'ACTIVATE',
      expectedUpdatedAt: agent.updatedAt,
    });
    expect(active.status).toBe('ACTIVE');
    await expect(
      transitionAgent(client, {
        agentId: agent.id,
        event: 'DISABLE',
        expectedUpdatedAt: agent.updatedAt,
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const disabled = await transitionAgent(client, {
      agentId: agent.id,
      event: 'DISABLE',
      expectedUpdatedAt: active.updatedAt,
    });
    expect(disabled.status).toBe('DISABLED');
  });

  it('persists provider health without endpoint credentials', async () => {
    const checkedAt = '2026-11-30T10:00:00.000Z';
    const health = await updateAiProviderHealth(client, {
      providerIdOrCode: 'OPENAI',
      healthState: 'HEALTHY',
      checkedAt,
    });
    expect(health).toMatchObject({
      providerCode: 'OPENAI',
      healthState: 'HEALTHY',
      lastCheckedAt: checkedAt,
    });
    expect(await listAiProviderHealth(client)).toContainEqual(health);
  });

  it('calculates known decimal costs, preserves unknown costs, and redacts secrets', async () => {
    const known = await recordProviderAttempt(client, {
      executionId,
      stepKey: STEP_KEY,
      providerId,
      modelConfigurationId: modelId,
      requestHash: randomUUID().replaceAll('-', '').repeat(2),
      outcome: 'SUCCEEDED',
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      latencyMs: 123,
      providerRequestId: 'request-123',
      redactedError: {
        authorization: 'Bearer top-secret',
        nested: { api_key: 'sk-secret', message: 'Bearer hidden-token' },
      },
    });
    expect(known.attempt.cost).toBe('0.800000');
    expect(known.attempt.currency).toBe('USD');
    expect(known.attempt.redactedError).toEqual({
      authorization: '[REDACTED]',
      nested: { api_key: '[REDACTED]', message: 'Bearer [REDACTED]' },
    });

    const unknown = await recordProviderAttempt(client, {
      executionId,
      stepKey: STEP_KEY,
      providerId: localProviderId,
      modelConfigurationId: localModelId,
      requestHash: randomUUID().replaceAll('-', '').repeat(2),
      outcome: 'SUCCEEDED',
      inputTokens: 10,
      outputTokens: 20,
      latencyMs: 5,
    });
    expect(unknown.attempt.cost).toBeNull();
    expect(unknown.attempt.currency).toBeNull();
    expect(unknown.usage.cost).toBeNull();

    const summary = await getExecutionUsageSummary(client, executionId);
    expect(summary).toMatchObject({
      recordCount: 2,
      inputTokens: 1_000_010,
      outputTokens: 500_020,
      totalTokens: 1_500_030,
      cost: '0.800000',
      currency: 'USD',
      unknownCostRecords: 1,
    });
    const persisted = await client.query<{ details: Record<string, unknown> }>(
      'select redacted_error as details from ai.provider_attempt where id = $1::uuid',
      [known.attempt.id],
    );
    expect(JSON.stringify(persisted.rows[0]!.details)).not.toContain('top-secret');
    expect(JSON.stringify(persisted.rows[0]!.details)).not.toContain('sk-secret');
  });

  it('validates and round-trips structured research reports with provenance and optional links', async () => {
    const reportInput = {
      executionId,
      question: 'What does stored market breadth show?',
      scope: {
        squadCodes: ['MARKET_RESEARCH'],
        agentCodes: ['MARKET_RESEARCH'],
        instrumentIds: [],
        timeframes: [],
        asOf: null,
      },
      dataProvenance: [
        { dataset: 'breadth', source: 'stored snapshots', asOf: null, computedAt: null, recordCount: 1 },
      ],
      methodology: {
        version: 'test-v1',
        description: 'Reads stored breadth only.',
        deterministicInputs: ['breadth snapshot'],
        steps: ['load snapshot'],
      },
      indicators: [],
      findings: [
        {
          position: 1,
          agentCode: 'MARKET_RESEARCH',
          title: 'Breadth is available',
          summary: 'The stored snapshot is present.',
          bullets: ['No live data was used.'],
          metrics: { snapshotCount: '1.000000' },
          confidence: 'MEDIUM',
          confidenceReasons: ['Single stored snapshot.'],
        },
      ],
      evidence: [
        {
          id: randomUUID(),
          findingPosition: 1,
          kind: 'SUPPORTING',
          dataset: 'breadth',
          description: 'Stored breadth snapshot.',
          asOf: null,
          executionId,
          researchRunId: null,
          backtestRunId: null,
        },
      ],
      conflicts: [],
      risks: ['Snapshot may be stale.'],
      confidence: {
        level: 'MEDIUM',
        methodology: 'categorical-v1',
        reasons: ['Single stored snapshot.'],
      },
      limitations: ['No live market data was consulted.'],
      executionIds: [executionId],
      researchRunId: null,
      backtestRunId: null,
      markdown: '# Stored breadth\n\nThe snapshot is present.',
    };
    const parsed = createAgentResearchReportSchema.parse(reportInput);
    const created = await createAgentResearchReport(client, parsed);
    expect(await getAgentResearchReport(client, created.id)).toEqual(created);
    expect((await listAgentResearchReports(client, { agentCode: 'MARKET_RESEARCH' })).items).toContainEqual(
      created,
    );

    const invalid = { ...parsed, risks: [] };
    await expect(
      createAgentResearchReport(client, invalid as unknown as CreateAgentResearchReportInput),
    ).rejects.toBeInstanceOf(DomainError);

    const second = await createAgentResearchReport(client, {
      ...parsed,
      question: 'Which additional stored breadth facts are available?',
    });
    const ordered = await client.query<{ id: string }>(
      `select id::text as id from ai.agent_research_report
        where id in ($1::uuid, $2::uuid) order by id desc`,
      [created.id, second.id],
    );
    await client.query(
      `update ai.agent_research_report
          set created_at = case id when $1::uuid then '2026-11-30T12:00:00.123456Z'::timestamptz
                               else '2026-11-30T12:00:00.123789Z'::timestamptz end
        where id in ($1::uuid, $2::uuid)`,
      [ordered.rows[0]!.id, ordered.rows[1]!.id],
    );
    const firstPage = await listAgentResearchReports(client, { executionId, limit: 1 });
    expect(firstPage.items.map((item) => item.id)).toEqual([ordered.rows[0]!.id]);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = await listAgentResearchReports(client, {
      executionId,
      limit: 1,
      cursor: firstPage.nextCursor!,
    });
    expect(secondPage.items.map((item) => item.id)).toEqual([ordered.rows[1]!.id]);
    expect(secondPage.nextCursor).toBeNull();
  });

  it('validates workflows, versions published definitions, and makes published rows immutable', async () => {
    const invalid = workflowDefinition('INVALID_WORKFLOW');
    invalid.steps[0]!.dependsOn = ['missing'];
    await expect(createAgentWorkflow(client, { workflow: invalid, createdBy: userId })).rejects.toMatchObject(
      { code: 'VALIDATION_FAILED' },
    );

    const second = await createAgentWorkflow(client, {
      workflow: workflowDefinition(),
      createdBy: userId,
    });
    expect(second.version).toBe(2);
    expect((await listAgentWorkflows(client, { code: WORKFLOW_CODE })).map((item) => item.version)).toEqual([
      2, 1,
    ]);
    expect(await getAgentWorkflow(client, WORKFLOW_CODE, 1)).toMatchObject({ id: workflow.id, version: 1 });

    await expect(
      client.query("update ai.agent_workflow_step set config = '{}'::jsonb where workflow_id = $1::uuid", [
        workflow.id,
      ]),
    ).rejects.toThrow(/immutable/);
    await expect(
      client.query(
        `insert into ai.agent_workflow_step (workflow_id, step_key, kind, config, position, timeout_ms, max_retries)
         values ($1::uuid, 'extra', 'CONDITION', '{"condition":{"type":"ALWAYS"}}'::jsonb, 1, 60000, 1)`,
        [workflow.id],
      ),
    ).rejects.toThrow(/immutable/);
    await expect(
      client.query("update ai.agent_workflow set description = 'changed' where id = $1::uuid", [workflow.id]),
    ).rejects.toThrow(/immutable/);

    const withDependency = await createAgentWorkflow(client, {
      workflow: agentWorkflowDefinitionSchema.parse({
        code: 'TEST_DEPENDENCY_WORKFLOW',
        name: 'Dependency Workflow',
        description: 'Exercises immutable workflow dependencies.',
        steps: [
          {
            key: 'first',
            kind: 'AGENT',
            agentCode: 'MARKET_RESEARCH',
            input: {},
            dependsOn: [],
            timeoutMs: 60_000,
            maxRetries: 1,
          },
          {
            key: 'second',
            kind: 'AGENT',
            agentCode: 'MARKET_RESEARCH',
            input: {},
            dependsOn: ['first'],
            timeoutMs: 60_000,
            maxRetries: 1,
          },
        ],
        budget: {
          maxDepth: 3,
          maxTasks: 20,
          maxDurationMs: 900_000,
          maxCost: '5.000000',
          currency: 'USD',
        },
      }),
      createdBy: userId,
    });
    await expect(
      client.query(
        `insert into ai.agent_workflow_dependency (workflow_id, step_key, depends_on_step_key)
         values ($1::uuid, 'second', 'first')`,
        [withDependency.id],
      ),
    ).rejects.toThrow(/immutable/);
    await expect(
      client.query(
        `delete from ai.agent_workflow_dependency
          where workflow_id = $1::uuid and step_key = 'second' and depends_on_step_key = 'first'`,
        [withDependency.id],
      ),
    ).rejects.toThrow(/immutable/);
  });

  it('replays idempotent executions, rejects fingerprint conflicts, and atomically rolls back execution plus job', async () => {
    const replay = await startAgentWorkflowExecution(client, {
      workflowIdOrCode: workflow.id,
      initiatedBy: userId,
      input: { question: 'What does stored breadth show?' },
      idempotencyKey: 'base-execution',
    });
    expect(replay).toMatchObject({ replayed: true, jobId });
    expect(replay.execution.id).toBe(executionId);
    await expect(
      startAgentWorkflowExecution(client, {
        workflowIdOrCode: workflow.id,
        initiatedBy: userId,
        input: { question: 'A different question.' },
        idempotencyKey: 'base-execution',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });

    const jobs = await client.query<{ count: number }>(
      "select count(*)::integer as count from ops.job where payload->>'executionId' = $1",
      [executionId],
    );
    expect(jobs.rows[0]!.count).toBe(1);
    expect(await getAgentExecution(client, executionId)).toMatchObject({
      status: 'QUEUED',
      idempotencyKey: 'base-execution',
    });

    await client.query(`
      create function ops.reject_agent_job_test() returns trigger language plpgsql as $$
      begin
        raise exception 'reject agent job for atomicity test';
      end;
      $$;
      create trigger trg_reject_agent_job_test before insert on ops.job
      for each row execute function ops.reject_agent_job_test();
    `);
    try {
      await expect(
        startAgentWorkflowExecution(client, {
          workflowIdOrCode: workflow.id,
          initiatedBy: userId,
          input: { question: 'Rollback this execution.' },
          idempotencyKey: 'rollback-execution',
        }),
      ).rejects.toThrow(/reject agent job/);
      const rolledBack = await client.query<{ count: number }>(
        "select count(*)::integer as count from ai.agent_execution where idempotency_key = 'rollback-execution'",
      );
      expect(rolledBack.rows[0]!.count).toBe(0);
    } finally {
      await client.query(`
        drop trigger if exists trg_reject_agent_job_test on ops.job;
        drop function if exists ops.reject_agent_job_test();
      `);
    }
  });

  it('allows durable execution lifecycle timestamps after queuing', async () => {
    const started = await startAgentWorkflowExecution(client, {
      workflowIdOrCode: workflow.id,
      initiatedBy: userId,
      input: { question: 'Exercise execution lifecycle timestamps.' },
      idempotencyKey: 'lifecycle-execution',
    });
    await client.query(
      `update ai.agent_execution
          set status = 'RUNNING', started_at = clock_timestamp()
        where id = $1::uuid`,
      [started.execution.id],
    );
    await client.query(
      `update ai.agent_execution
          set status = 'SUCCEEDED', completed_at = clock_timestamp()
        where id = $1::uuid`,
      [started.execution.id],
    );
    expect(await getAgentExecution(client, started.execution.id)).toMatchObject({
      status: 'SUCCEEDED',
    });
    await expect(
      client.query(
        `update ai.agent_execution
            set status = 'QUEUED', started_at = clock_timestamp(), completed_at = null
          where id = $1::uuid`,
        [started.execution.id],
      ),
    ).rejects.toThrow(/ck_agent_execution_started/);
  });

  it('refuses to execute a published workflow whose agent is not ACTIVE', async () => {
    const inactive = await createAgentWorkflow(client, {
      workflow: agentWorkflowDefinitionSchema.parse({
        code: 'TEST_INACTIVE_WORKFLOW',
        name: 'Inactive Agent Workflow',
        description: 'Must not execute before its agent is active.',
        steps: [
          {
            key: STEP_KEY,
            kind: 'AGENT',
            agentCode: 'MARKET_TREND',
            input: {},
            dependsOn: [],
            timeoutMs: 60_000,
            maxRetries: 1,
          },
        ],
        budget: {
          maxDepth: 3,
          maxTasks: 20,
          maxDurationMs: 900_000,
          maxCost: '5.000000',
          currency: 'USD',
        },
      }),
      createdBy: userId,
    });
    await expect(
      startAgentWorkflowExecution(client, {
        workflowIdOrCode: inactive.id,
        initiatedBy: userId,
        input: {},
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
  });
});

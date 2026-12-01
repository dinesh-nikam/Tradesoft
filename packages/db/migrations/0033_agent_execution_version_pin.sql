alter table ai.agent_execution_step
  add column agent_version_id uuid references ai.agent_version(id) on delete restrict;

update ai.agent_execution_step es
   set agent_version_id = a.current_version_id
  from ai.agent_workflow_step ws
  join ai.agent a on a.code = ws.config->>'agentCode'
 where es.workflow_id = ws.workflow_id
   and es.step_key = ws.step_key
   and ws.kind in ('AGENT', 'TOOL')
   and es.agent_version_id is null
   and a.current_version_id is not null;

create index ix_agent_execution_step_agent_version
  on ai.agent_execution_step (agent_version_id)
  where agent_version_id is not null;

-- The seeded definitions created by 0032 used a code-based hash. Replace it with the repository's
-- canonical-JSON SHA-256 so publication and execution fingerprint validation use one contract.
--
-- The seeded rows are already published, so the published-definition immutability trigger must be
-- suspended for this one-time corrective backfill. It is re-enabled immediately afterwards and
-- remains enforced for every application write.
alter table ai.agent_workflow disable trigger trg_agent_workflow_published_immutable;

update ai.agent_workflow set definition_hash = 'b37296798eef29e835435ac2d38934bd23a0db29e2fe10233d125c4946770aa4'
 where code = 'MARKET_RESEARCH_DAILY' and version = 1
   and definition = jsonb_build_object(
     'code', 'MARKET_RESEARCH_DAILY',
     'name', 'Market Research Daily',
     'description', 'Runs deterministic market research over stored facts.',
     'steps', jsonb_build_array(jsonb_build_object(
       'key', 'market_research', 'kind', 'AGENT', 'agentCode', 'MARKET_RESEARCH',
       'input', '{}'::jsonb, 'dependsOn', '[]'::jsonb, 'timeoutMs', 60000, 'maxRetries', 1)),
     'budget', jsonb_build_object(
       'maxDepth', 3, 'maxTasks', 20, 'maxDurationMs', 900000,
       'maxCost', '5.000000', 'currency', 'USD'));

update ai.agent_workflow set definition_hash = '734aa2c52445d386aaded0045516071450c2c061295966de3a7c4c1f8b68ad73'
 where code = 'DATA_QUALITY_DAILY' and version = 1
   and definition = jsonb_build_object(
     'code', 'DATA_QUALITY_DAILY',
     'name', 'Data Quality Daily',
     'description', 'Runs deterministic data-quality analysis over stored facts.',
     'steps', jsonb_build_array(jsonb_build_object(
       'key', 'data_quality', 'kind', 'AGENT', 'agentCode', 'DATA_QUALITY',
       'input', '{}'::jsonb, 'dependsOn', '[]'::jsonb, 'timeoutMs', 60000, 'maxRetries', 1)),
     'budget', jsonb_build_object(
       'maxDepth', 3, 'maxTasks', 20, 'maxDurationMs', 900000,
       'maxCost', '5.000000', 'currency', 'USD'));

update ai.agent_workflow set definition_hash = '78c45fa989cadef00478ab0c2c9e7166d949f0f37668e742df996500c4c803b9'
 where code = 'BACKTEST_VALIDATION_MANUAL' and version = 1
   and definition = jsonb_build_object(
     'code', 'BACKTEST_VALIDATION_MANUAL',
     'name', 'Backtesting Validation',
     'description', 'Runs or reads a deterministic backtest with provenance.',
     'steps', jsonb_build_array(jsonb_build_object(
       'key', 'backtest_validation', 'kind', 'AGENT', 'agentCode', 'BACKTESTING_VALIDATION',
       'input', '{}'::jsonb, 'dependsOn', '[]'::jsonb, 'timeoutMs', 60000, 'maxRetries', 1)),
     'budget', jsonb_build_object(
       'maxDepth', 3, 'maxTasks', 20, 'maxDurationMs', 900000,
       'maxCost', '5.000000', 'currency', 'USD'));

alter table ai.agent_workflow enable trigger trg_agent_workflow_published_immutable;

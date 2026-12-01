import type { AgentLifecycleStatus } from '@tradesoft/contracts';

export type AgentLifecycleEvent = 'REGISTER' | 'ACTIVATE' | 'DISABLE' | 'ARCHIVE';

export type AgentLifecycleResult =
  | { ok: true; status: AgentLifecycleStatus }
  | {
      ok: false;
      reason: 'AGENT_STATE_INVALID' | 'AGENT_ARCHIVED';
      from: AgentLifecycleStatus;
      event: AgentLifecycleEvent;
    };

const transitions: Readonly<
  Record<AgentLifecycleStatus, Partial<Record<AgentLifecycleEvent, AgentLifecycleStatus>>>
> = Object.freeze({
  DRAFT: { REGISTER: 'REGISTERED' },
  REGISTERED: { ACTIVATE: 'ACTIVE' },
  ACTIVE: { DISABLE: 'DISABLED' },
  DISABLED: { ARCHIVE: 'ARCHIVED' },
  ARCHIVED: {},
});

export function transitionAgentLifecycle(
  from: AgentLifecycleStatus,
  event: AgentLifecycleEvent,
): AgentLifecycleResult {
  if (from === 'ARCHIVED') return { ok: false, reason: 'AGENT_ARCHIVED', from, event };
  const status = transitions[from][event];
  if (!status) return { ok: false, reason: 'AGENT_STATE_INVALID', from, event };
  return { ok: true, status };
}

export function agentExecutionEligibility(
  status: AgentLifecycleStatus,
): { eligible: true } | { eligible: false; reason: 'AGENT_NOT_ACTIVE' | 'AGENT_ARCHIVED' } {
  if (status === 'ACTIVE') return { eligible: true };
  return { eligible: false, reason: status === 'ARCHIVED' ? 'AGENT_ARCHIVED' : 'AGENT_NOT_ACTIVE' };
}

export function canExecuteAgent(status: AgentLifecycleStatus): boolean {
  return agentExecutionEligibility(status).eligible;
}

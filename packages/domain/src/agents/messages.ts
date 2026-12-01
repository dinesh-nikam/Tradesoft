import { agentMessageSchema, type AgentMessage } from '@tradesoft/contracts';

export interface AgentMessagePolicyIssue {
  code: 'MESSAGE_SCHEMA_INVALID' | 'FREE_FORM_EXECUTION_PAYLOAD' | 'DESTINATION_REQUIRED';
  message: string;
  path: string;
}

export type AgentMessageValidation =
  { ok: true; message: AgentMessage } | { ok: false; issues: AgentMessagePolicyIssue[] };

const forbiddenExecutionKeys = new Set([
  'sql',
  'script',
  'command',
  'expression',
  'naturallanguage',
  'freeform',
  'javascript',
  'python',
]);

function findFreeFormExecutionKey(value: unknown, path: string): AgentMessagePolicyIssue | null {
  if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) {
      const found = findFreeFormExecutionKey(child, `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (forbiddenExecutionKeys.has(key.toLowerCase())) {
        return {
          code: 'FREE_FORM_EXECUTION_PAYLOAD',
          message: `Free-form execution field is not allowed: ${key}`,
          path: `${path}.${key}`,
        };
      }
      const found = findFreeFormExecutionKey(child, `${path}.${key}`);
      if (found) return found;
    }
  }
  return null;
}

export function validateAgentMessage(value: unknown): AgentMessageValidation {
  const parsed = agentMessageSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        code: 'MESSAGE_SCHEMA_INVALID',
        message: issue.message,
        path: issue.path.join('.'),
      })),
    };
  }

  const message = parsed.data;
  if (message.type === 'TASK_REQUEST') {
    const freeForm = findFreeFormExecutionKey(message.payload.input, 'payload.input');
    if (freeForm) return { ok: false, issues: [freeForm] };
  }
  if (message.type === 'TASK_RESULT') {
    const freeForm = findFreeFormExecutionKey(message.payload.output, 'payload.output');
    if (freeForm) return { ok: false, issues: [freeForm] };
  }
  return { ok: true, message };
}

export function agentMessageRoute(
  message: AgentMessage,
):
  | { deliverable: true; mode: 'DIRECT' | 'BROADCAST' }
  | { deliverable: false; reason: 'DESTINATION_REQUIRED' } {
  if (message.destinationAgentVersionId === null) return { deliverable: true, mode: 'BROADCAST' };
  return { deliverable: true, mode: 'DIRECT' };
}

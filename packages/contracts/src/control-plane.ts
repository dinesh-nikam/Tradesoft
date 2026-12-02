// Control Plane view-model contracts (human-friendly operator supervision).

import { z } from 'zod';
import { decimals } from './decimal.ts';
import { uuid, instant } from './scalars.ts';
import { killSwitchRecord } from './orders.ts';

export const AgentRole = ['RESEARCH_SWEEPER', 'SIGNAL_SCANNER', 'EXECUTION_ROUTER', 'RECONCILER'] as const;
export const agentRole = z.enum(AgentRole);
export type AgentRole = z.infer<typeof agentRole>;

export const AgentOperatorStatus = ['RUNNING', 'NEEDS_APPROVAL', 'PAUSED', 'ATTENTION_REQUIRED'] as const;
export const agentOperatorStatus = z.enum(AgentOperatorStatus);
export type AgentOperatorStatus = z.infer<typeof agentOperatorStatus>;

export const agentSummaryCard = z.object({
  agentId: uuid,
  name: z.string().min(1).max(128),
  role: agentRole,
  operatorStatus: agentOperatorStatus,
  plainEnglishActivity: z.string().min(1).max(512),
  lastHeartbeatAt: instant.nullable(),
  activeJobCount: z.number().int().nonnegative(),
  todayPnl: decimals.turnover,
  killSwitchActive: z.boolean(),
});
export type AgentSummaryCard = z.infer<typeof agentSummaryCard>;

export const ApprovalActionType = ['ORDER_INTENT', 'BASKET_INTENT', 'PROMOTE_STRATEGY'] as const;
export const approvalActionType = z.enum(ApprovalActionType);
export type ApprovalActionType = z.infer<typeof approvalActionType>;

export const riskBadge = z.object({
  rule: z.string().min(1).max(64),
  passed: z.boolean(),
  explanation: z.string().min(1).max(512),
});
export type RiskBadge = z.infer<typeof riskBadge>;

export const pendingApprovalItem = z.object({
  approvalId: uuid,
  actionType: approvalActionType,
  agentName: z.string().min(1).max(128),
  headline: z.string().min(1).max(256),
  notionalExposure: decimals.turnover,
  maxLossEstimate: decimals.turnover,
  riskBadges: z.array(riskBadge).max(32),
  expiresAt: instant,
  rawTrace: z.record(z.string(), z.unknown()),
});
export type PendingApprovalItem = z.infer<typeof pendingApprovalItem>;

export const ControlPlaneDecisionCategory = ['APPROVAL', 'RISK_BLOCK', 'FILL', 'SYSTEM'] as const;
export const controlPlaneDecisionCategory = z.enum(ControlPlaneDecisionCategory);
export type ControlPlaneDecisionCategory = z.infer<typeof controlPlaneDecisionCategory>;

export const controlPlaneDecision = z.object({
  id: uuid,
  at: instant,
  category: controlPlaneDecisionCategory,
  sentence: z.string().min(1).max(512),
});
export type ControlPlaneDecision = z.infer<typeof controlPlaneDecision>;

export const controlPlaneOverviewResponse = z.object({
  systemHealth: z.enum(['NOMINAL', 'DEGRADED', 'HALTED']),
  activeKillSwitches: z.array(killSwitchRecord).max(64),
  agents: z.array(agentSummaryCard).max(256),
  pendingApprovals: z.array(pendingApprovalItem).max(256),
  recentDecisions: z.array(controlPlaneDecision).max(25),
});
export type ControlPlaneOverviewResponse = z.infer<typeof controlPlaneOverviewResponse>;

export const humanReadableRiskPolicyUpdate = z.object({
  maxOrderNotional: decimals.turnover,
  maxDailyLoss: decimals.turnover,
  maxPositionQty: decimals.price,
  maxPriceDeviationBps: decimals.percent,
  allowMarketOrdersOnDerivatives: z.boolean(),
  requireHumanApprovalAboveNotional: decimals.turnover.optional(),
});
export type HumanReadableRiskPolicyUpdate = z.infer<typeof humanReadableRiskPolicyUpdate>;

export const approvalDecisionRequest = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().min(1).max(512).optional(),
});
export type ApprovalDecisionRequest = z.infer<typeof approvalDecisionRequest>;

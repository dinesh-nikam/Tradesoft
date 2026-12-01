import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentLink, ExecutionLink } from '../src/features/agents/agent-ui.tsx';
import { AGENT_ROUTES, NAV, visibleNav } from '../src/lib/nav.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const agentId = '11111111-1111-4111-8111-111111111111';
const executionId = '22222222-2222-4222-8222-222222222222';

describe('agent control-plane navigation', () => {
  it('registers all ten canonical agent pages', () => {
    expect(Object.values(AGENT_ROUTES)).toEqual([
      '/agents',
      '/agents/directory',
      '/agents/squads',
      '/agents/:id',
      '/agents/workflows',
      '/agents/executions',
      '/agents/providers',
      '/agents/tools',
      '/agents/reports',
      '/agents/usage',
    ]);
    expect(NAV.filter((item) => item.path.startsWith('/agents')).map((item) => item.path)).toEqual(
      Object.values(AGENT_ROUTES),
    );
  });

  it('hides parameterized details from direct navigation and enforces page permissions', () => {
    const paths = visibleNav(new Set(['agent:read'])).map((item) => item.path);
    expect(paths).toContain(AGENT_ROUTES.overview);
    expect(paths).toContain(AGENT_ROUTES.directory);
    expect(paths).toContain(AGENT_ROUTES.executions);
    expect(paths).not.toContain(AGENT_ROUTES.details);
    expect(paths).not.toContain(AGENT_ROUTES.workflows);

    const executePaths = visibleNav(new Set(['agent:read', 'agent:execute'])).map((item) => item.path);
    expect(executePaths).toContain(AGENT_ROUTES.workflows);
    expect(executePaths).not.toContain(AGENT_ROUTES.details);
  });

  it('renders agent and execution links through the existing SPA routes', () => {
    const agentHtml = renderToStaticMarkup(
      React.createElement(AgentLink, {
        agent: { id: agentId, code: 'MARKET_RESEARCH', name: 'Market Research' },
      }),
    );
    const executionHtml = renderToStaticMarkup(React.createElement(ExecutionLink, { executionId }));

    expect(agentHtml).toContain(`href="/agents/${agentId}"`);
    expect(agentHtml).toContain('Market Research');
    expect(executionHtml).toContain(`href="/agents/executions?executionId=${executionId}"`);
  });

  it('wires every agent route into the application shell', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, '../src/app/App.tsx'), 'utf8');
    for (const route of Object.keys(AGENT_ROUTES)) {
      expect(appSource).toContain(`AGENT_ROUTES.${route}`);
    }
    for (const component of [
      'AgentOverview',
      'AgentDirectory',
      'SquadManagement',
      'AgentDetails',
      'WorkflowBuilder',
      'ExecutionHistory',
      'ProviderSettings',
      'ToolRegistry',
      'ResearchReports',
      'UsageMonitoring',
    ]) {
      expect(appSource).toContain(`<${component}`);
    }
  });
});

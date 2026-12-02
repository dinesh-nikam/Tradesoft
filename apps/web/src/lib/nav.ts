// The navigation of the product brief, each item behind the permission its API requires (00 §4.2). The SPA hides
// what a user cannot use; the API still enforces every permission (05 §15).
export interface NavItem {
  path: string;
  label: string;
  permission: string;
  /** The implementation phase that delivers the screen (08 §3). */
  phase: number;
}

/** Canonical frontend routes for the ten agent control-plane pages. */
export const AGENT_ROUTES = {
  overview: '/agents',
  directory: '/agents/directory',
  squads: '/agents/squads',
  details: '/agents/:id',
  workflows: '/agents/workflows',
  executions: '/agents/executions',
  providers: '/agents/providers',
  tools: '/agents/tools',
  reports: '/agents/reports',
  usage: '/agents/usage',
} as const;

export const NAV: readonly NavItem[] = [
  { path: '/dashboard', label: 'Dashboard', permission: 'dashboard:read', phase: 13 },
  { path: '/markets', label: 'Markets', permission: 'instrument:read', phase: 9 },
  { path: '/charts', label: 'Charts', permission: 'chart:read', phase: 9 },
  { path: '/renko', label: 'Renko', permission: 'chart:read', phase: 9 },
  { path: '/sectors', label: 'Sectors', permission: 'sector:read', phase: 10 },
  { path: '/breadth', label: 'Breadth', permission: 'breadth:read', phase: 10 },
  { path: '/rs-matrix', label: 'RS Matrix', permission: 'rs:read', phase: 11 },
  { path: '/scanners', label: 'Scanners', permission: 'scanner:read', phase: 12 },
  { path: '/levels', label: 'Levels & Sizing', permission: 'instrument:read', phase: 22 },
  { path: '/backtest', label: 'Backtesting', permission: 'backtest:read', phase: 18 },
  { path: '/research', label: 'AI Research', permission: 'research:read', phase: 18 },
  { path: '/fo-desk', label: 'F&O & Option Chain', permission: 'execution:read', phase: 19 },
  { path: '/portfolio-holdings', label: 'Portfolio & MF Holdings', permission: 'execution:read', phase: 19 },
  { path: '/execution/funnel', label: 'Strategy Funnel & PnL', permission: 'execution:read', phase: 19 },
  { path: '/data', label: 'Data Management', permission: 'instrument:write', phase: 4 },
  { path: '/imports', label: 'Imports', permission: 'ingestion:read', phase: 5 },
  { path: '/tools', label: 'Financial Tools', permission: 'dashboard:read', phase: 21 },
  { path: '/trades', label: 'Trade Audit', permission: 'trade:read', phase: 16 },
  { path: '/data-quality', label: 'Data Quality', permission: 'trade:read', phase: 16 },
  { path: '/alerts', label: 'Alerts & Insider', permission: 'alert:read', phase: 16 },
  { path: '/cohorts', label: 'Cohorts', permission: 'coach:read', phase: 17 },
  { path: AGENT_ROUTES.overview, label: 'Agent Overview', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.directory, label: 'Agent Directory', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.squads, label: 'Squad Management', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.details, label: 'Agent Details', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.workflows, label: 'Workflow Builder', permission: 'agent:execute', phase: 15 },
  { path: AGENT_ROUTES.executions, label: 'Execution History', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.providers, label: 'Provider Settings', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.tools, label: 'Tool Registry', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.reports, label: 'Research Reports', permission: 'agent:read', phase: 15 },
  { path: AGENT_ROUTES.usage, label: 'Usage Monitoring', permission: 'agent:read', phase: 15 },
  { path: '/settings', label: 'Settings', permission: 'settings:read', phase: 14 },
  { path: '/admin/users', label: 'Users', permission: 'user:read', phase: 3 },
  { path: '/admin/jobs', label: 'Jobs', permission: 'job:read', phase: 5 },
  { path: '/admin/audit', label: 'Audit', permission: 'audit:read', phase: 14 },
];

export const visibleNav = (perms: ReadonlySet<string>): NavItem[] =>
  NAV.filter((i) => !i.path.includes(':') && perms.has(i.permission));

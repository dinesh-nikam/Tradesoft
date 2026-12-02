import { useEffect, useState } from 'react';
import type { Api } from '../lib/api.ts';
import { AGENT_ROUTES, NAV, visibleNav, type NavItem } from '../lib/nav.ts';
import { Login, type SignedIn } from '../features/auth/Login.tsx';
import { Signup } from '../features/auth/Signup.tsx';
import { ForgotPassword } from '../features/auth/ForgotPassword.tsx';
import { ResetPassword } from '../features/auth/ResetPassword.tsx';
import { Users } from '../features/admin/Users.tsx';
import { DataManagement } from '../features/data/DataManagement.tsx';
import { Imports } from '../features/imports/Imports.tsx';
import { Jobs } from '../features/admin/Jobs.tsx';
import { ChartWorkspace } from '../features/chart/ChartWorkspace.tsx';
import { Markets } from '../features/markets/Markets.tsx';
import { BreadthWorkspace } from '../features/breadth/BreadthWorkspace.tsx';
import { GroupBuilder } from '../features/groups/GroupBuilder.tsx';
import { Dashboard } from '../features/dashboard/Dashboard.tsx';
import { Audit } from '../features/admin/Audit.tsx';
import { Settings } from '../features/settings/Settings.tsx';
import { RSMatrix } from '../features/rs/RSMatrix.tsx';
import { Scanners } from '../features/scanners/Scanners.tsx';
import { Levels } from '../features/levels/Levels.tsx';
import { Trades } from '../features/trades/Trades.tsx';
import { DataQuality } from '../features/data-quality/DataQuality.tsx';
import { Alerts } from '../features/alerts/Alerts.tsx';
import { Tools } from '../features/tools/Tools.tsx';
import { Cohorts } from '../features/cohorts/Cohorts.tsx';
import { Backtest } from '../features/backtest/Backtest.tsx';
import { Research } from '../features/research/Research.tsx';
import { AgentOverview } from '../features/agents/AgentOverview.tsx';
import { AgentDirectory } from '../features/agents/AgentDirectory.tsx';
import { SquadManagement } from '../features/agents/SquadManagement.tsx';
import { AgentDetails } from '../features/agents/AgentDetails.tsx';
import { WorkflowBuilder } from '../features/agents/WorkflowBuilder.tsx';
import { ExecutionHistory } from '../features/agents/ExecutionHistory.tsx';
import { ProviderSettings } from '../features/agents/ProviderSettings.tsx';
import { ToolRegistry } from '../features/agents/ToolRegistry.tsx';
import { ResearchReports } from '../features/agents/ResearchReports.tsx';
import { UsageMonitoring } from '../features/agents/UsageMonitoring.tsx';
import { StrategyFunnel } from '../features/agents/StrategyFunnel.tsx';
import { FoDesk } from '../features/fo/FoDesk.tsx';
import { PortfolioHoldings } from '../features/portfolio/PortfolioHoldings.tsx';
import { TickerTape } from '../components/TickerTape.tsx';
import { CommandPalette } from '../components/CommandPalette.tsx';
import { formatSessionDate } from '../components/ui.tsx';
import {
  IconLogo,
  IconDashboard,
  IconMarkets,
  IconChart,
  IconRenko,
  IconSectors,
  IconBreadth,
  IconMatrix,
  IconScanner,
  IconData,
  IconImport,
  IconUsers,
  IconJobs,
  IconAudit,
  IconSettings,
  IconLogout,
  IconSearch,
  IconSun,
  IconMoon,
  IconAgentOverview,
  IconAgentDirectory,
  IconAgentSquads,
  IconAgentWorkflows,
  IconAgentExecutions,
  IconAgentProviders,
  IconAgentTools,
  IconAgentReports,
  IconAgentUsage,
} from '../components/icons.tsx';

export interface Me {
  id: string;
  email: string;
  displayName: string;
  permissions: string[];
}

function usePath(): [string, (path: string) => void] {
  const currentLocation = () => `${window.location.pathname}${window.location.search}`;
  const [path, setPath] = useState(currentLocation);
  useEffect(() => {
    const onPop = () => setPath(currentLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return [
    path,
    (next) => {
      window.history.pushState(null, '', next);
      setPath(currentLocation());
    },
  ];
}

function getNavIcon(path: string) {
  switch (path) {
    case '/dashboard':
      return <IconDashboard />;
    case '/markets':
      return <IconMarkets />;
    case '/charts':
      return <IconChart />;
    case '/renko':
      return <IconRenko />;
    case '/sectors':
      return <IconSectors />;
    case '/breadth':
      return <IconBreadth />;
    case '/rs-matrix':
      return <IconMatrix />;
    case '/scanners':
      return <IconScanner />;
    case '/levels':
      return <IconMatrix />;
    case '/backtest':
      return <IconChart />;
    case '/research':
      return <IconSearch />;
    case '/cohorts':
      return <IconUsers />;
    case '/data-quality':
      return <IconData />;
    case '/data':
      return <IconData />;
    case '/imports':
      return <IconImport />;
    case '/admin/users':
      return <IconUsers />;
    case '/admin/jobs':
      return <IconJobs />;
    case '/admin/audit':
      return <IconAudit />;
    case AGENT_ROUTES.overview:
      return <IconAgentOverview />;
    case AGENT_ROUTES.directory:
      return <IconAgentDirectory />;
    case AGENT_ROUTES.squads:
      return <IconAgentSquads />;
    case AGENT_ROUTES.workflows:
      return <IconAgentWorkflows />;
    case AGENT_ROUTES.executions:
      return <IconAgentExecutions />;
    case AGENT_ROUTES.providers:
      return <IconAgentProviders />;
    case AGENT_ROUTES.tools:
      return <IconAgentTools />;
    case AGENT_ROUTES.reports:
      return <IconAgentReports />;
    case AGENT_ROUTES.usage:
      return <IconAgentUsage />;
    case '/settings':
      return <IconSettings />;
    case '/tools':
      return <IconChart />;
    default:
      return <IconChart />;
  }
}

interface NavGroup {
  name: string;
  paths: string[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    name: 'TRADING & MARKETS',
    paths: ['/dashboard', '/markets', '/fo-desk', '/portfolio-holdings', '/charts', '/renko'],
  },
  {
    name: 'ANALYTICS & BREADTH',
    paths: ['/sectors', '/breadth', '/rs-matrix', '/scanners', '/levels', '/backtest'],
  },
  { name: 'RESEARCH', paths: ['/research'] },
  {
    name: 'AGENT CONTROL PLANE',
    paths: [
      AGENT_ROUTES.overview,
      AGENT_ROUTES.directory,
      AGENT_ROUTES.squads,
      AGENT_ROUTES.workflows,
      AGENT_ROUTES.executions,
      AGENT_ROUTES.providers,
      AGENT_ROUTES.tools,
      AGENT_ROUTES.reports,
      AGENT_ROUTES.usage,
    ],
  },
  {
    name: 'DATA & OPERATIONS',
    paths: ['/data', '/imports', '/trades', '/data-quality', '/alerts', '/cohorts', '/tools'],
  },
  { name: 'ADMINISTRATION', paths: ['/admin/users', '/admin/jobs', '/admin/audit', '/settings'] },
];

function UtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div
      className="tabular-nums ts-topbar-clock"
      title="Your device clock in UTC. Data freshness is reported separately."
      style={{
        fontSize: 11,
        color: 'var(--ts-text-tertiary)',
        backgroundColor: 'var(--ts-bg-surface)',
        padding: '4px 8px',
        borderRadius: 'var(--ts-radius-sm)',
        border: '1px solid var(--ts-border-subtle)',
      }}
    >
      UTC {now.toISOString().slice(11, 19)}
    </div>
  );
}

/** The newest processed session across exchanges, from the freshness endpoint — never a fabricated "live" state. */
function SessionStatus({ api, enabled }: { api: Api; enabled: boolean }) {
  const [state, setState] = useState<{ latest: string | null } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void (async () => {
      try {
        const res = await api.request<{
          freshness: Array<{ exchange: string; latestBucket: string | null }>;
        }>('GET', '/dashboard/freshness');
        if (!alive) return;
        const buckets = res.freshness
          .map((f) => f.latestBucket)
          .filter((b): b is string => Boolean(b))
          .sort();
        setState({ latest: buckets.length > 0 ? buckets[buckets.length - 1]! : null });
      } catch {
        if (alive) setState({ latest: null });
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, enabled]);

  const latestDate = state?.latest ? state.latest.slice(0, 10) : null;
  const label = !enabled
    ? 'EOD ANALYTICS'
    : state === null
      ? 'CHECKING SESSION…'
      : latestDate
        ? `EOD · ${formatSessionDate(latestDate)}`
        : 'NO SESSION DATA';
  const tone =
    latestDate || !enabled
      ? { bg: 'var(--ts-bg-surface)', border: 'var(--ts-border-subtle)', fg: 'var(--ts-text-secondary)' }
      : { bg: 'var(--ts-warning-bg)', border: 'var(--ts-warning-border)', fg: 'var(--ts-warning)' };

  return (
    <div
      title={
        latestDate
          ? `Newest processed end-of-day session is ${formatSessionDate(latestDate)}. The platform does not stream intraday prices.`
          : enabled && state !== null
            ? 'No end-of-day session has been processed yet.'
            : 'This platform serves end-of-day analytical data.'
      }
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 10px',
        borderRadius: 'var(--ts-radius-full)',
        backgroundColor: tone.bg,
        border: `1px solid ${tone.border}`,
        fontSize: 11,
        fontWeight: 600,
        color: tone.fg,
        whiteSpace: 'nowrap',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          backgroundColor: tone.fg,
          opacity: latestDate || !enabled ? 0.7 : 1,
        }}
      />
      <span>{label}</span>
    </div>
  );
}

export function App({ api }: { api: Api }) {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  const [routeLocation, navigate] = usePath();
  const queryIndex = routeLocation.indexOf('?');
  const path = queryIndex === -1 ? routeLocation : routeLocation.slice(0, queryIndex);
  const search = queryIndex === -1 ? '' : routeLocation.slice(queryIndex + 1);
  const [selectedInstrumentId, setSelectedInstrumentId] = useState<string | undefined>(undefined);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('tradesoft-theme') : null;
    return saved === 'light' || saved === 'dark' ? saved : 'dark';
  });

  // Keep html data-theme in sync
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('tradesoft-theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // A reload has no access token; the refresh cookie restores the session silently (06 §5.9).
  useEffect(() => {
    void (async () => {
      if (await api.refresh()) setMe(await api.request<Me>('GET', '/auth/me'));
      setChecking(false);
    })();
  }, [api]);

  // Global Ctrl+K shortcut listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Mail links open here with or without a session (06 §4.2).
  if (path === '/reset-password') return <ResetPassword api={api} onDone={() => navigate('/')} />;

  if (checking) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          backgroundColor: 'var(--ts-bg-canvas)',
          color: 'var(--ts-text-secondary)',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <IconLogo size={32} />
          <span
            style={{
              fontSize: 20,
              fontWeight: 650,
              letterSpacing: 'var(--ts-tracking-heading)',
              color: 'var(--ts-text-primary)',
            }}
          >
            TradeSoft
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <div className="ts-live-dot" />
          <span>Restoring authenticated session…</span>
        </div>
      </div>
    );
  }

  if (!me) {
    const signedIn = async (s: SignedIn) => {
      api.setToken(s.accessToken);
      setMe(await api.request<Me>('GET', '/auth/me'));
    };

    if (path === '/signup') {
      return <Signup api={api} onBackToLogin={() => navigate('/')} />;
    }

    if (path === '/forgot-password') {
      return <ForgotPassword api={api} onBackToLogin={() => navigate('/')} />;
    }

    return (
      <Login
        api={api}
        onSignedIn={signedIn}
        onNavigateToSignup={() => navigate('/signup')}
        onNavigateToForgot={() => navigate('/forgot-password')}
      />
    );
  }

  const perms = new Set(me.permissions);
  const items = visibleNav(perms);
  const itemsByPath = new Map(items.map((i) => [i.path, i]));
  const rawAgentId = /^\/agents\/([^/]+)$/.exec(path)?.[1] ?? null;
  const agentDetailsId =
    rawAgentId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawAgentId)
      ? rawAgentId
      : null;
  const current =
    NAV.find((i) => i.path === path) ??
    (agentDetailsId ? NAV.find((i) => i.path === AGENT_ROUTES.details) : undefined);
  const initialExecutionId = new URLSearchParams(search).get('executionId');

  const logout = async () => {
    await api.request('POST', '/auth/logout').catch(() => undefined);
    api.setToken(null);
    setMe(null);
  };

  const userInitials = me.displayName
    ? me.displayName
        .split(' ')
        .map((p) => p[0])
        .slice(0, 2)
        .join('')
        .toUpperCase()
    : 'U';

  const renderNavContent = () => (
    <>
      {/* Brand & Workspace Header */}
      <div
        style={{
          height: 56,
          padding: sidebarCollapsed ? '0 16px' : '0 18px',
          borderBottom: '1px solid var(--ts-border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, overflow: 'hidden' }}>
          <span className="ts-brand-mark" style={{ display: 'inline-flex', flexShrink: 0 }}>
            <IconLogo size={24} />
          </span>
          {(!sidebarCollapsed || mobileDrawerOpen) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontWeight: 650, fontSize: 16, letterSpacing: 'var(--ts-tracking-heading)' }}>
                TradeSoft
              </span>
              <span className="ts-badge ts-badge-info" style={{ fontSize: 9, padding: '1px 5px' }}>
                PRO
              </span>
            </div>
          )}
        </div>
        {!mobileDrawerOpen && (
          <button
            type="button"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--ts-text-tertiary)',
              cursor: 'pointer',
              padding: 4,
              borderRadius: 'var(--ts-radius-sm)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              {sidebarCollapsed ? (
                <polyline points="9 18 15 12 9 6" />
              ) : (
                <polyline points="15 18 9 12 15 6" />
              )}
            </svg>
          </button>
        )}
      </div>

      {/* Grouped Navigation Links */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 8px' }}>
        {NAV_GROUPS.map((group) => {
          const groupItems = group.paths
            .map((p) => itemsByPath.get(p))
            .filter((item): item is NavItem => Boolean(item));

          if (groupItems.length === 0) return null;

          return (
            <div key={group.name} className="ts-nav-group">
              {(!sidebarCollapsed || mobileDrawerOpen) && (
                <div
                  className="ts-label-tech"
                  style={{
                    color: 'var(--ts-text-muted)',
                    padding: '4px 10px 8px 10px',
                  }}
                >
                  {group.name}
                </div>
              )}
              <ul
                style={{
                  listStyle: 'none',
                  padding: 0,
                  margin: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                {groupItems.map((i) => {
                  const isActive = i.path === path;
                  return (
                    <li key={i.path}>
                      <a
                        href={i.path}
                        aria-current={isActive ? 'page' : undefined}
                        title={sidebarCollapsed && !mobileDrawerOpen ? i.label : undefined}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(i.path);
                          setMobileDrawerOpen(false);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 12,
                          padding: sidebarCollapsed && !mobileDrawerOpen ? '9px 0' : '8px 12px',
                          justifyContent: sidebarCollapsed && !mobileDrawerOpen ? 'center' : 'flex-start',
                          borderRadius: 'var(--ts-radius-md)',
                          color: isActive ? 'var(--ts-primary)' : 'var(--ts-text-secondary)',
                          backgroundColor: isActive ? 'var(--ts-primary-bg)' : 'transparent',
                          textDecoration: 'none',
                          fontSize: 13,
                          fontWeight: isActive ? 550 : 500,
                          position: 'relative',
                          transition: 'all var(--ts-transition-fast)',
                        }}
                      >
                        <span
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 18,
                            flexShrink: 0,
                            color: isActive ? 'var(--ts-primary)' : 'inherit',
                          }}
                        >
                          {getNavIcon(i.path)}
                        </span>
                        {(!sidebarCollapsed || mobileDrawerOpen) && (
                          <span
                            style={{
                              flex: 1,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {i.label}
                          </span>
                        )}
                        {(!sidebarCollapsed || mobileDrawerOpen) && i.phase > 10 && (
                          <span
                            style={{
                              fontSize: 10,
                              color: 'var(--ts-text-muted)',
                              border: '1px solid var(--ts-border-subtle)',
                              borderRadius: 4,
                              padding: '1px 4px',
                            }}
                          >
                            P{i.phase}
                          </span>
                        )}
                        {isActive && (
                          <span
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 6,
                              bottom: 6,
                              width: 3,
                              borderRadius: '0 3px 3px 0',
                              backgroundImage: 'var(--ts-accent-gradient)',
                              boxShadow: '0 0 10px var(--ts-primary-glow)',
                            }}
                          />
                        )}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>

      {/* User Footer Profile & Logout */}
      <div
        style={{
          padding: 12,
          borderTop: '1px solid var(--ts-border-subtle)',
          backgroundColor: 'var(--ts-bg-canvas-secondary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            className="ts-profile-avatar"
            style={{
              width: 34,
              height: 34,
              borderRadius: 'var(--ts-radius-full)',
              backgroundColor: 'var(--ts-bg-surface-elevated)',
              border: '1px solid var(--ts-border-medium)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 600,
              fontSize: 12,
              color: 'var(--ts-primary)',
              flexShrink: 0,
            }}
          >
            {userInitials}
          </div>
          {(!sidebarCollapsed || mobileDrawerOpen) && (
            <div style={{ flex: 1, minWidth: 0 }}>
              <p
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  margin: 0,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {me.displayName}
              </p>
              <p
                style={{
                  fontSize: 11,
                  color: 'var(--ts-text-tertiary)',
                  margin: 0,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {me.email}
              </p>
            </div>
          )}
          <button
            type="button"
            className="ts-btn ts-btn-secondary"
            title="Sign out"
            onClick={() => void logout()}
            style={{
              padding: 6,
              minWidth: 'auto',
              marginLeft: 'auto',
              color: 'var(--ts-text-secondary)',
            }}
          >
            <IconLogout size={16} />
            {(!sidebarCollapsed || mobileDrawerOpen) && <span style={{ fontSize: 12 }}>Exit</span>}
          </button>
        </div>
      </div>
    </>
  );

  return (
    <div
      style={{
        display: 'flex',
        minHeight: '100vh',
        backgroundColor: 'var(--ts-bg-canvas)',
        color: 'var(--ts-text-primary)',
        position: 'relative',
      }}
    >
      {/* Command Palette Modal */}
      <CommandPalette
        isOpen={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={items}
        onNavigate={(p) => navigate(p)}
      />

      {/* Desktop Left Sidebar */}
      <nav
        className="ts-sidebar"
        aria-label="Main"
        style={{
          width: sidebarCollapsed ? 68 : 240,
          transition: 'width var(--ts-transition-normal)',
          backgroundColor: 'var(--ts-bg-sidebar)',
          backgroundImage:
            'linear-gradient(180deg, var(--ts-bg-sidebar) 0%, var(--ts-bg-canvas-secondary) 100%)',
          borderRight: '1px solid var(--ts-border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          flexShrink: 0,
          zIndex: 20,
        }}
      >
        {renderNavContent()}
      </nav>

      {/* Mobile Drawer Overlay */}
      {mobileDrawerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'var(--ts-overlay)',
            backdropFilter: 'blur(4px)',
            zIndex: 40,
            display: 'flex',
          }}
          onClick={() => setMobileDrawerOpen(false)}
        >
          <div
            style={{
              width: 260,
              backgroundColor: 'var(--ts-bg-sidebar)',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: 'var(--ts-shadow-dropdown)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {renderNavContent()}
          </div>
        </div>
      )}

      {/* Main Command Center Layout */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {/* Top Header Command Bar */}
        <header
          className="ts-topbar"
          style={{
            height: 56,
            borderBottom: '1px solid var(--ts-border-subtle)',
            backgroundColor: 'var(--ts-bg-header)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 24px',
            position: 'sticky',
            top: 0,
            zIndex: 10,
          }}
        >
          {/* Left: Mobile hamburger & Breadcrumb Path */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13 }}>
            <button
              type="button"
              aria-label="Open mobile menu"
              onClick={() => setMobileDrawerOpen(true)}
              className="ts-btn ts-btn-secondary ts-btn-sm ts-mobile-menu"
              style={{ padding: 6 }}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <span style={{ color: 'var(--ts-text-tertiary)' }}>TradeSoft</span>
            <span style={{ color: 'var(--ts-border-medium)' }}>/</span>
            <span style={{ fontWeight: 600, color: 'var(--ts-text-primary)' }}>
              {current?.label ?? 'Workspace'}
            </span>
          </div>

          {/* Center / Right: Quick Search Button & Live Status Badges */}
          <div className="ts-topbar-right" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {/* Quick Command Palette Button */}
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="ts-btn ts-btn-secondary ts-btn-sm ts-topbar-quick-search"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 10px',
                color: 'var(--ts-text-secondary)',
              }}
            >
              <IconSearch size={14} />
              <span style={{ fontSize: 12 }}>Quick Search</span>
              <kbd
                style={{
                  fontSize: 10,
                  padding: '1px 5px',
                  backgroundColor: 'var(--ts-bg-input)',
                  border: '1px solid var(--ts-border-subtle)',
                  borderRadius: 3,
                  fontFamily: 'var(--ts-font-mono)',
                  color: 'var(--ts-text-muted)',
                }}
              >
                Ctrl+K
              </kbd>
            </button>

            {/* Theme Toggle Button */}
            <button
              type="button"
              onClick={toggleTheme}
              className="ts-btn ts-btn-secondary ts-btn-sm ts-topbar-theme"
              title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} mode`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 8px',
                color: 'var(--ts-text-secondary)',
              }}
            >
              {theme === 'dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
              <span style={{ fontSize: 11, textTransform: 'capitalize' }}>
                {theme === 'dark' ? 'Light' : 'Dark'}
              </span>
            </button>

            <div className="ts-topbar-session">
              <SessionStatus api={api} enabled={perms.has('dashboard:read')} />
            </div>

            <UtcClock />
          </div>
        </header>

        {/* Market Ticker Tape */}
        <TickerTape
          api={api}
          onSelectInstrument={(id) => {
            setSelectedInstrumentId(id);
            navigate('/charts');
          }}
        />

        {/* View Content Area */}
        <main
          className="ts-main"
          style={{ flex: 1, width: '100%', maxWidth: 1680, margin: '0 auto', padding: '28px 32px' }}
        >
          {!current || !perms.has(current.permission) ? (
            <div className="ts-card" style={{ maxWidth: 480, margin: '40px auto', textAlign: 'center' }}>
              <h3 style={{ marginBottom: 8 }}>Access Restricted</h3>
              <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, marginBottom: 16 }}>
                You do not have permission to access this section or choose a valid section from the sidebar.
              </p>
              <button
                type="button"
                className="ts-btn ts-btn-primary"
                onClick={() => navigate(items[0]?.path ?? '/markets')}
              >
                Go to Accessible Area
              </button>
            </div>
          ) : current.path === '/dashboard' ? (
            <Dashboard
              api={api}
              onNavigate={navigate}
              onOpenChart={(id, mode) => {
                setSelectedInstrumentId(id);
                navigate(mode === 'RENKO' ? '/renko' : '/charts');
              }}
            />
          ) : current.path === '/markets' ? (
            <Markets
              api={api}
              onOpenChart={(id, mode) => {
                setSelectedInstrumentId(id);
                navigate(mode === 'RENKO' ? '/renko' : '/charts');
              }}
            />
          ) : current.path === '/charts' ? (
            <ChartWorkspace
              key="workspace-charts"
              api={api}
              initialInstrumentId={selectedInstrumentId}
              initialMode="CANDLE"
            />
          ) : current.path === '/renko' ? (
            <ChartWorkspace
              key="workspace-renko"
              api={api}
              initialInstrumentId={selectedInstrumentId}
              initialMode="RENKO"
            />
          ) : current.path === '/breadth' ? (
            <BreadthWorkspace key="workspace-breadth" api={api} initialView="breadth" />
          ) : current.path === '/sectors' ? (
            <BreadthWorkspace key="workspace-sectors" api={api} initialView="sectors" />
          ) : current.path === '/rs-matrix' ? (
            <RSMatrix
              api={api}
              onOpenChart={(id, mode) => {
                setSelectedInstrumentId(id);
                navigate(mode === 'RENKO' ? '/renko' : '/charts');
              }}
            />
          ) : current.path === '/levels' ? (
            <Levels api={api} />
          ) : current.path === '/scanners' ? (
            <Scanners
              api={api}
              onOpenChart={(id, mode) => {
                setSelectedInstrumentId(id);
                navigate(mode === 'RENKO' ? '/renko' : '/charts');
              }}
            />
          ) : current.path === '/backtest' ? (
            <Backtest api={api} />
          ) : current.path === '/research' ? (
            <Research api={api} />
          ) : current.path === '/fo-desk' ? (
            <FoDesk api={api} perms={perms} />
          ) : current.path === '/portfolio-holdings' ? (
            <PortfolioHoldings api={api} perms={perms} />
          ) : current.path === '/execution/funnel' ? (
            <StrategyFunnel api={api} perms={perms} />
          ) : current.path === '/groups/builder' ? (
            <GroupBuilder api={api} onGroupCreated={() => navigate('/breadth')} />
          ) : current.path === '/data' ? (
            <DataManagement api={api} perms={perms} />
          ) : current.path === '/imports' ? (
            <Imports api={api} perms={perms} />
          ) : current.path === '/trades' ? (
            <Trades api={api} />
          ) : current.path === '/tools' ? (
            <Tools api={api} />
          ) : current.path === '/data-quality' ? (
            <DataQuality api={api} />
          ) : current.path === '/alerts' ? (
            <Alerts api={api} />
          ) : current.path === '/cohorts' ? (
            <Cohorts api={api} canWrite={perms.has('coach:write')} />
          ) : current.path === AGENT_ROUTES.overview ? (
            <AgentOverview api={api} canReadUsage={perms.has('ai:usage:read')} onNavigate={navigate} />
          ) : current.path === AGENT_ROUTES.directory ? (
            <AgentDirectory api={api} onNavigate={navigate} />
          ) : current.path === AGENT_ROUTES.squads ? (
            <SquadManagement api={api} onNavigate={navigate} />
          ) : agentDetailsId ? (
            <AgentDetails api={api} agentId={agentDetailsId} onNavigate={navigate} />
          ) : current.path === AGENT_ROUTES.workflows ? (
            <WorkflowBuilder api={api} onNavigate={navigate} />
          ) : current.path === AGENT_ROUTES.executions ? (
            <ExecutionHistory api={api} initialExecutionId={initialExecutionId} />
          ) : current.path === AGENT_ROUTES.providers ? (
            <ProviderSettings api={api} />
          ) : current.path === AGENT_ROUTES.tools ? (
            <ToolRegistry api={api} />
          ) : current.path === AGENT_ROUTES.reports ? (
            <ResearchReports api={api} />
          ) : current.path === AGENT_ROUTES.usage ? (
            <UsageMonitoring api={api} canReadUsage={perms.has('ai:usage:read')} />
          ) : current.path === '/admin/jobs' ? (
            <Jobs api={api} perms={perms} />
          ) : current.path === '/admin/users' ? (
            <Users
              api={api}
              canWrite={perms.has('user:write')}
              canAssignRoles={perms.has('user:write') && perms.has('role:read')}
            />
          ) : current.path === '/admin/audit' ? (
            <Audit api={api} />
          ) : current.path === '/settings' ? (
            <Settings api={api} perms={perms} currentTheme={theme} onThemeChange={setTheme} />
          ) : (
            <div className="ts-card" style={{ maxWidth: 540, margin: '40px auto', textAlign: 'center' }}>
              <div style={{ display: 'inline-block', marginBottom: 12 }}>
                <span className="ts-badge ts-badge-info" style={{ fontSize: 13, padding: '4px 12px' }}>
                  Phase {current.phase} Roadmap
                </span>
              </div>
              <h2 style={{ marginBottom: 8 }}>{current.label} Workspace</h2>
              <p style={{ color: 'var(--ts-text-secondary)', fontSize: 14 }}>
                This advanced capability is scheduled to arrive in Phase {current.phase}.
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

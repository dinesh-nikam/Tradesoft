import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconSearch, IconRefresh } from '../../components/icons.tsx';
import { DASH, EmptyState, ErrorState, PageHeader, SkeletonRows } from '../../components/ui.tsx';

type AgentCode =
  'MARKET' | 'SECTOR' | 'TECHNICAL' | 'SCANNER' | 'RELATIVE_STRENGTH' | 'BACKTEST' | 'DATA_QUALITY';

interface AgentMeta {
  code: AgentCode;
  label: string;
  description: string;
  tool: string;
  requiresPermission: string;
}

interface Citation {
  tool: string;
  dataset: string;
  asOf: string | null;
  computedAt: string | null;
}

interface Finding {
  agentCode: AgentCode;
  title: string;
  summary: string;
  bullets: string[];
  metrics: Record<string, string>;
  citations: Citation[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

interface ResearchRun {
  id: string;
  question: string;
  status: string;
  agents: AgentCode[];
  asOf: string | null;
  headline: string | null;
  markdown: string | null;
  conflicts: string[];
  findings: Finding[];
  engineVersion: string;
  createdAt: string;
  completedAt: string | null;
}

interface RunSummary {
  id: string;
  question: string;
  status: string;
  agents: AgentCode[];
  asOf: string | null;
  headline: string | null;
  createdAt: string;
}

const CONFIDENCE_TONE: Record<Finding['confidence'], string> = {
  HIGH: 'var(--ts-success, #22c55e)',
  MEDIUM: 'var(--ts-warning, #f59e0b)',
  LOW: 'var(--ts-danger, #ef4444)',
};

export function Research({ api }: { api: Api }) {
  const [agents, setAgents] = useState<AgentMeta[]>([]);
  const [disclaimers, setDisclaimers] = useState<string[]>([]);
  const [selected, setSelected] = useState<AgentCode[]>([]);
  const [question, setQuestion] = useState('Which sectors are strongest and how broad is the market?');
  const [asOf, setAsOf] = useState('');
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [run, setRun] = useState<ResearchRun | null>(null);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const res = await api.request<{ data: RunSummary[] }>('GET', '/research/runs?limit=25');
      setRuns(res.data);
    } catch (error) {
      setListError(problemMessage(error, 'Could not load research runs'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.request<{ agents: AgentMeta[]; disclaimers: string[] }>(
          'GET',
          '/research/agents',
        );
        setAgents(res.agents);
        setDisclaimers(res.disclaimers);
      } catch {
        setAgents([]);
      }
    })();
    void loadRuns();
  }, [api, loadRuns]);

  const openRun = async (id: string) => {
    try {
      setRun(await api.request<ResearchRun>('GET', `/research/runs/${id}`));
    } catch (error) {
      setListError(problemMessage(error, 'Could not load the research run'));
    }
  };

  const toggleAgent = (code: AgentCode) => {
    setSelected((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
    );
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (question.trim().length < 3) {
      setFormError('Ask a question of at least three characters.');
      return;
    }
    setRunning(true);
    try {
      const created = await api.request<ResearchRun>('POST', '/research/runs', {
        question: question.trim(),
        ...(selected.length > 0 ? { agents: selected } : {}),
        ...(asOf.trim() !== '' ? { asOf: asOf.trim() } : {}),
      });
      setRun(created);
      await loadRuns();
    } catch (error) {
      setFormError(problemMessage(error, 'The research run could not be executed'));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconSearch />}
        title="AI Research"
        subtitle="Deterministic analytical agents read stored TradeSoft calculations through the backend, then compose a cited report. Agents classify and rank; they never invent prices or indicator values."
        badge={<span className="ts-badge ts-badge-info">research/v1</span>}
        actions={
          <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={() => void loadRuns()}>
            <IconRefresh size={14} /> Refresh
          </button>
        }
      />

      <form
        className="ts-card"
        onSubmit={(e) => void submit(e)}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
          Research question
          <textarea
            className="ts-input"
            rows={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="e.g. Which sectors are strongest, and does relative strength confirm it?"
          />
        </label>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            As of session (optional)
            <input className="ts-input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </label>
          <div style={{ fontSize: 11, color: 'var(--ts-text-muted)', maxWidth: 420, lineHeight: 1.5 }}>
            Leave the agent list empty to let the planner route the question; DATA_QUALITY is always included
            so the report states its data coverage.
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 8 }}>
          {agents.map((a) => (
            <label
              key={a.code}
              title={a.description}
              style={{
                display: 'flex',
                gap: 8,
                alignItems: 'flex-start',
                padding: 8,
                borderRadius: 6,
                border: '1px solid var(--ts-border-subtle)',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={selected.includes(a.code)}
                onChange={() => toggleAgent(a.code)}
                style={{ marginTop: 2 }}
              />
              <span>
                <strong style={{ display: 'block' }}>{a.label}</strong>
                <span style={{ color: 'var(--ts-text-muted)' }}>{a.tool}</span>
              </span>
            </label>
          ))}
        </div>

        {formError && <ErrorState message={formError} />}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="ts-btn ts-btn-primary" disabled={running}>
            {running ? 'Researching…' : 'Run research'}
          </button>
        </div>
      </form>

      {run && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="ts-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15 }}>{run.headline ?? 'Research run'}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ts-text-secondary)' }}>
                  {run.agents.join(' · ')} · as of {run.asOf ?? DASH} · engine {run.engineVersion} ·{' '}
                  {run.completedAt ? new Date(run.completedAt).toLocaleString() : 'pending'}
                </p>
              </div>
              <span className="ts-badge ts-badge-info">{run.status}</span>
            </div>
            {run.conflicts.length > 0 && (
              <div
                style={{ marginTop: 12, padding: 10, borderRadius: 6, background: 'var(--ts-warning-bg)' }}
              >
                <strong style={{ fontSize: 12 }}>Contradictions found</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
                  {run.conflicts.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}
          >
            {run.findings.map((f) => (
              <div
                className="ts-card"
                key={f.agentCode}
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                >
                  <h4 style={{ margin: 0, fontSize: 13 }}>
                    {f.title}{' '}
                    <span style={{ color: 'var(--ts-text-muted)', fontWeight: 400 }}>({f.agentCode})</span>
                  </h4>
                  <span style={{ fontSize: 10, fontWeight: 700, color: CONFIDENCE_TONE[f.confidence] }}>
                    {f.confidence}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--ts-text-secondary)' }}>{f.summary}</p>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
                  {f.bullets.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
                {Object.keys(f.metrics).length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {Object.entries(f.metrics).map(([k, v]) => (
                      <span
                        key={k}
                        style={{
                          fontSize: 10,
                          padding: '2px 6px',
                          borderRadius: 4,
                          border: '1px solid var(--ts-border-subtle)',
                          color: 'var(--ts-text-secondary)',
                        }}
                      >
                        {k}: <strong>{v}</strong>
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>
                  {f.citations.map((c) => c.dataset).join(', ')}
                </div>
              </div>
            ))}
          </div>

          {run.markdown && (
            <div className="ts-card">
              <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Report</h4>
              <pre
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'var(--ts-font-mono)',
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: 'var(--ts-text-secondary)',
                }}
              >
                {run.markdown}
              </pre>
            </div>
          )}
        </div>
      )}

      <div className="ts-card" style={{ padding: 0 }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--ts-border-subtle)' }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Recent research</h3>
        </div>
        {listError ? (
          <ErrorState message={listError} onRetry={() => void loadRuns()} />
        ) : loading ? (
          <SkeletonRows rows={4} columns={4} />
        ) : runs.length === 0 ? (
          <EmptyState
            title="No research yet"
            detail="Ask a question above; every run is stored with its citations."
          />
        ) : (
          <table className="ts-table">
            <thead>
              <tr>
                <th>Question</th>
                <th>Agents</th>
                <th>As of</th>
                <th>Status</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} onClick={() => void openRun(r.id)} style={{ cursor: 'pointer' }}>
                  <td>{r.headline ?? r.question}</td>
                  <td style={{ fontSize: 11 }}>{r.agents.join(', ')}</td>
                  <td className="tabular-nums">{r.asOf ?? DASH}</td>
                  <td>{r.status}</td>
                  <td className="tabular-nums">{new Date(r.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {disclaimers.length > 0 && (
        <div style={{ fontSize: 11, color: 'var(--ts-text-muted)', lineHeight: 1.6 }}>
          {disclaimers.map((d) => (
            <div key={d}>• {d}</div>
          ))}
        </div>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';
import { IconSettings, IconSun, IconMoon } from '../../components/icons.tsx';

interface SystemSetting {
  key: string;
  value: unknown;
  description: string | null;
  updatedAt: string;
  etag: string;
}

export function Settings({
  api,
  perms,
  currentTheme,
  onThemeChange,
}: {
  api: Api;
  perms: ReadonlySet<string>;
  currentTheme: 'dark' | 'light';
  onThemeChange: (theme: 'dark' | 'light') => void;
}) {
  const [tab, setTab] = useState<'preferences' | 'system'>('preferences');
  const [settings, setSettings] = useState<SystemSetting[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // Local preferences
  const [defaultTimeframe, setDefaultTimeframe] = useState<string>(() => {
    return localStorage.getItem('tradesoft-default-tf') || '1D';
  });
  const [defaultChartMode, setDefaultChartMode] = useState<string>(() => {
    return localStorage.getItem('tradesoft-default-chart-mode') || 'CANDLE';
  });

  // Edit system setting state
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');

  const loadSettings = useCallback(async () => {
    if (!perms.has('settings:read')) return;
    setLoading(true);
    try {
      const res = await api.request<{ data: SystemSetting[] }>('GET', '/admin/settings');
      setSettings(res.data);
    } catch (err) {
      setMessage({
        text: problemMessage(err, 'Failed to load system settings'),
        type: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [api, perms]);

  useEffect(() => {
    if (tab === 'system') {
      void loadSettings();
    }
  }, [tab, loadSettings]);

  const handleSavePreference = (key: string, val: string) => {
    localStorage.setItem(key, val);
    setMessage({ text: 'Workstation preference updated', type: 'success' });
    setTimeout(() => setMessage(null), 3000);
  };

  const handleUpdateSystemSetting = async (s: SystemSetting) => {
    try {
      let parsedVal: unknown;
      try {
        parsedVal = JSON.parse(editValue);
      } catch {
        parsedVal = editValue;
      }

      await api.request(
        'PUT',
        `/admin/settings/${encodeURIComponent(s.key)}`,
        { value: parsedVal },
        { 'If-Match': s.etag },
      );

      setMessage({ text: `Setting '${s.key}' updated successfully.`, type: 'success' });
      setEditingKey(null);
      await loadSettings();
    } catch (err) {
      setMessage({
        text: problemMessage(err, `Failed to update ${s.key}`),
        type: 'error',
      });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Header */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
          <IconSettings size={24} style={{ color: 'var(--ts-primary)' }} />
          <h2 className="ts-page-title" style={{ margin: 0 }}>
            Workstation & System Configuration
          </h2>
        </div>
        <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
          Manage local trading terminal preferences and central system configuration parameters.
        </p>
      </div>

      {message && (
        <div className={`ts-alert ts-alert-${message.type}`} role="status">
          {message.text}
        </div>
      )}

      {/* Tabs */}
      <nav aria-label="Settings categories" className="ts-tab-bar" style={{ alignSelf: 'flex-start' }}>
        <button
          type="button"
          className={`ts-tab-item ${tab === 'preferences' ? 'ts-tab-item-active' : ''}`}
          onClick={() => {
            setTab('preferences');
            setMessage(null);
          }}
        >
          Workstation Preferences
        </button>
        {perms.has('settings:read') && (
          <button
            type="button"
            className={`ts-tab-item ${tab === 'system' ? 'ts-tab-item-active' : ''}`}
            onClick={() => {
              setTab('system');
              setMessage(null);
            }}
          >
            System Parameters ({settings.length || '•'})
          </button>
        )}
      </nav>

      {tab === 'preferences' ? (
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}
        >
          {/* Appearance Card */}
          <div className="ts-card">
            <div className="ts-card-header">
              <div>
                <h3 className="ts-card-title">Color Theme</h3>
                <span className="ts-card-subtitle">Select your preferred terminal visual contrast</span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                type="button"
                className={`ts-btn ${currentTheme === 'dark' ? 'ts-btn-primary' : 'ts-btn-secondary'}`}
                onClick={() => onThemeChange('dark')}
                style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
              >
                <IconMoon size={16} />
                <span>Dark OLED (Slate)</span>
              </button>
              <button
                type="button"
                className={`ts-btn ${currentTheme === 'light' ? 'ts-btn-primary' : 'ts-btn-secondary'}`}
                onClick={() => onThemeChange('light')}
                style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
              >
                <IconSun size={16} />
                <span>Light (Slate Modern)</span>
              </button>
            </div>
          </div>

          {/* Chart Defaults Card */}
          <div className="ts-card">
            <div className="ts-card-header">
              <div>
                <h3 className="ts-card-title">Chart Defaults</h3>
                <span className="ts-card-subtitle">Initial timeframe and visualization style</span>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label className="ts-label">Default Timeframe</label>
                <select
                  value={defaultTimeframe}
                  onChange={(e) => {
                    const tf = e.target.value;
                    setDefaultTimeframe(tf);
                    handleSavePreference('tradesoft-default-tf', tf);
                  }}
                  className="ts-select"
                >
                  <option value="1D">1 Day (EOD)</option>
                  <option value="1W">1 Week</option>
                  <option value="1M">1 Month</option>
                  <option value="1H">1 Hour (Intraday)</option>
                  <option value="15m">15 Minutes (Intraday)</option>
                  <option value="5m">5 Minutes (Intraday)</option>
                </select>
              </div>

              <div>
                <label className="ts-label">Default Chart Style</label>
                <select
                  value={defaultChartMode}
                  onChange={(e) => {
                    const m = e.target.value;
                    setDefaultChartMode(m);
                    handleSavePreference('tradesoft-default-chart-mode', m);
                  }}
                  className="ts-select"
                >
                  <option value="CANDLE">Candlestick & Volume</option>
                  <option value="RENKO">Renko Bricks (ATR / Fixed)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Precision & Decimal Policy Card */}
          <div className="ts-card">
            <div className="ts-card-header">
              <div>
                <h3 className="ts-card-title">Institutional Discipline</h3>
                <span className="ts-card-subtitle">Compliance rules applied to this workstation</span>
              </div>
            </div>
            <ul
              style={{
                listStyle: 'none',
                padding: 0,
                margin: 0,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <li style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <span className="ts-badge ts-badge-success">ACTIVE</span>
                <span>Exact Decimal Price Strings (E9.3, R-17)</span>
              </li>
              <li style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <span className="ts-badge ts-badge-success">ACTIVE</span>
                <span>Optimistic Concurrency (ETag / If-Match)</span>
              </li>
              <li style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <span className="ts-badge ts-badge-success">ACTIVE</span>
                <span>HMAC-SHA256 Cryptographic Audit Chain</span>
              </li>
            </ul>
          </div>
        </div>
      ) : (
        /* System Parameters Table */
        <div className="ts-table-container">
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--ts-text-secondary)' }}>
              Loading system configuration parameters…
            </div>
          ) : (
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Parameter Key</th>
                  <th>Value</th>
                  <th>Description</th>
                  <th>Last Modified</th>
                  {perms.has('settings:write') && <th style={{ textAlign: 'right' }}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {settings.map((s) => {
                  const isReadOnly = s.key.startsWith('security.');
                  const isEditing = editingKey === s.key;

                  return (
                    <tr key={s.key}>
                      <td style={{ fontFamily: 'var(--ts-font-mono)', fontSize: 12, fontWeight: 600 }}>
                        {s.key}
                      </td>
                      <td>
                        {isEditing ? (
                          <input
                            type="text"
                            value={editValue}
                            onChange={(e) => setEditValue(e.target.value)}
                            className="ts-input"
                            style={{ height: 28, fontSize: 12, width: 200 }}
                          />
                        ) : (
                          <span
                            className="tabular-nums"
                            style={{
                              fontFamily: 'var(--ts-font-mono)',
                              fontSize: 12,
                              color: 'var(--ts-primary)',
                            }}
                          >
                            {typeof s.value === 'object' ? JSON.stringify(s.value) : String(s.value)}
                          </span>
                        )}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--ts-text-secondary)', maxWidth: 300 }}>
                        {s.description || '—'}
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
                        {s.updatedAt.slice(0, 19).replace('T', ' ')}
                      </td>
                      {perms.has('settings:write') && (
                        <td style={{ textAlign: 'right' }}>
                          {isReadOnly ? (
                            <span className="ts-badge ts-badge-neutral" style={{ fontSize: 10 }}>
                              BOOT-TIME LOCK
                            </span>
                          ) : isEditing ? (
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button
                                type="button"
                                className="ts-btn ts-btn-primary ts-btn-sm"
                                style={{ padding: '2px 8px', fontSize: 11 }}
                                onClick={() => void handleUpdateSystemSetting(s)}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                className="ts-btn ts-btn-secondary ts-btn-sm"
                                style={{ padding: '2px 8px', fontSize: 11 }}
                                onClick={() => setEditingKey(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              style={{ padding: '2px 8px', fontSize: 11 }}
                              onClick={() => {
                                setEditingKey(s.key);
                                setEditValue(
                                  typeof s.value === 'object' ? JSON.stringify(s.value) : String(s.value),
                                );
                              }}
                            >
                              Edit
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

import { useState } from 'react';
import type { Api } from '../../lib/api.ts';

export interface DynamicPredicate {
  type: 'EXCHANGE' | 'SECTOR' | 'INSTRUMENT_TYPE' | 'STATUS' | 'SYMBOL_PREFIX';
  value: string;
}

export function GroupBuilder({
  api,
  onGroupCreated,
}: {
  api: Api;
  onGroupCreated?: (groupId: string) => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isShared, setIsShared] = useState(false);
  const [combinator, setCombinator] = useState<'AND' | 'OR'>('AND');
  const [predicates, setPredicates] = useState<DynamicPredicate[]>([
    { type: 'EXCHANGE', value: 'NSE' },
    { type: 'INSTRUMENT_TYPE', value: 'EQUITY' },
    { type: 'STATUS', value: 'ACTIVE' },
  ]);

  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const addPredicate = () => {
    setPredicates([...predicates, { type: 'SECTOR', value: 'ENERGY' }]);
  };

  const removePredicate = (idx: number) => {
    setPredicates(predicates.filter((_, i) => i !== idx));
  };

  const updatePredicate = (idx: number, patch: Partial<DynamicPredicate>) => {
    setPredicates(predicates.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const buildRuleObject = () => {
    const formattedPredicates = predicates.map((p) => {
      switch (p.type) {
        case 'EXCHANGE':
          return { type: 'EXCHANGE' as const, exchange: p.value };
        case 'SECTOR':
          return { type: 'SECTOR' as const, sectorCode: p.value };
        case 'INSTRUMENT_TYPE':
          return { type: 'INSTRUMENT_TYPE' as const, instrumentType: p.value };
        case 'STATUS':
          return { type: 'STATUS' as const, status: p.value };
        case 'SYMBOL_PREFIX':
          return { type: 'SYMBOL_PREFIX' as const, prefix: p.value };
      }
    });

    return {
      combinator,
      predicates: formattedPredicates,
    };
  };

  const handleSave = async (andMaterialise = true) => {
    if (!code || !name) {
      setStatusMsg({ type: 'error', text: 'Group Code and Name are required.' });
      return;
    }

    setSaving(true);
    setStatusMsg(null);
    try {
      const dynamicRule = buildRuleObject();
      const created = await api.request<{ id: string; code: string }>('POST', '/groups', {
        code: code.toUpperCase().trim(),
        name: name.trim(),
        description: description.trim(),
        groupType: 'CUSTOM',
        isShared,
        isDynamic: true,
        dynamicRule,
      });

      let extraMsg = '';
      if (andMaterialise && created.id) {
        const mat = await api.request<{ total: number; added: number }>(
          'POST',
          `/groups/${created.id}/materialise`,
          {},
        );
        extraMsg = ` Materialised ${mat.total} active members (${mat.added} added).`;
      }

      setStatusMsg({
        type: 'success',
        text: `Dynamic group ${created.code} created successfully!${extraMsg}`,
      });
      onGroupCreated?.(created.id);
    } catch (e) {
      setStatusMsg({
        type: 'error',
        text: e instanceof Error ? e.message : 'Failed to create dynamic group',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="ts-card"
      style={{
        maxWidth: 720,
        margin: '0 auto',
        backgroundColor: 'var(--ts-bg-surface)',
      }}
    >
      <div className="ts-card-header">
        <div>
          <h3 className="ts-card-title">Dynamic Group Rule Builder</h3>
          <p className="ts-card-subtitle" style={{ marginTop: 4 }}>
            Dynamic groups evaluate rule predicates against reference data and freeze membership history on
            effective dates (04 §6.6, 08 Phase 10).
          </p>
        </div>
      </div>

      {/* Metadata Inputs */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
        <div>
          <label className="ts-label" htmlFor="group-code">
            Group Code
          </label>
          <input
            id="group-code"
            type="text"
            placeholder="e.g. DYN_NIFTY_TECH"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            className="ts-input"
            style={{ textTransform: 'uppercase', fontFamily: 'var(--ts-font-mono)' }}
          />
        </div>
        <div>
          <label className="ts-label" htmlFor="group-name">
            Group Name
          </label>
          <input
            id="group-name"
            type="text"
            placeholder="e.g. Dynamic Tech Leaders"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="ts-input"
          />
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <label className="ts-label" htmlFor="group-desc">
          Description
        </label>
        <input
          id="group-desc"
          type="text"
          placeholder="Brief description of universe criteria..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="ts-input"
        />
      </div>

      <div style={{ marginBottom: 20 }}>
        <label
          style={{
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: 'var(--ts-text-secondary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={isShared}
            onChange={(e) => setIsShared(e.target.checked)}
            style={{ accentColor: 'var(--ts-primary)' }}
          />
          <span>
            Share group with team (requires <code style={{ color: 'var(--ts-primary)' }}>group:share</code>)
          </span>
        </label>
      </div>

      {/* Rule Predicates Section */}
      <div
        style={{
          padding: 16,
          backgroundColor: 'var(--ts-bg-surface-elevated)',
          borderRadius: 'var(--ts-radius-md)',
          border: '1px solid var(--ts-border-subtle)',
          marginBottom: 20,
        }}
      >
        <div
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ts-text-primary)' }}>Match:</span>
            <select
              value={combinator}
              onChange={(e) => setCombinator(e.target.value as 'AND' | 'OR')}
              className="ts-select"
              style={{ width: 200, padding: '4px 26px 4px 10px', fontSize: 12 }}
            >
              <option value="AND">ALL conditions (AND)</option>
              <option value="OR">ANY condition (OR)</option>
            </select>
          </div>
          <button type="button" onClick={addPredicate} className="ts-btn ts-btn-secondary ts-btn-sm">
            + Add Predicate
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {predicates.map((p, idx) => (
            <div key={idx} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <select
                value={p.type}
                onChange={(e) =>
                  updatePredicate(idx, {
                    type: e.target.value as DynamicPredicate['type'],
                    value:
                      e.target.value === 'STATUS' ? 'ACTIVE' : e.target.value === 'EXCHANGE' ? 'NSE' : '',
                  })
                }
                className="ts-select"
                style={{ width: 170, fontSize: 12 }}
              >
                <option value="EXCHANGE">Exchange</option>
                <option value="INSTRUMENT_TYPE">Instrument Type</option>
                <option value="SECTOR">Sector Code</option>
                <option value="STATUS">Status</option>
                <option value="SYMBOL_PREFIX">Symbol Prefix</option>
              </select>

              <input
                type="text"
                value={p.value}
                onChange={(e) => updatePredicate(idx, { value: e.target.value })}
                placeholder="Value..."
                className="ts-input"
                style={{ flex: 1, fontSize: 12 }}
              />

              <button
                type="button"
                onClick={() => removePredicate(idx)}
                disabled={predicates.length <= 1}
                className="ts-btn ts-btn-danger ts-btn-sm"
                title="Remove condition"
                style={{ padding: '4px 10px' }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Action Buttons */}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button
          type="button"
          onClick={() => void handleSave(true)}
          disabled={saving}
          className="ts-btn ts-btn-primary"
          style={{ padding: '10px 20px', fontWeight: 600 }}
        >
          {saving ? 'Saving & Materialising…' : 'Save & Materialise Group'}
        </button>
      </div>

      {statusMsg && (
        <div
          className={`ts-alert ${statusMsg.type === 'success' ? 'ts-alert-success' : 'ts-alert-error'}`}
          style={{ marginTop: 16 }}
          role="alert"
        >
          <div>{statusMsg.text}</div>
        </div>
      )}
    </div>
  );
}

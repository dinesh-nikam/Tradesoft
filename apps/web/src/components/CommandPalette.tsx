import { useEffect, useState, useRef } from 'react';
import type { NavItem } from '../lib/nav.ts';
import { IconSearch } from './icons.tsx';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  items: NavItem[];
  onNavigate: (path: string) => void;
}

export function CommandPalette({ isOpen, onClose, items, onNavigate }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  const filteredItems = items.filter(
    (item) =>
      item.label.toLowerCase().includes(query.toLowerCase()) ||
      item.path.toLowerCase().includes(query.toLowerCase()),
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          onClose(); // Inverted in parent toggle
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % Math.max(1, filteredItems.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % Math.max(1, filteredItems.length));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const selected = filteredItems[selectedIndex];
        if (selected) {
          onNavigate(selected.path);
          onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, filteredItems, selectedIndex, onNavigate, onClose]);

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'var(--ts-overlay)',
        backdropFilter: 'blur(6px)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '15vh',
      }}
      onClick={onClose}
    >
      <div
        className="ts-card"
        style={{
          width: '100%',
          maxWidth: 540,
          backgroundColor: 'var(--ts-bg-surface-elevated)',
          border: '1px solid var(--ts-border-strong)',
          boxShadow: 'var(--ts-shadow-dropdown)',
          padding: 0,
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '14px 18px',
            borderBottom: '1px solid var(--ts-border-subtle)',
          }}
        >
          <span style={{ color: 'var(--ts-primary)', display: 'flex' }}>
            <IconSearch size={18} />
          </span>
          <input
            ref={inputRef}
            type="text"
            placeholder="Type a screen, command, or feature name..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--ts-text-primary)',
              fontSize: 14,
              fontFamily: 'var(--ts-font-sans)',
              width: '100%',
            }}
          />
          <kbd
            style={{
              fontSize: 11,
              padding: '2px 6px',
              backgroundColor: 'var(--ts-bg-input)',
              border: '1px solid var(--ts-border-subtle)',
              borderRadius: 'var(--ts-radius-sm)',
              color: 'var(--ts-text-tertiary)',
              fontFamily: 'var(--ts-font-mono)',
            }}
          >
            ESC
          </kbd>
        </div>

        {/* Results List */}
        <div style={{ maxHeight: 320, overflowY: 'auto', padding: '8px' }}>
          {filteredItems.length === 0 ? (
            <div
              style={{
                padding: '24px 16px',
                textAlign: 'center',
                color: 'var(--ts-text-tertiary)',
                fontSize: 13,
              }}
            >
              No matches found for &ldquo;{query}&rdquo;
            </div>
          ) : (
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
              {filteredItems.map((item, idx) => {
                const isSelected = idx === selectedIndex;
                return (
                  <li key={item.path}>
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate(item.path);
                        onClose();
                      }}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '10px 14px',
                        backgroundColor: isSelected ? 'var(--ts-bg-surface-hover)' : 'transparent',
                        border: isSelected ? '1px solid var(--ts-border-subtle)' : '1px solid transparent',
                        borderRadius: 'var(--ts-radius-md)',
                        color: isSelected ? 'var(--ts-text-primary)' : 'var(--ts-text-secondary)',
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontSize: 13,
                        transition: 'all var(--ts-transition-fast)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontWeight: isSelected ? 600 : 500 }}>{item.label}</span>
                        <span
                          style={{
                            fontSize: 11,
                            color: 'var(--ts-text-muted)',
                            fontFamily: 'var(--ts-font-mono)',
                          }}
                        >
                          {item.path}
                        </span>
                      </div>
                      <span className="ts-badge ts-badge-neutral" style={{ fontSize: 10 }}>
                        Jump ↵
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer shortcuts hint */}
        <div
          style={{
            padding: '8px 16px',
            backgroundColor: 'var(--ts-bg-surface)',
            borderTop: '1px solid var(--ts-border-subtle)',
            fontSize: 11,
            color: 'var(--ts-text-tertiary)',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>
            Navigate with <kbd>↑</kbd> <kbd>↓</kbd>
          </span>
          <span>
            Select with <kbd>↵ Enter</kbd>
          </span>
        </div>
      </div>
    </div>
  );
}

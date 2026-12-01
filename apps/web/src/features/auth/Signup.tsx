import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { ApiProblem, type Api } from '../../lib/api.ts';
import { AuthLayout } from './AuthLayout.tsx';

export function Signup({ api, onBackToLogin }: { api: Api; onBackToLogin: () => void }) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorsList, setErrorsList] = useState<string[]>([]);
  const [success, setSuccess] = useState(false);

  // NIST SP 800-63B Live Validation
  const minLength = password.length >= 12;
  const maxLength = password.length <= 128;
  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const localPart = email.split('@')[0]?.toLowerCase();
  const containsLocalPart = localPart && localPart.length >= 4 && password.toLowerCase().includes(localPart);
  const isPolicyMet = minLength && maxLength && !containsLocalPart;

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(e.getModifierState('CapsLock'));
  };

  const calculateStrength = () => {
    if (password.length === 0) return { label: 'Empty', pct: 0, color: 'var(--ts-border-medium)' };
    if (password.length < 12) return { label: 'Too short (< 12)', pct: 25, color: 'var(--ts-danger)' };
    let score = 40;
    if (password.length >= 16) score += 25;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 15;
    if (/\d/.test(password)) score += 10;
    if (/[^A-Za-z0-9]/.test(password)) score += 10;
    if (score >= 80) return { label: 'Institutional Grade', pct: 100, color: 'var(--ts-bullish)' };
    if (score >= 60) return { label: 'Strong', pct: 75, color: 'var(--ts-primary)' };
    return { label: 'Acceptable', pct: 50, color: 'var(--ts-warning)' };
  };

  const strength = calculateStrength();

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setErrorsList([]);

    if (!isPolicyMet) {
      setError('Password must be at least 12 characters and not include your email address.');
      return;
    }

    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }

    if (!agreed) {
      setError('Please acknowledge the quantitative analytical terminal compliance terms.');
      return;
    }

    setLoading(true);
    try {
      await api.request('POST', '/auth/signup', {
        displayName: displayName.trim(),
        email: email.trim().toLowerCase(),
        password,
      });
      setSuccess(true);
    } catch (err) {
      if (err instanceof ApiProblem) {
        if (err.problem.errors && err.problem.errors.length > 0) {
          setErrorsList(err.problem.errors.map((e) => e.message));
        } else {
          setError(err.problem.detail);
        }
      } else {
        setError('Failed to create account. Please verify your details or contact operations.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Request Terminal Access"
      subtitle="Register an institutional analytical workstation profile."
      footer={
        <span>
          Already provisioned?{' '}
          <button
            type="button"
            onClick={onBackToLogin}
            className="ts-btn-link"
            style={{
              color: 'var(--ts-primary)',
              fontWeight: 600,
              cursor: 'pointer',
              background: 'none',
              border: 'none',
              padding: 0,
            }}
          >
            Sign in to Terminal
          </button>
        </span>
      }
    >
      {success ? (
        <div style={{ textAlign: 'center', padding: '12px 0' }}>
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: '50%',
              backgroundColor: 'var(--ts-primary-bg)',
              color: 'var(--ts-primary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 16,
            }}
          >
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="M20 6L9 17L4 12" />
            </svg>
          </div>
          <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8, color: 'var(--ts-text-primary)' }}>
            Account Provisioned
          </h2>
          <p style={{ fontSize: 13, color: 'var(--ts-text-secondary)', lineHeight: 1.5, marginBottom: 24 }}>
            Your workstation account for <strong>{email}</strong> has been created with default{' '}
            <code>VIEWER</code> analytical permissions. You may now authenticate.
          </p>
          <button
            type="button"
            className="ts-btn ts-btn-primary"
            onClick={onBackToLogin}
            style={{ width: '100%', padding: '10px 16px' }}
          >
            Proceed to Terminal Sign In
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          {error && (
            <div className="ts-alert ts-alert-error" role="alert">
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                style={{ flexShrink: 0 }}
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div>{error}</div>
            </div>
          )}

          {errorsList.length > 0 && (
            <div className="ts-alert ts-alert-error" role="alert">
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {errorsList.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <label className="ts-label" htmlFor="signup-name">
              Full Name / Trader Handle
            </label>
            <input
              id="signup-name"
              type="text"
              autoComplete="name"
              className="ts-input"
              placeholder="e.g. Dinesh Nikam"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div>
            <label className="ts-label" htmlFor="signup-email">
              Institutional Email Address
            </label>
            <input
              id="signup-email"
              type="email"
              autoComplete="username"
              className="ts-input"
              placeholder="trader@tradesoft.internal"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="ts-label" htmlFor="signup-password">
                Password
              </label>
              <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>Min. 12 characters</span>
            </div>
            <div style={{ position: 'relative' }}>
              <input
                id="signup-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                className="ts-input"
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyDown}
                style={{ paddingRight: 38 }}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  padding: 4,
                  cursor: 'pointer',
                  color: 'var(--ts-text-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                {showPassword ? (
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>

            {/* Live Strength Meter */}
            {password.length > 0 && (
              <div style={{ marginTop: 6 }}>
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}
                >
                  <span style={{ color: 'var(--ts-text-secondary)' }}>Security Entropy:</span>
                  <span style={{ color: strength.color, fontWeight: 600 }}>{strength.label}</span>
                </div>
                <div
                  style={{
                    height: 4,
                    width: '100%',
                    backgroundColor: 'var(--ts-bg-surface-secondary)',
                    borderRadius: 2,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${strength.pct}%`,
                      backgroundColor: strength.color,
                      transition: 'all 0.3s ease',
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="ts-label" htmlFor="signup-confirm">
              Repeat Password
            </label>
            <input
              id="signup-confirm"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              className="ts-input"
              placeholder="••••••••••••"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyDown}
              required
            />
            {confirmPassword.length > 0 && (
              <div
                style={{
                  fontSize: 11,
                  marginTop: 4,
                  color: passwordsMatch ? 'var(--ts-bullish)' : 'var(--ts-danger)',
                }}
              >
                {passwordsMatch ? '✓ Passwords match' : '✕ Passwords do not match'}
              </div>
            )}
          </div>

          {capsLock && (
            <div
              style={{
                fontSize: 11,
                color: 'var(--ts-warning)',
                backgroundColor: 'var(--ts-warning-bg)',
                padding: '4px 8px',
                borderRadius: 'var(--ts-radius-sm)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>⚠</span> Caps Lock is active
            </div>
          )}

          {/* Compliance acknowledgment */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 4 }}>
            <input
              id="signup-agree"
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              style={{ marginTop: 3, accentColor: 'var(--ts-primary)', cursor: 'pointer' }}
              required
            />
            <label
              htmlFor="signup-agree"
              style={{ fontSize: 12, color: 'var(--ts-text-secondary)', cursor: 'pointer', lineHeight: 1.4 }}
            >
              I acknowledge that TradeSoft provides end-of-day analytical & quantitative models subject to
              institutional compliance standards.
            </label>
          </div>

          <button
            type="submit"
            className="ts-btn ts-btn-primary"
            disabled={loading || !isPolicyMet || !passwordsMatch || !agreed}
            style={{ marginTop: 6, padding: '10px 16px' }}
          >
            {loading ? 'Creating Workstation Account…' : 'Create Workstation Account'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

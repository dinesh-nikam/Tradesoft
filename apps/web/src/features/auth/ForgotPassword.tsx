import { useState, type FormEvent } from 'react';
import { ApiProblem, type Api } from '../../lib/api.ts';
import { AuthLayout } from './AuthLayout.tsx';

export function ForgotPassword({ api, onBackToLogin }: { api: Api; onBackToLogin: () => void }) {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api.request('POST', '/auth/password/forgot', { email: email.trim().toLowerCase() });
      setSubmitted(true);
    } catch (err) {
      setError(
        err instanceof ApiProblem
          ? err.problem.detail
          : 'Failed to request password reset. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Reset Password"
      subtitle="Enter your institutional email address to receive password recovery instructions."
      footer={
        <span>
          Remember your password?{' '}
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
      {submitted ? (
        <div style={{ textAlign: 'center', padding: '12px 0' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: '50%',
              backgroundColor: 'var(--ts-primary-bg)',
              color: 'var(--ts-primary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 16,
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 2L11 13" />
              <path d="M22 2L15 22L11 13L2 9L22 2Z" />
            </svg>
          </div>
          <h2 style={{ fontSize: 16, fontWeight: 650, marginBottom: 8, color: 'var(--ts-text-primary)' }}>
            Reset Dispatch Sent
          </h2>
          <p style={{ fontSize: 13, color: 'var(--ts-text-secondary)', lineHeight: 1.5, marginBottom: 24 }}>
            If an account is associated with <strong>{email}</strong>, a secure one-time password reset link
            has been dispatched to your inbox. For cryptographic safety, this token expires in 60 minutes.
          </p>
          <button
            type="button"
            className="ts-btn ts-btn-primary"
            onClick={onBackToLogin}
            style={{ width: '100%', padding: '10px 16px' }}
          >
            Return to Sign In
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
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

          <div>
            <label className="ts-label" htmlFor="forgot-email">
              Corporate Email Address
            </label>
            <input
              id="forgot-email"
              type="email"
              autoComplete="email"
              className="ts-input"
              placeholder="trader@tradesoft.internal"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
          </div>

          <button
            type="submit"
            className="ts-btn ts-btn-primary"
            disabled={loading || !email.trim()}
            style={{ marginTop: 8, padding: '10px 16px' }}
          >
            {loading ? 'Dispatching Reset Link…' : 'Send Recovery Link'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

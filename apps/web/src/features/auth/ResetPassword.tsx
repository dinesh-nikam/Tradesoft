import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ApiProblem, type Api } from '../../lib/api.ts';
import { readResetToken } from '../../lib/reset-token.ts';
import { AuthLayout } from './AuthLayout.tsx';

/** Consumes a reset or invitation link (06 §4.2, §4.5); a user with MFA also gives a current code. */
export function ResetPassword({ api, onDone }: { api: Api; onDone: () => void }) {
  const [token] = useState(() => readResetToken(window.location.hash));
  const [needsCode, setNeedsCode] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);

  // Drop the token from the address bar and history once it is in memory.
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const handlePasswordKey = (e: KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(e.getModifierState('CapsLock'));
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const newPassword = String(form.get('newPassword'));
    if (newPassword !== String(form.get('confirm'))) return setErrors(['The two passwords do not match']);
    setErrors([]);
    setLoading(true);
    const code = form.get('totpCode');
    try {
      await api.request('POST', '/auth/password/reset', {
        token,
        newPassword,
        ...(code ? { totpCode: String(code) } : {}),
      });
      setDone(true);
    } catch (err) {
      if (!(err instanceof ApiProblem)) return setErrors(['Something went wrong']);
      if (err.problem.code === 'AUTH_MFA_REQUIRED') setNeedsCode(true);
      setErrors(err.problem.errors?.map((x) => x.message) ?? [err.problem.detail]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Credential Management"
      subtitle="Configure a secure NIST SP 800-63B compliant password for your terminal account."
      footer={
        <span>
          Return to login?{' '}
          <button
            type="button"
            onClick={onDone}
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
      {done ? (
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
            Password Updated
          </h2>
          <p style={{ fontSize: 13, color: 'var(--ts-text-secondary)', lineHeight: 1.5, marginBottom: 24 }}>
            Your cryptographic password has been saved. You may now authenticate into your workstation.
          </p>
          <button
            type="button"
            className="ts-btn ts-btn-primary"
            onClick={onDone}
            style={{ width: '100%', padding: '10px 16px' }}
          >
            Return to Terminal Sign In
          </button>
        </div>
      ) : !token ? (
        <div className="ts-alert ts-alert-error" role="alert">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            style={{ flexShrink: 0, marginTop: 1 }}
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <div>This reset link is incomplete or expired. Request a new link from the login screen.</div>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {errors.length > 0 && (
            <div className="ts-alert ts-alert-error" role="alert">
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {errors.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="ts-label" htmlFor="reset-new-password">
                New Password
              </label>
              <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>Min. 12 characters</span>
            </div>
            <div style={{ position: 'relative' }}>
              <input
                id="reset-new-password"
                name="newPassword"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                className="ts-input"
                placeholder="••••••••••••"
                onKeyDown={handlePasswordKey}
                onKeyUp={handlePasswordKey}
                style={{ paddingRight: 38 }}
                required
                autoFocus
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
          </div>

          <div>
            <label className="ts-label" htmlFor="reset-confirm-password">
              Repeat Password
            </label>
            <input
              id="reset-confirm-password"
              name="confirm"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              className="ts-input"
              placeholder="••••••••••••"
              onKeyDown={handlePasswordKey}
              onKeyUp={handlePasswordKey}
              required
            />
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

          {needsCode && (
            <div>
              <label className="ts-label" htmlFor="reset-totp">
                Six-Digit Authenticator Code
              </label>
              <input
                id="reset-totp"
                name="totpCode"
                inputMode="numeric"
                pattern="[0-9]{6}"
                autoComplete="one-time-code"
                className="ts-input tabular-nums"
                placeholder="123456"
                style={{ fontSize: 18, textAlign: 'center', letterSpacing: '0.25em', fontWeight: 600 }}
                required
              />
            </div>
          )}

          <button
            type="submit"
            className="ts-btn ts-btn-primary"
            disabled={loading}
            style={{ marginTop: 8, padding: '10px 16px', fontWeight: 600 }}
          >
            {loading ? 'Saving Credentials…' : 'Set New Password'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

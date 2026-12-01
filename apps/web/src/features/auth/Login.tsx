import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { ApiProblem, type Api } from '../../lib/api.ts';
import { AuthLayout } from './AuthLayout.tsx';

export interface SignedIn {
  accessToken: string;
}

type LoginResponse =
  SignedIn | { challengeId: string; methods: string[] } | { challengeId: string; enrolmentRequired: true };

type Step =
  | { kind: 'password' }
  | { kind: 'code'; challengeId: string }
  | { kind: 'enrol'; challengeId: string; secret: string; otpauthUri: string; recoveryCodes: string[] };

/** Password, then a TOTP challenge or, for an administrator without MFA, enrolment by challenge (06 §6.5). */
export function Login({
  api,
  onSignedIn,
  onNavigateToSignup,
  onNavigateToForgot,
}: {
  api: Api;
  onSignedIn: (s: SignedIn) => Promise<void>;
  onNavigateToSignup?: () => void;
  onNavigateToForgot?: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('tradesoft_saved_email') ?? '';
    }
    return '';
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberEmail, setRememberEmail] = useState(() => {
    if (typeof window !== 'undefined') {
      return Boolean(localStorage.getItem('tradesoft_saved_email'));
    }
    return false;
  });
  const [capsLock, setCapsLock] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  const handlePasswordKey = (e: KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(e.getModifierState('CapsLock'));
  };

  const run = (fn: () => Promise<void>) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiProblem) {
        if (err.problem.code === 'AUTH_ACCOUNT_LOCKED') {
          setError(
            `Account Locked: ${err.problem.detail}. Excessive failed attempts triggered a 15-minute protection window.`,
          );
        } else {
          setError(err.problem.detail);
        }
      } else {
        setError('Something went wrong. Please check your network connection.');
      }
    } finally {
      setLoading(false);
    }
  };

  const submitPassword = run(async () => {
    if (rememberEmail && email) {
      localStorage.setItem('tradesoft_saved_email', email.trim());
    } else {
      localStorage.removeItem('tradesoft_saved_email');
    }

    const res = await api.request<LoginResponse>('POST', '/auth/login', {
      email: email.trim().toLowerCase(),
      password,
    });
    if ('accessToken' in res) return onSignedIn(res);
    if ('enrolmentRequired' in res) {
      const e = await api.request<{ secret: string; otpauthUri: string; recoveryCodes: string[] }>(
        'POST',
        '/auth/mfa/enroll',
        { challengeId: res.challengeId },
      );
      setStep({ kind: 'enrol', challengeId: res.challengeId, ...e });
      return;
    }
    setStep({ kind: 'code', challengeId: res.challengeId });
  });

  const submitCode = (form: FormData) =>
    run(async () => {
      if (step.kind === 'password') return;
      const path = step.kind === 'enrol' ? '/auth/mfa/confirm' : '/auth/mfa/verify';
      await onSignedIn(
        await api.request<SignedIn>('POST', path, {
          challengeId: step.challengeId,
          code: String(form.get('code')),
        }),
      );
    });

  const copyToClipboard = async (text: string, setStatus: (val: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(true);
      setTimeout(() => setStatus(false), 2000);
    } catch {
      // fallback
    }
  };

  const downloadRecoveryCodes = (codes: string[]) => {
    const blob = new Blob([codes.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tradesoft-recovery-codes-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const getTitleAndSubtitle = () => {
    if (step.kind === 'password') {
      return {
        title: 'Sign in to Terminal',
        subtitle: 'Enterprise Quantitative & Algorithmic Trading Workstation',
      };
    }
    if (step.kind === 'enrol') {
      return {
        title: 'Two-Factor Enrolment',
        subtitle: 'Cryptographic TOTP authentication setup required for your role.',
      };
    }
    return {
      title: 'Security Verification',
      subtitle: 'Enter the one-time verification code from your authenticator device.',
    };
  };

  const { title, subtitle } = getTitleAndSubtitle();

  return (
    <AuthLayout
      title={title}
      subtitle={subtitle}
      footer={
        step.kind === 'password' && onNavigateToSignup ? (
          <span>
            Don&apos;t have an account?{' '}
            <button
              type="button"
              onClick={onNavigateToSignup}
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
              Request Access / Sign Up
            </button>
          </span>
        ) : step.kind !== 'password' ? (
          <button
            type="button"
            onClick={() => {
              setStep({ kind: 'password' });
              setError(null);
            }}
            className="ts-btn-link"
            style={{
              color: 'var(--ts-text-secondary)',
              cursor: 'pointer',
              background: 'none',
              border: 'none',
              padding: 0,
              fontSize: 12,
            }}
          >
            ← Use another account / Cancel verification
          </button>
        ) : undefined
      }
    >
      {error && (
        <div className="ts-alert ts-alert-error" role="alert" style={{ marginBottom: 16 }}>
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
          <div style={{ wordBreak: 'break-word' }}>{error}</div>
        </div>
      )}

      {step.kind === 'password' ? (
        <form
          onSubmit={(e) => void submitPassword(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          <div>
            <label className="ts-label" htmlFor="login-email">
              Institutional Email
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              className="ts-input"
              placeholder="trader@tradesoft.internal"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus={!email}
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="ts-label" htmlFor="login-password">
                Password
              </label>
              {onNavigateToForgot && (
                <button
                  type="button"
                  onClick={onNavigateToForgot}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    fontSize: 12,
                    color: 'var(--ts-primary)',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  Forgot password?
                </button>
              )}
            </div>
            <div style={{ position: 'relative' }}>
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                className="ts-input"
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={handlePasswordKey}
                onKeyUp={handlePasswordKey}
                style={{ paddingRight: 38 }}
                required
                autoFocus={Boolean(email)}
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

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              id="login-remember"
              type="checkbox"
              checked={rememberEmail}
              onChange={(e) => setRememberEmail(e.target.checked)}
              style={{ accentColor: 'var(--ts-primary)', cursor: 'pointer' }}
            />
            <label
              htmlFor="login-remember"
              style={{ fontSize: 12, color: 'var(--ts-text-secondary)', cursor: 'pointer' }}
            >
              Remember email address on this device
            </label>
          </div>

          <button
            type="submit"
            className="ts-btn ts-btn-primary"
            disabled={loading || !email || !password}
            style={{ marginTop: 4, padding: '11px 16px', fontSize: 14, fontWeight: 600 }}
          >
            {loading ? 'Authenticating Credentials…' : 'Sign in to Terminal'}
          </button>
        </form>
      ) : (
        <form
          onSubmit={(e) => void submitCode(new FormData(e.currentTarget))(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          {step.kind === 'enrol' && (
            <section
              style={{
                backgroundColor: 'var(--ts-bg-surface-elevated)',
                border: '1px solid var(--ts-border-subtle)',
                borderRadius: 'var(--ts-radius-md)',
                padding: 16,
                fontSize: 12,
              }}
            >
              <p style={{ marginBottom: 8, color: 'var(--ts-text-primary)', fontWeight: 500 }}>
                Your administrative role requires two-factor authentication. Add this secret to your
                authenticator app:
              </p>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  backgroundColor: 'var(--ts-bg-input)',
                  padding: '6px 10px',
                  borderRadius: 'var(--ts-radius-sm)',
                  border: '1px solid var(--ts-border-subtle)',
                  fontFamily: 'var(--ts-font-mono)',
                  fontSize: 12,
                  color: 'var(--ts-primary)',
                  marginBottom: 10,
                }}
              >
                <code style={{ flex: 1, wordBreak: 'break-all' }}>{step.secret}</code>
                <button
                  type="button"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  onClick={() => void copyToClipboard(step.secret, setCopiedKey)}
                  style={{ padding: '2px 8px', fontSize: 11 }}
                >
                  {copiedKey ? '✓ Copied' : 'Copy Key'}
                </button>
              </div>

              <div style={{ marginBottom: 12, color: 'var(--ts-text-secondary)', lineHeight: 1.4 }}>
                Or launch{' '}
                <a href={step.otpauthUri} style={{ color: 'var(--ts-primary)', textDecoration: 'underline' }}>
                  this link
                </a>{' '}
                directly in your mobile authenticator. Keep these backup recovery codes safe:
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, 1fr)',
                  gap: 6,
                  marginBottom: 10,
                }}
              >
                {step.recoveryCodes.map((c) => (
                  <div
                    key={c}
                    style={{
                      padding: '4px 8px',
                      backgroundColor: 'var(--ts-bg-input)',
                      borderRadius: 'var(--ts-radius-sm)',
                      fontFamily: 'var(--ts-font-mono)',
                      fontSize: 11,
                      color: 'var(--ts-text-primary)',
                      textAlign: 'center',
                    }}
                  >
                    <code>{c}</code>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  onClick={() => void copyToClipboard(step.recoveryCodes.join('\n'), setCopiedCodes)}
                  style={{ fontSize: 11 }}
                >
                  {copiedCodes ? '✓ Copied' : 'Copy All Codes'}
                </button>
                <button
                  type="button"
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  onClick={() => downloadRecoveryCodes(step.recoveryCodes)}
                  style={{ fontSize: 11 }}
                >
                  Download .txt
                </button>
              </div>
            </section>
          )}

          <div>
            <label className="ts-label" htmlFor="mfa-code">
              Six-Digit Authentication Code
            </label>
            <input
              id="mfa-code"
              name="code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              autoComplete="one-time-code"
              className="ts-input tabular-nums"
              placeholder="123456"
              style={{ fontSize: 20, letterSpacing: '0.25em', textAlign: 'center', fontWeight: 600 }}
              required
              autoFocus
            />
          </div>

          <button
            type="submit"
            className="ts-btn ts-btn-primary"
            disabled={loading}
            style={{ marginTop: 6, padding: '10px 16px', fontWeight: 600 }}
          >
            {loading ? 'Verifying Code…' : 'Verify & Enter Terminal'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}

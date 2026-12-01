import { useState, useEffect, type ReactNode } from 'react';
import { IconLogo, IconSun, IconMoon } from '../../components/icons.tsx';
import { AUTH_SHOWCASE_SLIDES } from '../../assets/images/index.ts';

export interface AuthLayoutProps {
  children: ReactNode;
  title: string;
  subtitle: string;
  footer?: ReactNode;
  showShowcase?: boolean;
}

export function AuthLayout({ children, title, subtitle, footer, showShowcase = true }: AuthLayoutProps) {
  const [slideIdx, setSlideIdx] = useState(0);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('tradesoft-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    }
    return 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('tradesoft-theme', theme);
  }, [theme]);

  // Rotate showcase slides every 6 seconds
  useEffect(() => {
    if (!showShowcase || AUTH_SHOWCASE_SLIDES.length === 0) return;
    const timer = setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % AUTH_SHOWCASE_SLIDES.length);
    }, 6000);
    return () => clearInterval(timer);
  }, [showShowcase]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const activeSlide = AUTH_SHOWCASE_SLIDES[slideIdx] || AUTH_SHOWCASE_SLIDES[0]!;

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        backgroundColor: 'var(--ts-bg-canvas)',
        backgroundImage: 'radial-gradient(ellipse at 50% 20%, var(--ts-primary-glow) 0%, transparent 70%)',
        color: 'var(--ts-text-primary)',
      }}
    >
      {/* Left Column: Form & Action Center */}
      <div
        style={{
          flex: '1 1 480px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '24px 20px',
          maxWidth: showShowcase ? 540 : '100%',
          margin: '0 auto',
          zIndex: 2,
        }}
      >
        {/* Top Bar: Brand & Theme Toggle */}
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 20,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <IconLogo size={32} />
            <div>
              <span
                style={{
                  fontSize: 18,
                  fontWeight: 700,
                  letterSpacing: 'var(--ts-tracking-heading)',
                  color: 'var(--ts-text-primary)',
                }}
              >
                TradeSoft
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  marginLeft: 8,
                  padding: '2px 6px',
                  borderRadius: 'var(--ts-radius-sm)',
                  backgroundColor: 'var(--ts-primary-bg)',
                  color: 'var(--ts-primary)',
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                }}
              >
                Workstation
              </span>
            </div>
          </div>

          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              fontSize: 12,
              borderRadius: 'var(--ts-radius-full)',
            }}
          >
            {theme === 'dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
        </header>

        {/* Center: Auth Card */}
        <main
          className="ts-card"
          style={{
            width: '100%',
            maxWidth: 440,
            margin: '0 auto',
            padding: '32px 28px',
            boxShadow: 'var(--ts-shadow-card)',
            border: '1px solid var(--ts-border-medium)',
            borderRadius: 'var(--ts-radius-lg)',
            backgroundColor: 'var(--ts-bg-surface)',
          }}
        >
          <div style={{ marginBottom: 24, textAlign: 'left' }}>
            <h1
              style={{
                fontSize: 20,
                fontWeight: 650,
                color: 'var(--ts-text-primary)',
                margin: '0 0 6px 0',
                letterSpacing: '-0.02em',
              }}
            >
              {title}
            </h1>
            <p
              style={{
                fontSize: 13,
                color: 'var(--ts-text-secondary)',
                margin: 0,
                lineHeight: 1.5,
              }}
            >
              {subtitle}
            </p>
          </div>

          {children}

          {footer && (
            <div
              style={{
                marginTop: 24,
                paddingTop: 16,
                borderTop: '1px solid var(--ts-border-subtle)',
                fontSize: 13,
                textAlign: 'center',
                color: 'var(--ts-text-secondary)',
              }}
            >
              {footer}
            </div>
          )}
        </main>

        {/* Footer: Institutional Security Reassurance */}
        <footer
          style={{
            marginTop: 24,
            textAlign: 'center',
            fontSize: 11,
            color: 'var(--ts-text-muted)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              justifyContent: 'center',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              Argon2id + TLS 1.3
            </span>
            <span>•</span>
            <span>NSE · BSE · MCX Feeds</span>
            <span>•</span>
            <span>Single-Tenant Secure</span>
          </div>
          <div>
            © {new Date().getFullYear()} TradeSoft Analytical Technologies. Enterprise Trading Terminal.
          </div>
        </footer>
      </div>

      {/* Right Column: Visual Showcase (Hidden on narrow screens) */}
      {showShowcase && (
        <aside
          className="ts-auth-showcase-panel"
          style={{
            flex: '1 1 60%',
            position: 'relative',
            overflow: 'hidden',
            backgroundColor: '#101815',
            borderLeft: '1px solid var(--ts-border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-end',
            padding: 40,
          }}
        >
          {/* Background Imagery with Smooth Transition */}
          <div
            key={activeSlide.id}
            style={{
              position: 'absolute',
              inset: 0,
              backgroundImage: `url(${activeSlide.url})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              filter: 'brightness(0.72) contrast(1.08)',
              transition: 'opacity 0.8s ease-in-out, transform 8s ease-out',
              transform: 'scale(1.03)',
            }}
          />

          {/* Deep Institutional Gradient Overlay */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background:
                'linear-gradient(180deg, rgba(16, 24, 21, 0.3) 0%, rgba(16, 24, 21, 0.7) 60%, rgba(16, 24, 21, 0.95) 100%)',
            }}
          />

          {/* Foreground Slide Content */}
          <div
            style={{
              position: 'relative',
              zIndex: 3,
              maxWidth: 580,
              color: '#ffffff',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 'var(--ts-radius-full)',
                backgroundColor: 'rgba(36, 76, 59, 0.7)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(120, 148, 123, 0.3)',
                fontSize: 11,
                fontWeight: 600,
                color: '#dce9e0',
                marginBottom: 12,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  backgroundColor: '#16865b',
                  boxShadow: '0 0 6px #16865b',
                }}
              />
              Live Institutional Architecture
            </div>

            <h2
              style={{
                fontSize: 26,
                fontWeight: 700,
                letterSpacing: '-0.02em',
                marginBottom: 10,
                lineHeight: 1.25,
                color: '#ffffff',
                textShadow: '0 2px 10px rgba(0,0,0,0.5)',
              }}
            >
              {activeSlide.title}
            </h2>

            <p
              style={{
                fontSize: 14,
                color: '#dce3de',
                lineHeight: 1.6,
                marginBottom: 24,
                textShadow: '0 1px 4px rgba(0,0,0,0.6)',
              }}
            >
              {activeSlide.caption}
            </p>

            {/* Slide Indicators */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {AUTH_SHOWCASE_SLIDES.map((slide, idx) => (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => setSlideIdx(idx)}
                  aria-label={`View slide ${idx + 1}: ${slide.title}`}
                  style={{
                    width: idx === slideIdx ? 32 : 8,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: idx === slideIdx ? 'var(--ts-accent-soft)' : 'rgba(255, 255, 255, 0.3)',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    transition: 'all 0.3s ease',
                  }}
                />
              ))}
            </div>
          </div>
        </aside>
      )}

      {/* Style for responsive showcase hide */}
      <style>{`
        @media (max-width: 960px) {
          .ts-auth-showcase-panel {
            display: none !important;
          }
        }
      `}</style>
    </div>
  );
}

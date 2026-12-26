import { useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext.jsx';

export default function Header({ onNavigateHome, onOpenAuth, showBack, isOnline = true }) {
  const { user, isAuthenticated, logout } = useAuth();
  const headerRef = useRef(null);

  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof document === 'undefined') return undefined;

    const updateHeight = () => {
      document.documentElement.style.setProperty(
        '--topbar-height',
        `${Math.ceil(el.getBoundingClientRect().height)}px`
      );
    };

    updateHeight();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(updateHeight);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateHeight);
    return () => window.removeEventListener('resize', updateHeight);
  }, []);

  return (
    <header ref={headerRef} className="topbar">
      <div className="topbar-inner">
        <div className="topbar-left">
          <button
            type="button"
            className="brand-btn"
            onClick={onNavigateHome}
            aria-label="Krikbuzz Live home"
          >
            <svg
              className="brand-icon"
              viewBox="0 0 24 24"
              width="24"
              height="24"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.16" />
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.8" />
              <path
                d="M7.2 5.4c3.6 3.2 5.8 7.5 6.8 13.2M10.2 3.8c3.6 3.2 5.8 7.5 6.8 13.2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeDasharray="1.8 2.2"
              />
            </svg>
            <span className="brand-text">
              Krikbuzz <span className="brand-accent">Live</span>
            </span>
          </button>

          {showBack && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onNavigateHome}
            >
              &larr; Matches
            </button>
          )}
        </div>

        <nav className="topbar-actions" aria-label="Account navigation">
          <span
            className={`network-pill ${isOnline ? 'online' : 'offline'}`}
            role="status"
            aria-live="polite"
            aria-label={isOnline ? 'Connection status: online' : 'Connection status: offline'}
          >
            <span className="network-dot" aria-hidden="true" />
            <span>{isOnline ? 'Online' : 'Offline'}</span>
          </span>

          {isAuthenticated ? (
            <>
              <span className="user-pill" title={`Signed in as ${user.name}`}>
                <span className="user-avatar" aria-hidden="true">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="user-name">{user.name}</span>
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => logout('')}
              >
                Sign out
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onOpenAuth('login')}
              >
                Sign in
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onOpenAuth('signup')}
              >
                Sign up
              </button>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

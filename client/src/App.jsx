import { useCallback, useEffect, useState } from 'react';
import Header from './components/Header.jsx';
import AuthModal from './components/AuthModal.jsx';
import MatchCentre from './components/MatchCentre.jsx';
import MatchDetail from './components/MatchDetail.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.js';

function parseMatchIdFromHash() {
  const hash = window.location.hash || '';
  const match = hash.match(/^#\/matches\/([a-z0-9-]+)$/i);
  return match ? decodeURIComponent(match[1]).toLowerCase() : null;
}

export default function App() {
  const { sessionNotice, clearNotice } = useAuth();
  const isOnline = useOnlineStatus();
  const [selectedMatchId, setSelectedMatchId] = useState(parseMatchIdFromHash);
  const [authModalMode, setAuthModalMode] = useState(null);

  useEffect(() => {
    const onHashChange = () => {
      setSelectedMatchId(parseMatchIdFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigateHome = useCallback(() => {
    window.location.hash = '';
    setSelectedMatchId(null);
  }, []);

  const openMatch = useCallback((matchId) => {
    window.location.hash = `/matches/${encodeURIComponent(matchId)}`;
    setSelectedMatchId(matchId);
  }, []);

  return (
    <div className="app-shell">
      <Header
        showBack={Boolean(selectedMatchId)}
        isOnline={isOnline}
        onNavigateHome={navigateHome}
        onOpenAuth={(mode) => setAuthModalMode(mode)}
      />

      {sessionNotice && !authModalMode && (
        <div className="global-notice" role="status">
          <span>{sessionNotice}</span>
          <div className="global-notice-actions">
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => setAuthModalMode('login')}
            >
              Sign in
            </button>
            <button
              type="button"
              className="btn-icon"
              aria-label="Dismiss notice"
              onClick={clearNotice}
            >
              &times;
            </button>
          </div>
        </div>
      )}

      <main className="app-main">
        {selectedMatchId ? (
          <MatchDetail
            matchId={selectedMatchId}
            isOnline={isOnline}
            onBack={navigateHome}
            onOpenAuth={(mode) => setAuthModalMode(mode)}
          />
        ) : (
          <MatchCentre isOnline={isOnline} onSelectMatch={openMatch} />
        )}
      </main>

      <footer className="app-footer">
        <span>Krikbuzz Live &mdash; Real-time cricket match centre</span>
      </footer>

      {authModalMode && (
        <AuthModal
          initialMode={authModalMode}
          onClose={() => setAuthModalMode(null)}
        />
      )}
    </div>
  );
}

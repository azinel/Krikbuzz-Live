import { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api.js';
import {
  formatOfflineTimestamp,
  loadCachedMatchList,
  saveCachedMatchList,
} from '../services/offlineCache.js';
import { formatMatchStatus, formatOvers } from '../utils/matchState.js';

export default function MatchCentre({ isOnline = true, onSelectMatch }) {
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isStaleOffline, setIsStaleOffline] = useState(false);
  const [cachedAt, setCachedAt] = useState(null);

  const fetchMatches = useCallback(async (signal) => {
    setError('');
    if (!isOnline) {
      const cached = loadCachedMatchList();
      if (cached && cached.matches.length > 0) {
        setMatches(cached.matches);
        setCachedAt(cached.cachedAt);
        setIsStaleOffline(true);
      } else {
        setMatches([]);
        setIsStaleOffline(false);
        setError('You are offline and no cached matches are available yet.');
      }
      setLoading(false);
      return;
    }

    try {
      const data = await api.getMatches({ page: 1, limit: 20, signal });
      const fetched = Array.isArray(data?.matches) ? data.matches : [];
      setMatches(fetched);
      setIsStaleOffline(false);
      setCachedAt(Date.now());
      if (fetched.length > 0) {
        saveCachedMatchList(fetched);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      const cached = loadCachedMatchList();
      if (cached && cached.matches.length > 0) {
        setMatches(cached.matches);
        setCachedAt(cached.cachedAt);
        setIsStaleOffline(true);
      } else {
        setError(err.message || 'Failed to load matches.');
      }
    } finally {
      setLoading(false);
    }
  }, [isOnline]);

  useEffect(() => {
    const controller = new AbortController();
    fetchMatches(controller.signal);
    return () => controller.abort();
  }, [fetchMatches]);

  return (
    <section className="page-container" aria-labelledby="matches-heading">
      <div className="section-hero">
        <div>
          <h1 id="matches-heading">Match Centre</h1>
          <p className="muted">
            Live cricket scores, ball-by-ball replay, AI commentary, over predictions, and fan chat.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setLoading(true);
            fetchMatches();
          }}
          disabled={loading || !isOnline}
        >
          Refresh
        </button>
      </div>

      {isStaleOffline && (
        <div className="offline-scorecard-banner" role="status" aria-live="polite" style={{ marginBottom: '1rem' }}>
          <strong>Offline &mdash; last updated {formatOfflineTimestamp(cachedAt)}</strong>
          <span>Showing cached public match list. Scores are not live.</span>
        </div>
      )}

      {loading && (
        <div className="match-grid" aria-busy="true" aria-label="Loading matches">
          {[1, 2].map((key) => (
            <div key={key} className="match-card skeleton-card">
              <div className="skeleton skeleton-pill" />
              <div className="skeleton skeleton-line lg" />
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line sm" />
            </div>
          ))}
        </div>
      )}

      {!loading && error && (
        <div className="empty-card" role="alert">
          <h2>Unable to load matches</h2>
          <p className="muted">{error}</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setLoading(true);
              fetchMatches();
            }}
          >
            Try again
          </button>
        </div>
      )}

      {!loading && !error && matches.length === 0 && (
        <div className="empty-card">
          <h2>No matches available</h2>
          <p className="muted">
            Once the backend initializes a match, it will appear here automatically.
          </p>
        </div>
      )}

      {!loading && !error && matches.length > 0 && (
        <div className="match-grid">
          {matches.map((match) => {
            const sb = match.scoreboard || {};
            const isLive = match.status === 'live';
            const home = match.teams?.home;
            const away = match.teams?.away;

            return (
              <article
                key={match._id || match.matchId}
                className="match-card"
              >
                <div className="match-card-top">
                  {isStaleOffline ? (
                    <span className="status-pill status-offline-cached">
                      OFFLINE &bull; CACHED
                    </span>
                  ) : (
                    <span
                      className={`status-pill status-${match.status}`}
                    >
                      {isLive && <span className="pulse-dot" aria-hidden="true" />}
                      {formatMatchStatus(match.status)}
                    </span>
                  )}
                  <span className="match-format">
                    {match.format} &bull; {match.totalOvers} ov
                  </span>
                </div>

                <h2 className="match-card-title">
                  {match.title || `${home?.shortName || 'TBA'} vs ${away?.shortName || 'TBA'}`}
                </h2>

                <div className="match-card-teams">
                  <div className="team-row">
                    <span className="team-name">
                      <strong>{home?.shortName || 'HOME'}</strong>{' '}
                      <span className="muted">{home?.name || ''}</span>
                    </span>
                    {sb.battingTeam === home?.shortName && (
                      <span className="team-score">
                        {sb.runs ?? 0}/{sb.wickets ?? 0}{' '}
                        <span className="overs-inline">
                          ({formatOvers(sb.overs, sb.balls)})
                        </span>
                      </span>
                    )}
                  </div>
                  <div className="team-row">
                    <span className="team-name">
                      <strong>{away?.shortName || 'AWAY'}</strong>{' '}
                      <span className="muted">{away?.name || ''}</span>
                    </span>
                    {sb.battingTeam === away?.shortName && (
                      <span className="team-score">
                        {sb.runs ?? 0}/{sb.wickets ?? 0}{' '}
                        <span className="overs-inline">
                          ({formatOvers(sb.overs, sb.balls)})
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="match-card-meta">
                  <span>Innings {match.currentInnings || 1}</span>
                  {sb.target !== null && sb.target !== undefined && (
                    <span>Target {sb.target}</span>
                  )}
                </div>

                {sb.result && <p className="match-card-result">{sb.result}</p>}

                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  onClick={() => onSelectMatch(match.matchId)}
                >
                  Open match centre &rarr;
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

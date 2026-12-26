import { memo, useMemo } from 'react';
import {
  formatMatchStatus,
  formatOvers,
  getBallBadge,
} from '../utils/matchState.js';
import { formatOfflineTimestamp } from '../services/offlineCache.js';

function getConnectionLabel(wsStatus, isAuthenticated, reconnectAttempt, isOnline) {
  if (!isOnline) {
    return { text: 'Offline — live updates paused', tone: 'warn' };
  }
  if (!isAuthenticated) {
    return { text: 'Sign in for live stream', tone: 'muted' };
  }
  switch (wsStatus) {
    case 'connected':
      return { text: 'Live stream connected', tone: 'live' };
    case 'reconnecting':
      return {
        text: reconnectAttempt > 0 ? `Reconnecting (attempt ${reconnectAttempt})…` : 'Reconnecting…',
        tone: 'warn',
      };
    case 'connecting':
      return { text: 'Connecting…', tone: 'warn' };
    default:
      return { text: 'Stream offline', tone: 'error' };
  }
}

function Scoreboard({
  match,
  balls,
  wsStatus,
  reconnectAttempt,
  isAuthenticated,
  onOpenAuth,
  isOnline = true,
  isStaleOffline = false,
  cachedAt = null,
}) {
  const sb = match.scoreboard || {};
  const recentBalls = useMemo(() => balls.slice(-12), [balls]);
  const conn = getConnectionLabel(wsStatus, isAuthenticated, reconnectAttempt, isOnline);

  return (
    <section className="scoreboard-card" aria-label="Live scoreboard">
      {isStaleOffline && (
        <div className="offline-scorecard-banner" role="status" aria-live="polite">
          <strong>Offline &mdash; last updated {formatOfflineTimestamp(cachedAt)}</strong>
          <span>Showing cached public scorecard. Scores are not live.</span>
        </div>
      )}

      <div className="scoreboard-top">
        <div className="scoreboard-badges">
          {isStaleOffline ? (
            <span className="status-pill status-offline-cached">
              OFFLINE &bull; CACHED
            </span>
          ) : (
            <span className={`status-pill status-${match.status}`}>
              {match.status === 'live' && <span className="pulse-dot" aria-hidden="true" />}
              {formatMatchStatus(match.status)}
            </span>
          )}
          <span className="meta-chip">
            {match.format} &bull; {match.totalOvers} overs
          </span>
          <span className="meta-chip">Innings {match.currentInnings || 1}</span>
        </div>

        <div className={`conn-indicator conn-${conn.tone}`} role="status" aria-live="polite">
          <span className="conn-dot" aria-hidden="true" />
          <span>{conn.text}</span>
          {!isAuthenticated && (
            <button
              type="button"
              className="conn-signin-link"
              onClick={() => onOpenAuth('login')}
            >
              Sign in
            </button>
          )}
        </div>
      </div>

      <div className="scoreboard-main">
        <div className="scoreboard-teams">
          <h1 className="scoreboard-title">
            {match.title ||
              `${match.teams?.home?.name || ''} vs ${match.teams?.away?.name || ''}`}
          </h1>
          <p className="scoreboard-matchup">
            <strong>{sb.battingTeam || match.teams?.home?.shortName}</strong> batting vs{' '}
            <strong>{sb.bowlingTeam || match.teams?.away?.shortName}</strong>
            {sb.target !== null && sb.target !== undefined && (
              <span className="target-badge">Target: {sb.target}</span>
            )}
          </p>
        </div>

        <div className="scoreboard-score" aria-live="polite" aria-atomic="true">
          <div className="score-big">
            {sb.runs ?? 0}
            <span className="score-sep">/</span>
            {sb.wickets ?? 0}
          </div>
          <div className="score-overs">
            {formatOvers(sb.overs, sb.balls)} overs &bull; seq #{sb.lastSeq ?? 0}
          </div>
        </div>
      </div>

      {sb.result && <div className="scoreboard-result">{sb.result}</div>}

      <div className="ticker-row" aria-label="Recent deliveries">
        <span className="ticker-label">Recent</span>
        <div className="ticker-pills">
          {recentBalls.length === 0 ? (
            <span className="muted small">Waiting for first delivery…</span>
          ) : (
            recentBalls.map((ball) => {
              const badge = getBallBadge(ball);
              return (
                <span
                  key={ball.seq}
                  className={`ball-badge badge-${badge.variant}`}
                  title={`Seq #${ball.seq} — Over ${ball.over}.${ball.ball}`}
                >
                  {badge.label}
                </span>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}

export default memo(Scoreboard);

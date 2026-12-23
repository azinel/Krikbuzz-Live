import {
  formatBallLocation,
  formatShortTime,
  getBallBadge,
} from '../utils/matchState.js';

export default function BallFeed({
  balls,
  commentaryMap,
  pendingCommentarySeqs,
  loading,
}) {
  // Store ascending internally, display newest first for effortless live reading.
  const ordered = [...balls].reverse();

  return (
    <section className="panel-card" aria-labelledby="feed-heading">
      <div className="panel-header">
        <h2 id="feed-heading">Ball-by-ball feed</h2>
        <span className="muted small">{balls.length} recorded</span>
      </div>

      {loading ? (
        <div className="feed-list" aria-busy="true">
          {[1, 2, 3].map((k) => (
            <div key={k} className="feed-item">
              <div className="skeleton skeleton-circle" />
              <div className="skeleton-col">
                <div className="skeleton skeleton-line sm" />
                <div className="skeleton skeleton-line" />
              </div>
            </div>
          ))}
        </div>
      ) : ordered.length === 0 ? (
        <div className="empty-inline">
          No deliveries recorded yet. Live balls will appear here automatically.
        </div>
      ) : (
        <ol className="feed-list">
          {ordered.map((ball) => {
            const badge = getBallBadge(ball);
            const aiCommentary = commentaryMap[ball.seq];
            const isPending = !aiCommentary && pendingCommentarySeqs.has(ball.seq);

            return (
              <li key={ball.seq} className="feed-item">
                <div className={`ball-badge lg badge-${badge.variant}`}>
                  {badge.label}
                </div>
                <div className="feed-content">
                  <div className="feed-meta">
                    <strong>
                      Inn {ball.innings} &bull; {formatBallLocation(ball)}
                    </strong>
                    <span className="seq-tag">seq #{ball.seq}</span>
                    <span className="muted small">
                      {formatShortTime(ball.timestamp)}
                    </span>
                  </div>

                  <p className="feed-note">
                    {ball.commentary || 'Delivery recorded.'}
                  </p>

                  {aiCommentary ? (
                    <div className="ai-commentary-box">
                      <span className="ai-chip">AI Commentary</span>
                      <span>{aiCommentary}</span>
                    </div>
                  ) : isPending ? (
                    <div className="ai-commentary-pending" role="status">
                      <span className="spinner-xs" aria-hidden="true" />
                      <span>AI commentary pending…</span>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

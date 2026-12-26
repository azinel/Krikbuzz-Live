import { memo, useMemo, useState } from 'react';
import {
  INITIAL_BALLS_LIMIT,
  MAX_BALLS_IN_STATE,
  OLDER_BALLS_PAGE_SIZE,
  formatBallLocation,
  formatShortTime,
  getBallBadge,
} from '../utils/matchState.js';

function BallFeed({
  balls,
  commentaryMap,
  pendingCommentarySeqs,
  loading,
  hasMore = false,
  loadingOlder = false,
  olderError = '',
  isOnline = true,
  atMemoryCap = false,
  onLoadOlder,
}) {
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_BALLS_LIMIT);

  // Store ascending internally, display newest first, bounded for predictable DOM size.
  const ordered = useMemo(() => [...balls].reverse(), [balls]);
  const effectiveLimit = Math.min(visibleLimit, MAX_BALLS_IN_STATE);
  const displayed = useMemo(
    () => ordered.slice(0, effectiveLimit),
    [ordered, effectiveLimit]
  );

  const hasHiddenInState = ordered.length > displayed.length && displayed.length < MAX_BALLS_IN_STATE;
  const canLoadOlderFromServer = Boolean(onLoadOlder && hasMore && !atMemoryCap);
  const showLoadOlder = hasHiddenInState || canLoadOlderFromServer;

  const handleLoadOlderClick = () => {
    if (hasHiddenInState) {
      setVisibleLimit((prev) => Math.min(MAX_BALLS_IN_STATE, prev + OLDER_BALLS_PAGE_SIZE));
      return;
    }
    if (canLoadOlderFromServer) {
      setVisibleLimit((prev) => Math.min(MAX_BALLS_IN_STATE, prev + OLDER_BALLS_PAGE_SIZE));
      onLoadOlder();
    }
  };

  return (
    <section
      id="match-feed-section"
      className="panel-card match-anchor-section"
      aria-labelledby="feed-heading"
    >
      <div className="panel-header">
        <h2 id="feed-heading">Ball-by-ball feed</h2>
        <span className="muted small">
          {displayed.length === ordered.length
            ? `${ordered.length} shown`
            : `Latest ${displayed.length} of ${ordered.length}`}
        </span>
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
      ) : displayed.length === 0 ? (
        <div className="empty-inline">
          No deliveries recorded yet. Live balls will appear here automatically.
        </div>
      ) : (
        <>
          <ol className="feed-list">
            {displayed.map((ball) => {
              const badge = getBallBadge(ball);
              const aiCommentary = commentaryMap[ball.seq];
              const isPending = !aiCommentary && pendingCommentarySeqs.has(ball.seq);

              const eventClass =
                badge.variant === 'wicket' || badge.variant === 'six' || badge.variant === 'four'
                  ? ` feed-item-${badge.variant}`
                  : '';

              return (
                <li key={ball.seq} className={`feed-item${eventClass}`}>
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

          {olderError && (
            <div className="alert alert-warning feed-footer-note" role="alert">
              {olderError}
            </div>
          )}

          {showLoadOlder && (
            <div className="feed-load-more">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleLoadOlderClick}
                disabled={loadingOlder || (!hasHiddenInState && !isOnline)}
              >
                {loadingOlder
                  ? 'Loading older deliveries…'
                  : !hasHiddenInState && !isOnline
                    ? 'Reconnect to load older deliveries'
                    : 'Load older deliveries'}
              </button>
            </div>
          )}

          {!showLoadOlder && (atMemoryCap || (hasMore && displayed.length >= MAX_BALLS_IN_STATE)) && (
            <p className="muted small feed-footer-note">
              Showing the latest {MAX_BALLS_IN_STATE} deliveries in live view. Full history remains stored on the server.
            </p>
          )}
        </>
      )}
    </section>
  );
}

export default memo(BallFeed);

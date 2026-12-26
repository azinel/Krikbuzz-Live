import { memo } from 'react';
import { formatOvers, getSummaryFailureMessage } from '../utils/matchState.js';

function InningsSummaryPanel({
  summaries = [],
  currentCycleStartSeq = 0,
}) {
  if (!Array.isArray(summaries) || summaries.length === 0) {
    return null;
  }

  // Prefer summaries from the current cycle; show latest cycle summaries if current has none yet.
  const currentCycleSummaries = summaries.filter(
    (s) => (s.cycleStartSeq ?? 0) === currentCycleStartSeq
  );
  const displayed =
    currentCycleSummaries.length > 0 ? currentCycleSummaries : summaries.slice(0, 2);

  return (
    <section
      id="match-summary-section"
      className="panel-card innings-summary-section match-anchor-section"
      aria-labelledby="innings-summary-heading"
    >
      <div className="panel-header">
        <h2 id="innings-summary-heading">AI Innings Summaries</h2>
        <span className="ai-chip">Match-data grounded</span>
      </div>

      <div className="summary-list">
        {displayed.map((summary) => {
          const scoreText = `${summary.battingTeam || 'BAT'} ${summary.runs ?? 0}/${summary.wickets ?? 0} (${formatOvers(summary.overs ?? 0, summary.balls ?? 0)})`;
          const key = `${summary.cycleStartSeq}-${summary.innings}`;

          return (
            <article key={key} className={`summary-card summary-${summary.status}`}>
              <div className="summary-header">
                <div className="summary-title-group">
                  <span className="summary-innings-badge">
                    Innings {summary.innings}
                  </span>
                  <strong className="summary-score">{scoreText}</strong>
                </div>
                {summary.target ? (
                  <span className="muted small">Target {summary.target}</span>
                ) : null}
              </div>

              {summary.status === 'pending' && (
                <div className="summary-state summary-pending" role="status">
                  <span className="spinner-xs" aria-hidden="true" />
                  <span>Generating AI innings summary…</span>
                </div>
              )}

              {summary.status === 'failed' && (
                <div className="summary-state summary-failed" role="alert">
                  <strong>Summary unavailable</strong>
                  <p>{getSummaryFailureMessage(summary.failureReason)}</p>
                </div>
              )}

              {summary.status === 'completed' && (
                <div className="summary-body">
                  <p className="summary-overview">{summary.overview}</p>
                  {Array.isArray(summary.highlights) && summary.highlights.length === 3 && (
                    <ol className="summary-highlights" aria-label={`Innings ${summary.innings} highlights`}>
                      {summary.highlights.map((highlight, idx) => (
                        <li key={`${key}-h-${idx}`}>{highlight}</li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default memo(InningsSummaryPanel);

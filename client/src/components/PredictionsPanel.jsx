import { memo, useCallback, useEffect, useState } from 'react';
import { api } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import {
  MAX_PREDICTIONS_IN_STATE,
  boundedPrepend,
} from '../utils/matchState.js';

const BUCKETS = ['0-5', '6-10', '11+'];

function PredictionsPanel({ match, isOnline = true, refreshKey, onOpenAuth }) {
  const { token, isAuthenticated } = useAuth();
  const maxInnings = match.format === 'TEST' ? 4 : 2;
  const totalOvers = match.totalOvers || 20;

  const [innings, setInnings] = useState(match.currentInnings || 1);
  const [over, setOver] = useState(() =>
    Math.min(totalOvers - 1, (match.scoreboard?.overs ?? 0) + 1)
  );
  const [bucket, setBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');
  const [myPredictions, setMyPredictions] = useState([]);

  const [leaderboard, setLeaderboard] = useState([]);
  const [lbLoading, setLbLoading] = useState(true);
  const [lbError, setLbError] = useState('');

  const fetchLeaderboard = useCallback(
    async (signal) => {
      setLbError('');
      try {
        const data = await api.getLeaderboard(match.matchId, {
          page: 1,
          limit: 20,
          signal,
        });
        setLeaderboard(Array.isArray(data?.leaderboard) ? data.leaderboard : []);
      } catch (err) {
        if (err?.name === 'AbortError') return;
        setLbError(err.message || 'Unable to load leaderboard.');
      } finally {
        setLbLoading(false);
      }
    },
    [match.matchId]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchLeaderboard(controller.signal);
    return () => controller.abort();
  }, [fetchLeaderboard, refreshKey]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccess('');
    if (!isOnline) {
      setSubmitError('You are offline. Reconnect to submit predictions.');
      return;
    }
    setSubmitting(true);

    try {
      const data = await api.submitPrediction(
        match.matchId,
        { innings: Number(innings), over: Number(over), bucket },
        token
      );
      const pred = data.prediction;
      setMyPredictions((prev) =>
        boundedPrepend(prev, pred, MAX_PREDICTIONS_IN_STATE)
      );
      setSubmitSuccess(
        `Saved prediction "${pred.bucket}" for Innings ${pred.innings}, Over ${pred.over + 1} (index ${pred.over}).`
      );
      fetchLeaderboard();
    } catch (err) {
      if (err.status === 401) {
        onOpenAuth('login');
      } else if (err.status === 409) {
        setSubmitError(err.message || 'This over is locked or already predicted.');
      } else if (Array.isArray(err.details) && err.details.length > 0) {
        setSubmitError(err.details.map((d) => d.message).join(' '));
      } else {
        setSubmitError(err.message || 'Could not submit prediction.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div id="match-predictions-section" className="stack-md match-anchor-section">
      <div className="panel-card">
        <div className="panel-header">
          <h2>Over prediction</h2>
          <span className="muted small">Exact 10 &bull; Adj 3 pts</span>
        </div>

        {!isAuthenticated ? (
          <div className="auth-gate">
            <p className="muted">
              Sign in to predict runs scored in upcoming overs and climb the leaderboard.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onOpenAuth('login')}
            >
              Sign in to predict
            </button>
          </div>
        ) : (
          <form className="compact-form" onSubmit={handleSubmit}>
            <div className="form-row-2">
              <div className="field">
                <label htmlFor="pred-innings">Innings</label>
                <select
                  id="pred-innings"
                  value={innings}
                  onChange={(e) => setInnings(Number(e.target.value))}
                >
                  {Array.from({ length: maxInnings }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      Innings {n}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pred-over">Over</label>
                <select
                  id="pred-over"
                  value={over}
                  onChange={(e) => setOver(Number(e.target.value))}
                >
                  {Array.from({ length: totalOvers }, (_, i) => i).map((idx) => (
                    <option key={idx} value={idx}>
                      Over {idx + 1} (index {idx})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <fieldset className="field bucket-fieldset">
              <legend>Runs bucket (incl. extras)</legend>
              <div className="bucket-grid">
                {BUCKETS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    aria-pressed={bucket === b}
                    className={`bucket-btn ${bucket === b ? 'active' : ''}`}
                    onClick={() => setBucket(b)}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </fieldset>

            {submitError && (
              <div className="alert alert-error" role="alert">
                {submitError}
              </div>
            )}
            {submitSuccess && (
              <div className="alert alert-success" role="status">
                {submitSuccess}
              </div>
            )}

            {!isOnline && (
              <div className="alert alert-warning" role="status">
                Offline — predictions are disabled until you reconnect.
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-block"
              disabled={submitting || !isOnline}
            >
              {!isOnline ? 'Unavailable offline' : submitting ? 'Submitting…' : 'Lock prediction'}
            </button>
          </form>
        )}

        {myPredictions.length > 0 && (
          <div className="mini-list">
            <h3 className="mini-list-title">Submitted this session</h3>
            {myPredictions.map((p) => (
              <div key={p._id} className="mini-pred-row">
                <span>
                  Inn {p.innings} &bull; Ov {p.over + 1} &bull;{' '}
                  <strong>{p.bucket}</strong>
                </span>
                <span className={`pred-status pred-${p.status}`}>
                  {p.status}
                  {p.status !== 'pending' ? ` (${p.points} pts)` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel-card">
        <div className="panel-header">
          <h2>Leaderboard</h2>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => {
              setLbLoading(true);
              fetchLeaderboard();
            }}
            disabled={lbLoading}
          >
            Refresh
          </button>
        </div>

        {lbLoading ? (
          <div className="stack-sm" aria-busy="true">
            {[1, 2, 3].map((k) => (
              <div key={k} className="skeleton skeleton-line" />
            ))}
          </div>
        ) : lbError ? (
          <div className="alert alert-error" role="alert">
            {lbError}
          </div>
        ) : leaderboard.length === 0 ? (
          <p className="muted small empty-inline">
            No predictions yet for this match. Be the first on the board!
          </p>
        ) : (
          <div className="table-wrap">
            <table className="lb-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Fan</th>
                  <th scope="col" className="num">
                    Preds
                  </th>
                  <th scope="col" className="num">
                    Pts
                  </th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((row) => (
                  <tr key={`${row.rank}-${row.name}`}>
                    <td className="rank-cell">{row.rank}</td>
                    <td>{row.name}</td>
                    <td className="num muted">{row.predictionCount}</td>
                    <td className="num points-cell">{row.points}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(PredictionsPanel);

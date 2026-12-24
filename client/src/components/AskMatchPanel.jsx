import { useState } from 'react';
import { api } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';

const MAX_QUESTION_LENGTH = 300;

export default function AskMatchPanel({ matchId, isOnline = true, onOpenAuth }) {
  const { token, isAuthenticated } = useAuth();
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState([]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const trimmed = question.trim();
    if (!isOnline) {
      setError('You are offline. Reconnect to ask questions about this match.');
      return;
    }
    if (trimmed.length < 2) {
      setError('Please enter at least 2 characters.');
      return;
    }

    setLoading(true);
    try {
      const data = await api.askMatch(matchId, trimmed, token);
      setHistory((prev) => [
        { id: `${Date.now()}`, question: trimmed, answer: data.answer },
        ...prev,
      ]);
      setQuestion('');
    } catch (err) {
      if (err.status === 401) {
        onOpenAuth('login');
      } else if (err.status === 503) {
        setError(
          'Match assistant is temporarily unavailable. No answer was fabricated — please try again shortly.'
        );
      } else if (Array.isArray(err.details) && err.details.length > 0) {
        setError(err.details.map((d) => d.message).join(' '));
      } else {
        setError(err.message || 'Unable to get an answer right now.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="panel-card" aria-labelledby="ask-heading">
      <div className="panel-header">
        <h2 id="ask-heading">Ask the Match</h2>
        <span className="ai-chip">Grounded AI</span>
      </div>

      <p className="grounding-note">
        Answers are based strictly on available persisted match data (scoreboard, current-cycle totals, and recent recorded deliveries). Unavailable facts will be flagged instead of guessed.
      </p>

      {!isAuthenticated ? (
        <div className="auth-gate">
          <p className="muted small">Sign in to ask questions about this match.</p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onOpenAuth('login')}
          >
            Sign in to ask
          </button>
        </div>
      ) : (
        <form className="compact-form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="ask-input">Your question</label>
            <textarea
              id="ask-input"
              rows={2}
              maxLength={MAX_QUESTION_LENGTH}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="e.g. What is the score and how many extras have been bowled?"
              disabled={loading}
            />
            <span className="muted small align-right">
              {question.trim().length}/{MAX_QUESTION_LENGTH}
            </span>
          </div>

          {error && (
            <div className="alert alert-warning" role="alert">
              {error}
            </div>
          )}

          {!isOnline && (
            <div className="alert alert-warning" role="status">
              Offline — Ask the Match is unavailable until you reconnect.
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={loading || !isOnline || question.trim().length < 2}
          >
            {!isOnline ? 'Unavailable offline' : loading ? 'Analyzing match data…' : 'Ask'}
          </button>
        </form>
      )}

      {history.length > 0 && (
        <div className="qa-list">
          {history.map((item) => (
            <article key={item.id} className="qa-card">
              <p className="qa-q">{item.question}</p>
              <p className="qa-a">{item.answer}</p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

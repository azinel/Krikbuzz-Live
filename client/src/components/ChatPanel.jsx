import { memo, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatShortTime } from '../utils/matchState.js';

const MAX_LENGTH = 500;

function ChatPanel({ matchId, messages, isOnline = true, onOpenAuth }) {
  const { token, user, isAuthenticated } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [errorTone, setErrorTone] = useState('error');
  const endRef = useRef(null);

  useEffect(() => {
    if (messages.length > 0) {
      endRef.current?.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    }
  }, [messages.length]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setErrorTone('error');

    const trimmed = text.trim();
    if (!isOnline) {
      setErrorTone('warning');
      setError('You are offline. Reconnect to send chat messages.');
      return;
    }
    if (!trimmed) {
      setError('Enter a message before sending.');
      return;
    }
    if (trimmed.length > MAX_LENGTH) {
      setError(`Message must be at most ${MAX_LENGTH} characters.`);
      return;
    }

    setSending(true);
    try {
      await api.sendChatMessage(matchId, trimmed, token);
      setText('');
    } catch (err) {
      if (err.status === 401) {
        onOpenAuth('login');
      } else if (err.status === 429) {
        setErrorTone('warning');
        const waitHint = err.retryAfter ? ` Try again in ${err.retryAfter}s.` : '';
        setError(`You are sending messages too fast (max 5 per 10s).${waitHint}`);
      } else if (err.status === 422) {
        setErrorTone('warning');
        setError(
          'Your message was rejected by moderation. Keep banter respectful and cricket-focused.'
        );
      } else if (err.status === 503) {
        setErrorTone('warning');
        setError(
          'Moderation service is temporarily unavailable. Your message was not posted — please try again shortly.'
        );
      } else {
        setError(err.message || 'Could not send message.');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      id="match-chat-section"
      className="panel-card chat-panel match-anchor-section"
      aria-labelledby="chat-heading"
    >
      <div className="panel-header">
        <h2 id="chat-heading">Fan chat</h2>
        <span className="muted small">AI moderated</span>
      </div>

      <div className="chat-messages" role="log" aria-live="polite" aria-relevant="additions">
        {messages.length === 0 ? (
          <div className="empty-inline">
            {isAuthenticated
              ? 'No live chat messages yet. Say hello!'
              : 'Sign in to connect to live fan chat.'}
          </div>
        ) : (
          messages.map((msg) => {
            const isSelf = user && msg.user?.id === user.id;
            return (
              <div
                key={msg.id}
                className={`chat-bubble ${isSelf ? 'self' : ''}`}
              >
                <div className="chat-meta">
                  <strong>{msg.user?.name || 'Fan'}</strong>
                  <span className="muted small">
                    {formatShortTime(msg.timestamp)}
                  </span>
                </div>
                <p className="chat-text">{msg.text}</p>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      {!isAuthenticated ? (
        <div className="auth-gate">
          <p className="muted small">Sign in to join the moderated live fan chat.</p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onOpenAuth('login')}
          >
            Sign in to chat
          </button>
        </div>
      ) : (
        <form className="chat-form" onSubmit={handleSubmit}>
          {error && (
            <div className={`alert alert-${errorTone}`} role="alert">
              {error}
            </div>
          )}

          {!isOnline && (
            <div className="alert alert-warning" role="status">
              Offline — sending chat messages is unavailable until you reconnect.
            </div>
          )}

          <div className="field">
            <label htmlFor="chat-input" className="sr-only">
              Chat message
            </label>
            <textarea
              id="chat-input"
              rows={2}
              maxLength={MAX_LENGTH}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={isOnline ? 'Share cricket banter (max 5 msgs / 10s)…' : 'Offline — chat disabled'}
              disabled={sending || !isOnline}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
            />
          </div>

          <div className="chat-form-footer">
            <span className="muted small">
              {text.trim().length}/{MAX_LENGTH}
            </span>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={sending || !isOnline || !text.trim()}
            >
              {!isOnline ? 'Offline' : sending ? 'Moderating…' : 'Send'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export default memo(ChatPanel);

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { MAX_ASK_HISTORY, boundedPrepend } from '../utils/matchState.js';
import {
  DEFAULT_MAX_QUESTION_LENGTH,
  createSpeechRecognitionSession,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
} from '../services/voiceService.js';

const MAX_QUESTION_LENGTH = DEFAULT_MAX_QUESTION_LENGTH;

function AskMatchPanel({ matchId, isOnline = true, onOpenAuth }) {
  const { token, isAuthenticated } = useAuth();
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [voiceNotice, setVoiceNotice] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [history, setHistory] = useState([]);

  const [recognitionSupported] = useState(() => isSpeechRecognitionSupported());
  const [synthesisSupported] = useState(() => isSpeechSynthesisSupported());
  const recognitionRef = useRef(null);

  const stopRecognition = useCallback(() => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }
    setIsListening(false);
  }, []);

  const cancelSpeech = useCallback(() => {
    stopSpeaking();
    setSpeakingId(null);
  }, []);

  // Stop voice recording and speech playback cleanly on unmount.
  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      stopSpeaking();
    };
  }, []);

  // Stop listening immediately if the browser goes offline.
  useEffect(() => {
    if (!isOnline && isListening) {
      stopRecognition();
      setVoiceNotice('Voice input stopped because you went offline.');
    }
  }, [isOnline, isListening, stopRecognition]);

  const handleToggleVoiceInput = () => {
    setError('');
    setVoiceNotice('');

    if (!isOnline) {
      setVoiceNotice('Voice input is unavailable while offline.');
      return;
    }
    if (!recognitionSupported) {
      setVoiceNotice(
        'Voice input is not supported in this browser. Please type your question.'
      );
      return;
    }

    if (isListening) {
      stopRecognition();
      return;
    }

    const session = createSpeechRecognitionSession({
      maxLength: MAX_QUESTION_LENGTH,
      onResult: (transcript) => {
        setQuestion(transcript);
      },
      onError: (_code, message) => {
        recognitionRef.current = null;
        setIsListening(false);
        if (message) {
          setVoiceNotice(message);
        }
      },
      onEnd: () => {
        recognitionRef.current = null;
        setIsListening(false);
      },
    });

    if (!session) {
      setVoiceNotice(
        'Voice input is not supported in this browser. Please type your question.'
      );
      return;
    }

    try {
      recognitionRef.current = session;
      setIsListening(true);
      session.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setVoiceNotice('Could not start voice recognition. Please try again.');
    }
  };

  const handleToggleSpeak = (item) => {
    if (!synthesisSupported) {
      setVoiceNotice('Voice playback is not supported in this browser.');
      return;
    }

    if (speakingId === item.id) {
      cancelSpeech();
      return;
    }

    setVoiceNotice('');
    const result = speakText({
      text: item.answer,
      onStart: () => setSpeakingId(item.id),
      onEnd: () => setSpeakingId((cur) => (cur === item.id ? null : cur)),
      onError: () => {
        setSpeakingId((cur) => (cur === item.id ? null : cur));
        setVoiceNotice('Unable to play the AI answer aloud.');
      },
    });

    if (!result.started) {
      setSpeakingId(null);
      setVoiceNotice('Voice playback is not available right now.');
    } else {
      setSpeakingId(item.id);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setVoiceNotice('');

    if (isListening) {
      stopRecognition();
    }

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
      setHistory((prev) =>
        boundedPrepend(
          prev,
          { id: `${Date.now()}`, question: trimmed, answer: data.answer },
          MAX_ASK_HISTORY
        )
      );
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
    <section
      id="match-ask-section"
      className="panel-card match-anchor-section"
      aria-labelledby="ask-heading"
    >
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
            <div className="ask-label-row">
              <label htmlFor="ask-input">Your question</label>
              <button
                type="button"
                className={`btn btn-ghost voice-btn voice-icon-btn ${isListening ? 'recording' : ''}`}
                onClick={handleToggleVoiceInput}
                disabled={loading || !isOnline || !recognitionSupported}
                aria-pressed={isListening}
                aria-label={isListening ? 'Stop voice recording' : 'Speak question'}
                title={
                  isListening
                    ? 'Stop voice recording'
                    : !recognitionSupported
                      ? 'Voice input unsupported in this browser'
                      : !isOnline
                        ? 'Voice input unavailable offline'
                        : 'Speak question'
                }
              >
                {isListening ? (
                  <svg
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <rect x="6" y="6" width="12" height="12" rx="2.5" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="2.5" width="6" height="11" rx="3" />
                    <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" />
                    <path d="M12 17v4.5" />
                    <path d="M8.5 21.5h7" />
                  </svg>
                )}
              </button>
            </div>
            <textarea
              id="ask-input"
              rows={2}
              maxLength={MAX_QUESTION_LENGTH}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={
                isListening
                  ? 'Listening… speak your question now'
                  : 'e.g. What is the score and how many extras have been bowled?'
              }
              disabled={loading || !isOnline}
            />
            <div className="ask-meta-row">
              <span className="muted small" role="status" aria-live="polite">
                {isListening
                  ? 'Recording… review transcription before submitting.'
                  : !recognitionSupported
                    ? 'Voice input unsupported in this browser.'
                    : 'Use mic to transcribe, then edit or submit.'}
              </span>
              <span className="muted small">
                {question.trim().length}/{MAX_QUESTION_LENGTH}
              </span>
            </div>
          </div>

          {voiceNotice && (
            <div className="alert alert-warning" role="status">
              {voiceNotice}
            </div>
          )}

          {error && (
            <div className="alert alert-warning" role="alert">
              {error}
            </div>
          )}

          {!isOnline && (
            <div className="alert alert-warning" role="status">
              Offline — Ask the Match and voice input are unavailable until you reconnect.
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
          {!synthesisSupported && (
            <p className="muted small" role="status">
              Voice playback is not supported in this browser.
            </p>
          )}
          {history.map((item) => {
            const isSpeaking = speakingId === item.id;
            return (
              <article key={item.id} className="qa-card">
                <div className="qa-header">
                  <p className="qa-q">{item.question}</p>
                  <button
                    type="button"
                    className={`btn btn-ghost btn-xs voice-btn ${isSpeaking ? 'speaking' : ''}`}
                    onClick={() => handleToggleSpeak(item)}
                    disabled={!synthesisSupported}
                    aria-pressed={isSpeaking}
                    aria-label={isSpeaking ? 'Stop reading answer' : 'Read answer aloud'}
                  >
                    {isSpeaking ? 'Stop' : 'Listen'}
                  </button>
                </div>
                <p className="qa-a">{item.answer}</p>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default memo(AskMatchPanel);

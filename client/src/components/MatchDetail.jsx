import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useMatchSocket } from '../hooks/useMatchSocket.js';
import {
  applyBallToMatch,
  getHighestSeq,
  mergeBallList,
  mergeChatList,
  mergeInitialBalls,
} from '../utils/matchState.js';
import Scoreboard from './Scoreboard.jsx';
import BallFeed from './BallFeed.jsx';
import PredictionsPanel from './PredictionsPanel.jsx';
import ChatPanel from './ChatPanel.jsx';
import AskMatchPanel from './AskMatchPanel.jsx';

const TABS = [
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask AI' },
];

export default function MatchDetail({ matchId, onBack, onOpenAuth }) {
  const { token, isAuthenticated, logout } = useAuth();
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [chats, setChats] = useState([]);
  const [commentaryMap, setCommentaryMap] = useState({});
  const [pendingCommentarySeqs, setPendingCommentarySeqs] = useState(() => new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('predict');
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0);

  const initialSeqRef = useRef(0);
  const pendingTimersRef = useRef(new Map());
  const prevOversRef = useRef(0);

  const clearPendingTimer = useCallback((seq) => {
    const timer = pendingTimersRef.current.get(seq);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingTimersRef.current.delete(seq);
    }
    setPendingCommentarySeqs((prev) => {
      if (!prev.has(seq)) return prev;
      const next = new Set(prev);
      next.delete(seq);
      return next;
    });
  }, []);

  const syncMatch = useCallback(async (signal) => {
    try {
      const data = await api.getMatch(matchId, { signal });
      if (data?.match) {
        setMatch(data.match);
        prevOversRef.current = data.match.scoreboard?.overs ?? 0;
      }
    } catch {
      // Background sync failure keeps current live state intact.
    }
  }, [matchId]);

  // Initial load of match details + persisted ball history.
  useEffect(() => {
    const controller = new AbortController();
    const timersMap = pendingTimersRef.current;

    setLoading(true);
    setError('');
    setMatch(null);
    setBalls([]);
    setChats([]);
    setCommentaryMap({});
    setPendingCommentarySeqs(new Set());
    initialSeqRef.current = 0;

    (async () => {
      try {
        const [matchData, ballsData] = await Promise.all([
          api.getMatch(matchId, { signal: controller.signal }),
          api.getMatchBalls(matchId, 0, { signal: controller.signal }),
        ]);

        if (controller.signal.aborted) return;

        const fetchedMatch = matchData?.match || null;
        const fetchedBalls = Array.isArray(ballsData?.balls) ? ballsData.balls : [];

        setMatch(fetchedMatch);
        prevOversRef.current = fetchedMatch?.scoreboard?.overs ?? 0;
        setBalls((prev) => {
          const merged = mergeInitialBalls(prev, fetchedBalls);
          initialSeqRef.current = getHighestSeq(merged);
          return merged;
        });
      } catch (err) {
        if (err?.name === 'AbortError') return;
        setError(err.message || 'Failed to load match details.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
      for (const t of timersMap.values()) {
        window.clearTimeout(t);
      }
      timersMap.clear();
    };
  }, [matchId]);

  const handleBall = useCallback(
    (ball) => {
      setBalls((prev) => {
        const alreadyHave = prev.some((b) => b.seq === ball.seq);
        if (!alreadyHave && ball.seq > initialSeqRef.current) {
          // Mark newly arriving live balls as commentary-pending briefly until AI responds.
          setPendingCommentarySeqs((cur) => {
            if (cur.has(ball.seq)) return cur;
            const next = new Set(cur);
            next.add(ball.seq);
            return next;
          });
          const timeoutId = window.setTimeout(() => {
            clearPendingTimer(ball.seq);
          }, 10_000);
          pendingTimersRef.current.set(ball.seq, timeoutId);
        }
        return mergeBallList(prev, ball);
      });

      setMatch((prev) => {
        if (!prev) return prev;
        const next = applyBallToMatch(prev, ball);
        const nextOvers = next.scoreboard?.overs ?? 0;
        const inningsChanged = ball.innings !== prev.currentInnings;
        const becameSettledState =
          next.status !== prev.status &&
          (next.status === 'innings_break' || next.status === 'completed');

        if (nextOvers > prevOversRef.current || becameSettledState) {
          prevOversRef.current = nextOvers;
          setLeaderboardRefreshKey((k) => k + 1);
        }

        if (inningsChanged || becameSettledState) {
          syncMatch();
        }
        return next;
      });
    },
    [clearPendingTimer, syncMatch]
  );

  const handleChat = useCallback((chat) => {
    setChats((prev) => mergeChatList(prev, chat));
  }, []);

  const handleCommentary = useCallback(
    (seq, commentary) => {
      setCommentaryMap((prev) => ({ ...prev, [seq]: commentary }));
      clearPendingTimer(seq);
    },
    [clearPendingTimer]
  );

  const handleWsAuthError = useCallback(() => {
    logout('Your session expired or became invalid. Please sign in again.');
    onOpenAuth('login');
  }, [logout, onOpenAuth]);

  const { status: wsStatus, reconnectAttempt } = useMatchSocket({
    matchId,
    token,
    enabled: Boolean(isAuthenticated && match && !loading),
    initialSince: initialSeqRef.current || match?.scoreboard?.lastSeq || 0,
    onBall: handleBall,
    onChat: handleChat,
    onCommentary: handleCommentary,
    onAuthError: handleWsAuthError,
  });

  if (loading) {
    return (
      <section className="page-container" aria-busy="true" aria-label="Loading match">
        <div className="scoreboard-card skeleton-card">
          <div className="skeleton skeleton-pill" />
          <div className="skeleton skeleton-line xl" />
          <div className="skeleton skeleton-line" />
        </div>
        <div className="detail-grid">
          <div className="panel-card skeleton-card">
            <div className="skeleton skeleton-line lg" />
            <div className="skeleton skeleton-line" />
            <div className="skeleton skeleton-line" />
          </div>
          <div className="panel-card skeleton-card">
            <div className="skeleton skeleton-line lg" />
            <div className="skeleton skeleton-line" />
          </div>
        </div>
      </section>
    );
  }

  if (error || !match) {
    return (
      <section className="page-container">
        <div className="empty-card" role="alert">
          <h1>Match unavailable</h1>
          <p className="muted">{error || 'The requested match could not be found.'}</p>
          <button type="button" className="btn btn-primary" onClick={onBack}>
            &larr; Back to Match Centre
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="page-container">
      <Scoreboard
        match={match}
        balls={balls}
        wsStatus={wsStatus}
        reconnectAttempt={reconnectAttempt}
        isAuthenticated={isAuthenticated}
        onOpenAuth={onOpenAuth}
      />

      <div className="detail-grid">
        <div className="detail-primary">
          <BallFeed
            balls={balls}
            commentaryMap={commentaryMap}
            pendingCommentarySeqs={pendingCommentarySeqs}
            loading={false}
          />
        </div>

        <aside className="detail-secondary" aria-label="Match interactions">
          <div className="side-tabs" role="tablist" aria-label="Interaction panels">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={activeTab === tab.id}
                aria-controls={`panel-${tab.id}`}
                className={`side-tab ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
                {tab.id === 'chat' && chats.length > 0 && (
                  <span className="tab-count">{chats.length}</span>
                )}
              </button>
            ))}
          </div>

          <div
            role="tabpanel"
            id={`panel-${activeTab}`}
            aria-labelledby={`tab-${activeTab}`}
          >
            {activeTab === 'predict' && (
              <PredictionsPanel
                match={match}
                refreshKey={leaderboardRefreshKey}
                onOpenAuth={onOpenAuth}
              />
            )}
            {activeTab === 'chat' && (
              <ChatPanel
                matchId={match.matchId}
                messages={chats}
                onOpenAuth={onOpenAuth}
              />
            )}
            {activeTab === 'ask' && (
              <AskMatchPanel
                matchId={match.matchId}
                onOpenAuth={onOpenAuth}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

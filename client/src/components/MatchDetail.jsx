import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';
import {
  loadCachedScorecard,
  saveCachedScorecard,
} from '../services/offlineCache.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useMatchSocket } from '../hooks/useMatchSocket.js';
import {
  applyBallToMatch,
  getHighestSeq,
  mergeBallList,
  mergeChatList,
  mergeInitialBalls,
  mergeInningsSummaries,
} from '../utils/matchState.js';
import Scoreboard from './Scoreboard.jsx';
import WicketAlertsButton from './WicketAlertsButton.jsx';
import InningsSummaryPanel from './InningsSummaryPanel.jsx';
import BallFeed from './BallFeed.jsx';
import PredictionsPanel from './PredictionsPanel.jsx';
import ChatPanel from './ChatPanel.jsx';
import AskMatchPanel from './AskMatchPanel.jsx';

const TABS = [
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask AI' },
];

export default function MatchDetail({ matchId, isOnline = true, onBack, onOpenAuth }) {
  const { token, isAuthenticated, logout } = useAuth();
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [chats, setChats] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [commentaryMap, setCommentaryMap] = useState({});
  const [pendingCommentarySeqs, setPendingCommentarySeqs] = useState(() => new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isStaleOffline, setIsStaleOffline] = useState(false);
  const [cachedAt, setCachedAt] = useState(null);
  const [activeTab, setActiveTab] = useState('predict');
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0);

  const initialSeqRef = useRef(0);
  const pendingTimersRef = useRef(new Map());
  const prevOversRef = useRef(0);
  const prevOnlineRef = useRef(isOnline);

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
        setIsStaleOffline(false);
        setCachedAt(Date.now());
        saveCachedScorecard(data.match);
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
    setIsStaleOffline(false);
    setCachedAt(null);
    setMatch(null);
    setBalls([]);
    setChats([]);
    setSummaries([]);
    setCommentaryMap({});
    setPendingCommentarySeqs(new Set());
    initialSeqRef.current = 0;

    if (!isOnline) {
      const cached = loadCachedScorecard(matchId);
      if (cached) {
        setMatch(cached.match);
        setCachedAt(cached.cachedAt);
        setIsStaleOffline(true);
        prevOversRef.current = cached.match.scoreboard?.overs ?? 0;
      } else {
        setError(
          'You are offline and no cached scorecard is available for this match yet.'
        );
      }
      setLoading(false);
      return () => {
        controller.abort();
        timersMap.clear();
      };
    }

    (async () => {
      try {
        const [matchData, ballsData, summariesData] = await Promise.all([
          api.getMatch(matchId, { signal: controller.signal }),
          api.getMatchBalls(matchId, 0, { signal: controller.signal }),
          api.getInningsSummaries(matchId, { signal: controller.signal }).catch(() => null),
        ]);

        if (controller.signal.aborted) return;

        const fetchedMatch = matchData?.match || null;
        const fetchedBalls = Array.isArray(ballsData?.balls) ? ballsData.balls : [];
        const fetchedSummaries = Array.isArray(summariesData?.summaries)
          ? summariesData.summaries
          : [];

        if (fetchedMatch) {
          saveCachedScorecard(fetchedMatch);
          setCachedAt(Date.now());
        }
        setMatch(fetchedMatch);
        setIsStaleOffline(false);
        prevOversRef.current = fetchedMatch?.scoreboard?.overs ?? 0;
        setSummaries((prev) => {
          let merged = prev;
          for (const item of fetchedSummaries) {
            merged = mergeInningsSummaries(merged, item);
          }
          return merged;
        });
        setBalls((prev) => {
          const merged = mergeInitialBalls(prev, fetchedBalls);
          initialSeqRef.current = getHighestSeq(merged);
          return merged;
        });
      } catch (err) {
        if (err?.name === 'AbortError') return;
        const cached = loadCachedScorecard(matchId);
        if (cached) {
          setMatch(cached.match);
          setCachedAt(cached.cachedAt);
          setIsStaleOffline(true);
          prevOversRef.current = cached.match.scoreboard?.overs ?? 0;
        } else {
          setError(err.message || 'Failed to load match details.');
        }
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
  }, [matchId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track offline/online transitions cleanly so displayed scorecards are never misrepresented as live.
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = isOnline;

    if (!isOnline && match) {
      setIsStaleOffline(true);
      return;
    }

    if (!wasOnline && isOnline) {
      const controller = new AbortController();
      (async () => {
        try {
          const [matchData, ballsData] = await Promise.all([
            api.getMatch(matchId, { signal: controller.signal }),
            api.getMatchBalls(matchId, initialSeqRef.current || 0, {
              signal: controller.signal,
            }),
          ]);
          if (controller.signal.aborted) return;
          if (matchData?.match) {
            setMatch(matchData.match);
            setCachedAt(Date.now());
            setIsStaleOffline(false);
            setError('');
            saveCachedScorecard(matchData.match);
            prevOversRef.current = matchData.match.scoreboard?.overs ?? 0;
          }
          if (Array.isArray(ballsData?.balls) && ballsData.balls.length > 0) {
            setBalls((prev) => {
              const merged = mergeInitialBalls(prev, ballsData.balls);
              initialSeqRef.current = getHighestSeq(merged);
              return merged;
            });
          }
        } catch {
          // Stay marked stale if reconnection failed.
        }
      })();
      return () => controller.abort();
    }
    return undefined;
  }, [isOnline, matchId]); // eslint-disable-line react-hooks/exhaustive-deps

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
        saveCachedScorecard(next);
        setCachedAt(Date.now());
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

  const handleInningsSummary = useCallback((summary) => {
    setSummaries((prev) => mergeInningsSummaries(prev, summary));
  }, []);

  const handleWsAuthError = useCallback(() => {
    logout('Your session expired or became invalid. Please sign in again.');
    onOpenAuth('login');
  }, [logout, onOpenAuth]);

  const { status: wsStatus, reconnectAttempt } = useMatchSocket({
    matchId,
    token,
    enabled: Boolean(isAuthenticated && match && !loading && isOnline),
    initialSince: initialSeqRef.current || match?.scoreboard?.lastSeq || 0,
    onBall: handleBall,
    onChat: handleChat,
    onCommentary: handleCommentary,
    onInningsSummary: handleInningsSummary,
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
          <h1>{isOnline ? 'Match unavailable' : 'Offline — no cached scorecard'}</h1>
          <p className="muted">
            {error ||
              (isOnline
                ? 'The requested match could not be found.'
                : 'Visit this match while online to save its scorecard for offline viewing.')}
          </p>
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
        isOnline={isOnline}
        isStaleOffline={isStaleOffline}
        cachedAt={cachedAt}
      />

      <div className="alerts-bar">
        <WicketAlertsButton
          matchId={match.matchId}
          token={token}
          isAuthenticated={isAuthenticated}
          isOnline={isOnline}
          onOpenAuth={onOpenAuth}
        />
      </div>

      <div className="detail-grid">
        <div className="detail-primary">
          <InningsSummaryPanel
            summaries={summaries}
            currentCycleStartSeq={match.cycleStartSeq ?? 0}
          />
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
                isOnline={isOnline}
                refreshKey={leaderboardRefreshKey}
                onOpenAuth={onOpenAuth}
              />
            )}
            {activeTab === 'chat' && (
              <ChatPanel
                matchId={match.matchId}
                messages={chats}
                isOnline={isOnline}
                onOpenAuth={onOpenAuth}
              />
            )}
            {activeTab === 'ask' && (
              <AskMatchPanel
                matchId={match.matchId}
                isOnline={isOnline}
                onOpenAuth={onOpenAuth}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

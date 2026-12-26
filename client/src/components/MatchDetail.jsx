import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';
import {
  loadCachedScorecard,
  saveCachedScorecard,
} from '../services/offlineCache.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useMatchSocket } from '../hooks/useMatchSocket.js';
import {
  INITIAL_BALLS_LIMIT,
  MAX_BALLS_IN_STATE,
  MAX_CHATS_IN_STATE,
  MAX_COMMENTARY_IN_STATE,
  MAX_SUMMARIES_IN_STATE,
  OLDER_BALLS_PAGE_SIZE,
  applyBallToMatch,
  applyOlderBallsResult,
  getHighestSeq,
  mergeBallList,
  mergeChatList,
  mergeInitialBalls,
  mergeInningsSummaries,
  pruneCommentaryMap,
  resolveBackwardPaginationState,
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

const MOBILE_QUICK_NAV_ITEMS = [
  { id: 'chat', label: 'Chat', sectionId: 'match-chat-section' },
  { id: 'predict', label: 'Predictions', sectionId: 'match-predictions-section' },
  { id: 'ask', label: 'Ask AI', sectionId: 'match-ask-section' },
];

function QuickNavIcon({ id }) {
  if (id === 'chat') {
    return (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  if (id === 'predict') {
    return (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5" />
        <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
      <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
    </svg>
  );
}

const CACHE_WRITE_THROTTLE_MS = 5000;

export default function MatchDetail({ matchId, isOnline = true, onBack, onOpenAuth }) {
  const { token, isAuthenticated, logout } = useAuth();
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [hasMoreBalls, setHasMoreBalls] = useState(false);
  const [nextBeforeSeq, setNextBeforeSeq] = useState(null);
  const [loadingOlderBalls, setLoadingOlderBalls] = useState(false);
  const [olderBallsError, setOlderBallsError] = useState('');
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
  const activeMatchIdRef = useRef(matchId);
  activeMatchIdRef.current = matchId;
  const olderBallsControllerRef = useRef(null);
  const paginationRef = useRef({ hasMore: false, nextBefore: null });
  const matchRef = useRef(null);
  const ballsRef = useRef([]);
  const lastCacheWriteAtRef = useRef(0);
  const pendingTimersRef = useRef(new Map());
  const prevOversRef = useRef(0);
  const prevOnlineRef = useRef(isOnline);

  const clearAllPendingTimers = useCallback((timersMap = pendingTimersRef.current) => {
    for (const timerId of timersMap.values()) {
      window.clearTimeout(timerId);
    }
    timersMap.clear();
  }, []);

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

  const writeScorecardCache = useCallback((nextMatch, force = false) => {
    if (!nextMatch) return;
    const now = Date.now();
    if (!force && now - lastCacheWriteAtRef.current < CACHE_WRITE_THROTTLE_MS) {
      return;
    }
    lastCacheWriteAtRef.current = now;
    saveCachedScorecard(nextMatch);
    setCachedAt(now);
  }, []);

  const syncMatch = useCallback(async (signal) => {
    try {
      const data = await api.getMatch(matchId, { signal });
      if (data?.match) {
        matchRef.current = data.match;
        setMatch(data.match);
        setIsStaleOffline(false);
        writeScorecardCache(data.match, true);
        prevOversRef.current = data.match.scoreboard?.overs ?? 0;
      }
    } catch {
      // Background sync failure keeps current live state intact.
    }
  }, [matchId, writeScorecardCache]);

  // Initial load of match details + latest bounded slice of persisted ball history.
  useEffect(() => {
    const controller = new AbortController();
    const timersMap = pendingTimersRef.current;

    olderBallsControllerRef.current?.abort();
    olderBallsControllerRef.current = null;

    setLoading(true);
    setError('');
    setIsStaleOffline(false);
    setCachedAt(null);
    matchRef.current = null;
    ballsRef.current = [];
    lastCacheWriteAtRef.current = 0;
    setMatch(null);
    setBalls([]);
    paginationRef.current = { hasMore: false, nextBefore: null };
    setHasMoreBalls(false);
    setNextBeforeSeq(null);
    setLoadingOlderBalls(false);
    setOlderBallsError('');
    setChats([]);
    setSummaries([]);
    setCommentaryMap({});
    setPendingCommentarySeqs(new Set());
    initialSeqRef.current = 0;
    clearAllPendingTimers(timersMap);

    if (!isOnline) {
      const cached = loadCachedScorecard(matchId);
      if (cached) {
        matchRef.current = cached.match;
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
        olderBallsControllerRef.current?.abort();
        olderBallsControllerRef.current = null;
        clearAllPendingTimers(timersMap);
      };
    }

    (async () => {
      try {
        const [matchData, ballsData, summariesData] = await Promise.all([
          api.getMatch(matchId, { signal: controller.signal }),
          api.getMatchBalls(matchId, 0, {
            limit: INITIAL_BALLS_LIMIT,
            cycleOnly: true,
            signal: controller.signal,
          }),
          api.getInningsSummaries(matchId, { signal: controller.signal }).catch(() => null),
        ]);

        if (controller.signal.aborted) return;

        const fetchedMatch = matchData?.match || null;
        const fetchedBalls = Array.isArray(ballsData?.balls) ? ballsData.balls : [];
        const fetchedSummaries = Array.isArray(summariesData?.summaries)
          ? summariesData.summaries
          : [];

        matchRef.current = fetchedMatch;
        if (fetchedMatch) {
          writeScorecardCache(fetchedMatch, true);
        }
        setMatch(fetchedMatch);
        setIsStaleOffline(false);
        prevOversRef.current = fetchedMatch?.scoreboard?.overs ?? 0;
        setSummaries((prev) => {
          let merged = prev;
          for (const item of fetchedSummaries) {
            merged = mergeInningsSummaries(merged, item, MAX_SUMMARIES_IN_STATE);
          }
          return merged;
        });

        const mergedBalls = mergeInitialBalls(
          ballsRef.current,
          fetchedBalls,
          MAX_BALLS_IN_STATE
        );
        ballsRef.current = mergedBalls;
        initialSeqRef.current = getHighestSeq(mergedBalls);
        setBalls(mergedBalls);
        const nextPagination = resolveBackwardPaginationState(
          paginationRef.current,
          ballsData,
          { mode: 'initial' }
        );
        paginationRef.current = nextPagination;
        setHasMoreBalls(nextPagination.hasMore);
        setNextBeforeSeq(nextPagination.nextBefore);
      } catch (err) {
        if (err?.name === 'AbortError') return;
        const cached = loadCachedScorecard(matchId);
        if (cached) {
          matchRef.current = cached.match;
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
      olderBallsControllerRef.current?.abort();
      olderBallsControllerRef.current = null;
      clearAllPendingTimers(timersMap);
    };
  }, [matchId, clearAllPendingTimers, writeScorecardCache]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track offline/online transitions cleanly so displayed scorecards are never misrepresented as live.
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = isOnline;

    if (!isOnline && matchRef.current) {
      setIsStaleOffline(true);
      return;
    }

    if (!wasOnline && isOnline) {
      const controller = new AbortController();
      (async () => {
        try {
          const catchupSince = initialSeqRef.current || 0;
          const [matchData, ballsData] = await Promise.all([
            api.getMatch(matchId, { signal: controller.signal }),
            api.getMatchBalls(matchId, catchupSince, {
              limit: INITIAL_BALLS_LIMIT,
              cycleOnly: true,
              signal: controller.signal,
            }),
          ]);
          if (controller.signal.aborted) return;
          if (matchData?.match) {
            matchRef.current = matchData.match;
            setMatch(matchData.match);
            writeScorecardCache(matchData.match, true);
            setIsStaleOffline(false);
            setError('');
            prevOversRef.current = matchData.match.scoreboard?.overs ?? 0;
          }
          if (Array.isArray(ballsData?.balls) && ballsData.balls.length > 0) {
            const merged = mergeInitialBalls(
              ballsRef.current,
              ballsData.balls,
              MAX_BALLS_IN_STATE
            );
            ballsRef.current = merged;
            initialSeqRef.current = getHighestSeq(merged);
            setBalls(merged);
            if (catchupSince === 0) {
              const nextPagination = resolveBackwardPaginationState(
                paginationRef.current,
                ballsData,
                { mode: 'initial' }
              );
              paginationRef.current = nextPagination;
              setHasMoreBalls(nextPagination.hasMore);
              setNextBeforeSeq(nextPagination.nextBefore);
            }
          }
        } catch {
          // Stay marked stale if reconnection failed.
        }
      })();
      return () => controller.abort();
    }
    return undefined;
  }, [isOnline, matchId, writeScorecardCache]);

  const handleLoadOlderBalls = useCallback(async () => {
    if (
      !isOnline ||
      loadingOlderBalls ||
      !hasMoreBalls ||
      !nextBeforeSeq ||
      ballsRef.current.length >= MAX_BALLS_IN_STATE
    ) {
      return;
    }

    const requestMatchId = matchId;
    olderBallsControllerRef.current?.abort();
    const controller = new AbortController();
    olderBallsControllerRef.current = controller;

    setLoadingOlderBalls(true);
    setOlderBallsError('');
    try {
      const data = await api.getMatchBalls(requestMatchId, 0, {
        before: nextBeforeSeq,
        limit: OLDER_BALLS_PAGE_SIZE,
        cycleOnly: true,
        signal: controller.signal,
      });
      const result = applyOlderBallsResult({
        requestMatchId,
        activeMatchId: activeMatchIdRef.current,
        aborted: controller.signal.aborted,
        currentBalls: ballsRef.current,
        currentPagination: paginationRef.current,
        data,
        maxItems: MAX_BALLS_IN_STATE,
      });
      if (!result.applied) {
        return;
      }
      if (result.balls !== ballsRef.current) {
        ballsRef.current = result.balls;
        setBalls(result.balls);
      }
      paginationRef.current = result.pagination;
      setHasMoreBalls(result.pagination.hasMore);
      setNextBeforeSeq(result.pagination.nextBefore);
    } catch (err) {
      if (
        err?.name === 'AbortError' ||
        controller.signal.aborted ||
        activeMatchIdRef.current !== requestMatchId
      ) {
        return;
      }
      setOlderBallsError(err.message || 'Could not load older deliveries.');
    } finally {
      if (olderBallsControllerRef.current === controller) {
        olderBallsControllerRef.current = null;
      }
      if (
        !controller.signal.aborted &&
        activeMatchIdRef.current === requestMatchId
      ) {
        setLoadingOlderBalls(false);
      }
    }
  }, [isOnline, loadingOlderBalls, hasMoreBalls, nextBeforeSeq, matchId]);

  const handleBall = useCallback(
    (ball) => {
      if (!ball || !Number.isInteger(ball.seq)) return;

      const currentBalls = ballsRef.current;
      const mergedBalls = mergeBallList(currentBalls, ball, MAX_BALLS_IN_STATE);
      const isNewBall = mergedBalls !== currentBalls;

      if (isNewBall) {
        ballsRef.current = mergedBalls;
        setBalls(mergedBalls);

        // Side effects live outside React state updaters so StrictMode never leaks timers.
        if (ball.seq > initialSeqRef.current) {
          setPendingCommentarySeqs((cur) => {
            if (cur.has(ball.seq)) return cur;
            const next = new Set(cur);
            next.add(ball.seq);
            return next;
          });
          const existingTimer = pendingTimersRef.current.get(ball.seq);
          if (existingTimer !== undefined) {
            window.clearTimeout(existingTimer);
          }
          const timeoutId = window.setTimeout(() => {
            clearPendingTimer(ball.seq);
          }, 10_000);
          pendingTimersRef.current.set(ball.seq, timeoutId);
        }
      }

      const prevMatch = matchRef.current;
      if (prevMatch) {
        const nextMatch = applyBallToMatch(prevMatch, ball);
        if (nextMatch !== prevMatch) {
          matchRef.current = nextMatch;
          setMatch(nextMatch);

          const nextOvers = nextMatch.scoreboard?.overs ?? 0;
          const overAdvanced = nextOvers > prevOversRef.current;
          const inningsChanged = ball.innings !== prevMatch.currentInnings;
          const becameSettledState =
            nextMatch.status !== prevMatch.status &&
            (nextMatch.status === 'innings_break' || nextMatch.status === 'completed');

          if (overAdvanced || becameSettledState) {
            prevOversRef.current = nextOvers;
            setLeaderboardRefreshKey((k) => k + 1);
          }

          if (inningsChanged || becameSettledState) {
            syncMatch();
          }

          writeScorecardCache(
            nextMatch,
            overAdvanced || inningsChanged || becameSettledState
          );
        }
      }
    },
    [clearPendingTimer, syncMatch, writeScorecardCache]
  );

  const handleChat = useCallback((chat) => {
    setChats((prev) => mergeChatList(prev, chat, MAX_CHATS_IN_STATE));
  }, []);

  const handleCommentary = useCallback(
    (seq, commentary) => {
      setCommentaryMap((prev) =>
        pruneCommentaryMap({ ...prev, [seq]: commentary }, MAX_COMMENTARY_IN_STATE)
      );
      clearPendingTimer(seq);
    },
    [clearPendingTimer]
  );

  const handleInningsSummary = useCallback((summary) => {
    setSummaries((prev) =>
      mergeInningsSummaries(prev, summary, MAX_SUMMARIES_IN_STATE)
    );
  }, []);

  const handleWsAuthError = useCallback(() => {
    logout('Your session expired or became invalid. Please sign in again.');
    onOpenAuth('login');
  }, [logout, onOpenAuth]);

  const handleQuickNavClick = useCallback((tabId, sectionId) => {
    setActiveTab(tabId);
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    window.requestAnimationFrame(() => {
      const target =
        document.getElementById(sectionId) ||
        document.getElementById('match-interactions');
      if (!target) return;
      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      });
    });
  }, []);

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

      <nav className="mobile-quick-nav" aria-label="Quick match navigation">
        {MOBILE_QUICK_NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`quick-nav-btn quick-nav-${item.id} ${isActive ? 'active' : ''}`}
              aria-current={isActive ? 'true' : undefined}
              onClick={() => handleQuickNavClick(item.id, item.sectionId)}
            >
              <QuickNavIcon id={item.id} />
              <span>{item.label}</span>
              {item.id === 'chat' && chats.length > 0 && (
                <span className="quick-nav-badge" aria-label={`${chats.length} messages`}>
                  {chats.length > 99 ? '99+' : chats.length}
                </span>
              )}
            </button>
          );
        })}
      </nav>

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
            hasMore={hasMoreBalls}
            loadingOlder={loadingOlderBalls}
            olderError={olderBallsError}
            isOnline={isOnline}
            atMemoryCap={balls.length >= MAX_BALLS_IN_STATE}
            onLoadOlder={handleLoadOlderBalls}
          />
        </div>

        <aside
          id="match-interactions"
          className="detail-secondary match-anchor-section"
          aria-label="Match interactions"
        >
          <div className="side-tabs" role="tablist" aria-label="Interaction panels">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={activeTab === tab.id}
                aria-controls={`panel-${tab.id}`}
                className={`side-tab side-tab-${tab.id} ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                <QuickNavIcon id={tab.id} />
                <span>{tab.label}</span>
                {tab.id === 'chat' && chats.length > 0 && (
                  <span className="tab-count">{chats.length > 99 ? '99+' : chats.length}</span>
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

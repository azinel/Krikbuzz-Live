import { useEffect, useRef, useState } from 'react';
import { buildWebSocketUrl } from '../services/api.js';
import { isJwtExpired } from '../utils/matchState.js';

const BASE_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 10_000;

export function useMatchSocket({
  matchId,
  token,
  enabled,
  initialSince = 0,
  onBall,
  onChat,
  onCommentary,
  onInningsSummary,
  onAuthError,
}) {
  const [status, setStatus] = useState(enabled ? 'connecting' : 'idle');
  const [reconnectAttempt, setReconnectAttempt] = useState(0);

  const lastSeqRef = useRef(initialSince);
  const callbacksRef = useRef({
    onBall,
    onChat,
    onCommentary,
    onInningsSummary,
    onAuthError,
  });
  callbacksRef.current = {
    onBall,
    onChat,
    onCommentary,
    onInningsSummary,
    onAuthError,
  };

  useEffect(() => {
    if (initialSince > lastSeqRef.current) {
      lastSeqRef.current = initialSince;
    }
  }, [initialSince]);

  useEffect(() => {
    lastSeqRef.current = initialSince;
  }, [matchId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled || !matchId || !token) {
      setStatus('idle');
      setReconnectAttempt(0);
      return undefined;
    }

    let cancelled = false;
    let socket = null;
    let reconnectTimer = null;
    let attempt = 0;
    let openedOnce = false;

    const connect = () => {
      if (cancelled) return;
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const wsUrl = buildWebSocketUrl(matchId, lastSeqRef.current, token);
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      socket.onopen = () => {
        if (cancelled) {
          socket.close();
          return;
        }
        openedOnce = true;
        attempt = 0;
        setReconnectAttempt(0);
        setStatus('connected');
      };

      socket.onmessage = (event) => {
        if (cancelled) return;
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }

        if (data?.type === 'ball' && data.ball && Number.isInteger(data.seq)) {
          if (data.seq > lastSeqRef.current) {
            lastSeqRef.current = data.seq;
          }
          callbacksRef.current.onBall?.(data.ball);
        } else if (data?.type === 'chat' && data.chat) {
          callbacksRef.current.onChat?.(data.chat);
        } else if (
          data?.type === 'commentary' &&
          Number.isInteger(data.seq) &&
          typeof data.commentary === 'string'
        ) {
          callbacksRef.current.onCommentary?.(data.seq, data.commentary);
        } else if (
          data?.type === 'innings_summary' &&
          data.summary &&
          typeof data.summary === 'object'
        ) {
          callbacksRef.current.onInningsSummary?.(data.summary);
        }
      };

      socket.onclose = (event) => {
        if (cancelled) return;

        // Note: browsers hide HTTP 401 upgrade status codes as close code 1006.
        if (event.code === 1008 || (!openedOnce && isJwtExpired(token))) {
          setStatus('disconnected');
          callbacksRef.current.onAuthError?.();
          return;
        }
        if (!openedOnce && attempt >= 2) {
          setStatus('disconnected');
        }
        scheduleReconnect();
      };

      socket.onerror = () => {
        // Error is followed by onclose; handled there cleanly without noisy logs.
      };
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      attempt += 1;
      setReconnectAttempt(attempt);
      setStatus('reconnecting');
      const delay = Math.min(
        MAX_RECONNECT_DELAY_MS,
        BASE_RECONNECT_DELAY_MS * 2 ** Math.min(attempt - 1, 4)
      );
      reconnectTimer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        if (
          socket.readyState === WebSocket.OPEN ||
          socket.readyState === WebSocket.CONNECTING
        ) {
          socket.close();
        }
      }
    };
  }, [enabled, matchId, token]);

  return { status, reconnectAttempt };
}

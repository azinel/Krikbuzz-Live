const API_BASE = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(status, message, details = null, retryAfter = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

let unauthorizedHandler = null;

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

async function request(path, { method = 'GET', body, token, signal } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      0,
      'Unable to reach the server. Please check your connection and try again.'
    );
  }

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const message =
      data?.error?.message || `Request failed with status ${response.status}`;
    const details = data?.error?.details || null;
    const retryAfterRaw = response.headers.get('retry-after');
    const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : null;

    if (response.status === 401 && token && unauthorizedHandler) {
      unauthorizedHandler();
    }

    throw new ApiError(
      response.status,
      message,
      details,
      Number.isFinite(retryAfter) ? retryAfter : null
    );
  }

  return data;
}

export function buildWebSocketUrl(matchId, since = 0, token = '') {
  const configured = (import.meta.env?.VITE_WS_URL || '').replace(/\/$/, '');
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = configured || `${protocol}//${window.location.host}`;
  const params = new URLSearchParams({
    matchId: String(matchId),
    since: String(Math.max(0, since || 0)),
  });
  if (token) {
    params.set('token', token);
  }
  return `${base}/ws?${params.toString()}`;
}

export const api = {
  signup({ name, email, password }) {
    return request('/api/auth/signup', {
      method: 'POST',
      body: { name, email, password },
    });
  },
  login({ email, password }) {
    return request('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
  },
  getMatches({ page = 1, limit = 20, signal } = {}) {
    return request(`/api/matches?page=${page}&limit=${limit}`, { signal });
  },
  getMatch(matchId, { signal } = {}) {
    return request(`/api/matches/${encodeURIComponent(matchId)}`, { signal });
  },
  getMatchBalls(matchId, since = 0, { before, limit, cycleOnly, signal } = {}) {
    const params = new URLSearchParams({
      since: String(Math.max(0, since || 0)),
    });
    if (before !== undefined && before !== null) {
      params.set('before', String(before));
    }
    if (limit !== undefined && limit !== null) {
      params.set('limit', String(limit));
    }
    if (cycleOnly !== undefined && cycleOnly !== null) {
      params.set('cycleOnly', String(cycleOnly));
    }
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/balls?${params.toString()}`,
      { signal }
    );
  },
  getInningsSummaries(matchId, { cycleStartSeq, limit = 10, signal } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cycleStartSeq !== undefined && cycleStartSeq !== null) {
      params.set('cycleStartSeq', String(cycleStartSeq));
    }
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/summaries?${params.toString()}`,
      { signal }
    );
  },
  getLeaderboard(matchId, { page = 1, limit = 20, signal } = {}) {
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard?page=${page}&limit=${limit}`,
      { signal }
    );
  },
  submitPrediction(matchId, { innings, over, bucket }, token) {
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        body: { innings, over, bucket },
        token,
      }
    );
  },
  sendChatMessage(matchId, text, token) {
    return request(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
      method: 'POST',
      body: { text },
      token,
    });
  },
  askMatch(matchId, question, token) {
    return request(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: { question },
      token,
    });
  },
  getVapidPublicKey({ signal } = {}) {
    return request('/api/push/vapid-public-key', { signal });
  },
  getPushStatus(matchId, token, { signal } = {}) {
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/push/status`,
      { token, signal }
    );
  },
  subscribePush(matchId, subscription, token) {
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/push/subscribe`,
      {
        method: 'POST',
        body: { subscription },
        token,
      }
    );
  },
  unsubscribePush(matchId, endpoint, token) {
    return request(
      `/api/matches/${encodeURIComponent(matchId)}/push/subscribe`,
      {
        method: 'DELETE',
        body: { endpoint },
        token,
      }
    );
  },
};

import { isJwtExpired } from '../utils/matchState.js';

const STORAGE_KEY = 'krikbuzz_live_auth';

export function loadStoredAuth() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      !parsed.user ||
      typeof parsed.user.id !== 'string'
    ) {
      window.localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    if (isJwtExpired(parsed.token)) {
      window.localStorage.removeItem(STORAGE_KEY);
      return { expired: true };
    }
    return { token: parsed.token, user: parsed.user, expired: false };
  } catch {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage access errors in restricted browsers.
    }
    return null;
  }
}

export function saveStoredAuth(token, user) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token, user }));
  } catch {
    // Ignore quota/storage errors.
  }
}

export function clearStoredAuth() {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

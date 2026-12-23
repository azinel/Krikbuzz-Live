import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { api, setUnauthorizedHandler } from '../services/api.js';
import {
  clearStoredAuth,
  loadStoredAuth,
  saveStoredAuth,
} from '../services/authStorage.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [authState, setAuthState] = useState(() => {
    const stored = loadStoredAuth();
    if (!stored) return { token: null, user: null, notice: '' };
    if (stored.expired) {
      return {
        token: null,
        user: null,
        notice: 'Your session expired. Please sign in again.',
      };
    }
    return { token: stored.token, user: stored.user, notice: '' };
  });

  const logout = useCallback((notice = '') => {
    clearStoredAuth();
    setAuthState({ token: null, user: null, notice });
  }, []);

  const clearNotice = useCallback(() => {
    setAuthState((prev) => (prev.notice ? { ...prev, notice: '' } : prev));
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      logout('Your session expired or became invalid. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  const login = useCallback(async ({ email, password }) => {
    const data = await api.login({ email, password });
    saveStoredAuth(data.token, data.user);
    setAuthState({ token: data.token, user: data.user, notice: '' });
    return data.user;
  }, []);

  const signup = useCallback(async ({ name, email, password }) => {
    const data = await api.signup({ name, email, password });
    saveStoredAuth(data.token, data.user);
    setAuthState({ token: data.token, user: data.user, notice: '' });
    return data.user;
  }, []);

  const value = useMemo(
    () => ({
      token: authState.token,
      user: authState.user,
      isAuthenticated: Boolean(authState.token && authState.user),
      sessionNotice: authState.notice,
      login,
      signup,
      logout,
      clearNotice,
    }),
    [authState, login, signup, logout, clearNotice]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

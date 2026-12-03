import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';

const API_BASE = process.env.REACT_APP_API_URL ? `${process.env.REACT_APP_API_URL}/api` : '/api';
const GOOGLE_CLIENT_ID = (process.env.REACT_APP_GOOGLE_CLIENT_ID || '').trim();

// Guest usage limit
const GUEST_USAGE_LIMIT = 1;
const GUEST_USAGE_KEY = 'guest_prompts_used';

// OAuth redirect sessionStorage keys
const OAUTH_STATE_KEY = 'ucg_oauth_state';
const OAUTH_NONCE_KEY = 'ucg_oauth_nonce';
const OAUTH_RETURN_KEY = 'ucg_oauth_return_to';

const generateRandomString = (byteLength = 16) => {
  const bytes = new Uint8Array(byteLength);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
};

const decodeJwtPayload = (token) => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
};

// Module-level promise to stay safe under React 18 StrictMode double-mount
let pendingOAuthRedirectPromise = null;

// Create Auth Context
const AuthContext = createContext(null);

// Auth Provider Component
export const AuthProvider = ({ children }) => {
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem('auth_token'));
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [guestUsage, setGuestUsage] = useState(() => {
    return parseInt(localStorage.getItem(GUEST_USAGE_KEY) || '0', 10);
  });

  // Guest usage tracking functions
  const getGuestUsageCount = () => {
    return parseInt(localStorage.getItem(GUEST_USAGE_KEY) || '0', 10);
  };

  const incrementGuestUsage = () => {
    const newCount = getGuestUsageCount() + 1;
    localStorage.setItem(GUEST_USAGE_KEY, newCount.toString());
    setGuestUsage(newCount);
    return newCount;
  };

  const hasReachedGuestLimit = () => {
    return getGuestUsageCount() >= GUEST_USAGE_LIMIT;
  };

  const resetGuestUsage = useCallback(() => {
    localStorage.removeItem(GUEST_USAGE_KEY);
    setGuestUsage(0);
  }, []);

  // Google Sign-In handler (exchanges Google ID token for app JWT)
  const signInWithGoogle = useCallback(async (googleCredential) => {
    try {
      const response = await axios.post(`${API_BASE}/auth/google`, {
        credential: googleCredential
      });

      const { access_token, user: userData } = response.data;

      // Save token
      localStorage.setItem('auth_token', access_token);
      setToken(access_token);
      setUser(userData);
      setAuthError('');

      // Reset guest usage on successful login
      resetGuestUsage();

      return { success: true, user: userData, access_token };
    } catch (error) {
      console.error('Google sign-in error:', error);
      const errorMsg = error.response?.data?.detail || 'Sign-in failed';
      return {
        success: false,
        error: errorMsg
      };
    }
  }, [resetGuestUsage]);

  // Initiate full-page Google OAuth2 redirect (bypasses browser popup blockers)
  const startGoogleRedirectSignIn = useCallback((returnToPath) => {
    if (!GOOGLE_CLIENT_ID) {
      setAuthError('Google Client ID is not configured.');
      return;
    }

    const state = generateRandomString(16);
    const nonce = generateRandomString(16);
    const fallbackPath = window.location.pathname === '/login'
      ? '/chat'
      : `${window.location.pathname}${window.location.search}`;
    const returnTo = returnToPath || fallbackPath;

    sessionStorage.setItem(OAUTH_STATE_KEY, state);
    sessionStorage.setItem(OAUTH_NONCE_KEY, nonce);
    sessionStorage.setItem(OAUTH_RETURN_KEY, returnTo);

    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: window.location.origin,
      response_type: 'id_token',
      scope: 'openid email profile',
      nonce,
      state,
      prompt: 'select_account',
    });

    window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  }, []);

  // Check if returning from OAuth redirect OR already logged in on mount
  useEffect(() => {
    let active = true;

    const initAuth = async () => {
      const hash = window.location.hash;
      const hasOAuthHash = hash && (hash.includes('id_token=') || hash.includes('error='));

      if (hasOAuthHash && !pendingOAuthRedirectPromise) {
        const hashParams = new URLSearchParams(hash.substring(1));
        const idToken = hashParams.get('id_token');
        const returnedState = hashParams.get('state');
        const oauthError = hashParams.get('error');
        const oauthErrorDesc = hashParams.get('error_description');

        const expectedState = sessionStorage.getItem(OAUTH_STATE_KEY);
        const expectedNonce = sessionStorage.getItem(OAUTH_NONCE_KEY);
        const returnTo = sessionStorage.getItem(OAUTH_RETURN_KEY) || '/chat';

        sessionStorage.removeItem(OAUTH_STATE_KEY);
        sessionStorage.removeItem(OAUTH_NONCE_KEY);
        sessionStorage.removeItem(OAUTH_RETURN_KEY);

        // Clean sensitive hash fragment from URL immediately
        window.history.replaceState(null, '', window.location.pathname + window.location.search);

        pendingOAuthRedirectPromise = (async () => {
          if (oauthError) {
            return {
              handled: true,
              success: false,
              error: oauthErrorDesc || `Google sign-in failed (${oauthError})`,
              returnTo: '/login'
            };
          }

          if (!expectedState || returnedState !== expectedState) {
            return {
              handled: true,
              success: false,
              error: 'Invalid OAuth state. Please try signing in again.',
              returnTo: '/login'
            };
          }

          if (!idToken) {
            return {
              handled: true,
              success: false,
              error: 'No credential received from Google.',
              returnTo: '/login'
            };
          }

          const payload = decodeJwtPayload(idToken);
          if (!payload || !expectedNonce || payload.nonce !== expectedNonce) {
            return {
              handled: true,
              success: false,
              error: 'Invalid OAuth nonce. Please try signing in again.',
              returnTo: '/login'
            };
          }

          const result = await signInWithGoogle(idToken);
          return {
            handled: true,
            ...result,
            returnTo
          };
        })();
      }

      if (pendingOAuthRedirectPromise) {
        try {
          const outcome = await pendingOAuthRedirectPromise;
          if (!active) return;

          if (outcome.success) {
            setLoading(false);
            navigate(outcome.returnTo || '/chat', { replace: true });
          } else {
            setAuthError(outcome.error || 'Google sign-in failed');
            setLoading(false);
            navigate('/login', { replace: true });
          }
        } finally {
          setTimeout(() => {
            pendingOAuthRedirectPromise = null;
          }, 0);
        }
        return;
      }

      // Standard session restore from localStorage
      const savedToken = localStorage.getItem('auth_token');
      if (savedToken) {
        try {
          const response = await axios.get(`${API_BASE}/auth/me`, {
            headers: { Authorization: `Bearer ${savedToken}` }
          });
          if (active) {
            setUser(response.data);
            setToken(savedToken);
          }
        } catch (error) {
          localStorage.removeItem('auth_token');
          if (active) {
            setToken(null);
            setUser(null);
          }
        }
      }

      if (active) {
        setLoading(false);
      }
    };

    initAuth();

    return () => {
      active = false;
    };
  }, [navigate, signInWithGoogle]);

  // Logout handler
  const logout = useCallback(() => {
    localStorage.removeItem('auth_token');
    setToken(null);
    setUser(null);
  }, []);

  // Get auth header for API calls
  const getAuthHeader = useCallback(() => {
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [token]);

  // Authenticated axios instance
  const authAxios = useMemo(() => axios.create({
    baseURL: API_BASE,
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  }), [token]);

  const value = {
    user,
    token,
    loading,
    authError,
    clearAuthError: () => setAuthError(''),
    isAuthenticated: !!user,
    signInWithGoogle,
    startGoogleRedirectSignIn,
    logout,
    getAuthHeader,
    authAxios,
    // Guest usage tracking
    guestUsage,
    getGuestUsageCount,
    incrementGuestUsage,
    hasReachedGuestLimit,
    resetGuestUsage
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

// Custom hook to use auth
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export default AuthContext;

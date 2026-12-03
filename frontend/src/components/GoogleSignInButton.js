import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import './GoogleSignInButton.css';

// Your Google Client ID - loaded from environment
const GOOGLE_CLIENT_ID = (process.env.REACT_APP_GOOGLE_CLIENT_ID || '').trim();
const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

const GoogleLogo = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
    />
  </svg>
);

const GoogleSignInButton = ({ onSuccess, onError, text = 'signin_with', redirectTo }) => {
  const buttonRef = useRef(null);
  const { signInWithGoogle, startGoogleRedirectSignIn } = useAuth();
  const [gsiFailed, setGsiFailed] = useState(false);

  const handlersRef = useRef({ onSuccess, onError, signInWithGoogle });
  handlersRef.current = { onSuccess, onError, signInWithGoogle };

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return;

    let cancelled = false;

    const initializeAndRender = () => {
      if (cancelled || !window.google?.accounts?.id || !buttonRef.current) return;

      try {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: async (response) => {
            if (response?.credential) {
              const result = await handlersRef.current.signInWithGoogle(response.credential);
              if (result.success) {
                handlersRef.current.onSuccess?.(result.user);
              } else {
                handlersRef.current.onError?.(result.error);
              }
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true,
          use_fedcm_for_button: true,
        });

        buttonRef.current.innerHTML = '';
        window.google.accounts.id.renderButton(buttonRef.current, {
          theme: 'filled_blue',
          size: 'large',
          type: 'standard',
          text,
          shape: 'rectangular',
          logo_alignment: 'left',
          width: 280,
        });
      } catch (err) {
        console.warn('Google Identity Services init failed:', err);
        setGsiFailed(true);
      }
    };

    if (window.google?.accounts?.id) {
      initializeAndRender();
      return () => {
        cancelled = true;
      };
    }

    let script = document.querySelector(`script[src="${GIS_SCRIPT_SRC}"]`);
    const onLoad = () => initializeAndRender();
    const onErr = () => {
      if (!cancelled) setGsiFailed(true);
    };

    if (!script) {
      script = document.createElement('script');
      script.src = GIS_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      document.body.appendChild(script);
    }

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onErr);

    return () => {
      cancelled = true;
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onErr);
    };
  }, [text]);

  return (
    <div className="google-signin-container">
      {!gsiFailed && <div ref={buttonRef} id="google-signin-button"></div>}

      {GOOGLE_CLIENT_ID && (
        <button
          type="button"
          className={`google-redirect-btn ${gsiFailed ? 'primary' : ''}`}
          onClick={() => startGoogleRedirectSignIn(redirectTo)}
        >
          <GoogleLogo />
          <span>{gsiFailed ? 'Continue with Google' : 'Popup blocked? Sign in via redirect'}</span>
        </button>
      )}

      {!GOOGLE_CLIENT_ID && (
        <p className="google-signin-warning">
          ⚠️ Google Client ID not configured. Add REACT_APP_GOOGLE_CLIENT_ID to your .env file.
        </p>
      )}
    </div>
  );
};

export default GoogleSignInButton;

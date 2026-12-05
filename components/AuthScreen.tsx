import React, { useState } from 'react';
import { FirebaseError } from 'firebase/app';
import { isFirebaseConfigured, signInWithGoogle } from '../services/firebase';
import { LogoIcon, LoadingSpinner } from './icons';

interface AuthScreenProps {
  isCheckingAuth?: boolean;
  externalError?: string | null;
}

function getFriendlyAuthError(err: unknown): string {
  if (err instanceof FirebaseError) {
    switch (err.code) {
      case 'auth/popup-closed-by-user':
        return 'Sign-in was cancelled. Please select your Google account to continue.';
      case 'auth/cancelled-popup-request':
        return 'A sign-in window is already open. Please complete sign-in there.';
      case 'auth/popup-blocked':
        return 'Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.';
      case 'auth/network-request-failed':
        return 'Network error while connecting to Google. Please check your internet connection and try again.';
      case 'auth/unauthorized-domain': {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        return `Domain "${host}" is not authorized in Firebase Authentication. Open Firebase Console → Authentication → Settings → Authorized domains and add "${host}".`;
      }
      case 'auth/account-exists-with-different-credential':
        return 'An account already exists with this email using a different sign-in method.';
      default:
        return err.message || 'Unable to sign in with Google right now. Please try again.';
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Unable to sign in with Google right now. Please try again.';
}

const AuthScreen: React.FC<AuthScreenProps> = ({ isCheckingAuth = false, externalError = null }) => {
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    if (isLoggingIn || isCheckingAuth || !isFirebaseConfigured) return;
    setIsLoggingIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      console.error('Google sign-in failed:', err);
      setAuthError(getFriendlyAuthError(err));
      setIsLoggingIn(false);
    }
  };

  const displayError =
    authError ||
    externalError ||
    (!isFirebaseConfigured
      ? 'Firebase is not configured yet. Add your VITE_FIREBASE_* variables to .env.local (or Vercel Environment Variables) — see README.md for setup steps.'
      : null);
  const busy = isLoggingIn || isCheckingAuth;

  return (
    <div className="h-full w-full bg-brand-bg flex items-center justify-center p-6">
      <div className="max-w-md w-full space-y-8 animate-fade-in-scale">
        <div className="text-center space-y-4">
          <div className="flex justify-center">
            <div className="w-20 h-20 bg-white rounded-3xl shadow-xl flex items-center justify-center">
              <LogoIcon className="w-12 h-12 text-brand-text-dark" />
            </div>
          </div>
          <h1 className="text-4xl font-extrabold text-brand-text-dark tracking-tight">Coach.AI</h1>
          <p className="text-brand-text-light text-lg">Your personal career architect.</p>
        </div>

        <div className="bg-white rounded-[2.5rem] p-10 shadow-2xl shadow-black/5 border border-white space-y-6">
          <div className="space-y-2 text-center">
            <h2 className="text-2xl font-bold text-brand-text-dark">Welcome Back</h2>
            <p className="text-brand-text-light text-sm">
              Sign in with your Google account to save your mock interviews and track progress across devices.
            </p>
          </div>

          {displayError && (
            <div
              role="alert"
              className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium text-center leading-relaxed"
            >
              {displayError}
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={busy || !isFirebaseConfigured}
            className="w-full flex items-center justify-center gap-3 bg-white border-2 border-gray-200 hover:border-gray-300 hover:bg-gray-50 p-4 rounded-2xl transition-all duration-200 active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed shadow-sm"
          >
            {busy ? (
              <div className="flex items-center gap-3">
                <LoadingSpinner className="w-5 h-5 text-brand-accent-green" />
                <span className="font-bold text-brand-text-dark text-sm">
                  {isCheckingAuth ? 'Checking session...' : 'Signing in with Google...'}
                </span>
              </div>
            ) : (
              <>
                <svg className="w-6 h-6 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24s.92 7.54 2.56 10.78l7.97-6.19z"/>
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                </svg>
                <span className="font-bold text-brand-text-dark">Continue with Google</span>
              </>
            )}
          </button>

          <p className="text-center text-[10px] text-gray-400 uppercase tracking-widest font-bold">
            Secured by Google Authentication
          </p>
        </div>
      </div>
    </div>
  );
};

export default AuthScreen;

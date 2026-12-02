import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AtSign,
  Check,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  KeyRound,
  LogIn,
  LogOut,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  formatDisplayHandle,
  normalizeUsername,
  resolveAuthIdentifier,
  User,
  UsernameAvailabilityResult,
  validateUsernameFormat,
} from '../lib/projectsService';

interface AuthModalProps {
  isOpen: boolean;
  initialTab?: 'login' | 'signup';
  featureNotice?: string | null;
  user: User | null;
  studioDisplayName: string;
  studioUsername: string;
  savedProjectsCount: number;
  authLoading: boolean;
  onUsernameSignIn: (identifier: string, password: string) => Promise<void>;
  onUsernameSignUp: (input: {
    username: string;
    password: string;
    displayName?: string;
  }) => Promise<void>;
  onCheckUsername: (username: string) => Promise<UsernameAvailabilityResult>;
  onUpdateDisplayName: (newName: string) => Promise<void>;
  onSignOut: () => Promise<void>;
  onClose: () => void;
}

function mapAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (!raw) return 'Authentication failed. Please try again.';
  if (raw.includes('Failed to fetch') || raw.includes('NetworkError')) {
    return 'Unable to reach the studio server. Check your connection and try again.';
  }
  return raw;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  initialTab = 'login',
  featureNotice = null,
  user,
  studioDisplayName,
  studioUsername,
  savedProjectsCount,
  authLoading,
  onUsernameSignIn,
  onUsernameSignUp,
  onCheckUsername,
  onUpdateDisplayName,
  onSignOut,
  onClose,
}) => {
  const [tab, setTab] = useState<'login' | 'signup'>(initialTab);

  // Login / Signup Form States
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [signupUsername, setSignupUsername] = useState('');
  const [creatorName, setCreatorName] = useState('');

  // Profile Edit State
  const [editName, setEditName] = useState(studioDisplayName);

  // Live Username Availability State
  const [checkingHandle, setCheckingHandle] = useState(false);
  const [handleCheck, setHandleCheck] = useState<UsernameAvailabilityResult | null>(null);

  // Action Statuses
  const [submitting, setSubmitting] = useState(false);
  const [savedProfileMsg, setSavedProfileMsg] = useState(false);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setErrorMsg(null);
      setInfoMsg(null);
      setSavedProfileMsg(false);
      setHandleCheck(null);
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
    } else {
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    setEditName(studioDisplayName || user?.displayName || '');
  }, [isOpen, studioDisplayName, user]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, onClose]);

  // Debounced username availability check for Sign Up
  useEffect(() => {
    if (!isOpen || user || tab !== 'signup') return;

    const trimmed = signupUsername.trim();
    if (!trimmed) {
      setHandleCheck(null);
      setCheckingHandle(false);
      return;
    }

    const format = validateUsernameFormat(trimmed);
    if (!format.valid) {
      setHandleCheck({
        available: false,
        normalized: format.normalized,
        reason: format.error,
      });
      setCheckingHandle(false);
      return;
    }

    let cancelled = false;
    setCheckingHandle(true);
    const timer = window.setTimeout(() => {
      void onCheckUsername(format.normalized)
        .then((res) => {
          if (!cancelled) {
            setHandleCheck(res);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setCheckingHandle(false);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, user, tab, signupUsername, onCheckUsername]);

  if (!isOpen) return null;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const resolved = resolveAuthIdentifier(loginIdentifier);
    if (!resolved.valid) {
      setErrorMsg(resolved.error || 'Enter your username.');
      return;
    }
    if (!password) {
      setErrorMsg('Enter both your username and password.');
      return;
    }
    if (!password.trim()) {
      setErrorMsg('Password cannot be blank.');
      return;
    }

    setSubmitting(true);
    try {
      await onUsernameSignIn(loginIdentifier, password);
      setPassword('');
      onClose();
    } catch (err) {
      setErrorMsg(mapAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const format = validateUsernameFormat(signupUsername);
    if (!format.valid) {
      setErrorMsg(format.error || 'Choose a valid username (3–24 chars).');
      return;
    }
    if (!password || !password.trim()) {
      setErrorMsg('Password cannot be blank or spaces only.');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('Password must be at least 6 characters.');
      return;
    }
    if (password.length > 128) {
      setErrorMsg('Password must be 128 characters or fewer.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const availability = await onCheckUsername(format.normalized);
      setHandleCheck(availability);
      if (!availability.available) {
        setErrorMsg(availability.reason || 'That username is already taken.');
        setSubmitting(false);
        return;
      }

      await onUsernameSignUp({
        username: availability.normalized,
        password,
        displayName: creatorName.trim() || undefined,
      });

      setPassword('');
      setConfirmPassword('');
      setSignupUsername('');
      setCreatorName('');
      onClose();
    } catch (err) {
      setErrorMsg(mapAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = editName.trim();
    if (!trimmed) {
      setErrorMsg('Please enter a studio display name.');
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await onUpdateDisplayName(trimmed);
      setSavedProfileMsg(true);
      setTimeout(() => setSavedProfileMsg(false), 2500);
    } catch (err) {
      setErrorMsg(mapAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await onSignOut();
      onClose();
    } catch (err) {
      setErrorMsg(mapAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const renderHandleStatus = (rawVal: string) => {
    if (!rawVal.trim()) {
      return (
        <p className="text-[11px] text-zinc-500">
          3–24 chars: lowercase letters, numbers, underscores (_), or hyphens (-).
        </p>
      );
    }
    if (checkingHandle) {
      return <p className="text-[11px] text-zinc-400">Checking handle availability...</p>;
    }
    if (!handleCheck) return null;
    if (handleCheck.available) {
      return (
        <p className="flex items-center gap-1 text-[11px] text-emerald-400">
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          <span>
            {handleCheck.ownedBySelf
              ? `@${handleCheck.normalized} is your active handle.`
              : `@${handleCheck.normalized} is available!`}
          </span>
        </p>
      );
    }
    return (
      <p className="flex items-center gap-1 text-[11px] text-red-400">
        <AlertCircle className="w-3 h-3 shrink-0" />
        <span>{handleCheck.reason || `@${handleCheck.normalized} is taken.`}</span>
      </p>
    );
  };

  const resolvedHandle = formatDisplayHandle(user, studioUsername, studioDisplayName);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto studio-scroll rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl grid grid-cols-1 md:grid-cols-12">
        {/* Left Studio Overview Column */}
        <div className="md:col-span-5 bg-zinc-900/70 border-b md:border-b-0 md:border-r border-zinc-800 p-5 sm:p-6 flex flex-col justify-between gap-5">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-amber-400">
              <Film className="w-4 h-4" />
              <span className="text-xs font-mono uppercase tracking-wider">KinoFrame Cloud</span>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg sm:text-xl font-bold tracking-tight text-zinc-50">
                {user
                  ? 'Studio Account Active'
                  : tab === 'signup'
                    ? 'Claim your unique handle & workspace.'
                    : 'Pick up right where you left off.'}
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Keep your timeline cuts, keyframes, typography, and color grades synced with your unique handle and password.
              </p>
            </div>
          </div>

          <div className="hidden sm:block space-y-3 text-xs text-zinc-300">
            <div className="flex items-start gap-2.5">
              <AtSign className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-zinc-100">Unique @Username</p>
                <p className="text-[11px] text-zinc-500">
                  Reserved exclusively to your account—taken handles are blocked.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <Cloud className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-zinc-100">Save & Reopen Edits</p>
                <p className="text-[11px] text-zinc-500">Store sequences, masks, and color grades.</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <FolderOpen className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-zinc-100">Username + Password</p>
                <p className="text-[11px] text-zinc-500">
                  Create an account instantly with no email required.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-zinc-100">Unlock Pro Studio FX & Export</p>
                <p className="text-[11px] text-zinc-500">
                  Access Visual FX, Shape Masks, Stickers, Keyframes, Film Stocks, and 1080p HD Export.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right Interactive Form Column */}
        <div className="md:col-span-7 p-5 sm:p-6 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-zinc-800/80">
            <span className="text-xs font-medium text-zinc-400">
              {user
                ? 'Signed-in Profile'
                : tab === 'login'
                  ? 'Sign In'
                  : 'Create Studio Account'}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close account modal"
              className="p-1.5 rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {featureNotice && !user && (
            <div className="mt-3 px-3 py-2 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-200 leading-snug">
              {featureNotice}
            </div>
          )}

          {user ? (
            /* Signed-In Profile View */
            <div className="py-4 space-y-4 flex-1">
              <div className="flex items-center gap-3.5 p-3.5 rounded-lg border border-zinc-800 bg-zinc-900/50">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={studioDisplayName || user.displayName || 'Avatar'}
                    referrerPolicy="no-referrer"
                    className="w-11 h-11 rounded-full object-cover border border-zinc-700 shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center text-sm font-bold shrink-0">
                    {(studioUsername || studioDisplayName || user.displayName || 'K')[0].toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <p className="text-sm font-semibold text-zinc-100 truncate">
                      {studioDisplayName || user.displayName || 'KinoFrame Creator'}
                    </p>
                  </div>
                  <p className="text-xs font-mono text-amber-400 truncate">
                    {resolvedHandle}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-mono font-semibold text-amber-400 tabular-nums">
                    {savedProjectsCount}
                  </p>
                  <p className="text-[10px] text-zinc-500">Projects</p>
                </div>
              </div>

              {/* Studio Display Name */}
              <form onSubmit={handleSaveName} className="space-y-1.5">
                <label htmlFor="studio-display-name" className="block text-xs font-medium text-zinc-300">
                  Studio Display Name
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="studio-display-name"
                    type="text"
                    maxLength={80}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Your creator or studio name"
                    className="flex-1 px-3 py-2 text-xs bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-3 py-2 text-xs font-medium rounded-md border border-zinc-700 bg-zinc-900 text-zinc-100 hover:border-amber-500 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {savedProfileMsg ? (
                      <span className="flex items-center gap-1 text-emerald-400">
                        <Check className="w-3.5 h-3.5" />
                        Saved
                      </span>
                    ) : (
                      'Update'
                    )}
                  </button>
                </div>
              </form>

              {errorMsg && (
                <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
                  {errorMsg}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-800/80">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleLogout}
                  className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-zinc-800 text-zinc-100 hover:bg-red-500/20 hover:text-red-300 border border-zinc-700 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Signing out...' : 'Sign Out'}</span>
                </button>
              </div>
            </div>
          ) : (
            /* Logged-Out Login / Sign Up Tabs */
            <div className="py-4 space-y-4 flex-1 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="grid grid-cols-2 rounded-lg bg-zinc-900 p-1 border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => {
                      setTab('login');
                      setErrorMsg(null);
                      setInfoMsg(null);
                      setPassword('');
                      setConfirmPassword('');
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded transition-colors cursor-pointer ${
                      tab === 'login'
                        ? 'bg-zinc-800 text-zinc-50'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Log In</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab('signup');
                      setErrorMsg(null);
                      setInfoMsg(null);
                      setPassword('');
                      setConfirmPassword('');
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded transition-colors cursor-pointer ${
                      tab === 'signup'
                        ? 'bg-zinc-800 text-zinc-50'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Sign Up</span>
                  </button>
                </div>

                {tab === 'login' ? (
                  <form noValidate onSubmit={handleLoginSubmit} className="space-y-3">
                    <div className="space-y-1">
                      <label htmlFor="login-username" className="block text-xs font-medium text-zinc-300">
                        Username
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-zinc-500">
                          @
                        </span>
                        <input
                          id="login-username"
                          type="text"
                          autoComplete="username"
                          required
                          value={loginIdentifier}
                          onChange={(e) => setLoginIdentifier(e.target.value)}
                          placeholder="alex_cuts"
                          className="w-full pl-7 pr-3 py-2 text-xs font-mono bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="login-password" className="block text-xs font-medium text-zinc-300">
                        Password
                      </label>
                      <div className="relative">
                        <input
                          id="login-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full pl-3 pr-9 py-2 text-xs bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="submit"
                        disabled={submitting || authLoading}
                        className="flex-1 py-2 px-4 rounded-md bg-amber-400 text-zinc-950 hover:bg-amber-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{submitting ? 'Working...' : 'Log In with Password'}</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <form noValidate onSubmit={handleSignupSubmit} className="space-y-3">
                    <div className="space-y-1">
                      <label htmlFor="signup-username" className="block text-xs font-medium text-zinc-300">
                        Unique Username
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-zinc-500">
                          @
                        </span>
                        <input
                          id="signup-username"
                          type="text"
                          autoComplete="username"
                          required
                          maxLength={24}
                          value={signupUsername}
                          onChange={(e) => setSignupUsername(normalizeUsername(e.target.value))}
                          placeholder="alex_cuts"
                          className="w-full pl-7 pr-3 py-2 text-xs font-mono bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                        />
                      </div>
                      {renderHandleStatus(signupUsername)}
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="signup-creator-name" className="block text-xs font-medium text-zinc-300">
                        Studio Name <span className="text-zinc-500">(optional)</span>
                      </label>
                      <input
                        id="signup-creator-name"
                        type="text"
                        maxLength={80}
                        value={creatorName}
                        onChange={(e) => setCreatorName(e.target.value)}
                        placeholder="Alex Cuts"
                        className="w-full px-3 py-2 text-xs bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label htmlFor="signup-password" className="block text-xs font-medium text-zinc-300">
                          Password
                        </label>
                        <div className="relative">
                          <input
                            id="signup-password"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            required
                            minLength={6}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Min 6 characters"
                            className="w-full pl-3 pr-8 py-2 text-xs bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((v) => !v)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                          >
                            {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="signup-confirm-password" className="block text-xs font-medium text-zinc-300">
                          Confirm Password
                        </label>
                        <input
                          id="signup-confirm-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          minLength={6}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Repeat password"
                          className="w-full px-3 py-2 text-xs bg-zinc-900 border border-zinc-700 focus:border-amber-500 rounded-md text-zinc-100 outline-none"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        submitting ||
                        authLoading ||
                        checkingHandle ||
                        Boolean(handleCheck && !handleCheck.available)
                      }
                      className="w-full py-2 px-4 rounded-md bg-amber-400 text-zinc-950 hover:bg-amber-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{submitting ? 'Creating Account...' : 'Create Account'}</span>
                    </button>
                  </form>
                )}

                {infoMsg && (
                  <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-md px-3 py-2">
                    {infoMsg}
                  </p>
                )}

                {errorMsg && (
                  <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
                    {errorMsg}
                  </p>
                )}
              </div>

              <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between text-[11px] text-zinc-500">
                <span>
                  {tab === 'login' ? 'New to KinoFrame?' : 'Already have an account?'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTab(tab === 'login' ? 'signup' : 'login');
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setPassword('');
                    setConfirmPassword('');
                  }}
                  className="text-amber-400 hover:text-amber-300 font-medium cursor-pointer"
                >
                  {tab === 'login' ? 'Create an account' : 'Log in instead'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

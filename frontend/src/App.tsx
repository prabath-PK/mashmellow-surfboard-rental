/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Delete, Fingerprint, KeyRound, Lock, QrCode, ShieldCheck } from 'lucide-react';
import type { StaffUserPublic } from '@mashmellow/shared';
import { GuestPortal } from './components/GuestPortal.tsx';
import { StaffDashboard } from './components/StaffDashboard.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.tsx';
import { Button, Card, FieldLabel, Input } from './components/ui/primitives.tsx';
import { applyThemeConfig } from './lib/theme.ts';
import { BiometricOffer } from './components/BiometricSignIn.tsx';
import {
  biometricSignIn,
  biometricUnavailableReason,
  canUseBiometrics,
  forgetBiometric,
  getSavedBiometric,
  wasOfferDismissed,
  type SavedBiometric,
} from './lib/biometric.ts';

const PIN_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export default function App() {
  // Keep staff Bearer session token strictly in React memory (never localStorage)
  const [authToken, setAuthToken] = useState<string>('');
  const [staffUser, setStaffUser] = useState<StaffUserPublic | null>(null);

  const { initialGuestToken, startsInGuestKiosk } = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token') ?? '';
    const portal = params.get('portal') ?? '';
    return {
      initialGuestToken: token,
      startsInGuestKiosk: Boolean(token) || portal === 'guest',
    };
  }, []);

  const [viewMode, setViewMode] = useState<'pos' | 'guest'>(startsInGuestKiosk ? 'guest' : 'pos');

  // Inline POS Terminal Login / First-Run Owner Claim state
  const [needsOwnerSetup, setNeedsOwnerSetup] = useState(false);
  const [ownerPasscodeConfigured, setOwnerPasscodeConfigured] = useState(false);
  const [hasPinUsers, setHasPinUsers] = useState(false);
  const [devBypassAvailable, setDevBypassAvailable] = useState(false);
  const [manualLock, setManualLock] = useState(false);
  const [loadingAuthStatus, setLoadingAuthStatus] = useState(true);
  const [loginMode, setLoginMode] = useState<'pin' | 'password'>('pin');
  const [loginModePicked, setLoginModePicked] = useState(false);
  const [pin, setPin] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [ownerSetupPin, setOwnerSetupPin] = useState('');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [shopName, setShopName] = useState('Mashmellow Surfboard POS');
  const submittingPinRef = useRef(false);

  // Fingerprint / face sign-in on this phone
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioChecked, setBioChecked] = useState(false);
  const [savedBio, setSavedBio] = useState<SavedBiometric | null>(() => getSavedBiometric());
  const [bioOffer, setBioOffer] = useState<{ token: string; user: StaffUserPublic } | null>(null);
  const bioAutoTriedRef = useRef(false);

  useEffect(() => {
    let live = true;
    void canUseBiometrics().then((ok) => {
      if (!live) return;
      setBioAvailable(ok);
      setBioChecked(true);
    });
    return () => {
      live = false;
    };
  }, []);

  /** After a PIN or password sign-in: offer fingerprint once, on a phone that can do it. */
  const maybeOfferBiometric = useCallback(
    (token: string, user: StaffUserPublic) => {
      if (!bioAvailable || user.id <= 0) return;
      if (getSavedBiometric()?.userId === user.id) return;
      if (wasOfferDismissed(user.id)) return;
      setBioOffer({ token, user });
    },
    [bioAvailable],
  );

  const signInWithBiometric = useCallback(async () => {
    const saved = getSavedBiometric();
    if (!saved || authBusy) return;
    setAuthError('');
    setAuthBusy(true);
    try {
      const r = await biometricSignIn(saved);
      if (r.ok) {
        setAuthToken(r.token);
        setStaffUser(r.user);
        setManualLock(false);
        setViewMode('pos');
        setPin('');
        setPassword('');
      } else {
        if (r.removed) setSavedBio(null);
        if (!r.cancelled) setAuthError(r.error);
      }
    } catch {
      setAuthError('Network error while connecting to POS server.');
    } finally {
      setAuthBusy(false);
    }
  }, [authBusy]);

  const enterDevSession = async () => {
    setAuthError('');
    setAuthBusy(true);
    try {
      const resp = await fetch('/api/auth/dev-session', { method: 'POST' });
      const data = await resp.json();
      if (resp.ok && data.token && data.user) {
        setAuthToken(data.token);
        setStaffUser(data.user);
        setManualLock(false);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const resp = await fetch('/api/auth/status');
        const data = await resp.json();
        if (!active) return;
        const pinReady = Boolean(data.hasPinUsers);
        const setupNeeded = Boolean(data.needsOwnerSetup);
        setNeedsOwnerSetup(setupNeeded);
        setOwnerPasscodeConfigured(Boolean(data.ownerPasscodeConfigured));
        setHasPinUsers(pinReady);
        setDevBypassAvailable(Boolean(data.devBypass));
        if (!loginModePicked && !setupNeeded) {
          setLoginMode(pinReady ? 'pin' : 'password');
        }
        if (data.theme) applyThemeConfig(data.theme);
        if (data.shopName) setShopName(data.shopName);

        if (!authToken && !manualLock && data.devBypass) {
          await enterDevSession();
        }
      } finally {
        if (active) setLoadingAuthStatus(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [authToken, manualLock, loginModePicked]);

  const submitPinLogin = useCallback(async (pinValue: string) => {
    if (submittingPinRef.current || pinValue.length !== 4) return;
    submittingPinRef.current = true;
    setAuthError('');
    setAuthBusy(true);
    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinValue }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setAuthError(data.error || 'Invalid 4-digit PIN.');
        setPin('');
      } else {
        setAuthToken(data.token);
        setStaffUser(data.user);
        setManualLock(false);
        setViewMode('pos');
        setPin('');
        setPassword('');
        maybeOfferBiometric(data.token, data.user);
      }
    } catch {
      setAuthError('Network error while connecting to POS server.');
      setPin('');
    } finally {
      setAuthBusy(false);
      submittingPinRef.current = false;
    }
  }, [maybeOfferBiometric]);

  const appendPinDigit = useCallback(
    (digit: string) => {
      if (authBusy || !/^\d$/.test(digit)) return;
      setAuthError('');
      setPin((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + digit;
        if (next.length === 4) {
          void submitPinLogin(next);
        }
        return next;
      });
    },
    [authBusy, submitPinLogin],
  );

  const backspacePin = useCallback(() => {
    if (authBusy) return;
    setAuthError('');
    setPin((prev) => prev.slice(0, -1));
  }, [authBusy]);

  const clearPin = useCallback(() => {
    if (authBusy) return;
    setAuthError('');
    setPin('');
  }, [authBusy]);

  const showBioSignIn =
    bioAvailable && Boolean(savedBio) && !needsOwnerSetup && !loadingAuthStatus && !(authToken && staffUser);

  // The sign-in screen opens straight to the fingerprint / face prompt. Not
  // after pressing Sign out, so someone else can sign in. Some phones need a
  // tap first; then the button below does it.
  useEffect(() => {
    if (!showBioSignIn || manualLock || viewMode !== 'pos' || bioAutoTriedRef.current || devBypassAvailable) return;
    bioAutoTriedRef.current = true;
    void signInWithBiometric();
  }, [showBioSignIn, manualLock, viewMode, devBypassAvailable, signInWithBiometric]);

  // Allow typing the 4-digit PIN on a physical keyboard too
  useEffect(() => {
    if (viewMode !== 'pos' || (authToken && staffUser) || loadingAuthStatus || needsOwnerSetup || loginMode !== 'pin') {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        appendPinDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        backspacePin();
      } else if (e.key === 'Escape' || e.key === 'Delete') {
        e.preventDefault();
        clearPin();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, authToken, staffUser, loadingAuthStatus, needsOwnerSetup, loginMode, appendPinDigit, backspacePin, clearPin]);

  const handlePosLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (needsOwnerSetup) {
      const cleanPin = ownerSetupPin.trim();
      if (!cleanPin && !password) {
        setAuthError('Set a 4-digit PIN or a password (8+ characters).');
        return;
      }
      if (cleanPin && !/^\d{4}$/.test(cleanPin)) {
        setAuthError('Login PIN must be exactly 4 digits.');
        return;
      }
    }
    setAuthBusy(true);
    try {
      const endpoint = needsOwnerSetup ? '/api/auth/claim-owner' : '/api/auth/login';
      const payload = needsOwnerSetup
        ? { name, password: password || undefined, pin: ownerSetupPin.trim() || undefined }
        : { name, password };
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setAuthError(data.error || 'Sign in failed.');
      } else {
        setAuthToken(data.token);
        setStaffUser(data.user);
        setManualLock(false);
        setViewMode('pos');
        setPassword('');
        setOwnerSetupPin('');
        setPin('');
        if (data.user?.has_pin) {
          setHasPinUsers(true);
          setLoginMode('pin');
        }
        if (!needsOwnerSetup) maybeOfferBiometric(data.token, data.user);
      }
    } catch {
      setAuthError('Network error while connecting to POS server.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = () => {
    setAuthToken('');
    setStaffUser(null);
    setPin('');
    setPassword('');
    setAuthError('');
    setLoginModePicked(false);
    setManualLock(true);
    setViewMode('pos');
    setBioOffer(null);
    // It may have been turned on or off from the menu meanwhile.
    setSavedBio(getSavedBiometric());
  };

  return (
    <>
      {viewMode === 'guest' ? (
        <GuestPortal
          initialToken={initialGuestToken}
          onOpenStaffLogin={() => setViewMode('pos')}
          isStaffAuthenticated={Boolean(authToken && staffUser)}
        />
      ) : authToken && staffUser ? (
        <StaffDashboard
          authToken={authToken}
          user={staffUser}
          onLogout={handleLogout}
          onSwitchToGuest={() => setViewMode('guest')}
          onSessionUpdated={(nextToken, nextUser) => {
            setAuthToken(nextToken);
            setStaffUser(nextUser);
            setDevBypassAvailable(false);
            setManualLock(false);
            if (nextUser.has_pin) {
              setHasPinUsers(true);
            }
          }}
        />
      ) : (
        /* POS Terminal Lock / Sign-In Screen (Shown when auth is enabled or explicitly locked) */
        <div className="min-h-[100dvh] bg-[#F5F7F6] text-[#263238] flex flex-col">
          <header className="border-b border-[#0E2E3F] bg-[#123B50] text-white pt-safe">
            <div className="h-14 px-3 sm:px-6 flex items-center justify-between gap-2">
              <span className="text-sm font-extrabold tracking-tight text-white flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-[#F2C078] shrink-0" />
                <span className="truncate">{shopName}</span>
              </span>
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <PWAInstallButton tone="navy" compact />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setViewMode('guest')}
                  className="border-white/25 bg-white/10 text-white hover:bg-white/20"
                >
                  <QrCode className="w-4 h-4 text-[#F2C078]" />
                  <span className="hidden sm:inline">Guest QR Kiosk</span>
                  <span className="sm:hidden">Kiosk</span>
                </Button>
              </div>
            </div>
          </header>

          <main className="flex-1 flex items-center justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Card className="w-full max-w-md p-6 sm:p-7 space-y-5 shadow-xs">
              <div className="space-y-1 text-center">
                <h1 className="text-xl font-extrabold text-[#123B50]">
                  {loadingAuthStatus
                    ? 'Opening Mashmellow POS...'
                    : needsOwnerSetup
                    ? 'Initialize Shop POS Owner'
                    : showBioSignIn
                    ? 'Welcome back'
                    : loginMode === 'pin'
                    ? 'Enter 4-Digit PIN'
                    : 'Counter POS Sign In'}
                </h1>
                <p className="text-xs text-slate-500">
                  {loadingAuthStatus
                    ? 'Connecting to counter POS server.'
                    : needsOwnerSetup
                    ? 'Create the initial Owner login with a 4-digit PIN (or password) to lock the POS terminal.'
                    : showBioSignIn
                    ? 'Use your fingerprint or face, or your 4-digit PIN.'
                    : loginMode === 'pin'
                    ? 'Tap your personal 4-digit PIN to sign in instantly.'
                    : 'Sign in with your username and password.'}
                </p>
              </div>

              {loadingAuthStatus ? (
                <p className="text-xs text-slate-500 py-6 text-center">Starting counter terminal...</p>
              ) : (
                <>
                  {devBypassAvailable && (
                    <div className="space-y-2 pb-4 border-b border-slate-200">
                      <Button
                        type="button"
                        size="lg"
                        className="w-full"
                        onClick={enterDevSession}
                        disabled={authBusy}
                      >
                        Enter POS (Dev Mode — No Login)
                      </Button>
                      <p className="text-[11px] text-center text-slate-500">
                        Or fill the form below whenever you are ready to enable Owner login.
                      </p>
                    </div>
                  )}

                  {showBioSignIn && savedBio && (
                    <div className="space-y-2 pb-4 border-b border-slate-200">
                      <Button type="button" size="lg" className="w-full" onClick={signInWithBiometric} disabled={authBusy}>
                        <Fingerprint className="w-5 h-5" />
                        {authBusy ? 'Waiting for fingerprint...' : `Sign in as ${savedBio.userName}`}
                      </Button>
                      <p className="text-[11px] text-center text-slate-500">
                        Fingerprint or face.{' '}
                        <button
                          type="button"
                          className="font-semibold text-slate-500 hover:text-[#159A9C] hover:underline"
                          onClick={() => {
                            forgetBiometric();
                            setSavedBio(null);
                            setAuthError('');
                          }}
                        >
                          Not {savedBio.userName}? Forget on this phone
                        </button>
                      </p>
                    </div>
                  )}

                  {!needsOwnerSetup && loginMode === 'pin' ? (
                    <div className="space-y-5">
                      {/* 4 masked PIN dot indicators */}
                      <div
                        className="flex items-center justify-center gap-4 py-2"
                        aria-label={`${pin.length} of 4 PIN digits entered`}
                      >
                        {[0, 1, 2, 3].map((idx) => {
                          const filled = idx < pin.length;
                          return (
                            <div
                              key={idx}
                              className={`w-4 h-4 rounded-full border-2 transition-all duration-150 ${
                                authError
                                  ? 'border-[#DC2626] bg-[#DC2626]/10'
                                  : filled
                                  ? 'border-[#159A9C] bg-[#159A9C] scale-110'
                                  : 'border-slate-300 bg-transparent'
                              }`}
                            />
                          );
                        })}
                      </div>

                      {authError && (
                        <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626] text-center">
                          {authError}
                        </div>
                      )}

                      {/* Mobile-friendly tactile numeric keypad */}
                      <div className="grid grid-cols-3 gap-2.5 max-w-[276px] mx-auto select-none">
                        {PIN_KEYS.map((digit) => (
                          <button
                            key={digit}
                            type="button"
                            disabled={authBusy}
                            onClick={() => appendPinDigit(digit)}
                            className="h-[60px] rounded-xl border border-slate-200 bg-white text-xl font-bold text-[#123B50] shadow-xs transition active:scale-95 active:bg-[#159A9C]/10 hover:border-[#159A9C]/60 disabled:opacity-50"
                          >
                            {digit}
                          </button>
                        ))}
                        <button
                          type="button"
                          disabled={authBusy || pin.length === 0}
                          onClick={clearPin}
                          className="h-[60px] rounded-xl border border-slate-200 bg-[#F5F7F6] text-xs font-bold text-slate-600 transition active:scale-95 hover:bg-slate-200/70 disabled:opacity-40"
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          disabled={authBusy}
                          onClick={() => appendPinDigit('0')}
                          className="h-[60px] rounded-xl border border-slate-200 bg-white text-xl font-bold text-[#123B50] shadow-xs transition active:scale-95 active:bg-[#159A9C]/10 hover:border-[#159A9C]/60 disabled:opacity-50"
                        >
                          0
                        </button>
                        <button
                          type="button"
                          disabled={authBusy || pin.length === 0}
                          onClick={backspacePin}
                          aria-label="Delete last digit"
                          className="h-[60px] rounded-xl border border-slate-200 bg-[#F5F7F6] flex items-center justify-center text-[#123B50] transition active:scale-95 hover:bg-slate-200/70 disabled:opacity-40"
                        >
                          <Delete className="w-5 h-5" />
                        </button>
                      </div>

                      {authBusy && (
                        <p className="text-xs font-medium text-[#159A9C] text-center">Checking PIN...</p>
                      )}

                      <div className="text-center pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setLoginModePicked(true);
                            setLoginMode('password');
                            setAuthError('');
                            setPin('');
                          }}
                          className="text-xs font-semibold text-slate-500 hover:text-[#159A9C] hover:underline"
                        >
                          Use name & password instead
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handlePosLogin} className="space-y-4">
                      {needsOwnerSetup && (
                        <div className="rounded-lg border border-[#F2C078]/70 bg-[#F2C078]/15 p-3 text-xs text-[#123B50] flex items-start gap-2">
                          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#159A9C]" />
                          <span>Once saved, login authentication is enabled and dev auto-entry locks automatically.</span>
                        </div>
                      )}

                      {!needsOwnerSetup && !hasPinUsers && (
                        <div className="rounded-lg border border-[#159A9C]/30 bg-[#159A9C]/10 p-3 text-xs text-[#123B50] flex items-start gap-2">
                          <KeyRound className="w-4 h-4 shrink-0 mt-0.5 text-[#159A9C]" />
                          <span>
                            No 4-digit PIN is set yet. Sign in with your name & password, then assign a 4-digit PIN in <strong>Owner Admin → Users & Roles</strong>.
                          </span>
                        </div>
                      )}

                      <div>
                        <FieldLabel htmlFor="pos-name" required={!ownerPasscodeConfigured}>
                          {needsOwnerSetup ? 'Owner Name' : 'Owner / Staff Name'}
                        </FieldLabel>
                        <Input
                          id="pos-name"
                          type="text"
                          placeholder="Kelum"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          autoComplete="username"
                          required={needsOwnerSetup || !ownerPasscodeConfigured}
                        />
                      </div>

                      {needsOwnerSetup && (
                        <div>
                          <FieldLabel htmlFor="pos-owner-pin">4-Digit Login PIN (Recommended)</FieldLabel>
                          <Input
                            id="pos-owner-pin"
                            type="text"
                            inputMode="numeric"
                            pattern="\d{4}"
                            maxLength={4}
                            autoComplete="off"
                            placeholder="e.g. 4829"
                            value={ownerSetupPin}
                            onChange={(e) => setOwnerSetupPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                          />
                        </div>
                      )}

                      <div>
                        <FieldLabel htmlFor="pos-pass" required={!needsOwnerSetup}>
                          {needsOwnerSetup ? 'Password (Optional, 8+ characters)' : 'Password / Passcode'}
                        </FieldLabel>
                        <Input
                          id="pos-pass"
                          type="password"
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          required={!needsOwnerSetup}
                          minLength={needsOwnerSetup && password ? 8 : !needsOwnerSetup ? 1 : undefined}
                        />
                      </div>

                      {authError && (
                        <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626]">
                          {authError}
                        </div>
                      )}

                      <Button
                        type="submit"
                        size="lg"
                        variant={devBypassAvailable ? 'outline' : 'primary'}
                        className="w-full"
                        disabled={authBusy}
                      >
                        <Lock className="w-4 h-4" />
                        {authBusy
                          ? 'Unlocking POS...'
                          : needsOwnerSetup
                          ? 'Enable Login & Open POS'
                          : 'Unlock POS Terminal'}
                      </Button>

                      {!needsOwnerSetup && (
                        <div className="text-center pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setLoginModePicked(true);
                              setLoginMode('pin');
                              setAuthError('');
                              setPassword('');
                            }}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#159A9C] hover:underline"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            Sign in with 4-digit PIN
                          </button>
                        </div>
                      )}
                    </form>
                  )}
                </>
              )}

              {bioChecked && !bioAvailable && biometricUnavailableReason() && !needsOwnerSetup && !loadingAuthStatus && (
                <p className="text-[11px] text-center text-slate-400 flex items-center justify-center gap-1.5">
                  <Fingerprint className="w-3.5 h-3.5 shrink-0" />
                  {biometricUnavailableReason()}
                </p>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
                <span>104 Surfboards · USD & LKR</span>
                <button
                  type="button"
                  onClick={() => setViewMode('guest')}
                  className="font-semibold text-[#159A9C] hover:underline"
                >
                  Open Guest Check-In Kiosk →
                </button>
              </div>
            </Card>
          </main>
        </div>
      )}

      {bioOffer && authToken && staffUser && (
        <BiometricOffer
          token={bioOffer.token}
          user={bioOffer.user}
          onClose={(enabled) => {
            setBioOffer(null);
            if (enabled) setSavedBio(getSavedBiometric());
          }}
        />
      )}

      <OfflineIndicator />
    </>
  );
}

// Fingerprint / face sign-in on this phone (WebAuthn passkeys).
//
// Only a pointer to the passkey is saved in this browser (which staff member,
// and the passkey's id). It is not a secret: signing in still needs the phone's
// own fingerprint or face unlock, checked by the phone, then by the server.
import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser';
import type { StaffUserPublic } from '@mashmellow/shared';

const SAVED_KEY = 'mm:biometric:v1';
const DISMISSED_PREFIX = 'mm:biometric:not-now:';

export interface SavedBiometric {
  credentialId: string;
  userId: number;
  userName: string;
  /** The address it was set up on: a passkey only works on its own site. */
  host: string;
}

export function getSavedBiometric(): SavedBiometric | null {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as SavedBiometric;
    if (!saved?.credentialId || saved.host !== window.location.host) return null;
    return saved;
  } catch {
    return null;
  }
}

export function forgetBiometric(): void {
  try {
    localStorage.removeItem(SAVED_KEY);
  } catch {
    /* storage blocked */
  }
}

function saveBiometric(saved: SavedBiometric): void {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
  } catch {
    /* storage blocked: it just won't be offered next time */
  }
}

/** "Not now" is remembered per person on this phone, so they are asked once. */
export function wasOfferDismissed(userId: number): boolean {
  try {
    return localStorage.getItem(DISMISSED_PREFIX + userId) === '1';
  } catch {
    return true;
  }
}

export function dismissOffer(userId: number): void {
  try {
    localStorage.setItem(DISMISSED_PREFIX + userId, '1');
  } catch {
    /* storage blocked */
  }
}

/**
 * Whether this phone can do fingerprint / face sign-in here: a browser with
 * passkeys, the phone's own screen lock, and a secure (https or localhost) address.
 */
export async function canUseBiometrics(): Promise<boolean> {
  if (__DEMO_BUILD__) return false;
  if (!window.isSecureContext || !browserSupportsWebAuthn()) return false;
  try {
    return await platformAuthenticatorIsAvailable();
  } catch {
    return false;
  }
}

/** Why fingerprint sign-in is not offered here, for a one-line hint. */
export function biometricUnavailableReason(): string {
  if (!window.isSecureContext) {
    return 'Fingerprint sign-in needs a secure (https) address, so it is off on this local address.';
  }
  return '';
}

/** A plain name for the phone, shown to the owner ("Android phone", "iPhone"). */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Windows/i.test(ua)) return 'Windows computer';
  if (/Macintosh/i.test(ua)) return 'Mac';
  return 'Device';
}

function cancelled(err: unknown): boolean {
  const name = (err as { name?: string })?.name;
  const code = err instanceof WebAuthnError ? err.code : '';
  return name === 'NotAllowedError' || name === 'AbortError' || code === 'ERROR_CEREMONY_ABORTED';
}

async function postJson(url: string, body: unknown, token?: string) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  let json: any = {};
  try {
    json = await resp.json();
  } catch {
    /* empty */
  }
  return { ok: resp.ok, status: resp.status, json };
}

export type EnableResult = { ok: true } | { ok: false; error: string; cancelled?: boolean };

/** Turn on fingerprint / face sign-in for this person on this phone. Needs a session. */
export async function enableBiometric(token: string, user: StaffUserPublic): Promise<EnableResult> {
  const start = await postJson('/api/auth/passkeys/register/options', {}, token);
  if (!start.ok) return { ok: false, error: start.json.error || 'Could not start fingerprint set-up.' };
  let response;
  try {
    response = await startRegistration({ optionsJSON: start.json.options });
  } catch (err) {
    if ((err as { name?: string })?.name === 'InvalidStateError') {
      return { ok: false, error: 'This phone is already set up for you. Sign out and use your fingerprint to sign in.' };
    }
    if (cancelled(err)) return { ok: false, error: 'Set-up was cancelled.', cancelled: true };
    return { ok: false, error: (err as Error)?.message || 'The phone could not set up fingerprint sign-in.' };
  }
  const done = await postJson('/api/auth/passkeys/register/verify', { response, deviceLabel: deviceLabel() }, token);
  if (!done.ok) return { ok: false, error: done.json.error || 'Fingerprint set-up failed.' };
  saveBiometric({ credentialId: done.json.credentialId, userId: user.id, userName: user.name, host: window.location.host });
  return { ok: true };
}

export type SignInResult =
  | { ok: true; token: string; user: StaffUserPublic }
  | { ok: false; error: string; cancelled?: boolean; removed?: boolean };

/** Sign in with the fingerprint / face set up on this phone. */
export async function biometricSignIn(saved: SavedBiometric): Promise<SignInResult> {
  const start = await postJson('/api/auth/passkeys/login/options', { credentialId: saved.credentialId });
  if (!start.ok) {
    if (start.json.code === 'PASSKEY_REMOVED') {
      forgetBiometric();
      return { ok: false, error: start.json.error, removed: true };
    }
    return { ok: false, error: start.json.error || 'Fingerprint sign-in is not available right now.' };
  }
  let response;
  try {
    response = await startAuthentication({ optionsJSON: start.json.options });
  } catch (err) {
    if (cancelled(err)) return { ok: false, error: '', cancelled: true };
    return { ok: false, error: (err as Error)?.message || 'The phone could not check your fingerprint.' };
  }
  const done = await postJson('/api/auth/passkeys/login/verify', { challengeId: start.json.challengeId, response });
  if (!done.ok) {
    if (done.json.code === 'PASSKEY_REMOVED') {
      forgetBiometric();
      return { ok: false, error: done.json.error, removed: true };
    }
    return { ok: false, error: done.json.error || 'Fingerprint sign-in failed. Use your PIN.' };
  }
  return { ok: true, token: done.json.token, user: done.json.user };
}

/** Turn fingerprint sign-in off on this phone (and remove its passkey on the server). */
export async function disableBiometric(token: string): Promise<void> {
  const saved = getSavedBiometric();
  forgetBiometric();
  if (saved) await postJson('/api/auth/passkeys/forget', { credentialId: saved.credentialId }, token).catch(() => undefined);
}

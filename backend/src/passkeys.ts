// Fingerprint / face sign-in for staff, using WebAuthn passkeys.
//
// The phone's own fingerprint or face unlock does the check; the server only
// keeps the phone's public key and verifies a signed challenge. A staff member
// first signs in with their PIN or password, then turns this on for that phone.
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { db } from '@mashmellow/database';
import type { StaffPasskeyRecord } from '@mashmellow/shared';
import { getStaffUserById, requireStaffAuth, signSessionToken, type StaffAuthRequest } from './auth.ts';
import { createRateLimiter, rateLimit } from './rateLimit.ts';
import { getSetting, logAudit } from './utils.ts';

const CHALLENGE_TTL_MS = 3 * 60 * 1000;
const MAX_PASSKEYS_PER_USER = 10;

type Pending = { challenge: string; rpID: string; origin: string; expires: number };
/** Sign-up challenges, one per staff member at a time. */
const registrationChallenges = new Map<number, Pending>();
/** Sign-in challenges, by a random id handed to the phone. Each is used once. */
const loginChallenges = new Map<string, Pending>();

function sweep(map: Map<unknown, Pending>): void {
  const now = Date.now();
  for (const [k, v] of map) if (v.expires < now) map.delete(k);
}

export class PasskeyOriginError extends Error {
  constructor(
    readonly code: 'NO_ORIGIN' | 'ORIGIN_MISMATCH' | 'NEEDS_HTTPS',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Which site the browser is on. Passkeys are tied to the site's domain, so the
 * request's Origin must match the server's own address (or, behind a proxy,
 * WEBAUTHN_ORIGINS). Browsers only allow passkeys over https, or on localhost.
 */
export function resolveRelyingParty(req: Request): { origin: string; rpID: string } {
  const raw = req.get('origin');
  if (!raw) throw new PasskeyOriginError('NO_ORIGIN', 'The browser did not say which site it is on.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PasskeyOriginError('NO_ORIGIN', 'The browser sent an unreadable site address.');
  }

  const allowed = (process.env.WEBAUTHN_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (allowed.length) {
    if (!allowed.includes(url.origin)) {
      throw new PasskeyOriginError('ORIGIN_MISMATCH', 'This site address is not allowed for fingerprint sign-in.');
    }
  } else {
    const host = (req.get('x-forwarded-host') ?? req.get('host') ?? '').split(',')[0].trim().toLowerCase();
    if (!host || url.host.toLowerCase() !== host) {
      throw new PasskeyOriginError('ORIGIN_MISMATCH', 'This site address does not match the server.');
    }
  }

  const isLocalhost = url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !isLocalhost) {
    throw new PasskeyOriginError(
      'NEEDS_HTTPS',
      'Fingerprint and face sign-in need a secure (https) address. Use your PIN here; it works once the app is online with https.',
    );
  }
  const rpID = process.env.WEBAUTHN_RP_ID?.trim() || url.hostname;
  return { origin: url.origin, rpID };
}

function sendOriginError(res: Response, err: unknown): boolean {
  if (err instanceof PasskeyOriginError) {
    res.status(err.code === 'NEEDS_HTTPS' ? 400 : 403).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

function cleanLabel(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

type PasskeyRow = {
  id: number;
  staff_user_id: number;
  credential_id: string;
  public_key: Uint8Array;
  sign_count: number;
  transports: string;
  rp_id: string;
  device_label: string;
  created_at: string;
  last_used_at: string | null;
};

function toRecord(r: PasskeyRow): StaffPasskeyRecord {
  return {
    id: r.id,
    staff_user_id: r.staff_user_id,
    device_label: r.device_label,
    rp_id: r.rp_id,
    created_at: r.created_at,
    last_used_at: r.last_used_at,
  };
}

function listForUser(userId: number): StaffPasskeyRecord[] {
  return (
    db.prepare('SELECT * FROM staff_passkeys WHERE staff_user_id = ? ORDER BY id DESC').all(userId) as PasskeyRow[]
  ).map(toRecord);
}

const isOwner = (req: StaffAuthRequest) => Boolean(req.staffUser?.permissions.includes('*'));

/** Wrong guesses and replays: 30 sign-in attempts per 5 minutes per address. */
export const passkeyLoginLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });
const loginLimit = rateLimit(passkeyLoginLimiter, 'Too many fingerprint sign-in attempts. Wait a few minutes or use your PIN.');

export const passkeyRouter = express.Router();

type AsyncHandler = (req: StaffAuthRequest, res: Response) => Promise<void>;
/** Express 4 does not catch a rejected promise; answer 500 instead of hanging. */
const safe = (fn: AsyncHandler) => (req: Request, res: Response) => {
  fn(req as StaffAuthRequest, res).catch((err) => {
    console.error('Passkey route failed:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Fingerprint sign-in hit a server error. Use your PIN.' });
  });
};

// ---- Turning it on (signed in with PIN or password first) -----------------

passkeyRouter.post('/auth/passkeys/register/options', requireStaffAuth, safe(async (req: StaffAuthRequest, res) => {
  const user = req.staffUser!;
  if (user.id <= 0) {
    res.status(409).json({
      error: 'Fingerprint sign-in needs a named staff account. Create your account under Owner Admin → Users & Roles first.',
      code: 'NO_ACCOUNT',
    });
    return;
  }
  let rp: { origin: string; rpID: string };
  try {
    rp = resolveRelyingParty(req);
  } catch (err) {
    if (sendOriginError(res, err)) return;
    throw err; // answered as a 500 by safe()
  }
  const existing = db
    .prepare('SELECT credential_id, transports FROM staff_passkeys WHERE staff_user_id = ? AND rp_id = ?')
    .all(user.id, rp.rpID) as Array<{ credential_id: string; transports: string }>;
  if (existing.length >= MAX_PASSKEYS_PER_USER) {
    res.status(409).json({ error: `You already have ${MAX_PASSKEYS_PER_USER} phones set up. Remove one first.` });
    return;
  }

  const shop = getSetting('shop_profile', { shop_name: 'Mashmellow Surfboard Rental' }) as { shop_name?: string };
  const options = await generateRegistrationOptions({
    rpName: shop.shop_name || 'Mashmellow Surfboard Rental',
    rpID: rp.rpID,
    userName: user.name,
    userDisplayName: user.name,
    userID: new TextEncoder().encode(`staff-${user.id}`),
    attestationType: 'none',
    timeout: CHALLENGE_TTL_MS,
    // A passkey already on this phone for this person is not added twice.
    excludeCredentials: existing.map((c) => ({
      id: c.credential_id,
      transports: c.transports ? c.transports.split(',') : undefined,
    })),
    authenticatorSelection: {
      // The phone's own fingerprint / face unlock, not a USB key or another phone.
      authenticatorAttachment: 'platform',
      userVerification: 'required',
      residentKey: 'preferred',
    },
  });
  sweep(registrationChallenges);
  registrationChallenges.set(user.id, { challenge: options.challenge, ...rp, expires: Date.now() + CHALLENGE_TTL_MS });
  res.json({ options });
}));

passkeyRouter.post('/auth/passkeys/register/verify', requireStaffAuth, safe(async (req: StaffAuthRequest, res) => {
  const user = req.staffUser!;
  const pending = registrationChallenges.get(user.id);
  registrationChallenges.delete(user.id);
  if (!pending || pending.expires < Date.now()) {
    res.status(400).json({ error: 'That took too long. Please try again.', code: 'EXPIRED' });
    return;
  }
  const response = req.body?.response as RegistrationResponseJSON | undefined;
  if (!response || typeof response !== 'object' || typeof response.id !== 'string') {
    res.status(400).json({ error: 'No answer from the phone.' });
    return;
  }

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.origin,
      expectedRPID: pending.rpID,
      requireUserVerification: true,
    });
  } catch (err) {
    res.status(400).json({ error: 'The phone could not be set up for fingerprint sign-in.', detail: (err as Error).message });
    return;
  }
  if (!verification.verified) {
    res.status(400).json({ error: 'The phone could not be set up for fingerprint sign-in.' });
    return;
  }

  const { credential } = verification.registrationInfo;
  const label = cleanLabel(req.body?.deviceLabel) || 'Phone';
  try {
    const result = db
      .prepare(
        `INSERT INTO staff_passkeys (staff_user_id, credential_id, public_key, sign_count, transports, rp_id, device_label)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        user.id,
        credential.id,
        Buffer.from(credential.publicKey),
        credential.counter,
        (credential.transports ?? []).join(','),
        pending.rpID,
        label,
      );
    logAudit(user.id, user.name, 'PASSKEY_ADDED', 'staff_users', user.id, { passkeyId: Number(result.lastInsertRowid), device: label }, req.ip);
  } catch {
    res.status(409).json({ error: 'This phone is already set up.' });
    return;
  }
  res.status(201).json({ credentialId: credential.id, passkeys: listForUser(user.id) });
}));

// ---- Signing in ----------------------------------------------------------

passkeyRouter.post('/auth/passkeys/login/options', loginLimit, safe(async (req, res) => {
  let rp: { origin: string; rpID: string };
  try {
    rp = resolveRelyingParty(req);
  } catch (err) {
    if (sendOriginError(res, err)) return;
    throw err; // answered as a 500 by safe()
  }
  const credentialId = typeof req.body?.credentialId === 'string' ? req.body.credentialId : '';
  const row = credentialId
    ? (db
        .prepare(
          `SELECT p.credential_id, p.transports, u.active FROM staff_passkeys p
           JOIN staff_users u ON u.id = p.staff_user_id
           WHERE p.credential_id = ? AND p.rp_id = ?`,
        )
        .get(credentialId, rp.rpID) as { credential_id: string; transports: string; active: number } | undefined)
    : undefined;
  if (!row || !row.active) {
    // Removed by the owner, or the account was turned off: the phone forgets it.
    res.status(404).json({ error: 'Fingerprint sign-in is no longer set up for this phone. Use your PIN.', code: 'PASSKEY_REMOVED' });
    return;
  }

  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    timeout: CHALLENGE_TTL_MS,
    userVerification: 'required',
    allowCredentials: [{ id: row.credential_id, transports: row.transports ? row.transports.split(',') : undefined }],
  });
  sweep(loginChallenges);
  if (loginChallenges.size > 2000) loginChallenges.clear();
  const challengeId = crypto.randomBytes(18).toString('base64url');
  loginChallenges.set(challengeId, { challenge: options.challenge, ...rp, expires: Date.now() + CHALLENGE_TTL_MS });
  res.json({ challengeId, options });
}));

passkeyRouter.post('/auth/passkeys/login/verify', loginLimit, safe(async (req, res) => {
  const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId : '';
  const pending = loginChallenges.get(challengeId);
  loginChallenges.delete(challengeId);
  if (!pending || pending.expires < Date.now()) {
    res.status(400).json({ error: 'That took too long. Please try again.', code: 'EXPIRED' });
    return;
  }
  const response = req.body?.response as AuthenticationResponseJSON | undefined;
  if (!response || typeof response !== 'object' || typeof response.id !== 'string') {
    res.status(400).json({ error: 'No answer from the phone.' });
    return;
  }

  const row = db
    .prepare('SELECT * FROM staff_passkeys WHERE credential_id = ? AND rp_id = ?')
    .get(response.id, pending.rpID) as PasskeyRow | undefined;
  const user = row ? getStaffUserById(row.staff_user_id) : null;
  if (!row || !user) {
    res.status(404).json({ error: 'Fingerprint sign-in is no longer set up for this phone. Use your PIN.', code: 'PASSKEY_REMOVED' });
    return;
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.origin,
      expectedRPID: pending.rpID,
      requireUserVerification: true,
      credential: {
        id: row.credential_id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.sign_count,
        transports: row.transports ? (row.transports.split(',') as never) : undefined,
      },
    });
  } catch {
    verification = null;
  }
  if (!verification?.verified) {
    logAudit(user.id, user.name, 'PASSKEY_LOGIN_FAILED', 'staff_users', user.id, { passkeyId: row.id }, req.ip);
    res.status(401).json({ error: 'Fingerprint sign-in failed. Try again or use your PIN.' });
    return;
  }

  db.prepare("UPDATE staff_passkeys SET sign_count = ?, last_used_at = datetime('now') WHERE id = ?").run(
    verification.authenticationInfo.newCounter,
    row.id,
  );
  const token = signSessionToken(user.id, user.role);
  logAudit(user.id, user.name, 'STAFF_BIOMETRIC_LOGIN', 'auth', user.id, { role: user.role, passkeyId: row.id }, req.ip);
  res.json({ token, user });
}));

// ---- Seeing and removing ---------------------------------------------------

passkeyRouter.get('/auth/passkeys', requireStaffAuth, (req: StaffAuthRequest, res) => {
  res.json({ passkeys: req.staffUser!.id > 0 ? listForUser(req.staffUser!.id) : [] });
});

passkeyRouter.delete('/auth/passkeys/:id', requireStaffAuth, (req: StaffAuthRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM staff_passkeys WHERE id = ?').get(id) as PasskeyRow | undefined;
  if (!row || (row.staff_user_id !== req.staffUser!.id && !isOwner(req))) {
    res.status(404).json({ error: 'Not found.' });
    return;
  }
  db.prepare('DELETE FROM staff_passkeys WHERE id = ?').run(id);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'PASSKEY_REMOVED', 'staff_users', row.staff_user_id, { passkeyId: id, device: row.device_label }, req.ip);
  res.json({ passkeys: listForUser(row.staff_user_id) });
});

/** "Turn off on this phone": the phone knows its own passkey id, not the row id. */
passkeyRouter.post('/auth/passkeys/forget', requireStaffAuth, (req: StaffAuthRequest, res) => {
  const credentialId = typeof req.body?.credentialId === 'string' ? req.body.credentialId : '';
  const row = db
    .prepare('SELECT * FROM staff_passkeys WHERE credential_id = ? AND staff_user_id = ?')
    .get(credentialId, req.staffUser!.id) as PasskeyRow | undefined;
  if (row) {
    db.prepare('DELETE FROM staff_passkeys WHERE id = ?').run(row.id);
    logAudit(req.staffUser!.id, req.staffUser!.name, 'PASSKEY_REMOVED', 'staff_users', row.staff_user_id, { passkeyId: row.id, device: row.device_label }, req.ip);
  }
  res.json({ removed: Boolean(row) });
});

/** Owner: see one staff member's phones. */
passkeyRouter.get('/admin/staff/:id/passkeys', requireStaffAuth, (req: StaffAuthRequest, res) => {
  if (!isOwner(req)) {
    res.status(403).json({ error: 'Only the owner can do this.' });
    return;
  }
  res.json({ passkeys: listForUser(Number(req.params.id)) });
});

/** Owner: turn fingerprint sign-in off on every phone of one staff member (lost phone, staff left). */
passkeyRouter.delete('/admin/staff/:id/passkeys', requireStaffAuth, (req: StaffAuthRequest, res) => {
  if (!isOwner(req)) {
    res.status(403).json({ error: 'Only the owner can do this.' });
    return;
  }
  const userId = Number(req.params.id);
  const removed = db.prepare('DELETE FROM staff_passkeys WHERE staff_user_id = ?').run(userId).changes;
  logAudit(req.staffUser!.id, req.staffUser!.name, 'PASSKEYS_REMOVED_ALL', 'staff_users', userId, { removed }, req.ip);
  res.json({ removed });
});

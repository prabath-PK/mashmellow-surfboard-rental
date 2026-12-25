import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from '@mashmellow/database';
import type { StaffRoleName, StaffUserPublic } from '@mashmellow/shared';
import { hasPermission, STAFF_PERMISSIONS } from '@mashmellow/shared';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SESSION_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function isValidPin(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}$/.test(value);
}

export function generateRandomPasswordHash(): string {
  return hashPassword(crypto.randomBytes(32).toString('hex'));
}

interface TokenPayload {
  uid: number;
  role: StaffRoleName;
  exp: number;
}

export function signSessionToken(uid: number, role: StaffRoleName): string {
  const payload: TokenPayload = {
    uid,
    role,
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isDevModeBypassActive(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.REQUIRE_POS_AUTH === 'true') return false;
  if (isOwnerPasscodeConfigured()) return false;
  return !hasOwnerAccount();
}

export function getStaffUserById(id: number): StaffUserPublic | null {
  if (id === -1 && isDevModeBypassActive()) {
    return {
      id: -1,
      name: 'POS Counter (Dev Mode)',
      email: 'dev@mashmellowsurf.local',
      role: 'OWNER',
      permissions: ['*'],
      active: true,
    };
  }
  if (id === 0 && process.env.OWNER_PASSCODE?.trim()) {
    return {
      id: 0,
      name: 'Shop Owner',
      email: 'owner@mashmellowsurf.local',
      role: 'OWNER',
      permissions: ['*'],
      active: true,
    };
  }
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.active,
              CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END as has_pin,
              r.name as role_name, r.permissions_json
       FROM staff_users u
       JOIN staff_roles r ON u.role_id = r.id
       WHERE u.id = ?`,
    )
    .get(id) as
    | {
        id: number;
        name: string;
        email: string;
        active: number;
        has_pin: number;
        role_name: StaffRoleName;
        permissions_json: string;
      }
    | undefined;
  if (!row || !row.active) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role_name,
    permissions: JSON.parse(row.permissions_json) as string[],
    active: Boolean(row.active),
    has_pin: Boolean(row.has_pin),
  };
}

export interface StaffAuthRequest extends Request {
  staffUser?: StaffUserPublic;
}

export function requireStaffAuth(req: StaffAuthRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  const user = getStaffUserById(payload.uid);
  if (!user) {
    res.status(401).json({ error: 'Account inactive or not found.' });
    return;
  }
  req.staffUser = user;
  next();
}

export function requirePermission(permission: string) {
  return (req: StaffAuthRequest, res: Response, next: NextFunction): void => {
    const user = req.staffUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (hasPermission(user, permission)) {
      next();
      return;
    }
    res.status(403).json({ error: permissionDeniedMessage(permission) });
  };
}

/** Name the tick box under Owner Admin → User Role Permissions, not the internal key. */
export function permissionDeniedMessage(...permissions: string[]): string {
  const labels = permissions.map((p) =>
    p === '*' ? 'Owner' : `"${STAFF_PERMISSIONS.find((x) => x.key === p)?.label ?? p}"`,
  );
  if (permissions.includes('*')) return 'Only the owner can do this.';
  return `Permission denied: your role needs ${labels.join(' or ')}. The owner can turn this on under Owner Admin → User Role Permissions.`;
}

export function hasOwnerAccount(): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM staff_users u
       JOIN staff_roles r ON u.role_id = r.id
       WHERE r.name = 'OWNER' AND u.active = 1`,
    )
    .get() as { cnt: number };
  return row.cnt > 0;
}

export function hasPinUsers(): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM staff_users
       WHERE active = 1 AND pin_hash IS NOT NULL AND pin_hash != ''`,
    )
    .get() as { cnt: number };
  return row.cnt > 0;
}

export function isOwnerPasscodeConfigured(): boolean {
  return Boolean(process.env.OWNER_PASSCODE && process.env.OWNER_PASSCODE.trim().length > 0);
}

export function verifyOwnerPasscode(candidate: string): boolean {
  const configured = process.env.OWNER_PASSCODE?.trim();
  if (!configured) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

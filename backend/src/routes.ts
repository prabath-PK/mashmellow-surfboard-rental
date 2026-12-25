import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { db, runInTransaction } from '@mashmellow/database';
import {
  generateRandomPasswordHash,
  getStaffUserById,
  hasOwnerAccount,
  hasPinUsers,
  hashPassword,
  isDevModeBypassActive,
  isOwnerPasscodeConfigured,
  isValidPin,
  permissionDeniedMessage,
  requirePermission,
  requireStaffAuth,
  signSessionToken,
  verifyOwnerPasscode,
  verifyPassword,
  type StaffAuthRequest,
} from './auth.ts';
import {
  calculateLateFee,
  calculateRateForPeriod,
  getLatestExchangeRate,
  getSetting,
  logAudit,
  nextBookingCode,
  normalizeWhatsApp,
  recalculateCustomerLoyalty,
  rentalCodeForRequest,
  resolveSafeUploadPath,
  saveBase64Upload,
  syncRentalTotalsAndInvoice,
} from './utils.ts';
import { getCategoriesWithRatesAndCounts, getCustomerWithLoyalty, getRentalDetailById, getRentalDetailByToken } from './queries.ts';
import { generateInvoicePdfBuffer } from './pdf.ts';
import { sendOrPrepareWhatsApp } from './whatsapp.ts';
import { isSendingConfigured } from './whatsapp/config.ts';
import { whatsappApiRouter } from './whatsapp/routes.ts';
import { passkeyRouter } from './passkeys.ts';
import { recordSignupConsent } from './whatsapp/store.ts';
import { broadcastEvent } from './ws.ts';
import type { Currency, PeriodType, RentalRequestItemInput, StaffRoleName } from '@mashmellow/shared';
import { hasPermission, PERIOD_TYPES, periodLabel, STAFF_PERMISSION_KEYS, STAFF_PERMISSIONS } from '@mashmellow/shared';

export const apiRouter = express.Router();

// Invoice sending over the WhatsApp Cloud API, consent and WhatsApp settings.
apiRouter.use(whatsappApiRouter);
apiRouter.use(passkeyRouter);

// ---------------------------------------------------------------------------
// 1. AUTHENTICATION & FIRST-RUN OWNER SETUP
// ---------------------------------------------------------------------------

const DEFAULT_THEME_CONFIG = {
  mode: 'light' as 'light' | 'dark',
};

function getNormalizedThemeConfig(): { mode: 'light' | 'dark' } {
  const raw = getSetting<{ mode?: unknown }>('theme_config', DEFAULT_THEME_CONFIG);
  return { mode: raw?.mode === 'dark' ? 'dark' : 'light' };
}

// Same list the Role Permissions screen and the staff dashboard use.
const AVAILABLE_STAFF_PERMISSIONS = STAFF_PERMISSIONS;

const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

function getLoginAttemptKey(ip: string | undefined): string {
  return (ip || 'local').trim() || 'local';
}

function checkLoginRateLimit(ip: string | undefined): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (loginFailures.size > 2000) {
    for (const [k, v] of loginFailures) {
      if (v.resetAt <= now) loginFailures.delete(k);
    }
  }
  const entry = loginFailures.get(getLoginAttemptKey(ip));
  if (!entry || entry.resetAt <= now) {
    if (entry) loginFailures.delete(getLoginAttemptKey(ip));
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= LOGIN_MAX_FAILURES) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordFailedLogin(ip: string | undefined): void {
  const now = Date.now();
  const key = getLoginAttemptKey(ip);
  const entry = loginFailures.get(key);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearLoginFailures(ip: string | undefined): void {
  loginFailures.delete(getLoginAttemptKey(ip));
}

function isPinTakenByAnotherUser(pin: string, excludeUserId?: number): boolean {
  const rows = db
    .prepare("SELECT id, pin_hash FROM staff_users WHERE pin_hash IS NOT NULL AND pin_hash != ''")
    .all() as Array<{ id: number; pin_hash: string }>;
  let taken = false;
  for (const row of rows) {
    if (excludeUserId !== undefined && row.id === excludeUserId) continue;
    if (verifyPassword(pin, row.pin_hash)) {
      taken = true;
    }
  }
  return taken;
}

apiRouter.get('/auth/status', (_req, res) => {
  const hasOwner = hasOwnerAccount();
  const ownerPasscodeConfigured = isOwnerPasscodeConfigured();
  const devBypass = isDevModeBypassActive();
  const theme = getNormalizedThemeConfig();
  const shop = getSetting('shop_profile', { shop_name: 'Mashmellow Surfboard Rental' });
  res.json({
    needsOwnerSetup: !hasOwner && !ownerPasscodeConfigured,
    ownerPasscodeConfigured,
    hasOwner,
    hasPinUsers: hasPinUsers(),
    devBypass,
    theme,
    shopName: shop.shop_name || 'Mashmellow Surfboard Rental',
  });
});

apiRouter.post('/auth/dev-session', (_req, res) => {
  if (!isDevModeBypassActive()) {
    res.status(409).json({
      error: 'Development passwordless access is disabled because Owner authentication or production mode is active.',
    });
    return;
  }
  const user = getStaffUserById(-1)!;
  const token = signSessionToken(-1, 'OWNER');
  res.json({ token, user, devBypass: true });
});

function buildInternalStaffEmail(name: string): string {
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '') || 'staff';
  const candidate = `${slug}@mashmellowsurf.local`;
  const existing = db.prepare('SELECT id FROM staff_users WHERE email = ?').get(candidate);
  if (!existing) return candidate;
  return `${slug}.${crypto.randomBytes(3).toString('hex')}@mashmellowsurf.local`;
}

apiRouter.post('/auth/claim-owner', (req, res) => {
  const { name, email, password, pin } = req.body ?? {};
  if (isOwnerPasscodeConfigured()) {
    res.status(409).json({ error: 'Owner passcode is managed by server configuration.' });
    return;
  }
  if (!name || typeof name !== 'string' || name.trim().length < 2) {
    res.status(400).json({ error: 'Owner full name is required.' });
    return;
  }
  if (email && (typeof email !== 'string' || !email.includes('@'))) {
    res.status(400).json({ error: 'Please provide a valid email address or leave it blank.' });
    return;
  }
  const hasPasswordInput = typeof password === 'string' && password.length > 0;
  const hasPinInput = typeof pin === 'string' && pin.trim().length > 0;
  const cleanPin = hasPinInput ? String(pin).trim() : '';

  if (!hasPasswordInput && !hasPinInput) {
    res.status(400).json({ error: 'Set a 4-digit PIN or a password (8+ characters).' });
    return;
  }
  if (hasPinInput && !isValidPin(cleanPin)) {
    res.status(400).json({ error: 'Login PIN must be exactly 4 digits.' });
    return;
  }
  if (hasPasswordInput && password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }

  try {
    const cleanName = name.trim();
    const resolvedEmail =
      typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : buildInternalStaffEmail(cleanName);
    const created = runInTransaction(() => {
      if (hasOwnerAccount()) {
        throw new Error('OWNER_ALREADY_CLAIMED');
      }
      if (cleanPin && isPinTakenByAnotherUser(cleanPin)) {
        throw new Error('PIN_TAKEN');
      }
      const ownerRole = db.prepare("SELECT id FROM staff_roles WHERE name = 'OWNER'").get() as { id: number };
      const passHash = hasPasswordInput ? hashPassword(password) : generateRandomPasswordHash();
      const pinHash = cleanPin ? hashPassword(cleanPin) : null;
      const result = db
        .prepare('INSERT INTO staff_users (name, email, password_hash, pin_hash, role_id, active) VALUES (?, ?, ?, ?, ?, 1)')
        .run(cleanName, resolvedEmail, passHash, pinHash, ownerRole.id);
      const uid = Number(result.lastInsertRowid);
      logAudit(uid, cleanName, 'OWNER_ACCOUNT_CLAIMED', 'staff_users', uid, { email: resolvedEmail, hasPin: Boolean(cleanPin) }, req.ip);
      return uid;
    });
    const user = getStaffUserById(created)!;
    const token = signSessionToken(user.id, user.role);
    res.status(201).json({ token, user });
  } catch (err) {
    if (err instanceof Error && err.message === 'OWNER_ALREADY_CLAIMED') {
      res.status(409).json({ error: 'Owner account has already been claimed.' });
      return;
    }
    if (err instanceof Error && err.message === 'PIN_TAKEN') {
      res.status(409).json({ error: 'That 4-digit PIN is already assigned to another user. Choose a different PIN.' });
      return;
    }
    res.status(500).json({ error: 'Failed to initialize owner account.' });
  }
});

apiRouter.post('/auth/login', (req, res) => {
  const limit = checkLoginRateLimit(req.ip);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    res.status(429).json({ error: 'Too many failed attempts. Please wait a few minutes and try again.' });
    return;
  }

  const { name, username, identifier, email, password, pin } = req.body ?? {};
  const rawId = name ?? username ?? identifier ?? email;
  const loginId = typeof rawId === 'string' ? rawId.trim() : '';

  // Direct 4-digit PIN-only login (no username required)
  if (pin !== undefined && pin !== null && String(pin).trim() !== '') {
    const cleanPin = String(pin).trim();
    if (!isValidPin(cleanPin)) {
      res.status(400).json({ error: 'Enter your 4-digit PIN.' });
      return;
    }

    const pinRows = db
      .prepare(
        `SELECT u.id, u.pin_hash, u.active, r.name as role_name
         FROM staff_users u
         JOIN staff_roles r ON u.role_id = r.id
         WHERE u.active = 1 AND u.pin_hash IS NOT NULL AND u.pin_hash != ''`,
      )
      .all() as Array<{ id: number; pin_hash: string; active: number; role_name: StaffRoleName }>;

    let matchedRow: { id: number; pin_hash: string; active: number; role_name: StaffRoleName } | null = null;
    for (const r of pinRows) {
      if (verifyPassword(cleanPin, r.pin_hash)) {
        matchedRow = r;
      }
    }

    if (!matchedRow) {
      recordFailedLogin(req.ip);
      res.status(401).json({ error: 'Invalid 4-digit PIN.' });
      return;
    }

    clearLoginFailures(req.ip);
    const user = getStaffUserById(matchedRow.id)!;
    const token = signSessionToken(user.id, user.role);
    logAudit(user.id, user.name, 'STAFF_PIN_LOGIN', 'auth', user.id, { role: user.role }, req.ip);
    res.json({ token, user });
    return;
  }

  if (!password || typeof password !== 'string') {
    res.status(400).json({ error: 'Enter your 4-digit PIN or username & password.' });
    return;
  }

  // Optional env OWNER_PASSCODE override check
  if (isOwnerPasscodeConfigured() && (!loginId || loginId.toLowerCase() === 'owner') && verifyOwnerPasscode(password)) {
    clearLoginFailures(req.ip);
    const user = getStaffUserById(0)!;
    const token = signSessionToken(0, 'OWNER');
    logAudit(null, user.name, 'OWNER_PASSCODE_LOGIN', 'auth', 0, {}, req.ip);
    res.json({ token, user });
    return;
  }

  if (!loginId) {
    res.status(400).json({ error: 'Owner / staff name and password are required.' });
    return;
  }

  const rows = db
    .prepare(
      `SELECT u.id, u.password_hash, u.active, r.name as role_name
       FROM staff_users u
       JOIN staff_roles r ON u.role_id = r.id
       WHERE lower(u.name) = lower(?) OR lower(u.email) = lower(?)`,
    )
    .all(loginId, loginId) as Array<{ id: number; password_hash: string; active: number; role_name: StaffRoleName }>;

  const row = rows.find((r) => Boolean(r.active) && verifyPassword(password, r.password_hash));

  if (!row) {
    recordFailedLogin(req.ip);
    res.status(401).json({ error: 'Invalid name or password.' });
    return;
  }

  clearLoginFailures(req.ip);
  const user = getStaffUserById(row.id)!;
  const token = signSessionToken(user.id, user.role);
  logAudit(user.id, user.name, 'STAFF_LOGIN', 'auth', user.id, { role: user.role }, req.ip);
  res.json({ token, user });
});

apiRouter.get('/auth/me', requireStaffAuth, (req: StaffAuthRequest, res) => {
  res.json({ user: req.staffUser });
});

// ---------------------------------------------------------------------------
// 2. PUBLIC GUEST PORTAL (QR REGISTRATION, STATUS, INSPECTIONS, INVOICE PDF)
// ---------------------------------------------------------------------------

apiRouter.get('/public/catalog', (_req, res) => {
  const shop = getSetting('shop_profile', {
    shop_name: 'Mashmellow Surfboard Rental',
    location_name: '',
    phone_whatsapp: '',
    default_currency: 'USD',
    default_country_code: '94',
    terms_version: '2026.1',
    terms_text: '',
  });
  const categories = getCategoriesWithRatesAndCounts().filter((c) => c.active);
  const exchangeRate = getLatestExchangeRate();
  const loyaltyTiers = getSetting('loyalty_tiers', []);
  const theme = getNormalizedThemeConfig();
  res.json({ shop, categories, exchangeRate, loyaltyTiers, theme });
});

apiRouter.get('/public/qr', async (req, res) => {
  const baseUrl = process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')
    ? process.env.APP_URL.replace(/\/+$/, '')
    : `${req.protocol}://${req.get('host')}`;
  const defaultUrl = `${baseUrl}/?portal=guest`;
  const savedQr = getSetting('qr_settings', {
    custom_url: '',
    heading: 'Scan to rent a board',
    subtitle: 'Fill in your rental form on your phone',
  });
  const savedCustomUrl = typeof savedQr?.custom_url === 'string' ? savedQr.custom_url.trim() : '';
  const queryUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  const candidateUrl = queryUrl || savedCustomUrl || defaultUrl;
  const targetUrl = /^https?:\/\/.+/i.test(candidateUrl) ? candidateUrl : defaultUrl;
  const heading =
    typeof savedQr?.heading === 'string' && savedQr.heading.trim()
      ? savedQr.heading.trim()
      : 'Scan to rent a board';
  const subtitle =
    typeof savedQr?.subtitle === 'string' && savedQr.subtitle.trim()
      ? savedQr.subtitle.trim()
      : 'Fill in your rental form on your phone';
  const shop = getSetting('shop_profile', { shop_name: 'Mashmellow Surfboard Rentals' });
  try {
    const [svg, pngDataUrl] = await Promise.all([
      QRCode.toString(targetUrl, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f172a', light: '#ffffff' },
      }),
      QRCode.toDataURL(targetUrl, {
        width: 800,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f172a', light: '#ffffff' },
      }),
    ]);
    res.json({
      url: targetUrl,
      defaultUrl,
      customUrl: savedCustomUrl,
      heading,
      subtitle,
      shopName: shop?.shop_name || 'Mashmellow Surfboard Rentals',
      svg,
      pngDataUrl,
    });
  } catch {
    res.status(500).json({ error: 'Could not generate QR code.' });
  }
});

apiRouter.get('/public/lookup-customer', (req, res) => {
  const raw = String(req.query.whatsapp ?? '');
  const shop = getSetting('shop_profile', { default_country_code: '94' });
  const norm = normalizeWhatsApp(raw, shop.default_country_code);
  if (!norm.valid) {
    res.json({ found: false, normalized: null });
    return;
  }
  const existing = db
    .prepare(
      'SELECT id, first_name, last_name, full_name, email, nationality, hotel_or_stay, passport_or_id, id_photo_path FROM customers WHERE whatsapp_e164 = ?',
    )
    .get(norm.e164) as
    | {
        id: number;
        first_name: string;
        last_name: string;
        full_name: string;
        email: string;
        nationality: string;
        hotel_or_stay: string;
        passport_or_id: string;
        id_photo_path: string;
      }
    | undefined;
  if (!existing) {
    res.json({ found: false, normalized: norm.e164 });
    return;
  }
  const loyalty = db
    .prepare('SELECT current_tier_name, discount_percent FROM loyalty_accounts WHERE customer_id = ?')
    .get(existing.id) as { current_tier_name: string; discount_percent: number } | undefined;

  const trimmedFull = (existing.full_name || '').trim();
  const splitParts = trimmedFull ? trimmedFull.split(/\s+/) : [];
  const firstName = existing.first_name || splitParts[0] || '';
  const lastName = existing.last_name || (splitParts.length > 1 ? splitParts.slice(1).join(' ') : '');

  res.json({
    found: true,
    normalized: norm.e164,
    customer: {
      first_name: firstName,
      last_name: lastName,
      full_name: existing.full_name,
      email: existing.email,
      nationality: existing.nationality,
      hotel_or_stay: existing.hotel_or_stay || '',
      passport_or_id: existing.passport_or_id || '',
      has_id_photo: Boolean(existing.id_photo_path),
      tier_name: loyalty?.current_tier_name ?? 'Wave Starter',
      discount_percent: loyalty?.discount_percent ?? 0,
    },
  });
});

apiRouter.post('/public/requests', (req, res) => {
  const body = req.body ?? {};
  const shop = getSetting('shop_profile', { default_country_code: '94', terms_version: '2026.1' });

  const rawFirstName = String(body.first_name ?? '').trim();
  const rawLastName = String(body.last_name ?? '').trim();
  const rawFullName = String(body.full_name ?? '').trim();
  const nameParts = rawFullName ? rawFullName.split(/\s+/) : [];
  const firstName = rawFirstName || nameParts[0] || '';
  const lastName = rawLastName || (nameParts.length > 1 ? nameParts.slice(1).join(' ') : '');
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim() || rawFullName;

  const whatsappRaw = String(body.whatsapp ?? '').trim();
  const email = String(body.email ?? '').trim();
  const nationality = String(body.nationality ?? '').trim();
  const hotelOrStay = String(body.hotel_or_stay ?? '').trim();
  const passportOrId = String(body.passport_or_id ?? '').trim();
  const idPhotoDataUrl = typeof body.id_photo_data_url === 'string' ? body.id_photo_data_url : '';
  const privacyConsent = Boolean(body.privacy_consent);
  const termsAccepted = Boolean(body.terms_accepted);
  const periodType = (['HOURLY', 'DAILY', 'WEEKLY', 'CUSTOM'].includes(body.period_type) ? body.period_type : 'DAILY') as PeriodType;
  const currency = (['USD', 'LKR'].includes(body.currency) ? body.currency : 'USD') as Currency;
  const requestedStart = String(body.requested_start ?? new Date().toISOString());
  const requestedEnd = String(body.requested_end ?? new Date(Date.now() + 24 * 3600 * 1000).toISOString());
  const notes = String(body.notes ?? '').trim();
  const items = Array.isArray(body.items) ? (body.items as RentalRequestItemInput[]) : [];

  if (!firstName) {
    res.status(400).json({ error: 'First name is required.' });
    return;
  }
  if (!lastName) {
    res.status(400).json({ error: 'Last name is required.' });
    return;
  }
  const norm = normalizeWhatsApp(whatsappRaw, shop.default_country_code);
  if (!norm.valid) {
    res.status(400).json({ error: norm.error });
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'A valid email address is required.' });
    return;
  }
  if (!nationality) {
    res.status(400).json({ error: 'Nationality is required.' });
    return;
  }
  if (!hotelOrStay) {
    res.status(400).json({ error: 'Hotel / stay location is required.' });
    return;
  }
  if (!passportOrId) {
    res.status(400).json({ error: 'Passport number is required.' });
    return;
  }
  if (!privacyConsent || !termsAccepted) {
    res.status(400).json({ error: 'You must accept both the rental terms and privacy consent.' });
    return;
  }
  const validItems = items.filter((it) => Number(it.category_id) > 0 && Number(it.quantity) > 0);
  if (validItems.length === 0) {
    res.status(400).json({ error: 'Select at least one surfboard category and quantity.' });
    return;
  }

  const existingCustomer = db
    .prepare('SELECT id, id_photo_path FROM customers WHERE whatsapp_e164 = ?')
    .get(norm.e164) as { id: number; id_photo_path: string } | undefined;

  if (!idPhotoDataUrl && !existingCustomer?.id_photo_path) {
    res.status(400).json({ error: 'Passport bio page image is required.' });
    return;
  }

  let savedPhotoPath = '';
  if (idPhotoDataUrl) {
    const saved = saveBase64Upload('customers', idPhotoDataUrl, 'guest_id');
    if (!saved.ok) {
      res.status(400).json({ error: saved.error });
      return;
    }
    savedPhotoPath = saved.relativeUrl;
  }

  const created = runInTransaction(() => {
    // Prevent duplicate customer profiles via normalized whatsapp_e164
    let customerId: number;
    if (existingCustomer) {
      customerId = existingCustomer.id;
      db.prepare(
        `UPDATE customers
         SET first_name = ?,
             last_name = ?,
             full_name = ?,
             whatsapp_raw = ?,
             email = CASE WHEN ? != '' THEN ? ELSE email END,
             nationality = CASE WHEN ? != '' THEN ? ELSE nationality END,
             hotel_or_stay = CASE WHEN ? != '' THEN ? ELSE hotel_or_stay END,
             passport_or_id = CASE WHEN ? != '' THEN ? ELSE passport_or_id END,
             id_photo_path = CASE WHEN ? != '' THEN ? ELSE id_photo_path END,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        firstName,
        lastName,
        fullName,
        whatsappRaw,
        email,
        email,
        nationality,
        nationality,
        hotelOrStay,
        hotelOrStay,
        passportOrId,
        passportOrId,
        savedPhotoPath,
        savedPhotoPath,
        customerId,
      );
    } else {
      const cRes = db
        .prepare(
          `INSERT INTO customers (first_name, last_name, full_name, whatsapp_raw, whatsapp_e164, email, nationality, hotel_or_stay, passport_or_id, id_photo_path, privacy_consent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(firstName, lastName, fullName, whatsappRaw, norm.e164, email, nationality, hotelOrStay, passportOrId, savedPhotoPath);
      customerId = Number(cRes.lastInsertRowid);
      db.prepare('INSERT INTO loyalty_accounts (customer_id) VALUES (?)').run(customerId);
    }

    if (savedPhotoPath) {
      db.prepare('INSERT INTO customer_documents (customer_id, doc_type, file_path, mime_type) VALUES (?, ?, ?, ?)').run(
        customerId,
        'ID_PASSPORT',
        savedPhotoPath,
        'image/jpeg',
      );
    }
    recordSignupConsent(customerId, body.whatsapp_opt_in, 'GUEST_CHECKIN', fullName, null);

    // Enrich category names
    const enrichedItems = validItems.map((it) => {
      const cat = db.prepare('SELECT name FROM surfboard_categories WHERE id = ?').get(it.category_id) as
        | { name: string }
        | undefined;
      return {
        category_id: Number(it.category_id),
        category_name: cat?.name ?? 'Surfboard',
        quantity: Math.min(15, Math.max(1, Number(it.quantity))),
      };
    });

    const reqCode = nextBookingCode();
    const rRes = db
      .prepare(
        `INSERT INTO rental_requests (request_code, customer_id, requested_start, requested_end, period_type, currency, items_json, terms_accepted, terms_version, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'PENDING')`,
      )
      .run(
        reqCode,
        customerId,
        requestedStart,
        requestedEnd,
        periodType,
        currency,
        JSON.stringify(enrichedItems),
        shop.terms_version ?? '2026.1',
        notes,
      );

    db.prepare(
      `INSERT INTO notifications (channel, recipient_type, event_type, title, message, payload_json, status)
       VALUES ('IN_APP', 'STAFF', 'REQUEST_CREATED', ?, ?, ?, 'UNREAD')`,
    ).run(
      'New QR Rental Request',
      `${fullName} (${norm.e164}) submitted ${reqCode}.`,
      JSON.stringify({ requestId: Number(rRes.lastInsertRowid), requestCode: reqCode }),
    );

    return {
      requestId: Number(rRes.lastInsertRowid),
      requestCode: reqCode,
      customerId,
      whatsappE164: norm.e164,
    };
  });

  broadcastEvent('request:created', created);
  res.status(201).json(created);
});

apiRouter.get('/public/rentals/:token', (req, res) => {
  const rental = getRentalDetailByToken(req.params.token);
  if (!rental) {
    res.status(404).json({ error: 'Rental pass not found.' });
    return;
  }
  res.json({ rental });
});

apiRouter.post('/public/rentals/:token/confirm-handover', (req, res) => {
  const { inspectionId, guestAckName, signatureData } = req.body ?? {};
  const rental = getRentalDetailByToken(req.params.token);
  if (!rental) {
    res.status(404).json({ error: 'Rental pass not found.' });
    return;
  }
  if (!guestAckName || typeof guestAckName !== 'string' || guestAckName.trim().length < 2) {
    res.status(400).json({ error: 'Full name acknowledgement is required.' });
    return;
  }

  runInTransaction(() => {
    const targetIns = inspectionId
      ? db
          .prepare("SELECT * FROM inspections WHERE id = ? AND rental_id = ? AND inspection_type = 'HANDOVER'")
          .get(Number(inspectionId), rental.id)
      : db
          .prepare("SELECT * FROM inspections WHERE rental_id = ? AND inspection_type = 'HANDOVER' AND guest_confirmed_at IS NULL")
          .all(rental.id);

    const list = Array.isArray(targetIns) ? targetIns : targetIns ? [targetIns] : [];
    if (list.length === 0) {
      throw new Error('NO_PENDING_HANDOVER');
    }

    for (const ins of list as Array<{ id: number; staff_confirmed_at: string | null }>) {
      db.prepare(
        `UPDATE inspections
         SET guest_confirmed_at = datetime('now'),
             guest_ack_name = ?,
             guest_signature_data = ?,
             immutable_locked = CASE WHEN staff_confirmed_at IS NOT NULL THEN 1 ELSE immutable_locked END
         WHERE id = ?`,
      ).run(guestAckName.trim(), typeof signatureData === 'string' ? signatureData.slice(0, 120000) : '', ins.id);
    }

    logAudit(null, guestAckName.trim(), 'GUEST_HANDOVER_CONFIRMED', 'rentals', rental.id, {
      rentalCode: rental.rental_code,
    }, req.ip);
  });

  const updated = getRentalDetailByToken(req.params.token);
  broadcastEvent('rental:updated', { rentalId: rental.id });
  res.json({ rental: updated });
});

apiRouter.post('/public/rentals/:token/acknowledge-return', (req, res) => {
  const { inspectionId, guestAckName, signatureData } = req.body ?? {};
  const rental = getRentalDetailByToken(req.params.token);
  if (!rental) {
    res.status(404).json({ error: 'Rental pass not found.' });
    return;
  }
  if (!guestAckName || typeof guestAckName !== 'string' || guestAckName.trim().length < 2) {
    res.status(400).json({ error: 'Full name acknowledgement is required.' });
    return;
  }

  runInTransaction(() => {
    const rows = inspectionId
      ? [
          db
            .prepare("SELECT * FROM inspections WHERE id = ? AND rental_id = ? AND inspection_type = 'RETURN'")
            .get(Number(inspectionId), rental.id),
        ].filter(Boolean)
      : db
          .prepare("SELECT * FROM inspections WHERE rental_id = ? AND inspection_type = 'RETURN' AND guest_confirmed_at IS NULL")
          .all(rental.id);

    if (rows.length === 0) {
      throw new Error('NO_PENDING_RETURN');
    }

    for (const ins of rows as Array<{ id: number }>) {
      db.prepare(
        `UPDATE inspections
         SET guest_confirmed_at = datetime('now'),
             guest_ack_name = ?,
             guest_signature_data = ?,
             immutable_locked = 1
         WHERE id = ?`,
      ).run(guestAckName.trim(), typeof signatureData === 'string' ? signatureData.slice(0, 120000) : '', ins.id);
    }

    logAudit(null, guestAckName.trim(), 'GUEST_RETURN_ACKNOWLEDGED', 'rentals', rental.id, {
      rentalCode: rental.rental_code,
    }, req.ip);
  });

  const updated = getRentalDetailByToken(req.params.token);
  broadcastEvent('rental:updated', { rentalId: rental.id });
  res.json({ rental: updated });
});

apiRouter.get('/public/rentals/:token/invoice.pdf', async (req, res) => {
  const rental = getRentalDetailByToken(req.params.token);
  if (!rental) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  // The guest pass link is not a permanent invoice URL: it stops serving the
  // PDF 30 days after the invoice is finalized.
  const finalizedAt = rental.invoice?.finalized_at ? Date.parse(`${rental.invoice.finalized_at.replace(' ', 'T')}Z`) : NaN;
  if (Number.isFinite(finalizedAt) && Date.now() - finalizedAt > 30 * 24 * 3600 * 1000) {
    res.status(410).json({ error: 'This invoice link has expired. Please ask the shop to send your invoice again.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const pdfBuffer = await generateInvoicePdfBuffer(rental);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${rental.invoice?.invoice_number ?? rental.rental_code}.pdf"`);
    res.send(pdfBuffer);
  } catch {
    res.status(500).json({ error: 'Failed to generate PDF invoice.' });
  }
});

// ---------------------------------------------------------------------------
// 3. PROTECTED FILE UPLOADS SERVING (CUSTOMER ID DOCS & INSPECTION PHOTOS)
// ---------------------------------------------------------------------------

apiRouter.get('/uploads/:folder/:filename', requireStaffAuth, (req, res) => {
  const resolved = resolveSafeUploadPath(req.params.folder, req.params.filename);
  if (!resolved) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  res.sendFile(resolved);
});

// ---------------------------------------------------------------------------
// 4. PROTECTED STAFF DASHBOARD & OPERATIONS
// ---------------------------------------------------------------------------

apiRouter.get('/dashboard/summary', requireStaffAuth, requirePermission('dashboard:view'), (_req, res) => {
  const boardStats = db
    .prepare(
      `SELECT
        COUNT(*) as total_boards,
        COALESCE(SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END), 0) as available_boards,
        COALESCE(SUM(CASE WHEN status = 'RENTED' THEN 1 ELSE 0 END), 0) as rented_boards,
        COALESCE(SUM(CASE WHEN status = 'RESERVED' THEN 1 ELSE 0 END), 0) as reserved_boards,
        COALESCE(SUM(CASE WHEN status = 'MAINTENANCE' THEN 1 ELSE 0 END), 0) as maintenance_boards,
        COALESCE(SUM(CASE WHEN status = 'RETIRED' THEN 1 ELSE 0 END), 0) as retired_boards
       FROM surfboards`,
    )
    .get() as Record<string, number>;

  const damagedHoldCount = (
    db.prepare("SELECT COUNT(*) as cnt FROM rental_items WHERE item_status = 'DAMAGED_HOLD'").get() as { cnt: number }
  ).cnt;

  const maintenanceBoards = db
    .prepare(
      `SELECT s.id, s.board_number, s.brand, s.model, s.length_ft, s.condition_notes, c.name as category_name
       FROM surfboards s
       JOIN surfboard_categories c ON s.category_id = c.id
       WHERE s.status = 'MAINTENANCE'
       ORDER BY s.board_number ASC`,
    )
    .all();

  const damagesTodayRow = db
    .prepare(
      `SELECT
        COUNT(d.id) as incident_count,
        COUNT(DISTINCT i.board_id) as boards_count,
        COALESCE(SUM(CASE WHEN d.currency = 'USD' THEN d.assessed_fee ELSE d.assessed_fee / COALESCE(r.exchange_rate_lkr_per_usd, 300) END), 0) as fee_usd_eq
       FROM inspection_damages d
       JOIN inspections i ON d.inspection_id = i.id
       JOIN rentals r ON i.rental_id = r.id
       WHERE d.is_pre_existing = 0 AND date(i.created_at) = date('now')`,
    )
    .get() as { incident_count: number; boards_count: number; fee_usd_eq: number };

  const unresolvedDamagesCount = (
    db
      .prepare('SELECT COUNT(*) as cnt FROM inspection_damages WHERE is_pre_existing = 0 AND resolved = 0')
      .get() as { cnt: number }
  ).cnt;

  const damagesTodayList = db
    .prepare(
      `SELECT d.id, d.zone, d.severity, d.description, d.assessed_fee, d.currency, d.resolved,
              COALESCE(dt.name, d.zone) as damage_name,
              s.board_number, r.rental_code, c.full_name as customer_name, i.created_at
       FROM inspection_damages d
       JOIN inspections i ON d.inspection_id = i.id
       JOIN surfboards s ON i.board_id = s.id
       JOIN rentals r ON i.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       LEFT JOIN damage_types dt ON d.damage_type_id = dt.id
       WHERE d.is_pre_existing = 0 AND date(i.created_at) = date('now')
       ORDER BY i.id DESC, d.id DESC
       LIMIT 15`,
    )
    .all();

  const pendingRequests = (
    db.prepare("SELECT COUNT(*) as cnt FROM rental_requests WHERE status = 'PENDING'").get() as { cnt: number }
  ).cnt;
  const activeRentals = (
    db.prepare("SELECT COUNT(*) as cnt FROM rentals WHERE status IN ('ALLOCATED','ACTIVE','PARTIAL_RETURN')").get() as {
      cnt: number;
    }
  ).cnt;
  const overdueRentals = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM rentals WHERE status IN ('ACTIVE','PARTIAL_RETURN') AND datetime(expected_return_time) < datetime('now')",
      )
      .get() as { cnt: number }
  ).cnt;

  const dueSoonRentals = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM rentals
         WHERE status IN ('ALLOCATED','ACTIVE','PARTIAL_RETURN')
           AND datetime(expected_return_time) >= datetime('now')
           AND datetime(expected_return_time) <= datetime('now', '+24 hours')`,
      )
      .get() as { cnt: number }
  ).cnt;

  const todayRentalsCreated = (
    db.prepare("SELECT COUNT(*) as cnt FROM rentals WHERE date(created_at) = date('now')").get() as { cnt: number }
  ).cnt;
  const todayHandovers = (
    db.prepare("SELECT COUNT(*) as cnt FROM rental_items WHERE handover_at IS NOT NULL AND date(handover_at) = date('now')").get() as {
      cnt: number;
    }
  ).cnt;
  const todayReturns = (
    db.prepare("SELECT COUNT(*) as cnt FROM rental_items WHERE return_at IS NOT NULL AND date(return_at) = date('now')").get() as {
      cnt: number;
    }
  ).cnt;
  const todayCompletedRentals = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM rentals WHERE status = 'COMPLETED' AND actual_return_time IS NOT NULL AND date(actual_return_time) = date('now')")
      .get() as { cnt: number }
  ).cnt;
  const todayQrRequests = (
    db.prepare("SELECT COUNT(*) as cnt FROM rental_requests WHERE date(created_at) = date('now')").get() as { cnt: number }
  ).cnt;

  const todayRevenueRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount ELSE 0 END), 0) as usd,
        COALESCE(SUM(CASE WHEN currency = 'LKR' THEN amount ELSE 0 END), 0) as lkr,
        COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount ELSE amount / COALESCE((SELECT exchange_rate_lkr_per_usd FROM rentals WHERE rentals.id = payments.rental_id), 300) END), 0) as usd_eq,
        COUNT(*) as tx_count
       FROM payments
       WHERE date(paid_at) = date('now')`,
    )
    .get() as { usd: number; lkr: number; usd_eq: number; tx_count: number };

  const revenueUsd = (
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount ELSE amount / COALESCE((SELECT exchange_rate_lkr_per_usd FROM rentals WHERE rentals.id = payments.rental_id), 300) END), 0) as total
         FROM payments`,
      )
      .get() as { total: number }
  ).total;

  const depositsHeldRow = db
    .prepare(
      `SELECT
        COUNT(*) as cnt,
        COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount ELSE 0 END), 0) as usd,
        COALESCE(SUM(CASE WHEN currency = 'LKR' THEN amount ELSE 0 END), 0) as lkr
       FROM deposits
       WHERE status = 'HELD'`,
    )
    .get() as { cnt: number; usd: number; lkr: number };

  const outstandingRow = db
    .prepare(
      `SELECT
        COUNT(*) as cnt,
        COALESCE(SUM(CASE WHEN currency = 'USD' THEN balance_due ELSE balance_due / COALESCE(exchange_rate_lkr_per_usd, 300) END), 0) as usd_eq
       FROM invoices
       WHERE status != 'VOID' AND balance_due > 0.01`,
    )
    .get() as { cnt: number; usd_eq: number };

  const totalCustomers = (db.prepare('SELECT COUNT(*) as cnt FROM customers').get() as { cnt: number }).cnt;

  const unreadNotifications = db
    .prepare("SELECT * FROM notifications WHERE recipient_type = 'STAFF' ORDER BY id DESC LIMIT 20")
    .all();

  res.json({
    boardStats: {
      ...boardStats,
      damaged_hold_items: damagedHoldCount,
    },
    maintenanceBoards,
    damageSummary: {
      todayIncidents: damagesTodayRow.incident_count,
      todayBoards: damagesTodayRow.boards_count,
      todayFeeUsd: Number(damagesTodayRow.fee_usd_eq.toFixed(2)),
      unresolvedTotal: unresolvedDamagesCount,
      todayList: damagesTodayList,
    },
    todayStats: {
      rentalsCreated: todayRentalsCreated,
      handovers: todayHandovers,
      returns: todayReturns,
      completedRentals: todayCompletedRentals,
      qrRequests: todayQrRequests,
      revenueUsd: Number(todayRevenueRow.usd.toFixed(2)),
      revenueLkr: Math.round(todayRevenueRow.lkr),
      revenueUsdEq: Number(todayRevenueRow.usd_eq.toFixed(2)),
      paymentCount: todayRevenueRow.tx_count,
    },
    depositsHeld: {
      count: depositsHeldRow.cnt,
      usd: Number(depositsHeldRow.usd.toFixed(2)),
      lkr: Math.round(depositsHeldRow.lkr),
    },
    outstandingBalance: {
      invoiceCount: outstandingRow.cnt,
      usdEq: Number(outstandingRow.usd_eq.toFixed(2)),
    },
    totalCustomers,
    pendingRequests,
    activeRentals,
    overdueRentals,
    dueSoonRentals,
    revenueUsd: Number(revenueUsd.toFixed(2)),
    exchangeRate: getLatestExchangeRate(),
    notifications: unreadNotifications,
  });
});

apiRouter.get('/dashboard/daily-summary', requireStaffAuth, requirePermission('dashboard:view'), (req, res) => {
  const serverTodayRow = db.prepare("SELECT date('now') as today").get() as { today: string };
  const serverToday = serverTodayRow.today;
  const rawDate = typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : serverToday;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.' });
    return;
  }
  const parsedDate = new Date(`${rawDate}T00:00:00Z`);
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== rawDate) {
    res.status(400).json({ error: 'Invalid calendar date.' });
    return;
  }

  const isToday = rawDate === serverToday;

  const boardStats = db
    .prepare(
      `SELECT
        COUNT(*) as total_boards,
        COALESCE(SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END), 0) as available_boards,
        COALESCE(SUM(CASE WHEN status = 'RENTED' THEN 1 ELSE 0 END), 0) as rented_boards,
        COALESCE(SUM(CASE WHEN status = 'MAINTENANCE' THEN 1 ELSE 0 END), 0) as maintenance_boards
       FROM surfboards`,
    )
    .get() as { total_boards: number; available_boards: number; rented_boards: number; maintenance_boards: number };

  const damageHoldNow = (
    db.prepare("SELECT COUNT(*) as cnt FROM rental_items WHERE item_status = 'DAMAGED_HOLD'").get() as { cnt: number }
  ).cnt;

  // Boards handed over on the selected date
  const boardsOutList = db
    .prepare(
      `SELECT ri.id as rental_item_id, ri.rental_id, r.rental_code,
              c.full_name as customer_name, s.board_number, sc.name as category_name,
              ri.item_status, ri.handover_at,
              COALESCE(ri.expected_return_time, r.expected_return_time) as expected_return_time
       FROM rental_items ri
       JOIN rentals r ON ri.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       JOIN surfboards s ON ri.board_id = s.id
       JOIN surfboard_categories sc ON ri.category_id = sc.id
       WHERE ri.handover_at IS NOT NULL AND date(ri.handover_at) = ?
       ORDER BY ri.handover_at DESC, ri.id DESC`,
    )
    .all(rawDate) as Array<{
    rental_item_id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    board_number: string;
    category_name: string;
    item_status: string;
    handover_at: string;
    expected_return_time: string;
  }>;

  // Boards allocated/scheduled to go out on the selected date (not yet handed over)
  const boardsAllocated = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM rental_items ri
         JOIN rentals r ON ri.rental_id = r.id
         WHERE ri.item_status = 'ALLOCATED'
           AND r.status IN ('ALLOCATED','ACTIVE','PARTIAL_RETURN')
           AND date(r.start_time) = ?`,
      )
      .get(rawDate) as { cnt: number }
  ).cnt;

  // Boards returned on the selected date
  const returnsRaw = db
    .prepare(
      `SELECT ri.id as rental_item_id, ri.rental_id, r.rental_code,
              c.full_name as customer_name, s.board_number, sc.name as category_name,
              ri.item_status, ri.return_at,
              COALESCE(ri.expected_return_time, r.expected_return_time) as expected_return_time
       FROM rental_items ri
       JOIN rentals r ON ri.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       JOIN surfboards s ON ri.board_id = s.id
       JOIN surfboard_categories sc ON ri.category_id = sc.id
       WHERE ri.return_at IS NOT NULL AND date(ri.return_at) = ?
       ORDER BY ri.return_at DESC, ri.id DESC`,
    )
    .all(rawDate) as Array<{
    rental_item_id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    board_number: string;
    category_name: string;
    item_status: string;
    return_at: string;
    expected_return_time: string;
  }>;

  const parseTimestampMs = (ts: string | null | undefined): number => {
    if (!ts) return NaN;
    const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T');
    const withZone = /(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`;
    return new Date(withZone).getTime();
  };

  const returnsList = returnsRaw.map((row) => {
    const retMs = parseTimestampMs(row.return_at);
    const dueMs = parseTimestampMs(row.expected_return_time);
    return {
      ...row,
      was_late: Number.isFinite(retMs) && Number.isFinite(dueMs) && retMs > dueMs,
    };
  });
  const returnedLateCount = returnsList.filter((r) => r.was_late).length;

  // Boards late to return (per-board expected_return_time)
  const lateRows = db
    .prepare(
      `SELECT ri.id as rental_item_id, ri.rental_id, r.rental_code,
              c.full_name as customer_name, c.whatsapp_e164 as customer_whatsapp,
              s.board_number, sc.name as category_name,
              COALESCE(ri.expected_return_time, r.expected_return_time) as expected_return_time,
              ri.handover_at, r.currency
       FROM rental_items ri
       JOIN rentals r ON ri.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       JOIN surfboards s ON ri.board_id = s.id
       JOIN surfboard_categories sc ON ri.category_id = sc.id
       WHERE ri.item_status = 'HANDED_OVER'
         AND r.status IN ('ACTIVE','PARTIAL_RETURN')
         AND (
           (? = 1 AND datetime(COALESCE(ri.expected_return_time, r.expected_return_time)) < datetime('now'))
           OR (? = 0 AND datetime(COALESCE(ri.expected_return_time, r.expected_return_time)) < datetime(?, '+1 day'))
         )
       ORDER BY datetime(COALESCE(ri.expected_return_time, r.expected_return_time)) ASC`,
    )
    .all(isToday ? 1 : 0, isToday ? 1 : 0, rawDate) as Array<{
    rental_item_id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    customer_whatsapp: string;
    board_number: string;
    category_name: string;
    expected_return_time: string;
    handover_at: string | null;
    currency: Currency;
  }>;

  const refLateMs = isToday ? Date.now() : new Date(`${rawDate}T23:59:59Z`).getTime();
  const lateBoardsList = lateRows.map((row) => {
    const dueMs = parseTimestampMs(row.expected_return_time);
    const hoursLate = Number.isFinite(dueMs) ? Math.max(0.1, Math.round(((refLateMs - dueMs) / 3600000) * 10) / 10) : 0;
    return {
      ...row,
      hours_late: hoursLate,
    };
  });

  // Damaged boards & incidents recorded on selected date
  const damagedRows = db
    .prepare(
      `SELECT d.id, i.rental_id, r.rental_code, c.full_name as customer_name,
              s.board_number, i.board_id,
              COALESCE(dt.name, d.zone) as damage_name,
              d.zone, d.severity, d.description, d.assessed_fee, d.currency, d.resolved,
              i.created_at, COALESCE(r.exchange_rate_lkr_per_usd, 300) as fx_rate
       FROM inspection_damages d
       JOIN inspections i ON d.inspection_id = i.id
       JOIN rentals r ON i.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       JOIN surfboards s ON i.board_id = s.id
       LEFT JOIN damage_types dt ON d.damage_type_id = dt.id
       WHERE d.is_pre_existing = 0 AND date(i.created_at) = ?
       ORDER BY i.created_at DESC, d.id DESC`,
    )
    .all(rawDate) as Array<{
    id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    board_number: string;
    board_id: number;
    damage_name: string;
    zone: string;
    severity: string;
    description: string;
    assessed_fee: number;
    currency: Currency;
    resolved: number;
    created_at: string;
    fx_rate: number;
  }>;

  const damagedBoardIds = new Set(damagedRows.map((d) => d.board_id));
  const damageFeeUsdEq = damagedRows.reduce(
    (sum, d) => sum + (d.currency === 'USD' ? d.assessed_fee : d.assessed_fee / (d.fx_rate || 300)),
    0,
  );
  const damagedList = damagedRows.map(({ board_id: _bId, resolved, ...rest }) => ({
    ...rest,
    resolved: Boolean(resolved),
  }));

  // Format QR request items_json safely
  const formatQrRow = (row: {
    id: number;
    request_code: string;
    customer_name: string;
    customer_whatsapp: string;
    period_type: PeriodType;
    currency: Currency;
    status: string;
    requested_start: string;
    requested_end: string;
    created_at: string;
    items_json: string;
  }) => {
    let itemsSummary = '';
    try {
      const parsed = JSON.parse(row.items_json) as Array<{ quantity?: number; category_name?: string }>;
      if (Array.isArray(parsed)) {
        itemsSummary = parsed
          .map((i) => `${i.quantity ?? 1}× ${i.category_name || 'Board'}`)
          .join(', ');
      }
    } catch {
      itemsSummary = '';
    }
    const { items_json: _rawItems, ...rest } = row;
    return { ...rest, items_summary: itemsSummary };
  };

  // All currently waiting QR requests
  const qrWaitingRaw = db
    .prepare(
      `SELECT rr.id, rr.request_code, c.full_name as customer_name, c.whatsapp_e164 as customer_whatsapp,
              rr.period_type, rr.currency, rr.status, rr.requested_start, rr.requested_end,
              rr.created_at, rr.items_json
       FROM rental_requests rr
       JOIN customers c ON rr.customer_id = c.id
       WHERE rr.status = 'PENDING'
       ORDER BY rr.created_at ASC, rr.id ASC`,
    )
    .all() as Array<any>;
  const qrWaitingList = qrWaitingRaw.map(formatQrRow);

  // QR requests submitted on selected date
  const qrOnDateRaw = db
    .prepare(
      `SELECT rr.id, rr.request_code, c.full_name as customer_name, c.whatsapp_e164 as customer_whatsapp,
              rr.period_type, rr.currency, rr.status, rr.requested_start, rr.requested_end,
              rr.created_at, rr.items_json
       FROM rental_requests rr
       JOIN customers c ON rr.customer_id = c.id
       WHERE date(rr.created_at) = ?
       ORDER BY rr.created_at DESC, rr.id DESC`,
    )
    .all(rawDate) as Array<any>;
  const qrOnDateList = qrOnDateRaw.map(formatQrRow);

  const qrWaitingFromDate = qrOnDateList.filter((r) => r.status === 'PENDING').length;
  const qrApprovedOnDate = qrOnDateList.filter((r) => r.status === 'APPROVED' || r.status === 'CONVERTED').length;
  const qrRejectedOnDate = qrOnDateList.filter((r) => r.status === 'REJECTED').length;

  // Rentals created & extensions on selected date
  const rentalsCreated = (
    db.prepare('SELECT COUNT(*) as cnt FROM rentals WHERE date(created_at) = ?').get(rawDate) as { cnt: number }
  ).cnt;

  const extensionsList = db
    .prepare(
      `SELECT ra.id, ra.rental_id, r.rental_code, c.full_name as customer_name,
              ra.amount, ra.reason, r.currency, ra.created_at
       FROM rental_adjustments ra
       JOIN rentals r ON ra.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       WHERE ra.adjustment_type = 'EXTENSION' AND date(ra.created_at) = ?
       ORDER BY ra.created_at DESC, ra.id DESC`,
    )
    .all(rawDate) as Array<{
    id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    amount: number;
    reason: string;
    currency: Currency;
    created_at: string;
  }>;

  // Payments on selected date
  const paymentsList = db
    .prepare(
      `SELECT p.id, p.rental_id, r.rental_code, c.full_name as customer_name,
              p.amount, p.currency, p.method, p.reference, p.paid_at,
              COALESCE(r.exchange_rate_lkr_per_usd, 300) as fx_rate
       FROM payments p
       JOIN rentals r ON p.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       WHERE date(p.paid_at) = ?
       ORDER BY p.paid_at DESC, p.id DESC`,
    )
    .all(rawDate) as Array<{
    id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    amount: number;
    currency: Currency;
    method: string;
    reference: string;
    paid_at: string;
    fx_rate: number;
  }>;

  let revenueUsd = 0;
  let revenueLkr = 0;
  let revenueUsdEq = 0;
  for (const p of paymentsList) {
    if (p.currency === 'USD') {
      revenueUsd += p.amount;
      revenueUsdEq += p.amount;
    } else {
      revenueLkr += p.amount;
      revenueUsdEq += p.amount / (p.fx_rate || 300);
    }
  }
  const cleanPaymentsList = paymentsList;

  // Unified chronological activity feed for the selected date
  const activityFeed: Array<{
    id: string;
    type: 'HANDOVER' | 'RETURN' | 'DAMAGE' | 'QR_REQUEST' | 'PAYMENT' | 'EXTENSION';
    timestamp: string;
    title: string;
    subtitle: string;
    rental_id?: number;
    request_id?: number;
    severity?: string;
    amount_label?: string;
  }> = [];

  for (const b of boardsOutList) {
    activityFeed.push({
      id: `out-${b.rental_item_id}`,
      type: 'HANDOVER',
      timestamp: b.handover_at,
      title: `Board ${b.board_number} handed over`,
      subtitle: `${b.customer_name} · ${b.rental_code} · ${b.category_name}`,
      rental_id: b.rental_id,
    });
  }
  for (const ret of returnsList) {
    activityFeed.push({
      id: `ret-${ret.rental_item_id}`,
      type: 'RETURN',
      timestamp: ret.return_at,
      title: `Board ${ret.board_number} returned${ret.was_late ? ' (late)' : ''}`,
      subtitle: `${ret.customer_name} · ${ret.rental_code} · ${ret.category_name}`,
      rental_id: ret.rental_id,
    });
  }
  for (const d of damagedList) {
    activityFeed.push({
      id: `dmg-${d.id}`,
      type: 'DAMAGE',
      timestamp: d.created_at,
      title: `Damage on ${d.board_number}: ${d.damage_name}`,
      subtitle: `${d.customer_name} · ${d.rental_code} · ${d.zone}`,
      rental_id: d.rental_id,
      severity: d.severity,
      amount_label: `${d.currency} ${d.assessed_fee.toLocaleString()}`,
    });
  }
  for (const q of qrOnDateList) {
    activityFeed.push({
      id: `qr-${q.id}`,
      type: 'QR_REQUEST',
      timestamp: q.created_at,
      title: `QR Request ${q.request_code} (${q.status})`,
      subtitle: `${q.customer_name} · ${q.items_summary || periodLabel(q.period_type)}`,
      request_id: q.id,
    });
  }
  for (const p of cleanPaymentsList) {
    activityFeed.push({
      id: `pay-${p.id}`,
      type: 'PAYMENT',
      timestamp: p.paid_at,
      title: `Payment received (${p.method})`,
      subtitle: `${p.customer_name} · ${p.rental_code}${p.reference ? ` · ${p.reference}` : ''}`,
      rental_id: p.rental_id,
      amount_label: `${p.currency} ${p.amount.toLocaleString()}`,
    });
  }
  for (const ext of extensionsList) {
    activityFeed.push({
      id: `ext-${ext.id}`,
      type: 'EXTENSION',
      timestamp: ext.created_at,
      title: `Rental extended · ${ext.rental_code}`,
      subtitle: `${ext.customer_name} · ${ext.reason}`,
      rental_id: ext.rental_id,
      amount_label: ext.amount > 0 ? `${ext.currency} ${ext.amount.toLocaleString()}` : undefined,
    });
  }

  activityFeed.sort((a, b) => {
    const am = parseTimestampMs(a.timestamp);
    const bm = parseTimestampMs(b.timestamp);
    if (!Number.isFinite(am) || !Number.isFinite(bm)) return b.timestamp.localeCompare(a.timestamp);
    return bm - am;
  });

  res.json({
    date: rawDate,
    serverToday,
    isToday,
    exchangeRate: getLatestExchangeRate(),
    kpis: {
      boardsOut: boardsOutList.length,
      boardsAllocated,
      boardsReturned: returnsList.length,
      lateBoards: lateBoardsList.length,
      returnedLateCount,
      damagedBoards: damagedBoardIds.size,
      damageIncidents: damagedList.length,
      damageFeeUsdEq: Number(damageFeeUsdEq.toFixed(2)),
      damageHoldNow,
      qrWaitingNow: qrWaitingList.length,
      qrReceivedOnDate: qrOnDateList.length,
      qrWaitingFromDate,
      qrApprovedOnDate,
      qrRejectedOnDate,
      rentalsCreated,
      extensionsCount: extensionsList.length,
      revenueUsd: Number(revenueUsd.toFixed(2)),
      revenueLkr: Math.round(revenueLkr),
      revenueUsdEq: Number(revenueUsdEq.toFixed(2)),
      paymentCount: cleanPaymentsList.length,
      maintenanceNow: boardStats.maintenance_boards,
      availableNow: boardStats.available_boards,
      rentedNow: boardStats.rented_boards,
      totalBoards: boardStats.total_boards,
    },
    boardsOutList,
    lateBoardsList,
    damagedList,
    qrWaitingList,
    qrOnDateList,
    returnsList,
    paymentsList: cleanPaymentsList,
    activityFeed: activityFeed.slice(0, 120),
  });
});

apiRouter.post('/notifications/mark-read', requireStaffAuth, (_req, res) => {
  db.prepare("UPDATE notifications SET status = 'READ' WHERE recipient_type = 'STAFF' AND status = 'UNREAD'").run();
  res.json({ ok: true });
});

// Rental Requests
apiRouter.get('/requests', requireStaffAuth, (req, res) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
  const sql = `
    SELECT rr.*, c.full_name as customer_name, c.whatsapp_e164 as customer_whatsapp,
           c.email as customer_email, c.nationality as customer_nationality,
           c.hotel_or_stay as customer_hotel_or_stay,
           c.passport_or_id as customer_passport_or_id,
           CASE WHEN c.id_photo_path != '' THEN 1 ELSE 0 END as customer_has_id_photo,
           COALESCE(l.current_tier_name, 'Wave Starter') as customer_loyalty_tier,
           COALESCE(l.discount_percent, 0) as customer_discount_percent
    FROM rental_requests rr
    JOIN customers c ON rr.customer_id = c.id
    LEFT JOIN loyalty_accounts l ON l.customer_id = c.id
    ${statusFilter ? 'WHERE rr.status = ?' : ''}
    ORDER BY rr.id DESC
  `;
  const rows = (statusFilter ? db.prepare(sql).all(statusFilter) : db.prepare(sql).all()) as any[];
  res.json({
    requests: rows.map((r) => ({
      ...r,
      items: JSON.parse(r.items_json),
      terms_accepted: Boolean(r.terms_accepted),
      customer_has_id_photo: Boolean(r.customer_has_id_photo),
    })),
  });
});

// Staff at the counter register a customer and save the rental to the QR Queue,
// so another staff member can allocate boards and hand them over later.
apiRouter.post('/requests', requireStaffAuth, (req: StaffAuthRequest, res) => {
  const user = req.staffUser!;
  if (!hasPermission(user, 'rentals:manage') && !hasPermission(user, 'customers:manage')) {
    res.status(403).json({ error: permissionDeniedMessage('rentals:manage', 'customers:manage') });
    return;
  }
  const body = req.body ?? {};
  const customerId = Number(body.customerId);
  const customer = db.prepare('SELECT id, full_name, whatsapp_e164 FROM customers WHERE id = ?').get(customerId) as
    | { id: number; full_name: string; whatsapp_e164: string }
    | undefined;
  if (!customer) {
    res.status(400).json({ error: 'Save the customer first.' });
    return;
  }
  const periodType = (PERIOD_TYPES as readonly string[]).includes(body.periodType) ? (body.periodType as PeriodType) : 'DAILY';
  const currency = (['USD', 'LKR'].includes(body.currency) ? body.currency : 'USD') as Currency;
  const start = new Date(String(body.requestedStart ?? ''));
  const end = new Date(String(body.requestedEnd ?? ''));
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    res.status(400).json({ error: 'Return time must be after pickup time.' });
    return;
  }
  const notes = String(body.notes ?? '').trim();

  // Boards picked at the counter are kept as a suggestion for whoever hands them over.
  const preferredIds = Array.isArray(body.preferredBoardIds)
    ? body.preferredBoardIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];
  const preferredBoards = preferredIds.length
    ? (db
        .prepare(`SELECT id, category_id FROM surfboards WHERE id IN (${preferredIds.map(() => '?').join(',')})`)
        .all(...preferredIds) as Array<{ id: number; category_id: number }>)
    : [];

  const rawItems = Array.isArray(body.items) ? (body.items as RentalRequestItemInput[]) : [];
  const counts = new Map<number, number>();
  for (const it of rawItems) {
    const catId = Number(it.category_id);
    const qty = Math.min(15, Math.max(0, Math.floor(Number(it.quantity) || 0)));
    if (catId > 0 && qty > 0) counts.set(catId, (counts.get(catId) ?? 0) + qty);
  }
  if (counts.size === 0) {
    for (const b of preferredBoards) counts.set(b.category_id, (counts.get(b.category_id) ?? 0) + 1);
  }
  // No boards yet is fine: the customer is registered and whoever hands over picks the boards.
  const items = [...counts.entries()].map(([categoryId, quantity]) => {
    const cat = db.prepare('SELECT name FROM surfboard_categories WHERE id = ?').get(categoryId) as { name: string } | undefined;
    return {
      category_id: categoryId,
      category_name: cat?.name ?? 'Surfboard',
      quantity,
      preferred_board_ids: preferredBoards.filter((b) => b.category_id === categoryId).map((b) => b.id),
    };
  });

  const shop = getSetting('shop_profile', { terms_version: '2026.1' });
  const created = runInTransaction(() => {
    const reqCode = nextBookingCode();
    const r = db
      .prepare(
        `INSERT INTO rental_requests (request_code, customer_id, requested_start, requested_end, period_type, currency, items_json,
           terms_accepted, terms_version, notes, status, source, created_by, created_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'PENDING', 'STAFF_COUNTER', ?, ?)`,
      )
      .run(
        reqCode,
        customer.id,
        start.toISOString(),
        end.toISOString(),
        periodType,
        currency,
        JSON.stringify(items),
        shop.terms_version ?? '2026.1',
        notes,
        user.id > 0 ? user.id : null,
        user.name,
      );
    const requestId = Number(r.lastInsertRowid);
    db.prepare(
      `INSERT INTO notifications (channel, recipient_type, event_type, title, message, payload_json, status)
       VALUES ('IN_APP', 'STAFF', 'REQUEST_CREATED', ?, ?, ?, 'UNREAD')`,
    ).run(
      'Counter booking saved to QR Queue',
      `${user.name} saved ${reqCode} for ${customer.full_name} (${customer.whatsapp_e164}).`,
      JSON.stringify({ requestId, requestCode: reqCode }),
    );
    logAudit(user.id, user.name, 'REQUEST_SAVED_BY_STAFF', 'rental_requests', requestId, { requestCode: reqCode, items }, req.ip);
    return { requestId, requestCode: reqCode };
  });

  broadcastEvent('request:created', created);
  res.status(201).json(created);
});

apiRouter.post('/requests/:id/reject', requireStaffAuth, requirePermission('requests:manage'), (req: StaffAuthRequest, res) => {
  const requestId = Number(req.params.id);
  const reason = String(req.body?.reason ?? 'Declined at counter').trim();
  const row = db.prepare('SELECT * FROM rental_requests WHERE id = ?').get(requestId) as any;
  if (!row) {
    res.status(404).json({ error: 'Request not found.' });
    return;
  }
  db.prepare(
    "UPDATE rental_requests SET status = 'REJECTED', reviewed_by = ?, reviewed_at = datetime('now'), notes = ? WHERE id = ?",
  ).run(req.staffUser!.id > 0 ? req.staffUser!.id : null, reason, requestId);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'REQUEST_REJECTED', 'rental_requests', requestId, { reason }, req.ip);
  broadcastEvent('request:updated', { requestId, status: 'REJECTED' });
  res.json({ ok: true });
});

// Delete a declined request. Owner only, and only once it has been rejected.
apiRouter.delete('/requests/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const requestId = Number(req.params.id);
  const row = db.prepare('SELECT id, request_code, status FROM rental_requests WHERE id = ?').get(requestId) as
    | { id: number; request_code: string; status: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Request not found.' });
    return;
  }
  if (row.status !== 'REJECTED') {
    res.status(409).json({ error: 'Only rejected requests can be deleted.' });
    return;
  }
  runInTransaction(() => {
    db.prepare('UPDATE rentals SET request_id = NULL WHERE request_id = ?').run(requestId);
    db.prepare('DELETE FROM rental_requests WHERE id = ?').run(requestId);
  });
  logAudit(req.staffUser!.id, req.staffUser!.name, 'REQUEST_DELETED', 'rental_requests', requestId, { requestCode: row.request_code }, req.ip);
  broadcastEvent('request:updated', { requestId, status: 'DELETED' });
  res.json({ ok: true });
});

// Approve request & atomically allocate specific numbered surfboards (with double-booking lock!)
apiRouter.post('/requests/:id/approve', requireStaffAuth, requirePermission('requests:manage'), async (req: StaffAuthRequest, res) => {
  const requestId = Number(req.params.id);
  const {
    boardIds,
    startTime,
    expectedReturnTime,
    currency,
    periodType,
    depositAmount,
    depositMethod,
    notes,
  } = req.body ?? {};

  if (!Array.isArray(boardIds) || boardIds.length === 0) {
    res.status(400).json({ error: 'Select at least one specific numbered surfboard to allocate.' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      const reqRow = db.prepare('SELECT * FROM rental_requests WHERE id = ?').get(requestId) as any;
      if (!reqRow) throw new Error('REQUEST_NOT_FOUND');
      if (reqRow.status !== 'PENDING') throw new Error('REQUEST_ALREADY_PROCESSED');

      const chosenCurrency: Currency = currency === 'LKR' || currency === 'USD' ? currency : reqRow.currency;
      const chosenPeriod: PeriodType = ['HOURLY', 'DAILY', 'WEEKLY', 'CUSTOM'].includes(periodType)
        ? periodType
        : reqRow.period_type;
      const startIso = String(startTime || reqRow.requested_start);
      const endIso = String(expectedReturnTime || reqRow.requested_end);
      const exchangeRate = getLatestExchangeRate();

      // Verify every board exists, is AVAILABLE, and has NO overlapping active/allocated rental items!
      const boards: Array<{ id: number; board_number: string; category_id: number; status: string }> = [];
      for (const rawId of boardIds) {
        const bId = Number(rawId);
        const board = db
          .prepare('SELECT id, board_number, category_id, status FROM surfboards WHERE id = ?')
          .get(bId) as { id: number; board_number: string; category_id: number; status: string } | undefined;
        if (!board) throw new Error(`BOARD_NOT_FOUND:${bId}`);
        if (board.status !== 'AVAILABLE') {
          throw new Error(`BOARD_UNAVAILABLE:${board.board_number} (${board.status})`);
        }
        const overlap = db
          .prepare(
            `SELECT r.rental_code
             FROM rental_items ri
             JOIN rentals r ON ri.rental_id = r.id
             WHERE ri.board_id = ?
               AND ri.item_status IN ('ALLOCATED', 'HANDED_OVER')
               AND r.status IN ('ALLOCATED', 'ACTIVE', 'PARTIAL_RETURN')
               AND datetime(r.start_time) < datetime(?)
               AND datetime(r.expected_return_time) > datetime(?)`,
          )
          .get(bId, endIso, startIso) as { rental_code: string } | undefined;
        if (overlap) {
          throw new Error(`BOARD_OVERLAP:${board.board_number} overlaps with ${overlap.rental_code}`);
        }
        boards.push(board);
      }

      const loyalty = recalculateCustomerLoyalty(reqRow.customer_id);
      const rentalCode = rentalCodeForRequest(reqRow.request_code);
      const guestToken = crypto.randomBytes(16).toString('hex');

      // Compute suggested deposit from categories if not explicitly provided
      let defaultDeposit = 0;
      for (const b of boards) {
        const cat = db
          .prepare('SELECT default_deposit_usd, default_deposit_lkr FROM surfboard_categories WHERE id = ?')
          .get(b.category_id) as { default_deposit_usd: number; default_deposit_lkr: number };
        defaultDeposit += chosenCurrency === 'USD' ? cat.default_deposit_usd : cat.default_deposit_lkr;
      }
      const actualDeposit = depositAmount !== undefined ? Math.max(0, Number(depositAmount)) : defaultDeposit;

      const rRes = db
        .prepare(
          `INSERT INTO rentals (
            rental_code, request_id, customer_id, currency, exchange_rate_lkr_per_usd,
            start_time, expected_return_time, status, deposit_required, notes, guest_access_token, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ALLOCATED', ?, ?, ?, ?)`,
        )
        .run(
          rentalCode,
          requestId,
          reqRow.customer_id,
          chosenCurrency,
          exchangeRate,
          startIso,
          endIso,
          actualDeposit,
          String(notes ?? reqRow.notes ?? ''),
          guestToken,
          req.staffUser!.id > 0 ? req.staffUser!.id : null,
        );
      const rentalId = Number(rRes.lastInsertRowid);

      const defaultChecklist = JSON.stringify([
        { area: 'Nose & Tip', status: 'GOOD', note: '' },
        { area: 'Rails (Left & Right)', status: 'GOOD', note: '' },
        { area: 'Deck & Wax', status: 'GOOD', note: '' },
        { area: 'Bottom & Stringer', status: 'GOOD', note: '' },
        { area: 'Tail & Leash Plug', status: 'GOOD', note: '' },
        { area: 'Fins & Fin Box', status: 'GOOD', note: '' },
      ]);

      for (const b of boards) {
        const quote = calculateRateForPeriod(b.category_id, chosenPeriod, chosenCurrency, startIso, endIso);
        const itemRes = db
          .prepare(
            `INSERT INTO rental_items (
              rental_id, board_id, category_id, period_type, agreed_rate,
              agreed_late_fee_per_hour, grace_minutes, item_status, expected_return_time
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ALLOCATED', ?)`,
          )
          .run(rentalId, b.id, b.category_id, chosenPeriod, quote.agreedRate, quote.lateFeePerHour, quote.graceMinutes, endIso);
        const itemId = Number(itemRes.lastInsertRowid);

        db.prepare("UPDATE surfboards SET status = 'RESERVED' WHERE id = ?").run(b.id);

        // Pre-create editable Handover inspection draft
        db.prepare(
          `INSERT INTO inspections (rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json, notes)
           VALUES (?, ?, ?, 'HANDOVER', 'GOOD', ?, 'Awaiting counter handover check')`,
        ).run(rentalId, itemId, b.id, defaultChecklist);
      }

      if (actualDeposit > 0) {
        const depMethod = ['CASH', 'CARD', 'BANK_TRANSFER', 'ONLINE'].includes(depositMethod) ? depositMethod : 'CASH';
        db.prepare(
          `INSERT INTO deposits (rental_id, amount, currency, method, status, handled_by)
           VALUES (?, ?, ?, ?, 'HELD', ?)`,
        ).run(rentalId, actualDeposit, chosenCurrency, depMethod, req.staffUser!.id > 0 ? req.staffUser!.id : null);
      }

      db.prepare(
        "UPDATE rental_requests SET status = 'CONVERTED', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?",
      ).run(req.staffUser!.id > 0 ? req.staffUser!.id : null, requestId);

      syncRentalTotalsAndInvoice(rentalId);

      logAudit(req.staffUser!.id, req.staffUser!.name, 'REQUEST_APPROVED_ALLOCATED', 'rentals', rentalId, {
        rentalCode,
        boardNumbers: boards.map((b) => b.board_number),
        loyaltyTier: loyalty.tierName,
      }, req.ip);

      return { rentalId, rentalCode, guestToken, customerId: reqRow.customer_id, boards };
    });

    const rental = getRentalDetailById(result.rentalId)!;
    const baseUrl = process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')
      ? process.env.APP_URL
      : `${req.protocol}://${req.get('host')}`;
    const guestUrl = `${baseUrl}/?token=${result.guestToken}`;
    const whatsapp = await sendOrPrepareWhatsApp({
      customerId: result.customerId,
      whatsappE164: rental.customer.whatsapp_e164,
      eventType: 'RENTAL_CONFIRMATION',
      title: 'Rental Approved',
      message: `Hi ${rental.customer.full_name}, your Mashmellow Surf rental ${rental.rental_code} is confirmed! Boards: ${result.boards.map((b) => b.board_number).join(', ')}. View pass & handover inspection: ${guestUrl}`,
      payload: { rentalId: result.rentalId, guestUrl },
    });

    broadcastEvent('request:updated', { requestId, status: 'CONVERTED' });
    broadcastEvent('rental:updated', { rentalId: result.rentalId });
    broadcastEvent('inventory:updated', {});
    res.status(201).json({ rental, whatsapp });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Allocation failed.';
    if (msg.startsWith('BOARD_UNAVAILABLE:') || msg.startsWith('BOARD_OVERLAP:')) {
      res.status(409).json({ error: msg.split(':')[1] });
      return;
    }
    if (msg === 'REQUEST_NOT_FOUND') {
      res.status(404).json({ error: 'Rental request not found.' });
      return;
    }
    if (msg === 'REQUEST_ALREADY_PROCESSED') {
      res.status(409).json({ error: 'This request has already been processed.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

// Direct Counter Rental Creation (Staff walk-in / phone booking)
apiRouter.post('/rentals', requireStaffAuth, requirePermission('rentals:manage'), async (req: StaffAuthRequest, res) => {
  const {
    customerId,
    boardIds,
    periodType,
    currency,
    startTime,
    expectedReturnTime,
    depositAmount,
    depositMethod,
    notes,
  } = req.body ?? {};

  if (!customerId || !Array.isArray(boardIds) || boardIds.length === 0) {
    res.status(400).json({ error: 'Customer and at least one surfboard are required.' });
    return;
  }

  try {
    const createdId = runInTransaction(() => {
      const cust = db.prepare('SELECT id FROM customers WHERE id = ?').get(Number(customerId)) as { id: number } | undefined;
      if (!cust) throw new Error('Customer not found.');

      const chosenCurrency: Currency = currency === 'LKR' ? 'LKR' : 'USD';
      const chosenPeriod: PeriodType = ['HOURLY', 'DAILY', 'WEEKLY', 'CUSTOM'].includes(periodType) ? periodType : 'DAILY';
      const startIso = String(startTime || new Date().toISOString());
      const endIso = String(expectedReturnTime || new Date(Date.now() + 24 * 3600 * 1000).toISOString());
      const exchangeRate = getLatestExchangeRate();

      const boards: Array<{ id: number; board_number: string; category_id: number; status: string }> = [];
      for (const rawId of boardIds) {
        const b = db
          .prepare('SELECT id, board_number, category_id, status FROM surfboards WHERE id = ?')
          .get(Number(rawId)) as any;
        if (!b || b.status !== 'AVAILABLE') {
          throw new Error(`Board ${b?.board_number ?? rawId} is not available.`);
        }
        boards.push(b);
      }

      recalculateCustomerLoyalty(cust.id);
      const rentalCode = nextBookingCode();
      const guestToken = crypto.randomBytes(16).toString('hex');

      const rRes = db
        .prepare(
          `INSERT INTO rentals (rental_code, customer_id, currency, exchange_rate_lkr_per_usd, start_time, expected_return_time, status, deposit_required, notes, guest_access_token, created_by)
           VALUES (?, ?, ?, ?, ?, ?, 'ALLOCATED', ?, ?, ?, ?)`,
        )
        .run(
          rentalCode,
          cust.id,
          chosenCurrency,
          exchangeRate,
          startIso,
          endIso,
          Math.max(0, Number(depositAmount ?? 0)),
          String(notes ?? ''),
          guestToken,
          req.staffUser!.id > 0 ? req.staffUser!.id : null,
        );
      const rentalId = Number(rRes.lastInsertRowid);

      const defaultChecklist = JSON.stringify([
        { area: 'Nose & Tip', status: 'GOOD', note: '' },
        { area: 'Rails (Left & Right)', status: 'GOOD', note: '' },
        { area: 'Deck & Wax', status: 'GOOD', note: '' },
        { area: 'Bottom & Stringer', status: 'GOOD', note: '' },
        { area: 'Tail & Leash Plug', status: 'GOOD', note: '' },
        { area: 'Fins & Fin Box', status: 'GOOD', note: '' },
      ]);

      for (const b of boards) {
        const quote = calculateRateForPeriod(b.category_id, chosenPeriod, chosenCurrency, startIso, endIso);
        const itemRes = db
          .prepare(
            `INSERT INTO rental_items (rental_id, board_id, category_id, period_type, agreed_rate, agreed_late_fee_per_hour, grace_minutes, item_status, expected_return_time)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ALLOCATED', ?)`,
          )
          .run(rentalId, b.id, b.category_id, chosenPeriod, quote.agreedRate, quote.lateFeePerHour, quote.graceMinutes, endIso);
        db.prepare("UPDATE surfboards SET status = 'RESERVED' WHERE id = ?").run(b.id);
        db.prepare(
          `INSERT INTO inspections (rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json)
           VALUES (?, ?, ?, 'HANDOVER', 'GOOD', ?)`,
        ).run(rentalId, Number(itemRes.lastInsertRowid), b.id, defaultChecklist);
      }

      if (Number(depositAmount ?? 0) > 0) {
        db.prepare(
          `INSERT INTO deposits (rental_id, amount, currency, method, status, handled_by)
           VALUES (?, ?, ?, ?, 'HELD', ?)`,
        ).run(
          rentalId,
          Number(depositAmount),
          chosenCurrency,
          ['CASH', 'CARD', 'BANK_TRANSFER', 'ONLINE'].includes(depositMethod) ? depositMethod : 'CASH',
          req.staffUser!.id > 0 ? req.staffUser!.id : null,
        );
      }

      syncRentalTotalsAndInvoice(rentalId);
      logAudit(req.staffUser!.id, req.staffUser!.name, 'COUNTER_RENTAL_CREATED', 'rentals', rentalId, { rentalCode }, req.ip);
      return rentalId;
    });

    const rental = getRentalDetailById(createdId)!;
    broadcastEvent('rental:updated', { rentalId: createdId });
    broadcastEvent('inventory:updated', {});
    res.status(201).json({ rental });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create rental.' });
  }
});

// List & Get Rentals
apiRouter.get('/rentals', requireStaffAuth, (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const rows = (
    status
      ? db
          .prepare(
            `SELECT r.id FROM rentals r WHERE r.status = ? ORDER BY r.id DESC LIMIT 100`,
          )
          .all(status)
      : db.prepare('SELECT id FROM rentals ORDER BY id DESC LIMIT 100').all()
  ) as Array<{ id: number }>;

  const rentals = rows.map((r) => getRentalDetailById(r.id)).filter(Boolean);
  res.json({ rentals });
});

apiRouter.get('/rentals/:id', requireStaffAuth, (req, res) => {
  const rental = getRentalDetailById(Number(req.params.id));
  if (!rental) {
    res.status(404).json({ error: 'Rental not found.' });
    return;
  }
  res.json({ rental });
});

// Handover Inspection & Board Release
apiRouter.post('/rentals/:id/handover', requireStaffAuth, requirePermission('inspections:manage'), async (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const { rentalItemId, overallCondition, checklist, notes, preExistingDamages, photoDataUrls } = req.body ?? {};

  try {
    const result = runInTransaction(() => {
      const rental = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as any;
      if (!rental) throw new Error('Rental not found.');

      const item = db
        .prepare('SELECT * FROM rental_items WHERE id = ? AND rental_id = ?')
        .get(Number(rentalItemId), rentalId) as any;
      if (!item) throw new Error('Rental item not found.');

      const ins = db
        .prepare("SELECT * FROM inspections WHERE rental_item_id = ? AND inspection_type = 'HANDOVER'")
        .get(item.id) as any;
      if (!ins) throw new Error('Handover inspection draft missing.');
      if (ins.immutable_locked) throw new Error('Handover record is already locked and preserved.');

      db.prepare(
        `UPDATE inspections
         SET overall_condition = ?, checklist_json = ?, notes = ?,
             staff_user_id = ?, staff_confirmed_at = datetime('now'),
             immutable_locked = 1
         WHERE id = ?`,
      ).run(
        String(overallCondition || 'GOOD'),
        JSON.stringify(Array.isArray(checklist) ? checklist : []),
        String(notes ?? ''),
        req.staffUser!.id > 0 ? req.staffUser!.id : null,
        ins.id,
      );

      if (Array.isArray(preExistingDamages)) {
        for (const dmg of preExistingDamages) {
          db.prepare(
            `INSERT INTO inspection_damages (inspection_id, damage_type_id, zone, severity, description, is_pre_existing, assessed_fee, currency)
             VALUES (?, ?, ?, ?, ?, 1, 0, ?)`,
          ).run(
            ins.id,
            dmg.damage_type_id ? Number(dmg.damage_type_id) : null,
            String(dmg.zone || 'Rail'),
            ['MINOR', 'MODERATE', 'MAJOR'].includes(dmg.severity) ? dmg.severity : 'MINOR',
            String(dmg.description || 'Pre-existing mark recorded at handover'),
            rental.currency,
          );
        }
      }

      if (Array.isArray(photoDataUrls)) {
        for (const p of photoDataUrls.slice(0, 5)) {
          if (typeof p === 'string' && p.startsWith('data:image/')) {
            const saved = saveBase64Upload('inspections', p, `handover_${ins.id}`);
            if (saved.ok) {
              db.prepare('INSERT INTO inspection_photos (inspection_id, file_path, caption) VALUES (?, ?, ?)').run(
                ins.id,
                saved.relativeUrl,
                'Handover condition photo',
              );
            }
          }
        }
      }

      db.prepare("UPDATE rental_items SET item_status = 'HANDED_OVER', handover_at = datetime('now') WHERE id = ?").run(item.id);
      db.prepare("UPDATE surfboards SET status = 'RENTED' WHERE id = ?").run(item.board_id);
      db.prepare("UPDATE rentals SET status = 'ACTIVE' WHERE id = ? AND status = 'ALLOCATED'").run(rentalId);

      logAudit(req.staffUser!.id, req.staffUser!.name, 'HANDOVER_CONFIRMED', 'inspections', ins.id, {
        rentalId,
        boardId: item.board_id,
      }, req.ip);

      return { rentalId, customerId: rental.customer_id, guestToken: rental.guest_access_token, rentalCode: rental.rental_code };
    });

    const rental = getRentalDetailById(rentalId)!;
    const baseUrl = process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')
      ? process.env.APP_URL
      : `${req.protocol}://${req.get('host')}`;
    const guestUrl = `${baseUrl}/?token=${result.guestToken}`;

    await sendOrPrepareWhatsApp({
      customerId: result.customerId,
      whatsappE164: rental.customer.whatsapp_e164,
      eventType: 'HANDOVER_NOTIFICATION',
      title: 'Board Handover Completed',
      message: `Handover completed for ${result.rentalCode}. Review and confirm your board condition pass here: ${guestUrl}`,
      payload: { rentalId, guestUrl },
    });

    broadcastEvent('rental:updated', { rentalId });
    broadcastEvent('inventory:updated', {});
    res.json({ rental });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Handover failed.' });
  }
});

// Quick Release Board(s) without manual pre-rental inspection (e.g. new or clean boards)
apiRouter.post('/rentals/:id/quick-release', requireStaffAuth, requirePermission('inspections:manage'), async (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const rawIds = Array.isArray(req.body?.rentalItemIds)
    ? req.body.rentalItemIds
    : req.body?.rentalItemId
    ? [req.body.rentalItemId]
    : [];
  const itemIds = rawIds.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0);

  if (itemIds.length === 0) {
    res.status(400).json({ error: 'Select at least one board item to release.' });
    return;
  }

  try {
    const releasedBoardIds = runInTransaction(() => {
      const rental = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as any;
      if (!rental) throw new Error('Rental not found.');

      const defaultChecklist = JSON.stringify([
        { area: 'Nose & Tip', status: 'GOOD', note: '' },
        { area: 'Rails (Left & Right)', status: 'GOOD', note: '' },
        { area: 'Deck & Wax', status: 'GOOD', note: '' },
        { area: 'Bottom & Stringer', status: 'GOOD', note: '' },
        { area: 'Tail & Leash Plug', status: 'GOOD', note: '' },
        { area: 'Fins & Fin Box', status: 'GOOD', note: '' },
      ]);

      const released: number[] = [];
      for (const itemId of itemIds) {
        const item = db
          .prepare('SELECT * FROM rental_items WHERE id = ? AND rental_id = ?')
          .get(itemId, rentalId) as any;
        if (!item) throw new Error(`Rental item #${itemId} not found.`);
        if (item.item_status !== 'ALLOCATED') continue;

        const ins = db
          .prepare("SELECT * FROM inspections WHERE rental_item_id = ? AND inspection_type = 'HANDOVER'")
          .get(item.id) as any;

        if (ins && !ins.immutable_locked) {
          db.prepare(
            `UPDATE inspections
             SET overall_condition = 'GOOD',
                 checklist_json = ?,
                 notes = 'Quick release (new/clean board — inspection skipped)',
                 staff_user_id = ?,
                 staff_confirmed_at = datetime('now'),
                 immutable_locked = 1
             WHERE id = ?`,
          ).run(defaultChecklist, req.staffUser!.id > 0 ? req.staffUser!.id : null, ins.id);
        }

        db.prepare("UPDATE rental_items SET item_status = 'HANDED_OVER', handover_at = datetime('now') WHERE id = ?").run(item.id);
        db.prepare("UPDATE surfboards SET status = 'RENTED' WHERE id = ?").run(item.board_id);
        released.push(item.board_id);
      }

      if (released.length === 0) {
        throw new Error('Selected board(s) have already been released.');
      }

      db.prepare("UPDATE rentals SET status = 'ACTIVE' WHERE id = ? AND status = 'ALLOCATED'").run(rentalId);

      logAudit(req.staffUser!.id, req.staffUser!.name, 'QUICK_RELEASE_BOARD', 'rentals', rentalId, {
        rentalId,
        boardIds: released,
      }, req.ip);

      return released;
    });

    const rental = getRentalDetailById(rentalId)!;
    broadcastEvent('rental:updated', { rentalId });
    broadcastEvent('inventory:updated', {});
    res.json({ rental, releasedCount: releasedBoardIds.length });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Quick release failed.' });
  }
});

// Return Inspection (Supports Partial Returns, Late Fee Calculation, Damage Comparison & Hold)
apiRouter.post('/rentals/:id/return-item', requireStaffAuth, requirePermission('inspections:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const {
    rentalItemId,
    overallCondition,
    checklist,
    notes,
    newDamages,
    photoDataUrls,
    nextBoardStatus,
    actualReturnTime,
  } = req.body ?? {};

  try {
    runInTransaction(() => {
      const rental = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as any;
      if (!rental) throw new Error('Rental not found.');

      const item = db
        .prepare('SELECT * FROM rental_items WHERE id = ? AND rental_id = ?')
        .get(Number(rentalItemId), rentalId) as any;
      if (!item) throw new Error('Rental item not found.');
      if (item.item_status === 'RETURNED') throw new Error('This board has already been returned.');

      const returnIso = String(actualReturnTime || new Date().toISOString());

      // Create immutable return inspection record
      const insRes = db
        .prepare(
          `INSERT INTO inspections (
            rental_id, rental_item_id, board_id, inspection_type, overall_condition,
            checklist_json, notes, staff_user_id, staff_confirmed_at, immutable_locked
          ) VALUES (?, ?, ?, 'RETURN', ?, ?, ?, ?, datetime('now'), 1)`,
        )
        .run(
          rentalId,
          item.id,
          item.board_id,
          String(overallCondition || 'GOOD'),
          JSON.stringify(Array.isArray(checklist) ? checklist : []),
          String(notes ?? ''),
          req.staffUser!.id > 0 ? req.staffUser!.id : null,
        );
      const insId = Number(insRes.lastInsertRowid);

      let hasDamage = false;
      if (Array.isArray(newDamages)) {
        for (const dmg of newDamages) {
          hasDamage = true;
          const dmgType = dmg.damage_type_id
            ? (db.prepare('SELECT * FROM damage_types WHERE id = ?').get(Number(dmg.damage_type_id)) as any)
            : null;
          const defaultFee = dmgType
            ? rental.currency === 'USD'
              ? dmgType.default_fee_usd
              : dmgType.default_fee_lkr
            : 0;
          const assessedFee = dmg.assessed_fee !== undefined ? Number(dmg.assessed_fee) : defaultFee;

          db.prepare(
            `INSERT INTO inspection_damages (
              inspection_id, damage_type_id, zone, severity, description, is_pre_existing, assessed_fee, currency
            ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          ).run(
            insId,
            dmgType?.id ?? null,
            String(dmg.zone || 'Rail'),
            ['MINOR', 'MODERATE', 'MAJOR'].includes(dmg.severity) ? dmg.severity : dmgType?.severity ?? 'MINOR',
            String(dmg.description || dmgType?.name || 'Return damage'),
            Math.max(0, assessedFee),
            rental.currency,
          );
        }
      }

      if (Array.isArray(photoDataUrls)) {
        for (const p of photoDataUrls.slice(0, 5)) {
          if (typeof p === 'string' && p.startsWith('data:image/')) {
            const saved = saveBase64Upload('inspections', p, `return_${insId}`);
            if (saved.ok) {
              db.prepare('INSERT INTO inspection_photos (inspection_id, file_path, caption) VALUES (?, ?, ?)').run(
                insId,
                saved.relativeUrl,
                'Return inspection photo',
              );
            }
          }
        }
      }

      // Calculate item late fee using this board's own expected_return_time (falling back to rental due time)
      const boardRow = db.prepare('SELECT board_number FROM surfboards WHERE id = ?').get(item.board_id) as
        | { board_number: string }
        | undefined;
      const itemDueTime = item.expected_return_time || rental.expected_return_time;
      const lateFee = calculateLateFee(
        itemDueTime,
        returnIso,
        item.agreed_late_fee_per_hour,
        item.grace_minutes,
      );
      if (lateFee > 0) {
        db.prepare(
          `INSERT INTO rental_adjustments (rental_id, adjustment_type, amount, reason, created_by)
           VALUES (?, 'LATE_FEE', ?, ?, ?)`,
        ).run(
          rentalId,
          lateFee,
          `Late return fee for ${boardRow?.board_number ?? `board item #${item.id}`}`,
          req.staffUser!.id > 0 ? req.staffUser!.id : null,
        );
      }

      const itemStatus = hasDamage && nextBoardStatus === 'MAINTENANCE' ? 'DAMAGED_HOLD' : 'RETURNED';
      db.prepare("UPDATE rental_items SET item_status = ?, return_at = ? WHERE id = ?").run(itemStatus, returnIso, item.id);

      const boardStatus =
        nextBoardStatus === 'MAINTENANCE' || (hasDamage && overallCondition === 'DAMAGED') ? 'MAINTENANCE' : 'AVAILABLE';
      db.prepare('UPDATE surfboards SET status = ? WHERE id = ?').run(boardStatus, item.board_id);

      // Update rental status (PARTIAL_RETURN vs COMPLETED)
      const remaining = (
        db
          .prepare("SELECT COUNT(*) as cnt FROM rental_items WHERE rental_id = ? AND item_status IN ('ALLOCATED','HANDED_OVER')")
          .get(rentalId) as { cnt: number }
      ).cnt;

      if (remaining === 0) {
        db.prepare("UPDATE rentals SET status = 'COMPLETED', actual_return_time = ? WHERE id = ?").run(returnIso, rentalId);
      } else {
        db.prepare("UPDATE rentals SET status = 'PARTIAL_RETURN' WHERE id = ?").run(rentalId);
      }

      syncRentalTotalsAndInvoice(rentalId);

      logAudit(req.staffUser!.id, req.staffUser!.name, 'BOARD_RETURN_INSPECTED', 'inspections', insId, {
        rentalId,
        boardId: item.board_id,
        lateFee,
        hasDamage,
        boardStatus,
      }, req.ip);
    });

    const rental = getRentalDetailById(rentalId)!;
    broadcastEvent('rental:updated', { rentalId });
    broadcastEvent('inventory:updated', {});
    res.json({ rental });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Return inspection failed.' });
  }
});

// Rental & Per-Board Extensions
apiRouter.post('/rentals/:id/extend', requireStaffAuth, requirePermission('rentals:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const { rentalItemId, newExpectedReturnTime, additionalCharge, reason } = req.body ?? {};
  if (!newExpectedReturnTime) {
    res.status(400).json({ error: 'New return timestamp is required.' });
    return;
  }

  const nextReturnMs = new Date(String(newExpectedReturnTime)).getTime();
  if (!Number.isFinite(nextReturnMs)) {
    res.status(400).json({ error: 'Invalid return date/time format.' });
    return;
  }
  const nextReturnIso = new Date(nextReturnMs).toISOString();

  const extra = Number(additionalCharge ?? 0);
  if (!Number.isFinite(extra) || extra < 0) {
    res.status(400).json({ error: 'Extension fee must be a valid non-negative number.' });
    return;
  }

  const targetItemId = rentalItemId !== undefined && rentalItemId !== null && rentalItemId !== '' ? Number(rentalItemId) : null;
  if (targetItemId !== null && (!Number.isInteger(targetItemId) || targetItemId <= 0)) {
    res.status(400).json({ error: 'Invalid board item ID.' });
    return;
  }

  try {
    runInTransaction(() => {
      const rental = db.prepare('SELECT id, start_time, expected_return_time, status FROM rentals WHERE id = ?').get(rentalId) as
        | { id: number; start_time: string; expected_return_time: string; status: string }
        | undefined;
      if (!rental) throw new Error('Rental not found.');
      if (['COMPLETED', 'CANCELLED'].includes(rental.status)) {
        throw new Error('Cannot extend a completed or cancelled rental.');
      }
      const startMs = new Date(rental.start_time).getTime();
      if (Number.isFinite(startMs) && nextReturnMs <= startMs) {
        throw new Error('New return time must be after the rental start time.');
      }

      if (targetItemId !== null) {
        const item = db
          .prepare('SELECT id, board_id, item_status, expected_return_time FROM rental_items WHERE id = ? AND rental_id = ?')
          .get(targetItemId, rentalId) as
          | { id: number; board_id: number; item_status: string; expected_return_time: string | null }
          | undefined;
        if (!item) throw new Error('Board item not found on this rental.');
        if (!['ALLOCATED', 'HANDED_OVER'].includes(item.item_status)) {
          throw new Error('Only allocated or handed-over boards can be extended.');
        }

        const board = db.prepare('SELECT board_number FROM surfboards WHERE id = ?').get(item.board_id) as
          | { board_number: string }
          | undefined;

        db.prepare('UPDATE rental_items SET expected_return_time = ? WHERE id = ? AND rental_id = ?').run(
          nextReturnIso,
          targetItemId,
          rentalId,
        );

        // Keep rental.expected_return_time synced to the latest due time among active items
        const activeItems = db
          .prepare("SELECT expected_return_time FROM rental_items WHERE rental_id = ? AND item_status IN ('ALLOCATED','HANDED_OVER')")
          .all(rentalId) as Array<{ expected_return_time: string | null }>;
        let latestMs = nextReturnMs;
        for (const ai of activeItems) {
          const ms = new Date(ai.expected_return_time || rental.expected_return_time).getTime();
          if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
        }
        db.prepare('UPDATE rentals SET expected_return_time = ? WHERE id = ?').run(new Date(latestMs).toISOString(), rentalId);

        if (extra !== 0) {
          const cleanReason = String(reason || '').trim();
          const boardLabel = board?.board_number ?? `board item #${targetItemId}`;
          db.prepare(
            `INSERT INTO rental_adjustments (rental_id, adjustment_type, amount, reason, created_by)
             VALUES (?, 'EXTENSION', ?, ?, ?)`,
          ).run(
            rentalId,
            extra,
            cleanReason ? `[${boardLabel}] ${cleanReason}` : `Extended ${boardLabel} until ${nextReturnIso}`,
            req.staffUser!.id > 0 ? req.staffUser!.id : null,
          );
        }

        syncRentalTotalsAndInvoice(rentalId);
        logAudit(req.staffUser!.id, req.staffUser!.name, 'BOARD_EXTENDED', 'rentals', rentalId, {
          rentalItemId: targetItemId,
          boardNumber: board?.board_number,
          newExpectedReturnTime: nextReturnIso,
          extra,
          reason: String(reason || ''),
        }, req.ip);
      } else {
        db.prepare('UPDATE rentals SET expected_return_time = ? WHERE id = ?').run(nextReturnIso, rentalId);
        db.prepare(
          "UPDATE rental_items SET expected_return_time = ? WHERE rental_id = ? AND item_status IN ('ALLOCATED','HANDED_OVER')",
        ).run(nextReturnIso, rentalId);

        if (extra !== 0) {
          db.prepare(
            `INSERT INTO rental_adjustments (rental_id, adjustment_type, amount, reason, created_by)
             VALUES (?, 'EXTENSION', ?, ?, ?)`,
          ).run(
            rentalId,
            extra,
            String(reason || 'Rental period extended'),
            req.staffUser!.id > 0 ? req.staffUser!.id : null,
          );
        }
        syncRentalTotalsAndInvoice(rentalId);
        logAudit(req.staffUser!.id, req.staffUser!.name, 'RENTAL_EXTENDED', 'rentals', rentalId, {
          newExpectedReturnTime: nextReturnIso,
          extra,
          reason: String(reason || ''),
        }, req.ip);
      }
    });

    broadcastEvent('rental:updated', { rentalId });
    res.json({ rental: getRentalDetailById(rentalId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not extend rental.' });
  }
});

// Change / Swap a Board on an Active or Allocated Rental
apiRouter.post('/rentals/:id/swap-board', requireStaffAuth, requirePermission('rentals:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const {
    rentalItemId,
    newBoardId,
    rateMode,
    customNewRate,
    oldBoardNextStatus,
    releaseImmediately,
    reason,
  } = req.body ?? {};

  const targetItemId = Number(rentalItemId);
  const targetNewBoardId = Number(newBoardId);
  if (!Number.isInteger(targetItemId) || targetItemId <= 0 || !Number.isInteger(targetNewBoardId) || targetNewBoardId <= 0) {
    res.status(400).json({ error: 'Select the current board item and an available replacement board.' });
    return;
  }

  try {
    runInTransaction(() => {
      const rental = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as any;
      if (!rental) throw new Error('Rental not found.');
      if (['COMPLETED', 'CANCELLED'].includes(rental.status)) {
        throw new Error('Cannot swap boards on a completed or cancelled rental.');
      }

      const inv = db.prepare('SELECT finalized_at FROM invoices WHERE rental_id = ?').get(rentalId) as
        | { finalized_at: string | null }
        | undefined;
      if (inv?.finalized_at) {
        throw new Error('Cannot swap boards after the invoice has been finalized.');
      }

      const oldItem = db
        .prepare('SELECT * FROM rental_items WHERE id = ? AND rental_id = ?')
        .get(targetItemId, rentalId) as any;
      if (!oldItem) throw new Error('Current rental board item not found.');
      if (!['ALLOCATED', 'HANDED_OVER'].includes(oldItem.item_status)) {
        throw new Error('Only allocated or handed-over boards can be swapped.');
      }
      if (oldItem.board_id === targetNewBoardId) {
        throw new Error('Choose a different board to swap with.');
      }

      const oldBoard = db.prepare('SELECT id, board_number FROM surfboards WHERE id = ?').get(oldItem.board_id) as any;
      const newBoard = db.prepare('SELECT * FROM surfboards WHERE id = ?').get(targetNewBoardId) as any;
      if (!newBoard) throw new Error('Replacement surfboard not found.');
      if (newBoard.status !== 'AVAILABLE') {
        throw new Error(`Board ${newBoard.board_number} is currently ${newBoard.status}. Pick an AVAILABLE board.`);
      }

      const oldItemDueTime = oldItem.expected_return_time || rental.expected_return_time;
      const safeOldBoardStatus = oldBoardNextStatus === 'MAINTENANCE' ? 'MAINTENANCE' : 'AVAILABLE';
      const chosenRateMode = rateMode === 'USE_NEW_RATE' ? 'USE_NEW_RATE' : rateMode === 'CUSTOM' ? 'CUSTOM' : 'KEEP_RATE';
      const quote = calculateRateForPeriod(
        newBoard.category_id,
        oldItem.period_type as PeriodType,
        rental.currency as Currency,
        rental.start_time,
        oldItemDueTime,
      );

      let newAgreedRate = Number(oldItem.agreed_rate);
      if (chosenRateMode === 'USE_NEW_RATE') {
        newAgreedRate = quote.agreedRate;
      } else if (chosenRateMode === 'CUSTOM') {
        const parsed = Number(customNewRate);
        if (!Number.isFinite(parsed) || parsed < 0) {
          throw new Error('Custom board rate must be a valid non-negative number.');
        }
        newAgreedRate = parsed;
      }

      const swapReason = String(reason ?? '').trim() || `Swapped for ${newBoard.board_number}`;
      const defaultChecklist = JSON.stringify([
        { area: 'Nose & Tip', status: 'GOOD', note: '' },
        { area: 'Rails (Left & Right)', status: 'GOOD', note: '' },
        { area: 'Deck & Wax', status: 'GOOD', note: '' },
        { area: 'Bottom & Stringer', status: 'GOOD', note: '' },
        { area: 'Tail & Leash Plug', status: 'GOOD', note: '' },
        { area: 'Fins & Fin Box', status: 'GOOD', note: '' },
      ]);

      // Close old item (zero its agreed_rate so rate transfers cleanly to the replacement board with no double charge)
      db.prepare(
        `UPDATE rental_items
         SET item_status = 'RETURNED', return_at = datetime('now'), agreed_rate = 0
         WHERE id = ?`,
      ).run(oldItem.id);
      db.prepare('UPDATE surfboards SET status = ? WHERE id = ?').run(safeOldBoardStatus, oldItem.board_id);

      // Record return inspection entry documenting the swap
      db.prepare(
        `INSERT INTO inspections (rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json, notes, staff_user_id, staff_confirmed_at, immutable_locked)
         VALUES (?, ?, ?, 'RETURN', ?, ?, ?, ?, datetime('now'), 1)`,
      ).run(
        rentalId,
        oldItem.id,
        oldItem.board_id,
        safeOldBoardStatus === 'MAINTENANCE' ? 'NEEDS_CHECK' : 'GOOD',
        defaultChecklist,
        `Board swap return (${swapReason}). Rate transferred to ${newBoard.board_number}.`,
        req.staffUser!.id > 0 ? req.staffUser!.id : null,
      );

      // Create replacement item inheriting the old board's expected_return_time
      const isReleasedNow = Boolean(releaseImmediately);
      const insNew = db
        .prepare(
          `INSERT INTO rental_items (
            rental_id, board_id, category_id, period_type, agreed_rate, agreed_late_fee_per_hour, grace_minutes, item_status, handover_at, expected_return_time
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          rentalId,
          newBoard.id,
          newBoard.category_id,
          oldItem.period_type,
          newAgreedRate,
          quote.lateFeePerHour,
          quote.graceMinutes,
          isReleasedNow ? 'HANDED_OVER' : 'ALLOCATED',
          isReleasedNow ? new Date().toISOString() : null,
          oldItemDueTime,
        );
      const newItemId = Number(insNew.lastInsertRowid);

      db.prepare('UPDATE surfboards SET status = ? WHERE id = ?').run(isReleasedNow ? 'RENTED' : 'RESERVED', newBoard.id);

      db.prepare(
        `INSERT INTO inspections (
          rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json, notes, staff_user_id, staff_confirmed_at, immutable_locked
        ) VALUES (?, ?, ?, 'HANDOVER', 'GOOD', ?, ?, ?, ?, ?)`,
      ).run(
        rentalId,
        newItemId,
        newBoard.id,
        defaultChecklist,
        `Replacement board swapped from ${oldBoard?.board_number ?? 'previous board'} (${swapReason}).`,
        isReleasedNow && req.staffUser!.id > 0 ? req.staffUser!.id : null,
        isReleasedNow ? new Date().toISOString() : null,
        isReleasedNow ? 1 : 0,
      );

      // Sync rental status (preserve PARTIAL_RETURN only if non-swap items were already returned)
      const remaining = db
        .prepare("SELECT item_status FROM rental_items WHERE rental_id = ?")
        .all(rentalId) as Array<{ item_status: string }>;
      const hasHandedOver = remaining.some((r) => r.item_status === 'HANDED_OVER');
      const hasAllocated = remaining.some((r) => r.item_status === 'ALLOCATED');
      const nextRentalStatus =
        rental.status === 'PARTIAL_RETURN' && (hasHandedOver || hasAllocated)
          ? 'PARTIAL_RETURN'
          : hasHandedOver
          ? 'ACTIVE'
          : hasAllocated
          ? 'ALLOCATED'
          : rental.status;
      db.prepare('UPDATE rentals SET status = ? WHERE id = ?').run(nextRentalStatus, rentalId);

      syncRentalTotalsAndInvoice(rentalId);
      logAudit(
        req.staffUser!.id,
        req.staffUser!.name,
        'BOARD_SWAPPED',
        'rentals',
        rentalId,
        {
          oldBoard: oldBoard?.board_number,
          newBoard: newBoard.board_number,
          rateMode: chosenRateMode,
          oldRate: oldItem.agreed_rate,
          newRate: newAgreedRate,
          oldBoardNextStatus: safeOldBoardStatus,
          releaseImmediately: isReleasedNow,
          reason: swapReason,
        },
        req.ip,
      );
    });

    broadcastEvent('rental:updated', { rentalId });
    broadcastEvent('inventory:updated', {});
    res.json({ rental: getRentalDetailById(rentalId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not swap board.' });
  }
});

// Add One or More Additional Boards to the Same Active Rental
apiRouter.post('/rentals/:id/add-boards', requireStaffAuth, requirePermission('rentals:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const { boardIds, periodType, startTime, expectedReturnTime, releaseImmediately } = req.body ?? {};

  const uniqueBoardIds: number[] = Array.isArray(boardIds)
    ? Array.from(new Set(boardIds.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0)))
    : [];

  if (uniqueBoardIds.length === 0) {
    res.status(400).json({ error: 'Select at least one available board to add.' });
    return;
  }

  try {
    runInTransaction(() => {
      const rental = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as any;
      if (!rental) throw new Error('Rental not found.');
      if (['COMPLETED', 'CANCELLED'].includes(rental.status)) {
        throw new Error('Cannot add boards to a completed or cancelled rental.');
      }

      const inv = db.prepare('SELECT finalized_at FROM invoices WHERE rental_id = ?').get(rentalId) as
        | { finalized_at: string | null }
        | undefined;
      if (inv?.finalized_at) {
        throw new Error('Cannot add boards after the invoice has been finalized.');
      }

      const chosenPeriod: PeriodType = ['HOURLY', 'DAILY', 'WEEKLY', 'CUSTOM'].includes(periodType)
        ? periodType
        : 'DAILY';

      const effectiveStart =
        startTime && Number.isFinite(new Date(String(startTime)).getTime())
          ? new Date(String(startTime)).toISOString()
          : new Date().toISOString();
      const effectiveEnd =
        expectedReturnTime && Number.isFinite(new Date(String(expectedReturnTime)).getTime())
          ? new Date(String(expectedReturnTime)).toISOString()
          : rental.expected_return_time;

      if (new Date(effectiveEnd).getTime() <= new Date(effectiveStart).getTime()) {
        throw new Error('Expected return time must be after the added board start time.');
      }

      const defaultChecklist = JSON.stringify([
        { area: 'Nose & Tip', status: 'GOOD', note: '' },
        { area: 'Rails (Left & Right)', status: 'GOOD', note: '' },
        { area: 'Deck & Wax', status: 'GOOD', note: '' },
        { area: 'Bottom & Stringer', status: 'GOOD', note: '' },
        { area: 'Tail & Leash Plug', status: 'GOOD', note: '' },
        { area: 'Fins & Fin Box', status: 'GOOD', note: '' },
      ]);

      const isReleasedNow = Boolean(releaseImmediately);
      const addedBoardNumbers: string[] = [];

      for (const bid of uniqueBoardIds) {
        const board = db.prepare('SELECT * FROM surfboards WHERE id = ?').get(bid) as any;
        if (!board) throw new Error(`Surfboard #${bid} not found.`);
        if (board.status !== 'AVAILABLE') {
          throw new Error(`Board ${board.board_number} is currently ${board.status}. Pick AVAILABLE boards.`);
        }

        const quote = calculateRateForPeriod(
          board.category_id,
          chosenPeriod,
          rental.currency as Currency,
          effectiveStart,
          effectiveEnd,
        );

        const insItem = db
          .prepare(
            `INSERT INTO rental_items (
              rental_id, board_id, category_id, period_type, agreed_rate, agreed_late_fee_per_hour, grace_minutes, item_status, handover_at, expected_return_time
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            rentalId,
            board.id,
            board.category_id,
            chosenPeriod,
            quote.agreedRate,
            quote.lateFeePerHour,
            quote.graceMinutes,
            isReleasedNow ? 'HANDED_OVER' : 'ALLOCATED',
            isReleasedNow ? new Date().toISOString() : null,
            effectiveEnd,
          );

        db.prepare('UPDATE surfboards SET status = ? WHERE id = ?').run(isReleasedNow ? 'RENTED' : 'RESERVED', board.id);
        db.prepare(
          `INSERT INTO inspections (
            rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json, notes, staff_user_id, staff_confirmed_at, immutable_locked
          ) VALUES (?, ?, ?, 'HANDOVER', 'GOOD', ?, ?, ?, ?, ?)`,
        ).run(
          rentalId,
          Number(insItem.lastInsertRowid),
          board.id,
          defaultChecklist,
          `Additional board added to rental ${rental.rental_code}.`,
          isReleasedNow && req.staffUser!.id > 0 ? req.staffUser!.id : null,
          isReleasedNow ? new Date().toISOString() : null,
          isReleasedNow ? 1 : 0,
        );

        addedBoardNumbers.push(board.board_number);
      }

      if (new Date(effectiveEnd).getTime() > new Date(rental.expected_return_time).getTime()) {
        db.prepare('UPDATE rentals SET expected_return_time = ? WHERE id = ?').run(effectiveEnd, rentalId);
      }

      // Ensure rental reflects active/allocated status cleanly
      const allStatuses = db
        .prepare('SELECT item_status FROM rental_items WHERE rental_id = ?')
        .all(rentalId) as Array<{ item_status: string }>;
      const hasHandedOver = allStatuses.some((r) => r.item_status === 'HANDED_OVER');
      const hasReturned = allStatuses.some((r) => r.item_status === 'RETURNED' || r.item_status === 'DAMAGED_HOLD');
      const nextStatus = hasHandedOver
        ? hasReturned
          ? 'PARTIAL_RETURN'
          : 'ACTIVE'
        : 'ALLOCATED';
      db.prepare('UPDATE rentals SET status = ? WHERE id = ?').run(nextStatus, rentalId);

      syncRentalTotalsAndInvoice(rentalId);
      logAudit(
        req.staffUser!.id,
        req.staffUser!.name,
        'BOARDS_ADDED_TO_RENTAL',
        'rentals',
        rentalId,
        {
          addedBoards: addedBoardNumbers,
          periodType: chosenPeriod,
          releaseImmediately: isReleasedNow,
        },
        req.ip,
      );
    });

    broadcastEvent('rental:updated', { rentalId });
    broadcastEvent('inventory:updated', {});
    res.json({ rental: getRentalDetailById(rentalId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add boards to rental.' });
  }
});

apiRouter.post('/rentals/:id/adjustments', requireStaffAuth, requirePermission('billing:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const { adjustmentType, amount, reason } = req.body ?? {};
  if (!['EARLY_RETURN', 'DISCOUNT', 'LATE_FEE', 'MANUAL', 'EXTENSION'].includes(adjustmentType)) {
    res.status(400).json({ error: 'Invalid adjustment type.' });
    return;
  }
  runInTransaction(() => {
    db.prepare(
      `INSERT INTO rental_adjustments (rental_id, adjustment_type, amount, reason, created_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      rentalId,
      adjustmentType,
      Number(amount ?? 0),
      String(reason || 'Counter adjustment'),
      req.staffUser!.id > 0 ? req.staffUser!.id : null,
    );
    syncRentalTotalsAndInvoice(rentalId);
    logAudit(req.staffUser!.id, req.staffUser!.name, 'RENTAL_ADJUSTMENT_ADDED', 'rentals', rentalId, {
      adjustmentType,
      amount,
      reason,
    }, req.ip);
  });
  broadcastEvent('rental:updated', { rentalId });
  res.json({ rental: getRentalDetailById(rentalId) });
});

// Payments & Deposits
apiRouter.post('/rentals/:id/payments', requireStaffAuth, requirePermission('billing:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const { amount, method, reference, targetType } = req.body ?? {};
  const payAmt = Number(amount);
  if (!Number.isFinite(payAmt) || payAmt <= 0) {
    res.status(400).json({ error: 'Payment amount must be greater than zero.' });
    return;
  }

  runInTransaction(() => {
    const rental = db.prepare('SELECT id, currency FROM rentals WHERE id = ?').get(rentalId) as
      | { id: number; currency: Currency }
      | undefined;
    if (!rental) throw new Error('Rental not found.');
    const inv = db.prepare('SELECT id FROM invoices WHERE rental_id = ?').get(rentalId) as { id: number } | undefined;

    const pRes = db
      .prepare(
        `INSERT INTO payments (rental_id, invoice_id, amount, currency, method, reference, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rentalId,
        inv?.id ?? null,
        payAmt,
        rental.currency,
        ['CASH', 'CARD', 'BANK_TRANSFER', 'ONLINE'].includes(method) ? method : 'CASH',
        String(reference ?? ''),
        req.staffUser!.id > 0 ? req.staffUser!.id : null,
      );

    db.prepare('INSERT INTO payment_allocations (payment_id, target_type, amount) VALUES (?, ?, ?)').run(
      Number(pRes.lastInsertRowid),
      ['RENTAL', 'LATE_FEE', 'DAMAGE', 'DEPOSIT'].includes(targetType) ? targetType : 'RENTAL',
      payAmt,
    );

    syncRentalTotalsAndInvoice(rentalId);
    logAudit(req.staffUser!.id, req.staffUser!.name, 'PAYMENT_RECORDED', 'payments', Number(pRes.lastInsertRowid), {
      rentalId,
      payAmt,
      method,
    }, req.ip);
  });

  broadcastEvent('rental:updated', { rentalId });
  res.json({ rental: getRentalDetailById(rentalId) });
});

apiRouter.post('/rentals/:id/deposit', requireStaffAuth, requirePermission('billing:manage'), (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);
  const { action, amount, method, notes } = req.body ?? {};

  runInTransaction(() => {
    const rental = db.prepare('SELECT id, currency FROM rentals WHERE id = ?').get(rentalId) as
      | { id: number; currency: Currency }
      | undefined;
    if (!rental) throw new Error('Rental not found.');

    const existing = db.prepare('SELECT * FROM deposits WHERE rental_id = ?').get(rentalId) as any;
    if (action === 'COLLECT' && !existing) {
      db.prepare(
        `INSERT INTO deposits (rental_id, amount, currency, method, status, notes, handled_by)
         VALUES (?, ?, ?, ?, 'HELD', ?, ?)`,
      ).run(
        rentalId,
        Math.max(0, Number(amount ?? 0)),
        rental.currency,
        ['CASH', 'CARD', 'BANK_TRANSFER', 'ONLINE'].includes(method) ? method : 'CASH',
        String(notes ?? ''),
        req.staffUser!.id > 0 ? req.staffUser!.id : null,
      );
    } else if (existing && action === 'REFUND') {
      const refundAmt = Math.min(existing.amount, Math.max(0, Number(amount ?? existing.amount)));
      const newStatus = refundAmt >= existing.amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      db.prepare(
        "UPDATE deposits SET refunded_amount = ?, status = ?, notes = ?, updated_at = datetime('now') WHERE id = ?",
      ).run(refundAmt, newStatus, String(notes ?? existing.notes), existing.id);
    } else if (existing && action === 'FORFEIT') {
      db.prepare(
        "UPDATE deposits SET status = 'FORFEITED', notes = ?, updated_at = datetime('now') WHERE id = ?",
      ).run(String(notes ?? 'Applied to damage/overdue balance'), existing.id);
    }

    syncRentalTotalsAndInvoice(rentalId);
    logAudit(req.staffUser!.id, req.staffUser!.name, `DEPOSIT_${action}`, 'deposits', rentalId, { amount }, req.ip);
  });

  broadcastEvent('rental:updated', { rentalId });
  res.json({ rental: getRentalDetailById(rentalId) });
});

// Finalize Immutable Invoice & Accrue Customer Loyalty (Excluding Deposits & Damage Charges)
apiRouter.post('/rentals/:id/finalize-invoice', requireStaffAuth, requirePermission('billing:manage'), async (req: StaffAuthRequest, res) => {
  const rentalId = Number(req.params.id);

  try {
    const out = runInTransaction(() => {
      syncRentalTotalsAndInvoice(rentalId);
      const rental = getRentalDetailById(rentalId);
      if (!rental || !rental.invoice) throw new Error('Rental or invoice not found.');
      if (rental.invoice.finalized_at) {
        return { rental, loyaltyUpdated: false };
      }

      // Freeze immutable invoice snapshot
      const snapshot = JSON.stringify({
        invoice: rental.invoice,
        items: rental.items,
        payments: rental.payments,
        deposit: rental.deposit,
        finalizedBy: req.staffUser!.name,
      });

      db.prepare(
        `UPDATE invoices
         SET immutable_snapshot_json = ?, finalized_at = datetime('now')
         WHERE id = ?`,
      ).run(snapshot, rental.invoice.id);

      // Loyalty calculation: strictly qualifying rental spend (subtotal - discount), excluding deposits & damage!
      const qualifyingOriginal = Math.max(0, Number((rental.subtotal_amount - rental.discount_amount).toFixed(2)));
      const qualifyingUsd =
        rental.currency === 'USD'
          ? qualifyingOriginal
          : Number((qualifyingOriginal / Math.max(1, rental.exchange_rate_lkr_per_usd)).toFixed(2));

      const acct = db.prepare('SELECT id FROM loyalty_accounts WHERE customer_id = ?').get(rental.customer.id) as
        | { id: number }
        | undefined;
      let acctId = acct?.id;
      if (!acctId) {
        const resAcct = db.prepare('INSERT INTO loyalty_accounts (customer_id) VALUES (?)').run(rental.customer.id);
        acctId = Number(resAcct.lastInsertRowid);
      }

      if (qualifyingUsd > 0) {
        db.prepare(
          `INSERT INTO loyalty_transactions (
            loyalty_account_id, rental_id, qualifying_amount_original, currency,
            exchange_rate_used, qualifying_amount_usd, transaction_type, note
          ) VALUES (?, ?, ?, ?, ?, ?, 'EARN', ?)`,
        ).run(
          acctId,
          rentalId,
          qualifyingOriginal,
          rental.currency,
          rental.exchange_rate_lkr_per_usd,
          qualifyingUsd,
          `Finalized invoice ${rental.invoice.invoice_number}`,
        );
      }

      const loyalty = recalculateCustomerLoyalty(rental.customer.id);
      logAudit(req.staffUser!.id, req.staffUser!.name, 'INVOICE_FINALIZED', 'invoices', rental.invoice.id, {
        invoiceNumber: rental.invoice.invoice_number,
        qualifyingUsd,
        newTier: loyalty.tierName,
      }, req.ip);

      return { rental: getRentalDetailById(rentalId)!, loyaltyUpdated: true, loyalty };
    });

    // Nothing is sent automatically: staff send the PDF with "Send via WhatsApp".
    broadcastEvent('rental:updated', { rentalId });
    res.json({ rental: out.rental });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not finalize invoice.' });
  }
});

apiRouter.get('/invoices/:id/pdf', requireStaffAuth, async (req, res) => {
  const inv = db.prepare('SELECT rental_id, invoice_number FROM invoices WHERE id = ?').get(Number(req.params.id)) as
    | { rental_id: number; invoice_number: string }
    | undefined;
  if (!inv) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  const rental = getRentalDetailById(inv.rental_id);
  if (!rental) {
    res.status(404).json({ error: 'Rental not found.' });
    return;
  }
  const buf = await generateInvoicePdfBuffer(rental);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${inv.invoice_number}.pdf"`);
  res.send(buf);
});

apiRouter.post('/whatsapp/send', requireStaffAuth, requirePermission('rentals:manage'), async (req, res) => {
  const { customerId, rentalId, eventType, message } = req.body ?? {};
  const cust = getCustomerWithLoyalty(Number(customerId));
  if (!cust) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  const result = await sendOrPrepareWhatsApp({
    customerId: cust.id,
    whatsappE164: cust.whatsapp_e164,
    eventType: String(eventType || 'RETURN_REMINDER'),
    title: String(eventType || 'WhatsApp Message'),
    message: String(message || `Hi ${cust.full_name}, friendly reminder from Mashmellow Surfboard Rental.`),
    payload: { rentalId },
  });
  res.json({ whatsapp: result });
});

// Customers Management
apiRouter.get('/customers', requireStaffAuth, (req, res) => {
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const rows = db
    .prepare(
      `SELECT c.*, COALESCE(l.lifetime_qualifying_usd, 0) as lifetime_qualifying_usd,
              COALESCE(l.current_tier_name, 'Wave Starter') as current_tier_name,
              COALESCE(l.discount_percent, 0) as discount_percent,
              (SELECT COUNT(*) FROM rentals r WHERE r.customer_id = c.id) as rental_count
       FROM customers c
       LEFT JOIN loyalty_accounts l ON l.customer_id = c.id
       ORDER BY c.id DESC`,
    )
    .all() as any[];

  const filtered = q
    ? rows.filter(
        (c) =>
          c.full_name.toLowerCase().includes(q) ||
          (c.first_name || '').toLowerCase().includes(q) ||
          (c.last_name || '').toLowerCase().includes(q) ||
          c.whatsapp_e164.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          (c.hotel_or_stay || '').toLowerCase().includes(q) ||
          c.passport_or_id.toLowerCase().includes(q),
      )
    : rows;

  res.json({ customers: filtered.map((c) => ({ ...c, privacy_consent: Boolean(c.privacy_consent) })) });
});

// Registering the guest is part of POS checkout, so either permission is enough.
apiRouter.post('/customers', requireStaffAuth, (req: StaffAuthRequest, res) => {
  if (!hasPermission(req.staffUser!, 'customers:manage') && !hasPermission(req.staffUser!, 'rentals:manage')) {
    res.status(403).json({ error: permissionDeniedMessage('rentals:manage', 'customers:manage') });
    return;
  }
  const {
    first_name,
    last_name,
    full_name,
    whatsapp,
    email,
    nationality,
    hotel_or_stay,
    passport_or_id,
    id_photo_data_url,
    privacy_consent,
    update_if_exists,
    whatsapp_opt_in,
  } = req.body ?? {};
  const shop = getSetting('shop_profile', { default_country_code: '94' });
  const norm = normalizeWhatsApp(String(whatsapp ?? ''), shop.default_country_code);

  const rawFirst = String(first_name ?? '').trim();
  const rawLast = String(last_name ?? '').trim();
  const rawFull = String(full_name ?? '').trim();
  const splitParts = rawFull ? rawFull.split(/\s+/) : [];
  const cleanFirst = rawFirst || splitParts[0] || '';
  const cleanLast = rawLast || (splitParts.length > 1 ? splitParts.slice(1).join(' ') : '');
  const cleanFull = [cleanFirst, cleanLast].filter(Boolean).join(' ').trim() || rawFull;

  if (cleanFull.length < 2) {
    res.status(400).json({ error: 'Customer name is required.' });
    return;
  }
  if (!norm.valid) {
    res.status(400).json({ error: norm.error });
    return;
  }

  const idPhotoDataUrl = typeof id_photo_data_url === 'string' ? id_photo_data_url : '';
  let savedPhotoPath = '';
  if (idPhotoDataUrl) {
    const saved = saveBase64Upload('customers', idPhotoDataUrl, 'guest_id');
    if (!saved.ok) {
      res.status(400).json({ error: saved.error });
      return;
    }
    savedPhotoPath = saved.relativeUrl;
  }

  const cleanEmail = String(email ?? '').trim();
  const cleanNat = String(nationality ?? '').trim();
  const cleanHotel = String(hotel_or_stay ?? '').trim();
  const cleanPassport = String(passport_or_id ?? '').trim();

  const existing = db.prepare('SELECT id FROM customers WHERE whatsapp_e164 = ?').get(norm.e164) as
    | { id: number }
    | undefined;
  if (existing) {
    if (!update_if_exists) {
      res.status(409).json({ error: `Customer already exists with WhatsApp ${norm.e164}.`, existingId: existing.id });
      return;
    }
    runInTransaction(() => {
      db.prepare(
        `UPDATE customers
         SET first_name = CASE WHEN ? != '' THEN ? ELSE first_name END,
             last_name = CASE WHEN ? != '' THEN ? ELSE last_name END,
             full_name = ?,
             whatsapp_raw = ?,
             email = CASE WHEN ? != '' THEN ? ELSE email END,
             nationality = CASE WHEN ? != '' THEN ? ELSE nationality END,
             hotel_or_stay = CASE WHEN ? != '' THEN ? ELSE hotel_or_stay END,
             passport_or_id = CASE WHEN ? != '' THEN ? ELSE passport_or_id END,
             id_photo_path = CASE WHEN ? != '' THEN ? ELSE id_photo_path END,
             privacy_consent = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        cleanFirst,
        cleanFirst,
        cleanLast,
        cleanLast,
        cleanFull,
        String(whatsapp).trim(),
        cleanEmail,
        cleanEmail,
        cleanNat,
        cleanNat,
        cleanHotel,
        cleanHotel,
        cleanPassport,
        cleanPassport,
        savedPhotoPath,
        savedPhotoPath,
        privacy_consent === false ? 0 : 1,
        existing.id,
      );
      if (savedPhotoPath) {
        db.prepare('INSERT INTO customer_documents (customer_id, doc_type, file_path, mime_type) VALUES (?, ?, ?, ?)').run(
          existing.id,
          'ID_PASSPORT',
          savedPhotoPath,
          'image/jpeg',
        );
      }
      logAudit(req.staffUser!.id, req.staffUser!.name, 'CUSTOMER_UPDATED', 'customers', existing.id, { whatsapp: norm.e164 }, req.ip);
      recordSignupConsent(existing.id, whatsapp_opt_in, 'POS', req.staffUser!.name, req.staffUser!.id);
    });
    res.json({ customer: getCustomerWithLoyalty(existing.id), updated: true });
    return;
  }

  const id = runInTransaction(() => {
    const resIns = db
      .prepare(
        `INSERT INTO customers (first_name, last_name, full_name, whatsapp_raw, whatsapp_e164, email, nationality, hotel_or_stay, passport_or_id, id_photo_path, privacy_consent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cleanFirst,
        cleanLast,
        cleanFull,
        String(whatsapp).trim(),
        norm.e164,
        cleanEmail,
        cleanNat,
        cleanHotel,
        cleanPassport,
        savedPhotoPath,
        privacy_consent === false ? 0 : 1,
      );
    const cid = Number(resIns.lastInsertRowid);
    if (savedPhotoPath) {
      db.prepare('INSERT INTO customer_documents (customer_id, doc_type, file_path, mime_type) VALUES (?, ?, ?, ?)').run(
        cid,
        'ID_PASSPORT',
        savedPhotoPath,
        'image/jpeg',
      );
    }
    db.prepare('INSERT INTO loyalty_accounts (customer_id) VALUES (?)').run(cid);
    logAudit(req.staffUser!.id, req.staffUser!.name, 'CUSTOMER_CREATED', 'customers', cid, { whatsapp: norm.e164 }, req.ip);
    recordSignupConsent(cid, whatsapp_opt_in, 'POS', req.staffUser!.name, req.staffUser!.id);
    return cid;
  });

  res.status(201).json({ customer: getCustomerWithLoyalty(id) });
});

apiRouter.get('/customers/:id', requireStaffAuth, (req, res) => {
  const customer = getCustomerWithLoyalty(Number(req.params.id));
  if (!customer) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  const rentalRows = db.prepare('SELECT id FROM rentals WHERE customer_id = ? ORDER BY id DESC').all(customer.id) as Array<{
    id: number;
  }>;
  const rentals = rentalRows.map((r) => getRentalDetailById(r.id)).filter(Boolean);
  const loyaltyTransactions = db
    .prepare(
      `SELECT lt.* FROM loyalty_transactions lt
       JOIN loyalty_accounts la ON lt.loyalty_account_id = la.id
       WHERE la.customer_id = ? ORDER BY lt.id DESC`,
    )
    .all(customer.id);
  res.json({ customer, rentals, loyaltyTransactions });
});

// Surfboard Inventory Management
apiRouter.get('/inventory', requireStaffAuth, (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const categoryId = req.query.categoryId ? Number(req.query.categoryId) : 0;
  const q = String(req.query.q ?? '').trim().toLowerCase();

  let boards = db
    .prepare(
      `SELECT s.*, c.name as category_name
       FROM surfboards s
       JOIN surfboard_categories c ON s.category_id = c.id
       ORDER BY s.board_number ASC`,
    )
    .all() as any[];

  if (status) boards = boards.filter((b) => b.status === status);
  if (categoryId > 0) boards = boards.filter((b) => b.category_id === categoryId);
  if (q) {
    boards = boards.filter(
      (b) =>
        b.board_number.toLowerCase().includes(q) ||
        b.brand.toLowerCase().includes(q) ||
        b.model.toLowerCase().includes(q) ||
        b.category_name.toLowerCase().includes(q),
    );
  }

  const categories = getCategoriesWithRatesAndCounts();
  const damageTypes = db.prepare('SELECT * FROM damage_types WHERE active = 1 ORDER BY id ASC').all();
  res.json({ boards, categories, damageTypes });
});

/** Board numbers are stored as at least two digits ("5" -> "05"); codes with letters are kept as typed. */
function normalizeBoardNumber(raw: unknown): string {
  const value = String(raw ?? '').trim().toUpperCase();
  return /^\d+$/.test(value) ? String(Number(value)).padStart(2, '0') : value;
}

apiRouter.post('/inventory', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const { board_number, category_id, brand, model, length_ft, volume_liters, fin_setup, color, condition_notes } =
    req.body ?? {};
  if (!board_number || !category_id || !brand || !model || !length_ft) {
    res.status(400).json({ error: 'Board number, category, brand, model, and length are required.' });
    return;
  }
  try {
    const cat = db.prepare('SELECT image_url FROM surfboard_categories WHERE id = ?').get(Number(category_id)) as
      | { image_url: string }
      | undefined;
    const resIns = db
      .prepare(
        `INSERT INTO surfboards (board_number, category_id, brand, model, length_ft, volume_liters, fin_setup, color, condition_notes, status, photo_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?)`,
      )
      .run(
        normalizeBoardNumber(board_number),
        Number(category_id),
        String(brand).trim(),
        String(model).trim(),
        String(length_ft).trim(),
        Number(volume_liters ?? 0),
        String(fin_setup || 'Thruster'),
        String(color || ''),
        String(condition_notes || ''),
        cat?.image_url ?? '',
      );
    const id = Number(resIns.lastInsertRowid);
    logAudit(req.staffUser!.id, req.staffUser!.name, 'BOARD_CREATED', 'surfboards', id, { board_number }, req.ip);
    broadcastEvent('inventory:updated', {});
    res.status(201).json({ id });
  } catch (err) {
    res.status(409).json({ error: 'Board number must be unique.' });
  }
});

apiRouter.patch('/inventory/bulk', requireStaffAuth, (req: StaffAuthRequest, res) => {
  const { boardIds, updates } = req.body ?? {};
  if (!Array.isArray(boardIds) || boardIds.length === 0) {
    res.status(400).json({ error: 'Select at least one surfboard to update.' });
    return;
  }

  const cleanIds = Array.from(
    new Set(
      boardIds
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  );
  if (cleanIds.length === 0 || cleanIds.length > 500) {
    res.status(400).json({ error: 'Provide between 1 and 500 valid surfboard IDs.' });
    return;
  }

  if (!updates || typeof updates !== 'object') {
    res.status(400).json({ error: 'No update fields provided.' });
    return;
  }

  const {
    category_id,
    brand,
    model,
    length_ft,
    volume_liters,
    fin_setup,
    color,
    condition_notes,
    status,
  } = updates as Record<string, unknown>;

  const hasCategory = category_id !== undefined;
  const hasBrand = brand !== undefined;
  const hasModel = model !== undefined;
  const hasLength = length_ft !== undefined;
  const hasVolume = volume_liters !== undefined;
  const hasFin = fin_setup !== undefined;
  const hasColor = color !== undefined;
  const hasNotes = condition_notes !== undefined;
  const hasStatus = status !== undefined;

  if (!hasCategory && !hasBrand && !hasModel && !hasLength && !hasVolume && !hasFin && !hasColor && !hasNotes && !hasStatus) {
    res.status(400).json({ error: 'Choose at least one field to change.' });
    return;
  }

  const editingDetails = hasCategory || hasBrand || hasModel || hasLength || hasVolume || hasFin || hasColor;
  // Status and notes need fleet access; board details need fleet editing.
  const neededPermission = editingDetails ? 'inventory:manage' : 'inventory:view';
  if (!hasPermission(req.staffUser, neededPermission)) {
    res.status(403).json({ error: `Permission denied: requires ${neededPermission}.` });
    return;
  }

  const setClauses: string[] = [];
  const params: Array<string | number> = [];

  if (hasCategory) {
    const nextCatId = Number(category_id);
    if (!Number.isInteger(nextCatId) || nextCatId <= 0) {
      res.status(400).json({ error: 'Invalid category.' });
      return;
    }
    const cat = db.prepare('SELECT id FROM surfboard_categories WHERE id = ?').get(nextCatId) as { id: number } | undefined;
    if (!cat) {
      res.status(400).json({ error: 'Selected category does not exist.' });
      return;
    }
    setClauses.push('category_id = ?');
    params.push(nextCatId);
  }

  if (hasStatus) {
    const nextStatus = String(status);
    if (!['AVAILABLE', 'RESERVED', 'RENTED', 'MAINTENANCE', 'RETIRED'].includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid board status.' });
      return;
    }
    setClauses.push('status = ?');
    params.push(nextStatus);
  }

  if (hasBrand) {
    const cleanBrand = String(brand).trim();
    if (!cleanBrand) {
      res.status(400).json({ error: 'Brand cannot be empty.' });
      return;
    }
    setClauses.push('brand = ?');
    params.push(cleanBrand);
  }

  if (hasModel) {
    const cleanModel = String(model).trim();
    if (!cleanModel) {
      res.status(400).json({ error: 'Model cannot be empty.' });
      return;
    }
    setClauses.push('model = ?');
    params.push(cleanModel);
  }

  if (hasLength) {
    const cleanLength = String(length_ft).trim();
    if (!cleanLength) {
      res.status(400).json({ error: 'Length cannot be empty.' });
      return;
    }
    setClauses.push('length_ft = ?');
    params.push(cleanLength);
  }

  if (hasVolume) {
    const cleanVol = Number(volume_liters);
    if (!Number.isFinite(cleanVol) || cleanVol < 0) {
      res.status(400).json({ error: 'Volume must be a non-negative number.' });
      return;
    }
    setClauses.push('volume_liters = ?');
    params.push(cleanVol);
  }

  if (hasFin) {
    setClauses.push('fin_setup = ?');
    params.push(String(fin_setup).trim());
  }

  if (hasColor) {
    setClauses.push('color = ?');
    params.push(String(color).trim());
  }

  if (hasNotes) {
    setClauses.push('condition_notes = ?');
    params.push(String(condition_notes));
  }

  const placeholders = cleanIds.map(() => '?').join(', ');
  const updatedCount = runInTransaction(() => {
    const result = db
      .prepare(`UPDATE surfboards SET ${setClauses.join(', ')} WHERE id IN (${placeholders})`)
      .run(...params, ...cleanIds);
    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'BOARD_BULK_UPDATED',
      'surfboards',
      'bulk',
      {
        count: Number(result.changes),
        boardIds: cleanIds,
        fields: Object.keys(updates),
      },
      req.ip,
    );
    return Number(result.changes);
  });

  broadcastEvent('inventory:updated', {});
  res.json({ ok: true, updatedCount });
});

apiRouter.patch('/inventory/:id', requireStaffAuth, (req: StaffAuthRequest, res) => {
  const boardId = Number(req.params.id);
  const {
    board_number,
    category_id,
    brand,
    model,
    length_ft,
    volume_liters,
    fin_setup,
    color,
    condition_notes,
    status,
  } = req.body ?? {};

  const existing = db.prepare('SELECT * FROM surfboards WHERE id = ?').get(boardId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Board not found.' });
    return;
  }

  const editingDetails =
    board_number !== undefined ||
    category_id !== undefined ||
    brand !== undefined ||
    model !== undefined ||
    length_ft !== undefined ||
    volume_liters !== undefined ||
    fin_setup !== undefined ||
    color !== undefined;

  // Status and notes need fleet access; board details need fleet editing.
  const neededPermission = editingDetails ? 'inventory:manage' : 'inventory:view';
  if (!hasPermission(req.staffUser, neededPermission)) {
    res.status(403).json({ error: `Permission denied: requires ${neededPermission}.` });
    return;
  }

  if (status && !['AVAILABLE', 'RESERVED', 'RENTED', 'MAINTENANCE', 'RETIRED'].includes(status)) {
    res.status(400).json({ error: 'Invalid board status.' });
    return;
  }

  const nextCategoryId = category_id !== undefined ? Number(category_id) : existing.category_id;
  if (category_id !== undefined) {
    const cat = db.prepare('SELECT id FROM surfboard_categories WHERE id = ?').get(nextCategoryId) as { id: number } | undefined;
    if (!cat) {
      res.status(400).json({ error: 'Selected category does not exist.' });
      return;
    }
  }

  const nextBoardNo =
    board_number !== undefined ? normalizeBoardNumber(board_number) : existing.board_number;
  if (!nextBoardNo) {
    res.status(400).json({ error: 'Board number cannot be empty.' });
    return;
  }

  try {
    db.prepare(
      `UPDATE surfboards
       SET board_number = ?, category_id = ?, brand = ?, model = ?, length_ft = ?,
           volume_liters = ?, fin_setup = ?, color = ?, condition_notes = ?, status = ?
       WHERE id = ?`,
    ).run(
      nextBoardNo,
      nextCategoryId,
      brand !== undefined ? String(brand).trim() : existing.brand,
      model !== undefined ? String(model).trim() : existing.model,
      length_ft !== undefined ? String(length_ft).trim() : existing.length_ft,
      volume_liters !== undefined ? Number(volume_liters) : existing.volume_liters,
      fin_setup !== undefined ? String(fin_setup).trim() : existing.fin_setup,
      color !== undefined ? String(color).trim() : existing.color,
      condition_notes !== undefined ? String(condition_notes) : existing.condition_notes,
      status ?? existing.status,
      boardId,
    );
    logAudit(req.staffUser!.id, req.staffUser!.name, 'BOARD_UPDATED', 'surfboards', boardId, {
      board_number: nextBoardNo,
      status: status ?? existing.status,
    }, req.ip);
    broadcastEvent('inventory:updated', {});
    res.json({ ok: true });
  } catch {
    res.status(409).json({ error: 'Board number must be unique.' });
  }
});

apiRouter.delete('/inventory/:id', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const boardId = Number(req.params.id);
  const existing = db.prepare('SELECT id, board_number FROM surfboards WHERE id = ?').get(boardId) as
    | { id: number; board_number: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Board not found.' });
    return;
  }
  const usage = db.prepare('SELECT COUNT(*) as cnt FROM rental_items WHERE board_id = ?').get(boardId) as { cnt: number };
  if (usage.cnt > 0) {
    res.status(409).json({
      error: `Board ${existing.board_number} has rental history. Set status to RETIRED instead of deleting.`,
    });
    return;
  }
  db.prepare('DELETE FROM surfboards WHERE id = ?').run(boardId);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'BOARD_DELETED', 'surfboards', boardId, { board_number: existing.board_number }, req.ip);
  broadcastEvent('inventory:updated', {});
  res.json({ ok: true });
});

// Bulk delete: same rule as single delete. Boards with rental history are
// skipped (they must be retired instead) and reported back, the rest are deleted.
apiRouter.post('/inventory/bulk-delete', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const { boardIds } = req.body ?? {};
  const cleanIds = Array.isArray(boardIds)
    ? Array.from(new Set(boardIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)))
    : [];
  if (cleanIds.length === 0 || cleanIds.length > 500) {
    res.status(400).json({ error: 'Select between 1 and 500 surfboards to delete.' });
    return;
  }

  const findBoard = db.prepare('SELECT id, board_number FROM surfboards WHERE id = ?');
  const countUsage = db.prepare('SELECT COUNT(*) as cnt FROM rental_items WHERE board_id = ?');
  const deleteBoard = db.prepare('DELETE FROM surfboards WHERE id = ?');

  const deleted: Array<{ id: number; board_number: string }> = [];
  const skipped: Array<{ board_number: string; reason: string }> = [];

  runInTransaction(() => {
    for (const id of cleanIds) {
      const board = findBoard.get(id) as { id: number; board_number: string } | undefined;
      if (!board) continue; // already gone, e.g. deleted from another device
      const usage = countUsage.get(id) as { cnt: number };
      if (usage.cnt > 0) {
        skipped.push({ board_number: board.board_number, reason: 'has rental history; set status to RETIRED instead' });
        continue;
      }
      deleteBoard.run(id);
      deleted.push(board);
    }
  });

  for (const board of deleted) {
    logAudit(req.staffUser!.id, req.staffUser!.name, 'BOARD_DELETED', 'surfboards', board.id, { board_number: board.board_number, bulk: true }, req.ip);
  }
  if (deleted.length > 0) broadcastEvent('inventory:updated', {});
  res.json({ deletedCount: deleted.length, deleted: deleted.map((b) => b.board_number), skipped });
});

// Surfboard Categories Creation & Full Customization
apiRouter.post('/categories', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const { name, description, image_url, default_deposit_usd, default_deposit_lkr, active, rates } = req.body ?? {};
  const trimmedName = String(name ?? '').trim();
  if (trimmedName.length < 2) {
    res.status(400).json({ error: 'Category name is required.' });
    return;
  }

  const baseSlug =
    trimmedName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'category';

  let slug = baseSlug;
  let counter = 2;
  while (db.prepare('SELECT id FROM surfboard_categories WHERE slug = ?').get(slug)) {
    slug = `${baseSlug}-${counter++}`;
  }

  const defaultRates: Array<{
    period_type: PeriodType;
    duration_hours: number;
    price_usd: number;
    price_lkr: number;
    late_fee_per_hour_usd: number;
    late_fee_per_hour_lkr: number;
    grace_minutes: number;
  }> = [
    { period_type: 'HOURLY', duration_hours: 1, price_usd: 8, price_lkr: 2400, late_fee_per_hour_usd: 5, late_fee_per_hour_lkr: 1500, grace_minutes: 15 },
    { period_type: 'CUSTOM', duration_hours: 12, price_usd: 16, price_lkr: 4800, late_fee_per_hour_usd: 5, late_fee_per_hour_lkr: 1500, grace_minutes: 20 },
    { period_type: 'DAILY', duration_hours: 24, price_usd: 22, price_lkr: 6600, late_fee_per_hour_usd: 5, late_fee_per_hour_lkr: 1500, grace_minutes: 30 },
    { period_type: 'WEEKLY', duration_hours: 168, price_usd: 110, price_lkr: 33000, late_fee_per_hour_usd: 5, late_fee_per_hour_lkr: 1500, grace_minutes: 60 },
  ];

  const mergedRates = defaultRates.map((def) => {
    const incoming = Array.isArray(rates) ? rates.find((r: any) => r.period_type === def.period_type) : null;
    return {
      period_type: def.period_type,
      duration_hours: def.duration_hours,
      price_usd: incoming ? Number(incoming.price_usd ?? def.price_usd) : def.price_usd,
      price_lkr: incoming ? Number(incoming.price_lkr ?? def.price_lkr) : def.price_lkr,
      late_fee_per_hour_usd: incoming ? Number(incoming.late_fee_per_hour_usd ?? def.late_fee_per_hour_usd) : def.late_fee_per_hour_usd,
      late_fee_per_hour_lkr: incoming ? Number(incoming.late_fee_per_hour_lkr ?? def.late_fee_per_hour_lkr) : def.late_fee_per_hour_lkr,
      grace_minutes: incoming ? Number(incoming.grace_minutes ?? def.grace_minutes) : def.grace_minutes,
    };
  });

  const catId = runInTransaction(() => {
    const ins = db
      .prepare(
        `INSERT INTO surfboard_categories (name, slug, description, image_url, default_deposit_usd, default_deposit_lkr, active)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        trimmedName,
        slug,
        String(description ?? '').trim(),
        String(image_url || '/src/assets/images/board_shortboard_1797592746382.jpg'),
        Number(default_deposit_usd ?? 50),
        Number(default_deposit_lkr ?? 15000),
        active === false ? 0 : 1,
      );
    const id = Number(ins.lastInsertRowid);
    const insertRate = db.prepare(
      `INSERT INTO rental_rates (category_id, period_type, duration_hours, price_usd, price_lkr, late_fee_per_hour_usd, late_fee_per_hour_lkr, grace_minutes, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (const r of mergedRates) {
      insertRate.run(
        id,
        r.period_type,
        r.duration_hours,
        r.price_usd,
        r.price_lkr,
        r.late_fee_per_hour_usd,
        r.late_fee_per_hour_lkr,
        r.grace_minutes,
      );
    }
    logAudit(req.staffUser!.id, req.staffUser!.name, 'CATEGORY_CREATED', 'surfboard_categories', id, { name: trimmedName, slug }, req.ip);
    return id;
  });

  broadcastEvent('inventory:updated', {});
  res.status(201).json({ id: catId });
});

apiRouter.patch('/categories/bulk', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const { categoryIds, updates } = req.body ?? {};
  if (!Array.isArray(categoryIds) || categoryIds.length === 0) {
    res.status(400).json({ error: 'Select at least one category to update.' });
    return;
  }

  const cleanIds = Array.from(
    new Set(
      categoryIds
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  );
  if (cleanIds.length === 0 || cleanIds.length > 200) {
    res.status(400).json({ error: 'Provide valid category IDs.' });
    return;
  }

  if (!updates || typeof updates !== 'object') {
    res.status(400).json({ error: 'No update fields provided.' });
    return;
  }

  const {
    active,
    default_deposit_usd,
    default_deposit_lkr,
    image_url,
    description,
    rates,
  } = updates as Record<string, unknown>;

  const setClauses: string[] = [];
  const params: Array<string | number> = [];

  if (active !== undefined) {
    setClauses.push('active = ?');
    params.push(active ? 1 : 0);
  }
  if (default_deposit_usd !== undefined) {
    const val = Number(default_deposit_usd);
    if (!Number.isFinite(val) || val < 0) {
      res.status(400).json({ error: 'USD deposit must be a non-negative number.' });
      return;
    }
    setClauses.push('default_deposit_usd = ?');
    params.push(val);
  }
  if (default_deposit_lkr !== undefined) {
    const val = Number(default_deposit_lkr);
    if (!Number.isFinite(val) || val < 0) {
      res.status(400).json({ error: 'LKR deposit must be a non-negative number.' });
      return;
    }
    setClauses.push('default_deposit_lkr = ?');
    params.push(val);
  }
  if (image_url !== undefined) {
    setClauses.push('image_url = ?');
    params.push(String(image_url).trim());
  }
  if (description !== undefined) {
    setClauses.push('description = ?');
    params.push(String(description).trim());
  }

  const ratePatches = Array.isArray(rates) ? rates : [];
  if (setClauses.length === 0 && ratePatches.length === 0) {
    res.status(400).json({ error: 'Choose at least one category field or rate to change.' });
    return;
  }

  const allowedRateCols = [
    'price_usd',
    'price_lkr',
    'late_fee_per_hour_usd',
    'late_fee_per_hour_lkr',
    'grace_minutes',
  ] as const;

  for (const rp of ratePatches) {
    if (!rp || !['HOURLY', 'DAILY', 'WEEKLY', 'CUSTOM'].includes(rp.period_type)) {
      res.status(400).json({ error: 'Invalid rental period in bulk rate update.' });
      return;
    }
    for (const col of allowedRateCols) {
      if (rp[col] !== undefined) {
        const val = Number(rp[col]);
        if (!Number.isFinite(val) || val < 0) {
          res.status(400).json({ error: `Invalid value for ${col}.` });
          return;
        }
      }
    }
  }

  const placeholders = cleanIds.map(() => '?').join(', ');
  const updatedCount = runInTransaction(() => {
    let changes = cleanIds.length;
    if (setClauses.length > 0) {
      const r = db
        .prepare(`UPDATE surfboard_categories SET ${setClauses.join(', ')} WHERE id IN (${placeholders})`)
        .run(...params, ...cleanIds);
      changes = Number(r.changes);
    }

    for (const rp of ratePatches) {
      const rSet: string[] = [];
      const rParams: Array<string | number> = [];
      for (const col of allowedRateCols) {
        if (rp[col] !== undefined) {
          rSet.push(`${col} = ?`);
          rParams.push(Number(rp[col]));
        }
      }
      if (rSet.length > 0) {
        db.prepare(
          `UPDATE rental_rates SET ${rSet.join(', ')} WHERE period_type = ? AND category_id IN (${placeholders})`,
        ).run(...rParams, rp.period_type, ...cleanIds);
      }
    }

    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'CATEGORY_BULK_UPDATED',
      'surfboard_categories',
      'bulk',
      {
        count: changes,
        categoryIds: cleanIds,
        fields: Object.keys(updates),
      },
      req.ip,
    );
    return changes;
  });

  broadcastEvent('inventory:updated', {});
  res.json({ ok: true, updatedCount });
});

apiRouter.put('/categories/:id', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const catId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM surfboard_categories WHERE id = ?').get(catId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }

  const { name, description, image_url, default_deposit_usd, default_deposit_lkr, active, rates } = req.body ?? {};
  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (nextName.length < 2) {
    res.status(400).json({ error: 'Category name must be at least 2 characters.' });
    return;
  }

  runInTransaction(() => {
    db.prepare(
      `UPDATE surfboard_categories
       SET name = ?, description = ?, image_url = ?, default_deposit_usd = ?, default_deposit_lkr = ?, active = ?
       WHERE id = ?`,
    ).run(
      nextName,
      description !== undefined ? String(description).trim() : existing.description,
      image_url !== undefined ? String(image_url).trim() : existing.image_url,
      default_deposit_usd !== undefined ? Number(default_deposit_usd) : existing.default_deposit_usd,
      default_deposit_lkr !== undefined ? Number(default_deposit_lkr) : existing.default_deposit_lkr,
      active !== undefined ? (active ? 1 : 0) : existing.active,
      catId,
    );

    if (Array.isArray(rates)) {
      const updateRate = db.prepare(
        `UPDATE rental_rates
         SET price_usd = ?, price_lkr = ?, late_fee_per_hour_usd = ?, late_fee_per_hour_lkr = ?, grace_minutes = ?
         WHERE category_id = ? AND period_type = ?`,
      );
      for (const r of rates) {
        if (!['HOURLY', 'DAILY', 'WEEKLY', 'CUSTOM'].includes(r.period_type)) continue;
        updateRate.run(
          Number(r.price_usd ?? 0),
          Number(r.price_lkr ?? 0),
          Number(r.late_fee_per_hour_usd ?? 0),
          Number(r.late_fee_per_hour_lkr ?? 0),
          Number(r.grace_minutes ?? 15),
          catId,
          r.period_type,
        );
      }
    }

    logAudit(req.staffUser!.id, req.staffUser!.name, 'CATEGORY_UPDATED', 'surfboard_categories', catId, { name: nextName }, req.ip);
  });

  broadcastEvent('inventory:updated', {});
  res.json({ ok: true });
});

apiRouter.delete('/categories/:id', requireStaffAuth, requirePermission('inventory:manage'), (req: StaffAuthRequest, res) => {
  const catId = Number(req.params.id);
  const existing = db.prepare('SELECT id, name FROM surfboard_categories WHERE id = ?').get(catId) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  const boardUsage = db.prepare('SELECT COUNT(*) as cnt FROM surfboards WHERE category_id = ?').get(catId) as { cnt: number };
  if (boardUsage.cnt > 0) {
    res.status(409).json({
      error: `Category "${existing.name}" still has ${boardUsage.cnt} board(s). Reassign those boards first or mark this category inactive.`,
    });
    return;
  }
  const rentalUsage = db.prepare('SELECT COUNT(*) as cnt FROM rental_items WHERE category_id = ?').get(catId) as { cnt: number };
  if (rentalUsage.cnt > 0) {
    res.status(409).json({
      error: `Category "${existing.name}" is referenced by past rentals. Mark it inactive instead of deleting.`,
    });
    return;
  }
  db.prepare('DELETE FROM surfboard_categories WHERE id = ?').run(catId);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'CATEGORY_DELETED', 'surfboard_categories', catId, { name: existing.name }, req.ip);
  broadcastEvent('inventory:updated', {});
  res.json({ ok: true });
});

apiRouter.get('/inventory/:id/history', requireStaffAuth, (req, res) => {
  const boardId = Number(req.params.id);
  const history = db
    .prepare(
      `SELECT ri.id, ri.item_status, ri.agreed_rate, ri.handover_at, ri.return_at,
              r.id as rental_id, r.rental_code, r.currency, r.start_time, r.expected_return_time,
              c.full_name as customer_name
       FROM rental_items ri
       JOIN rentals r ON ri.rental_id = r.id
       JOIN customers c ON r.customer_id = c.id
       WHERE ri.board_id = ?
       ORDER BY ri.id DESC`,
    )
    .all(boardId);
  res.json({ history });
});

// ---------------------------------------------------------------------------
// 5. OWNER ADMINISTRATION, PRICING, STAFF, SETTINGS & REPORTS
// ---------------------------------------------------------------------------

apiRouter.get('/admin/overview', requireStaffAuth, requirePermission('settings:view'), (_req, res) => {
  const categories = getCategoriesWithRatesAndCounts();
  const damageTypes = db.prepare('SELECT * FROM damage_types ORDER BY id ASC').all();
  const exchangeRates = db.prepare('SELECT * FROM exchange_rate_history ORDER BY id DESC LIMIT 15').all();
  const loyaltyTiers = getSetting('loyalty_tiers', []);
  const shopProfile = getSetting('shop_profile', {});
  const whatsappConfig = getSetting('whatsapp_config', {});
  const themeConfig = getNormalizedThemeConfig();
  const rolesRows = db.prepare('SELECT id, name, permissions_json FROM staff_roles ORDER BY id ASC').all() as Array<{
    id: number;
    name: StaffRoleName;
    permissions_json: string;
  }>;
  const roles = rolesRows.map((r) => ({
    id: r.id,
    name: r.name,
    permissions: JSON.parse(r.permissions_json) as string[],
  }));
  const staff = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.active, u.created_at,
              CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END as has_pin,
              (SELECT COUNT(*) FROM staff_passkeys p WHERE p.staff_user_id = u.id) as passkey_count,
              r.name as role
       FROM staff_users u
       JOIN staff_roles r ON u.role_id = r.id
       ORDER BY u.id ASC`,
    )
    .all();

  const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all();

  // Financial & Inventory Analytics
  const revenueByCurrency = db
    .prepare('SELECT currency, COALESCE(SUM(amount), 0) as total, COUNT(*) as tx_count FROM payments GROUP BY currency')
    .all();
  const depositSummary = db
    .prepare('SELECT currency, status, COALESCE(SUM(amount), 0) as held, COALESCE(SUM(refunded_amount), 0) as refunded FROM deposits GROUP BY currency, status')
    .all();
  const categoryUtilization = db
    .prepare(
      `SELECT c.name, COUNT(DISTINCT s.id) as board_count,
              COUNT(ri.id) as rental_count,
              COALESCE(SUM(ri.agreed_rate), 0) as gross_billed
       FROM surfboard_categories c
       LEFT JOIN surfboards s ON s.category_id = c.id
       LEFT JOIN rental_items ri ON ri.category_id = c.id
       GROUP BY c.id
       ORDER BY rental_count DESC`,
    )
    .all();

  res.json({
    categories,
    damageTypes,
    exchangeRates,
    loyaltyTiers,
    shopProfile,
    whatsappConfig,
    themeConfig,
    whatsappCloudConfigured: isSendingConfigured(),
    devBypass: isDevModeBypassActive(),
    roles,
    availablePermissions: AVAILABLE_STAFF_PERMISSIONS,
    staff,
    auditLogs,
    reports: {
      revenueByCurrency,
      depositSummary,
      categoryUtilization,
    },
  });
});

apiRouter.get('/admin/reports', requireStaffAuth, requirePermission('reports:view'), (req: StaffAuthRequest, res) => {

  const periodRaw = String(req.query.period ?? 'monthly').toLowerCase();
  const period: 'daily' | 'weekly' | 'monthly' | 'custom' =
    periodRaw === 'daily' || periodRaw === 'weekly' || periodRaw === 'monthly' || periodRaw === 'custom'
      ? periodRaw
      : 'monthly';

  const todayStr = new Date().toISOString().slice(0, 10);
  const shiftDateStr = (base: string, daysDelta: number) => {
    const dt = new Date(`${base}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + daysDelta);
    return dt.toISOString().slice(0, 10);
  };

  const isIsoDate = (val: string) => /^\d{4}-\d{2}-\d{2}$/.test(val);

  let fromDate = todayStr;
  let toDate = todayStr;
  if (period === 'daily') {
    fromDate = todayStr;
    toDate = todayStr;
  } else if (period === 'weekly') {
    fromDate = shiftDateStr(todayStr, -6);
    toDate = todayStr;
  } else if (period === 'monthly') {
    fromDate = shiftDateStr(todayStr, -29);
    toDate = todayStr;
  } else {
    const qFrom = String(req.query.from ?? '').trim();
    const qTo = String(req.query.to ?? '').trim();
    if (!isIsoDate(qFrom) || !isIsoDate(qTo)) {
      res.status(400).json({ error: 'Custom reports require valid YYYY-MM-DD from and to dates.' });
      return;
    }
    if (qFrom <= qTo) {
      fromDate = qFrom;
      toDate = qTo;
    } else {
      fromDate = qTo;
      toDate = qFrom;
    }
  }

  const startTs = `${fromDate} 00:00:00`;
  const endTs = `${toDate} 23:59:59`;
  const rawFx = Number(getLatestExchangeRate());
  const fxRate = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 300;

  // 1. Earnings & payments
  const revenueByCurrency = db
    .prepare(
      `SELECT currency, COUNT(*) as tx_count, COALESCE(SUM(amount), 0) as total
       FROM payments
       WHERE datetime(paid_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY currency`,
    )
    .all(startTs, endTs) as Array<{ currency: string; tx_count: number; total: number }>;

  const revenueByMethod = db
    .prepare(
      `SELECT p.method,
              COUNT(*) as tx_count,
              COALESCE(SUM(CASE WHEN p.currency = 'USD' THEN p.amount ELSE p.amount / MAX(1, COALESCE(r.exchange_rate_lkr_per_usd, ?)) END), 0) as total_usd_eq
       FROM payments p
       LEFT JOIN rentals r ON r.id = p.rental_id
       WHERE datetime(p.paid_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY p.method
       ORDER BY total_usd_eq DESC`,
    )
    .all(fxRate, startTs, endTs) as Array<{ method: string; tx_count: number; total_usd_eq: number }>;

  const earningsTimeline = db
    .prepare(
      `SELECT date(p.paid_at) as day,
              COUNT(*) as tx_count,
              COALESCE(SUM(CASE WHEN p.currency = 'USD' THEN p.amount ELSE p.amount / MAX(1, COALESCE(r.exchange_rate_lkr_per_usd, ?)) END), 0) as total_usd_eq
       FROM payments p
       LEFT JOIN rentals r ON r.id = p.rental_id
       WHERE datetime(p.paid_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY date(p.paid_at)
       ORDER BY day ASC`,
    )
    .all(fxRate, startTs, endTs) as Array<{ day: string; tx_count: number; total_usd_eq: number }>;

  const paymentRows = db
    .prepare(
      `SELECT p.id, p.paid_at, p.amount, p.currency, p.method, p.reference,
              r.rental_code, r.request_id,
              c.full_name as customer_name,
              CASE WHEN p.currency = 'USD' THEN p.amount ELSE p.amount / MAX(1, COALESCE(r.exchange_rate_lkr_per_usd, ?)) END as amount_usd_eq
       FROM payments p
       LEFT JOIN rentals r ON r.id = p.rental_id
       LEFT JOIN customers c ON c.id = r.customer_id
       WHERE datetime(p.paid_at) BETWEEN datetime(?) AND datetime(?)
       ORDER BY datetime(p.paid_at) DESC, p.id DESC
       LIMIT 500`,
    )
    .all(fxRate, startTs, endTs) as Array<any>;

  const totalEarningsUsdEq = paymentRows.reduce((s, p) => s + Number(p.amount_usd_eq || 0), 0);

  const feeTotals = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN currency = 'USD' THEN late_fee_amount ELSE late_fee_amount / MAX(1, exchange_rate_lkr_per_usd) END), 0) as late_fees_usd_eq,
         COALESCE(SUM(CASE WHEN currency = 'USD' THEN damage_amount ELSE damage_amount / MAX(1, exchange_rate_lkr_per_usd) END), 0) as damage_fees_usd_eq,
         COALESCE(SUM(CASE WHEN currency = 'USD' THEN discount_amount ELSE discount_amount / MAX(1, exchange_rate_lkr_per_usd) END), 0) as discounts_usd_eq
       FROM rentals
       WHERE datetime(created_at) BETWEEN datetime(?) AND datetime(?)`,
    )
    .get(startTs, endTs) as { late_fees_usd_eq: number; damage_fees_usd_eq: number; discounts_usd_eq: number };

  // Counter bookings saved to the QR Queue by staff count as walk-ins, not guest QR check-ins.
  // 2. Channels: QR / Link vs Walk-In
  const channelSummary = db
    .prepare(
      `SELECT
         CASE WHEN (request_id IS NOT NULL AND COALESCE((SELECT q.source FROM rental_requests q WHERE q.id = request_id), 'GUEST_QR') = 'GUEST_QR') THEN 'QR' ELSE 'WALK_IN' END as source,
         COUNT(*) as rental_count,
         COALESCE(SUM(CASE WHEN currency = 'USD' THEN total_amount ELSE total_amount / MAX(1, exchange_rate_lkr_per_usd) END), 0) as revenue_usd_eq
       FROM rentals
       WHERE datetime(created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY source`,
    )
    .all(startTs, endTs) as Array<{ source: 'QR' | 'WALK_IN'; rental_count: number; revenue_usd_eq: number }>;

  const qrRow = channelSummary.find((c) => c.source === 'QR') ?? { source: 'QR', rental_count: 0, revenue_usd_eq: 0 };
  const walkInRow = channelSummary.find((c) => c.source === 'WALK_IN') ?? { source: 'WALK_IN', rental_count: 0, revenue_usd_eq: 0 };

  const requestStatsRaw = db
    .prepare(
      `SELECT status, COUNT(*) as cnt
       FROM rental_requests
       WHERE datetime(created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY status`,
    )
    .all(startTs, endTs) as Array<{ status: string; cnt: number }>;

  const requestStats: Record<string, number> = {
    total: 0,
    PENDING: 0,
    APPROVED: 0,
    CONVERTED: 0,
    REJECTED: 0,
  };
  for (const row of requestStatsRaw) {
    requestStats[row.status] = Number(row.cnt || 0);
    requestStats.total += Number(row.cnt || 0);
  }

  const channelTimeline = db
    .prepare(
      `SELECT date(created_at) as day,
              SUM(CASE WHEN (request_id IS NOT NULL AND COALESCE((SELECT q.source FROM rental_requests q WHERE q.id = request_id), 'GUEST_QR') = 'GUEST_QR') THEN 1 ELSE 0 END) as qr_rentals,
              SUM(CASE WHEN NOT (request_id IS NOT NULL AND COALESCE((SELECT q.source FROM rental_requests q WHERE q.id = request_id), 'GUEST_QR') = 'GUEST_QR') THEN 1 ELSE 0 END) as walkin_rentals
       FROM rentals
       WHERE datetime(created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY date(created_at)
       ORDER BY day ASC`,
    )
    .all(startTs, endTs) as Array<{ day: string; qr_rentals: number; walkin_rentals: number }>;

  const rentalRows = db
    .prepare(
      `SELECT r.id, r.rental_code, r.created_at, r.status, r.currency, r.total_amount, r.request_id,
              CASE WHEN (r.request_id IS NOT NULL AND COALESCE((SELECT q.source FROM rental_requests q WHERE q.id = r.request_id), 'GUEST_QR') = 'GUEST_QR') THEN 'QR / Link' ELSE 'Walk-In' END as source,
              CASE WHEN r.currency = 'USD' THEN r.total_amount ELSE r.total_amount / MAX(1, r.exchange_rate_lkr_per_usd) END as total_usd_eq,
              c.full_name as customer_name, c.whatsapp_e164,
              GROUP_CONCAT(s.board_number, ', ') as boards
       FROM rentals r
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN rental_items ri ON ri.rental_id = r.id
       LEFT JOIN surfboards s ON s.id = ri.board_id
       WHERE datetime(r.created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY r.id
       ORDER BY datetime(r.created_at) DESC, r.id DESC
       LIMIT 500`,
    )
    .all(startTs, endTs) as Array<any>;

  // 3. Boards & categories
  const categoryReport = db
    .prepare(
      `SELECT c.id, c.name,
              COUNT(DISTINCT s.id) as total_boards,
              COUNT(DISTINCT CASE WHEN s.status = 'AVAILABLE' THEN s.id END) as available_boards,
              COUNT(DISTINCT CASE WHEN s.status = 'RENTED' THEN s.id END) as rented_boards,
              COUNT(DISTINCT CASE WHEN s.status = 'MAINTENANCE' THEN s.id END) as maintenance_boards,
              COUNT(DISTINCT CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?) THEN ri.id END) as period_rentals,
              COALESCE(SUM(CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?)
                THEN (CASE WHEN r.currency = 'USD' THEN ri.agreed_rate ELSE ri.agreed_rate / MAX(1, r.exchange_rate_lkr_per_usd) END)
                ELSE 0 END), 0) as period_revenue_usd_eq
       FROM surfboard_categories c
       LEFT JOIN surfboards s ON s.category_id = c.id
       LEFT JOIN rental_items ri ON ri.category_id = c.id
       LEFT JOIN rentals r ON r.id = ri.rental_id
       GROUP BY c.id
       ORDER BY period_rentals DESC, c.id ASC`,
    )
    .all(startTs, endTs, startTs, endTs) as Array<any>;

  const boardReport = db
    .prepare(
      `SELECT s.id, s.board_number, s.brand, s.model, s.length_ft, s.volume_liters, s.fin_setup, s.color, s.status,
              c.name as category_name,
              COUNT(DISTINCT CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?) THEN ri.id END) as period_rentals,
              COALESCE(SUM(CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?)
                THEN (CASE WHEN r.currency = 'USD' THEN ri.agreed_rate ELSE ri.agreed_rate / MAX(1, r.exchange_rate_lkr_per_usd) END)
                ELSE 0 END), 0) as period_revenue_usd_eq
       FROM surfboards s
       JOIN surfboard_categories c ON c.id = s.category_id
       LEFT JOIN rental_items ri ON ri.board_id = s.id
       LEFT JOIN rentals r ON r.id = ri.rental_id
       GROUP BY s.id
       ORDER BY period_rentals DESC, s.board_number ASC`,
    )
    .all(startTs, endTs, startTs, endTs) as Array<any>;

  const boardTotals = {
    total: boardReport.length,
    available: boardReport.filter((b) => b.status === 'AVAILABLE').length,
    rented: boardReport.filter((b) => b.status === 'RENTED').length,
    reserved: boardReport.filter((b) => b.status === 'RESERVED').length,
    maintenance: boardReport.filter((b) => b.status === 'MAINTENANCE').length,
  };

  // 4. Customers
  const customerReport = db
    .prepare(
      `SELECT cu.id, cu.full_name, cu.whatsapp_e164, cu.email, cu.nationality, cu.hotel_or_stay, cu.created_at,
              COALESCE(la.current_tier_name, 'Wave Starter') as tier_name,
              COALESCE(la.lifetime_qualifying_usd, 0) as lifetime_usd,
              COUNT(DISTINCT CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?) THEN r.id END) as period_rentals,
              SUM(CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?) AND (r.request_id IS NOT NULL AND COALESCE((SELECT q.source FROM rental_requests q WHERE q.id = r.request_id), 'GUEST_QR') = 'GUEST_QR') THEN 1 ELSE 0 END) as qr_rentals,
              SUM(CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?) AND NOT (r.request_id IS NOT NULL AND COALESCE((SELECT q.source FROM rental_requests q WHERE q.id = r.request_id), 'GUEST_QR') = 'GUEST_QR') THEN 1 ELSE 0 END) as walkin_rentals,
              COALESCE(SUM(CASE WHEN datetime(r.created_at) BETWEEN datetime(?) AND datetime(?)
                THEN (CASE WHEN r.currency = 'USD' THEN r.total_amount ELSE r.total_amount / MAX(1, r.exchange_rate_lkr_per_usd) END)
                ELSE 0 END), 0) as period_spend_usd_eq,
              MAX(r.created_at) as last_rental_at
       FROM customers cu
       LEFT JOIN loyalty_accounts la ON la.customer_id = cu.id
       LEFT JOIN rentals r ON r.customer_id = cu.id
       GROUP BY cu.id
       ORDER BY period_spend_usd_eq DESC, period_rentals DESC, cu.created_at DESC`,
    )
    .all(startTs, endTs, startTs, endTs, startTs, endTs, startTs, endTs) as Array<any>;

  const newCustomersCount = (
    db
      .prepare('SELECT COUNT(*) as cnt FROM customers WHERE datetime(created_at) BETWEEN datetime(?) AND datetime(?)')
      .get(startTs, endTs) as { cnt: number }
  ).cnt;

  res.json({
    period,
    from: fromDate,
    to: toDate,
    exchangeRate: fxRate,
    summary: {
      totalEarningsUsdEq: Number(totalEarningsUsdEq.toFixed(2)),
      paymentCount: paymentRows.length,
      totalRentals: Number(qrRow.rental_count) + Number(walkInRow.rental_count),
      qrRentals: Number(qrRow.rental_count),
      qrRevenueUsdEq: Number(Number(qrRow.revenue_usd_eq || 0).toFixed(2)),
      walkInRentals: Number(walkInRow.rental_count),
      walkInRevenueUsdEq: Number(Number(walkInRow.revenue_usd_eq || 0).toFixed(2)),
      qrRequestsTotal: requestStats.total,
      newCustomers: Number(newCustomersCount || 0),
      activeCustomers: customerReport.filter((c) => Number(c.period_rentals) > 0).length,
      lateFeesUsdEq: Number(Number(feeTotals.late_fees_usd_eq || 0).toFixed(2)),
      damageFeesUsdEq: Number(Number(feeTotals.damage_fees_usd_eq || 0).toFixed(2)),
      discountsUsdEq: Number(Number(feeTotals.discounts_usd_eq || 0).toFixed(2)),
    },
    earnings: {
      byCurrency: revenueByCurrency,
      byMethod: revenueByMethod,
      timeline: earningsTimeline,
      payments: paymentRows,
    },
    boards: {
      totals: boardTotals,
      categories: categoryReport,
      items: boardReport,
    },
    customers: {
      total: customerReport.length,
      newInPeriod: Number(newCustomersCount || 0),
      items: customerReport,
    },
    channels: {
      qr: {
        rentalCount: Number(qrRow.rental_count),
        revenueUsdEq: Number(Number(qrRow.revenue_usd_eq || 0).toFixed(2)),
        requests: requestStats,
      },
      walkIn: {
        rentalCount: Number(walkInRow.rental_count),
        revenueUsdEq: Number(Number(walkInRow.revenue_usd_eq || 0).toFixed(2)),
      },
      timeline: channelTimeline,
      rentals: rentalRows,
    },
  });
});

apiRouter.put('/admin/rates/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const rateId = Number(req.params.id);
  const { price_usd, price_lkr, late_fee_per_hour_usd, late_fee_per_hour_lkr, grace_minutes } = req.body ?? {};
  db.prepare(
    `UPDATE rental_rates
     SET price_usd = ?, price_lkr = ?, late_fee_per_hour_usd = ?, late_fee_per_hour_lkr = ?, grace_minutes = ?
     WHERE id = ?`,
  ).run(
    Number(price_usd),
    Number(price_lkr),
    Number(late_fee_per_hour_usd),
    Number(late_fee_per_hour_lkr),
    Number(grace_minutes),
    rateId,
  );
  logAudit(req.staffUser!.id, req.staffUser!.name, 'RATE_UPDATED', 'rental_rates', rateId, req.body, req.ip);
  res.json({ ok: true });
});

apiRouter.post('/admin/rates/sync-lkr', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const rate = getLatestExchangeRate();
  if (!Number.isFinite(rate) || rate <= 0) {
    res.status(400).json({ error: 'Active exchange rate is invalid.' });
    return;
  }
  const updatedCount = runInTransaction(() => {
    const result = db
      .prepare(
        `UPDATE rental_rates
         SET price_lkr = ROUND(price_usd * ?),
             late_fee_per_hour_lkr = ROUND(late_fee_per_hour_usd * ?)`,
      )
      .run(rate, rate);
    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'RATES_LKR_SYNCED',
      'rental_rates',
      'all',
      { exchangeRate: rate, updatedCount: Number(result.changes) },
      req.ip,
    );
    return Number(result.changes);
  });
  broadcastEvent('inventory:updated', {});
  res.json({ ok: true, rate, updatedCount });
});

apiRouter.post('/admin/damage-types', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const { name, severity, default_fee_usd, default_fee_lkr, description, active } = req.body ?? {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (cleanName.length < 2) {
    res.status(400).json({ error: 'Damage title must be at least 2 characters.' });
    return;
  }
  const feeUsd = Number(default_fee_usd ?? 0);
  const feeLkr = Number(default_fee_lkr ?? 0);
  if (!Number.isFinite(feeUsd) || feeUsd < 0 || !Number.isFinite(feeLkr) || feeLkr < 0) {
    res.status(400).json({ error: 'USD and LKR fees must be valid non-negative numbers.' });
    return;
  }
  try {
    const resIns = db
      .prepare(
        'INSERT INTO damage_types (name, severity, default_fee_usd, default_fee_lkr, description, active) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        cleanName,
        ['MINOR', 'MODERATE', 'MAJOR'].includes(severity) ? severity : 'MINOR',
        feeUsd,
        feeLkr,
        String(description ?? '').trim(),
        active === false || active === 0 ? 0 : 1,
      );
    const id = Number(resIns.lastInsertRowid);
    logAudit(req.staffUser!.id, req.staffUser!.name, 'DAMAGE_TYPE_CREATED', 'damage_types', id, { name: cleanName }, req.ip);
    broadcastEvent('inventory:updated', {});
    res.status(201).json({ id });
  } catch {
    res.status(409).json({ error: 'A damage schedule item with that title already exists.' });
  }
});

apiRouter.put('/admin/damage-types/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM damage_types WHERE id = ?').get(id) as
    | {
        id: number;
        name: string;
        severity: 'MINOR' | 'MODERATE' | 'MAJOR';
        default_fee_usd: number;
        default_fee_lkr: number;
        description: string;
        active: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Damage schedule item not found.' });
    return;
  }

  const { name, severity, default_fee_usd, default_fee_lkr, description, active } = req.body ?? {};
  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (nextName.length < 2) {
    res.status(400).json({ error: 'Damage title must be at least 2 characters.' });
    return;
  }
  const nextUsd = default_fee_usd !== undefined ? Number(default_fee_usd) : existing.default_fee_usd;
  const nextLkr = default_fee_lkr !== undefined ? Number(default_fee_lkr) : existing.default_fee_lkr;
  if (!Number.isFinite(nextUsd) || nextUsd < 0 || !Number.isFinite(nextLkr) || nextLkr < 0) {
    res.status(400).json({ error: 'USD and LKR fees must be valid non-negative numbers.' });
    return;
  }
  const nextSeverity =
    severity !== undefined && ['MINOR', 'MODERATE', 'MAJOR'].includes(severity) ? severity : existing.severity;
  const nextDesc = description !== undefined ? String(description).trim() : existing.description;
  const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;

  try {
    db.prepare(
      'UPDATE damage_types SET name = ?, severity = ?, default_fee_usd = ?, default_fee_lkr = ?, description = ?, active = ? WHERE id = ?',
    ).run(nextName, nextSeverity, nextUsd, nextLkr, nextDesc, nextActive, id);
    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'DAMAGE_TYPE_UPDATED',
      'damage_types',
      id,
      { name: nextName, severity: nextSeverity, default_fee_usd: nextUsd, default_fee_lkr: nextLkr, active: Boolean(nextActive) },
      req.ip,
    );
    broadcastEvent('inventory:updated', {});
    res.json({ ok: true });
  } catch {
    res.status(409).json({ error: 'Another damage schedule item already uses that title.' });
  }
});

apiRouter.delete('/admin/damage-types/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, name FROM damage_types WHERE id = ?').get(id) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Damage schedule item not found.' });
    return;
  }
  const usage = db.prepare('SELECT COUNT(*) as cnt FROM inspection_damages WHERE damage_type_id = ?').get(id) as { cnt: number };
  if (usage.cnt > 0) {
    res.status(409).json({
      error: `"${existing.name}" is linked to ${usage.cnt} recorded inspection(s). Mark it inactive instead of deleting.`,
    });
    return;
  }
  db.prepare('DELETE FROM damage_types WHERE id = ?').run(id);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'DAMAGE_TYPE_DELETED', 'damage_types', id, { name: existing.name }, req.ip);
  broadcastEvent('inventory:updated', {});
  res.json({ ok: true });
});

apiRouter.post('/admin/exchange-rate', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const rate = Number(req.body?.rate);
  if (!Number.isFinite(rate) || rate <= 0) {
    res.status(400).json({ error: 'Positive LKR per USD rate required.' });
    return;
  }
  db.prepare("INSERT INTO exchange_rate_history (base_currency, quote_currency, rate, set_by) VALUES ('USD', 'LKR', ?, ?)").run(
    rate,
    req.staffUser!.id > 0 ? req.staffUser!.id : null,
  );
  logAudit(req.staffUser!.id, req.staffUser!.name, 'EXCHANGE_RATE_UPDATED', 'exchange_rate_history', 'USD_LKR', { rate }, req.ip);
  res.json({ ok: true, rate });
});

apiRouter.put('/admin/loyalty-tiers', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const tiers = req.body?.tiers;
  if (!Array.isArray(tiers) || tiers.length === 0) {
    res.status(400).json({ error: 'Tiers array required.' });
    return;
  }
  db.prepare(
    "UPDATE system_settings SET value_json = ?, updated_by = ?, updated_at = datetime('now') WHERE key = 'loyalty_tiers'",
  ).run(JSON.stringify(tiers), req.staffUser!.id > 0 ? req.staffUser!.id : null);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'LOYALTY_TIERS_UPDATED', 'system_settings', 'loyalty_tiers', { tiers }, req.ip);
  res.json({ ok: true });
});

apiRouter.put('/admin/settings', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const { shopProfile, whatsappConfig } = req.body ?? {};
  if (!shopProfile || typeof shopProfile !== 'object') {
    res.status(400).json({ error: 'Shop profile payload required.' });
    return;
  }
  if (typeof shopProfile.location_name === 'string') {
    shopProfile.location_name = shopProfile.location_name.trim();
  }
  // Shop WhatsApp is optional, but when given it must be a real number, stored in +E.164 form.
  const rawShopPhone = typeof shopProfile.phone_whatsapp === 'string' ? shopProfile.phone_whatsapp.trim() : '';
  if (rawShopPhone) {
    const phone = normalizeWhatsApp(rawShopPhone, String(shopProfile.default_country_code || '94'));
    if (!phone.valid) {
      res.status(400).json({ error: `Shop WhatsApp number: ${phone.error}` });
      return;
    }
    shopProfile.phone_whatsapp = phone.e164;
  } else {
    shopProfile.phone_whatsapp = '';
  }
  const actorId = req.staffUser!.id > 0 ? req.staffUser!.id : null;
  db.prepare(
    `INSERT INTO system_settings (key, value_json, updated_by, updated_at)
     VALUES ('shop_profile', ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = datetime('now')`,
  ).run(JSON.stringify(shopProfile), actorId);

  if (whatsappConfig && typeof whatsappConfig === 'object') {
    db.prepare(
      `INSERT INTO system_settings (key, value_json, updated_by, updated_at)
       VALUES ('whatsapp_config', ?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = datetime('now')`,
    ).run(JSON.stringify(whatsappConfig), actorId);
  }

  logAudit(req.staffUser!.id, req.staffUser!.name, 'SHOP_SETTINGS_UPDATED', 'system_settings', 'shop_profile', {}, req.ip);
  broadcastEvent('settings:updated', { shopProfile });
  res.json({ ok: true });
});

apiRouter.put('/admin/theme', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const rawMode = req.body?.mode ?? req.body?.themeConfig?.mode;
  if (rawMode !== 'light' && rawMode !== 'dark') {
    res.status(400).json({ error: 'Theme mode must be "light" or "dark".' });
    return;
  }
  const nextTheme = { mode: rawMode };
  const actorId = req.staffUser!.id > 0 ? req.staffUser!.id : null;
  db.prepare(
    `INSERT INTO system_settings (key, value_json, updated_by, updated_at)
     VALUES ('theme_config', ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = datetime('now')`,
  ).run(JSON.stringify(nextTheme), actorId);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'THEME_UPDATED', 'system_settings', 'theme_config', nextTheme, req.ip);
  broadcastEvent('settings:updated', { themeConfig: nextTheme });
  res.json({ ok: true, themeConfig: nextTheme });
});

apiRouter.put('/admin/qr-settings', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const rawCustomUrl = typeof req.body?.custom_url === 'string' ? req.body.custom_url.trim() : '';
  const rawHeading = typeof req.body?.heading === 'string' ? req.body.heading.trim() : '';
  const rawSubtitle = typeof req.body?.subtitle === 'string' ? req.body.subtitle.trim() : '';

  if (rawCustomUrl) {
    let valid = false;
    try {
      const parsed = new URL(rawCustomUrl);
      valid = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      valid = false;
    }
    if (!valid) {
      res.status(400).json({ error: 'Custom link must start with https:// or http://' });
      return;
    }
  }

  const nextSettings = {
    custom_url: rawCustomUrl,
    heading: rawHeading || 'Scan to rent a board',
    subtitle: rawSubtitle || 'Fill in your rental form on your phone',
  };
  const actorId = req.staffUser!.id > 0 ? req.staffUser!.id : null;
  db.prepare(
    `INSERT INTO system_settings (key, value_json, updated_by, updated_at)
     VALUES ('qr_settings', ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = datetime('now')`,
  ).run(JSON.stringify(nextSettings), actorId);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'QR_SETTINGS_UPDATED', 'system_settings', 'qr_settings', nextSettings, req.ip);
  broadcastEvent('settings:updated', { qrSettings: nextSettings });
  res.json({ ok: true, qrSettings: nextSettings });
});

// Owner Data Management: Backup, Filtered Preview & Safe Permanent Deletion
type DataGroupKey = 'rentals' | 'customers' | 'financials' | 'inspections' | 'boards' | 'categories';
type DataFilterMode = 'all' | 'weekly' | 'monthly' | 'days' | 'amount' | 'last_n';

interface ParsedDataFilter {
  mode: DataFilterMode;
  value: number;
  order: 'newest' | 'oldest';
}

const ALLOWED_DATA_GROUPS = new Set<DataGroupKey>([
  'rentals',
  'customers',
  'financials',
  'inspections',
  'boards',
  'categories',
]);

function parseDataFilter(raw: any): { ok: true; filter: ParsedDataFilter } | { ok: false; error: string } {
  const mode = String(raw?.mode ?? 'all') as DataFilterMode;
  if (!['all', 'weekly', 'monthly', 'days', 'amount', 'last_n'].includes(mode)) {
    return { ok: false, error: 'Invalid filter mode.' };
  }
  const order: 'newest' | 'oldest' = raw?.order === 'oldest' ? 'oldest' : 'newest';
  const rawVal = Number(raw?.value ?? 0);

  if (mode === 'days') {
    if (!Number.isFinite(rawVal) || rawVal < 1 || rawVal > 3650) {
      return { ok: false, error: 'Enter a valid number of days (1 to 3650).' };
    }
    return { ok: true, filter: { mode, value: Math.floor(rawVal), order } };
  }
  if (mode === 'amount') {
    if (!Number.isFinite(rawVal) || rawVal < 0) {
      return { ok: false, error: 'Enter a valid USD amount (0 or higher).' };
    }
    return { ok: true, filter: { mode, value: rawVal, order } };
  }
  if (mode === 'last_n') {
    if (!Number.isFinite(rawVal) || rawVal < 1 || rawVal > 10000) {
      return { ok: false, error: 'Enter a valid record count (1 to 10000).' };
    }
    return { ok: true, filter: { mode, value: Math.floor(rawVal), order } };
  }
  return { ok: true, filter: { mode, value: 0, order } };
}

function selectFilteredIdsForData(filter: ParsedDataFilter) {
  const rawFx = Number(getLatestExchangeRate());
  const fxFallback = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 300;
  const orderSql = filter.order === 'oldest' ? 'ASC' : 'DESC';

  const getAgeOffset = () => {
    if (filter.mode === 'weekly') return '-7 days';
    if (filter.mode === 'monthly') return '-30 days';
    if (filter.mode === 'days') return `-${filter.value} days`;
    return null;
  };
  const ageOffset = getAgeOffset();

  const pickIds = (table: string, dateCol: string, amountExpr?: string): number[] => {
    if (filter.mode === 'all') {
      return (db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: number }>).map((r) => r.id);
    }
    if (ageOffset) {
      return (
        db
          .prepare(`SELECT id FROM ${table} WHERE datetime(${dateCol}) < datetime('now', ?)`)
          .all(ageOffset) as Array<{ id: number }>
      ).map((r) => r.id);
    }
    if (filter.mode === 'last_n') {
      return (
        db
          .prepare(`SELECT id FROM ${table} ORDER BY datetime(${dateCol}) ${orderSql}, id ${orderSql} LIMIT ?`)
          .all(filter.value) as Array<{ id: number }>
      ).map((r) => r.id);
    }
    if (filter.mode === 'amount' && amountExpr) {
      return (
        db
          .prepare(`SELECT id FROM ${table} WHERE (${amountExpr}) >= ?`)
          .all(filter.value) as Array<{ id: number }>
      ).map((r) => r.id);
    }
    return [];
  };

  const rentalIds = pickIds(
    'rentals',
    'created_at',
    `CASE WHEN currency = 'USD' THEN total_amount ELSE total_amount / MAX(1, exchange_rate_lkr_per_usd) END`,
  );
  const requestIds =
    filter.mode === 'amount'
      ? []
      : pickIds('rental_requests', 'created_at');

  const invoiceIds = pickIds(
    'invoices',
    'issued_at',
    `CASE WHEN currency = 'USD' THEN total_due ELSE total_due / MAX(1, exchange_rate_lkr_per_usd) END`,
  );
  const paymentIds = pickIds(
    'payments',
    'paid_at',
    `CASE WHEN currency = 'USD' THEN amount ELSE amount / MAX(1, COALESCE((SELECT exchange_rate_lkr_per_usd FROM rentals WHERE rentals.id = payments.rental_id), ${fxFallback})) END`,
  );
  const depositIds = pickIds(
    'deposits',
    'created_at',
    `CASE WHEN currency = 'USD' THEN amount ELSE amount / MAX(1, COALESCE((SELECT exchange_rate_lkr_per_usd FROM rentals WHERE rentals.id = deposits.rental_id), ${fxFallback})) END`,
  );

  const inspectionIds = pickIds(
    'inspections',
    'created_at',
    `COALESCE((SELECT CASE WHEN r.currency = 'USD' THEN r.total_amount ELSE r.total_amount / MAX(1, r.exchange_rate_lkr_per_usd) END FROM rentals r WHERE r.id = inspections.rental_id), 0)`,
  );

  const customerIds = pickIds(
    'customers',
    'created_at',
    `COALESCE((SELECT lifetime_qualifying_usd FROM loyalty_accounts la WHERE la.customer_id = customers.id), 0)`,
  );

  const boardIds = filter.mode === 'amount' ? [] : pickIds('surfboards', 'created_at');

  let categoryIds: number[] = [];
  if (filter.mode === 'all') {
    categoryIds = (db.prepare('SELECT id FROM surfboard_categories').all() as Array<{ id: number }>).map((r) => r.id);
  } else if (filter.mode === 'last_n') {
    categoryIds = (
      db
        .prepare(`SELECT id FROM surfboard_categories ORDER BY id ${orderSql} LIMIT ?`)
        .all(filter.value) as Array<{ id: number }>
    ).map((r) => r.id);
  }

  return {
    rentalIds,
    requestIds,
    invoiceIds,
    paymentIds,
    depositIds,
    inspectionIds,
    customerIds,
    boardIds,
    categoryIds,
  };
}

apiRouter.get('/admin/data/backup', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const backup = {
    exportedAt: new Date().toISOString(),
    app: 'Mashmellow Surfboard Rental Management System',
    version: 1,
    tables: {
      system_settings: db.prepare('SELECT key, value_json, updated_at FROM system_settings').all(),
      staff_roles: db.prepare('SELECT id, name, permissions_json FROM staff_roles').all(),
      staff_users: db.prepare('SELECT id, name, email, role_id, active, created_at FROM staff_users').all(),
      exchange_rate_history: db.prepare('SELECT * FROM exchange_rate_history ORDER BY id DESC').all(),
      damage_types: db.prepare('SELECT * FROM damage_types ORDER BY id ASC').all(),
      surfboard_categories: db.prepare('SELECT * FROM surfboard_categories ORDER BY id ASC').all(),
      rental_rates: db.prepare('SELECT * FROM rental_rates ORDER BY id ASC').all(),
      surfboards: db.prepare('SELECT * FROM surfboards ORDER BY id ASC').all(),
      board_accessories: db.prepare('SELECT * FROM board_accessories ORDER BY id ASC').all(),
      customers: db.prepare('SELECT * FROM customers ORDER BY id ASC').all(),
      customer_documents: db.prepare('SELECT * FROM customer_documents ORDER BY id ASC').all(),
      loyalty_accounts: db.prepare('SELECT * FROM loyalty_accounts ORDER BY id ASC').all(),
      loyalty_transactions: db.prepare('SELECT * FROM loyalty_transactions ORDER BY id ASC').all(),
      rental_requests: db.prepare('SELECT * FROM rental_requests ORDER BY id ASC').all(),
      rentals: db.prepare('SELECT * FROM rentals ORDER BY id ASC').all(),
      rental_items: db.prepare('SELECT * FROM rental_items ORDER BY id ASC').all(),
      rental_adjustments: db.prepare('SELECT * FROM rental_adjustments ORDER BY id ASC').all(),
      inspections: db.prepare('SELECT * FROM inspections ORDER BY id ASC').all(),
      inspection_damages: db.prepare('SELECT * FROM inspection_damages ORDER BY id ASC').all(),
      inspection_photos: db.prepare('SELECT * FROM inspection_photos ORDER BY id ASC').all(),
      invoices: db.prepare('SELECT * FROM invoices ORDER BY id ASC').all(),
      payments: db.prepare('SELECT * FROM payments ORDER BY id ASC').all(),
      payment_allocations: db.prepare('SELECT * FROM payment_allocations ORDER BY id ASC').all(),
      deposits: db.prepare('SELECT * FROM deposits ORDER BY id ASC').all(),
      notifications: db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 1000').all(),
    },
  };

  logAudit(req.staffUser!.id, req.staffUser!.name, 'DATA_BACKUP_DOWNLOADED', 'system', 'backup', {}, req.ip);

  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="mashmellow-backup-${stamp}.json"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(JSON.stringify(backup, null, 2));
});

apiRouter.post('/admin/data/preview', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const parsed = parseDataFilter(req.body?.filter);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const ids = selectFilteredIdsForData(parsed.filter);
  res.json({
    filter: parsed.filter,
    counts: {
      rentals: ids.rentalIds.length + ids.requestIds.length,
      customers: ids.customerIds.length,
      financials: ids.invoiceIds.length + ids.paymentIds.length + ids.depositIds.length,
      inspections: ids.inspectionIds.length,
      boards: ids.boardIds.length,
      categories: ids.categoryIds.length,
    },
    breakdown: {
      rentals: ids.rentalIds.length,
      requests: ids.requestIds.length,
      invoices: ids.invoiceIds.length,
      payments: ids.paymentIds.length,
      deposits: ids.depositIds.length,
    },
  });
});

apiRouter.post('/admin/data/remove', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  if (String(req.body?.confirmText ?? '').trim() !== 'DELETE') {
    res.status(400).json({ error: 'Type DELETE exactly to confirm permanent removal.' });
    return;
  }

  const rawGroups = Array.isArray(req.body?.groups) ? req.body.groups : [];
  const groups: DataGroupKey[] = Array.from(
    new Set(
      rawGroups
        .map((g: unknown) => String(g))
        .filter((g: string): g is DataGroupKey => ALLOWED_DATA_GROUPS.has(g as DataGroupKey)),
    ),
  );
  if (groups.length === 0) {
    res.status(400).json({ error: 'Select at least one data group to remove.' });
    return;
  }

  const parsed = parseDataFilter(req.body?.filter);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }

  const hasGroup = (k: DataGroupKey) => groups.includes(k);
  const ids = selectFilteredIdsForData(parsed.filter);

  const deleteByIds = (table: string, col: string, list: number[]): number => {
    if (list.length === 0) return 0;
    let total = 0;
    const chunkSize = 400;
    for (let i = 0; i < list.length; i += chunkSize) {
      const chunk = list.slice(i, i + chunkSize);
      const ph = chunk.map(() => '?').join(', ');
      const info = db.prepare(`DELETE FROM ${table} WHERE ${col} IN (${ph})`).run(...chunk);
      total += Number(info.changes);
    }
    return total;
  };

  const result = runInTransaction(() => {
    const deleted: Record<DataGroupKey, number> = {
      rentals: 0,
      customers: 0,
      financials: 0,
      inspections: 0,
      boards: 0,
      categories: 0,
    };
    const skipped: Partial<Record<DataGroupKey, number>> = {};

    // 1. Financials (payments -> invoices -> deposits)
    if (hasGroup('financials')) {
      const invPlaceholders = ids.invoiceIds.length;
      if (invPlaceholders > 0) {
        const chunkSize = 400;
        for (let i = 0; i < ids.invoiceIds.length; i += chunkSize) {
          const chunk = ids.invoiceIds.slice(i, i + chunkSize);
          const ph = chunk.map(() => '?').join(', ');
          db.prepare(`UPDATE payments SET invoice_id = NULL WHERE invoice_id IN (${ph})`).run(...chunk);
        }
      }
      deleted.financials += deleteByIds('payments', 'id', ids.paymentIds);
      deleted.financials += deleteByIds('invoices', 'id', ids.invoiceIds);
      deleted.financials += deleteByIds('deposits', 'id', ids.depositIds);
    }

    // 2. Inspections
    if (hasGroup('inspections')) {
      deleted.inspections += deleteByIds('inspections', 'id', ids.inspectionIds);
    }

    // 3. Rentals & QR requests (reset board status for boards that are NOT being deleted)
    if (hasGroup('rentals')) {
      if (ids.rentalIds.length > 0) {
        const affectedBoardIds = new Set<number>();
        const chunkSize = 400;
        for (let i = 0; i < ids.rentalIds.length; i += chunkSize) {
          const chunk = ids.rentalIds.slice(i, i + chunkSize);
          const ph = chunk.map(() => '?').join(', ');
          const rows = db
            .prepare(`SELECT DISTINCT board_id FROM rental_items WHERE rental_id IN (${ph})`)
            .all(...chunk) as Array<{ board_id: number }>;
          rows.forEach((r) => affectedBoardIds.add(r.board_id));
          db.prepare(`UPDATE loyalty_transactions SET rental_id = NULL WHERE rental_id IN (${ph})`).run(...chunk);
        }
        deleted.rentals += deleteByIds('rentals', 'id', ids.rentalIds);

        // Reset affected boards to AVAILABLE if no active rental item remains
        for (const boardId of affectedBoardIds) {
          const stillOut = db
            .prepare(
              `SELECT COUNT(*) as cnt FROM rental_items WHERE board_id = ? AND item_status IN ('ALLOCATED','HANDED_OVER')`,
            )
            .get(boardId) as { cnt: number };
          if (stillOut.cnt === 0) {
            db.prepare(
              `UPDATE surfboards SET status = 'AVAILABLE' WHERE id = ? AND status IN ('RESERVED','RENTED')`,
            ).run(boardId);
          }
        }
      }

      if (ids.requestIds.length > 0) {
        const chunkSize = 400;
        for (let i = 0; i < ids.requestIds.length; i += chunkSize) {
          const chunk = ids.requestIds.slice(i, i + chunkSize);
          const ph = chunk.map(() => '?').join(', ');
          db.prepare(`UPDATE rentals SET request_id = NULL WHERE request_id IN (${ph})`).run(...chunk);
        }
        deleted.rentals += deleteByIds('rental_requests', 'id', ids.requestIds);
      }

      if (parsed.filter.mode === 'all') {
        db.prepare('DELETE FROM notifications').run();
      }
    }

    // 4. Customers (skip any still linked to kept rentals / requests / invoices)
    if (hasGroup('customers') && ids.customerIds.length > 0) {
      const deletable: number[] = [];
      let skippedCount = 0;
      for (const cid of ids.customerIds) {
        const hasRental = db.prepare('SELECT 1 FROM rentals WHERE customer_id = ? LIMIT 1').get(cid);
        const hasReq = db.prepare('SELECT 1 FROM rental_requests WHERE customer_id = ? LIMIT 1').get(cid);
        const hasInv = db.prepare('SELECT 1 FROM invoices WHERE customer_id = ? LIMIT 1').get(cid);
        if (hasRental || hasReq || hasInv) {
          skippedCount += 1;
        } else {
          deletable.push(cid);
        }
      }
      deleted.customers = deleteByIds('customers', 'id', deletable);
      if (skippedCount > 0) skipped.customers = skippedCount;
    }

    // 5. Boards (skip any still linked to kept rental_items / inspections)
    if (hasGroup('boards') && ids.boardIds.length > 0) {
      const deletable: number[] = [];
      let skippedCount = 0;
      for (const bid of ids.boardIds) {
        const hasItem = db.prepare('SELECT 1 FROM rental_items WHERE board_id = ? LIMIT 1').get(bid);
        const hasInsp = db.prepare('SELECT 1 FROM inspections WHERE board_id = ? LIMIT 1').get(bid);
        if (hasItem || hasInsp) {
          skippedCount += 1;
        } else {
          deletable.push(bid);
        }
      }
      deleted.boards = deleteByIds('surfboards', 'id', deletable);
      if (skippedCount > 0) skipped.boards = skippedCount;
    }

    // 6. Categories (skip any still linked to kept surfboards / rental_items)
    if (hasGroup('categories') && ids.categoryIds.length > 0) {
      const deletable: number[] = [];
      let skippedCount = 0;
      for (const catId of ids.categoryIds) {
        const hasBoard = db.prepare('SELECT 1 FROM surfboards WHERE category_id = ? LIMIT 1').get(catId);
        const hasItem = db.prepare('SELECT 1 FROM rental_items WHERE category_id = ? LIMIT 1').get(catId);
        if (hasBoard || hasItem) {
          skippedCount += 1;
        } else {
          deletable.push(catId);
        }
      }
      deleted.categories = deleteByIds('surfboard_categories', 'id', deletable);
      if (skippedCount > 0) skipped.categories = skippedCount;
    }

    const totalDeleted = Object.values(deleted).reduce((sum, n) => sum + n, 0);
    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'DATA_REMOVED',
      'system',
      parsed.filter.mode,
      { groups, filter: parsed.filter, deleted, skipped, totalDeleted },
      req.ip,
    );

    return { deleted, skipped, totalDeleted };
  });

  broadcastEvent('inventory:updated', {});
  broadcastEvent('rental:updated', {});
  res.json({ ok: true, ...result });
});

apiRouter.put('/admin/roles/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const roleId = Number(req.params.id);
  const roleRow = db.prepare('SELECT id, name FROM staff_roles WHERE id = ?').get(roleId) as
    | { id: number; name: StaffRoleName }
    | undefined;
  if (!roleRow) {
    res.status(404).json({ error: 'Role not found.' });
    return;
  }
  if (roleRow.name === 'OWNER') {
    res.status(400).json({ error: 'Owner role always keeps full system access.' });
    return;
  }
  const rawPerms = req.body?.permissions;
  if (!Array.isArray(rawPerms)) {
    res.status(400).json({ error: 'Permissions array is required.' });
    return;
  }
  const allowedKeys = new Set<string>(STAFF_PERMISSION_KEYS);
  const cleaned = Array.from(new Set(rawPerms.map((p) => String(p)).filter((p) => allowedKeys.has(p))));
  db.prepare('UPDATE staff_roles SET permissions_json = ? WHERE id = ?').run(JSON.stringify(cleaned), roleId);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'ROLE_PERMISSIONS_UPDATED', 'staff_roles', roleId, { role: roleRow.name, permissions: cleaned }, req.ip);
  broadcastEvent('staff:permissions-updated', { roleId });
  res.json({ ok: true, permissions: cleaned });
});

apiRouter.post('/admin/staff', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const { name, email, password, pin, role } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'User name is required.' });
    return;
  }
  const hasPasswordInput = typeof password === 'string' && password.length > 0;
  const hasPinInput = typeof pin === 'string' && pin.trim().length > 0;
  const cleanPin = hasPinInput ? String(pin).trim() : '';

  if (!hasPasswordInput && !hasPinInput) {
    res.status(400).json({ error: 'Provide a 4-digit PIN or a password (8+ characters).' });
    return;
  }
  if (hasPinInput && !isValidPin(cleanPin)) {
    res.status(400).json({ error: 'Login PIN must be exactly 4 digits.' });
    return;
  }
  if (hasPasswordInput && String(password).length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  if (email && (typeof email !== 'string' || !email.includes('@'))) {
    res.status(400).json({ error: 'Please provide a valid email address or leave it blank.' });
    return;
  }
  const roleRow = db.prepare('SELECT id FROM staff_roles WHERE name = ?').get(role || 'STAFF') as
    | { id: number }
    | undefined;
  if (!roleRow) {
    res.status(400).json({ error: 'Invalid staff role.' });
    return;
  }
  if (cleanPin && isPinTakenByAnotherUser(cleanPin)) {
    res.status(409).json({ error: 'That 4-digit PIN is already assigned to another user. Choose a different PIN.' });
    return;
  }
  try {
    const cleanName = name.trim();
    const resolvedEmail =
      typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : buildInternalStaffEmail(cleanName);
    const passHash = hasPasswordInput ? hashPassword(String(password)) : generateRandomPasswordHash();
    const pinHash = cleanPin ? hashPassword(cleanPin) : null;
    const resIns = db
      .prepare('INSERT INTO staff_users (name, email, password_hash, pin_hash, role_id, active) VALUES (?, ?, ?, ?, ?, 1)')
      .run(cleanName, resolvedEmail, passHash, pinHash, roleRow.id);
    const id = Number(resIns.lastInsertRowid);
    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'STAFF_CREATED',
      'staff_users',
      id,
      { name: cleanName, email: resolvedEmail, role: role || 'STAFF', hasPin: Boolean(cleanPin) },
      req.ip,
    );
    res.status(201).json({ id });
  } catch {
    res.status(409).json({ error: 'A staff account with this email already exists.' });
  }
});

apiRouter.put('/admin/staff/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.active, u.pin_hash, r.name as role_name, r.id as role_id
       FROM staff_users u
       JOIN staff_roles r ON u.role_id = r.id
       WHERE u.id = ?`,
    )
    .get(id) as
    | { id: number; name: string; email: string; active: number; pin_hash: string | null; role_name: StaffRoleName; role_id: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User account not found.' });
    return;
  }

  const { name, email, role, password, pin, clearPin, active } = req.body ?? {};
  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (nextName.length < 2) {
    res.status(400).json({ error: 'User name must be at least 2 characters.' });
    return;
  }
  if (email !== undefined && String(email).trim() !== '' && !String(email).includes('@')) {
    res.status(400).json({ error: 'Please enter a valid email or leave blank.' });
    return;
  }
  if (password !== undefined && String(password).length > 0 && String(password).length < 8) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }

  const hasPinInput = pin !== undefined && pin !== null && String(pin).trim() !== '';
  const cleanPin = hasPinInput ? String(pin).trim() : '';
  if (hasPinInput && !isValidPin(cleanPin)) {
    res.status(400).json({ error: 'Login PIN must be exactly 4 digits.' });
    return;
  }
  if (cleanPin && isPinTakenByAnotherUser(cleanPin, id)) {
    res.status(409).json({ error: 'That 4-digit PIN is already assigned to another user. Choose a different PIN.' });
    return;
  }

  let nextRoleId = existing.role_id;
  let nextRoleName = existing.role_name;
  if (role !== undefined) {
    const rRow = db.prepare('SELECT id, name FROM staff_roles WHERE name = ?').get(String(role)) as
      | { id: number; name: StaffRoleName }
      | undefined;
    if (!rRow) {
      res.status(400).json({ error: 'Invalid staff role.' });
      return;
    }
    nextRoleId = rRow.id;
    nextRoleName = rRow.name;
  }

  const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;
  if (existing.role_name === 'OWNER' && existing.active === 1 && (nextRoleName !== 'OWNER' || nextActive === 0)) {
    const activeOwners = (
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM staff_users u JOIN staff_roles r ON u.role_id = r.id WHERE r.name = 'OWNER' AND u.active = 1`,
        )
        .get() as { cnt: number }
    ).cnt;
    if (activeOwners <= 1) {
      res.status(409).json({ error: 'Cannot disable or demote the last active Owner account.' });
      return;
    }
  }

  const nextEmail =
    email === undefined
      ? existing.email
      : String(email).trim()
      ? String(email).trim().toLowerCase()
      : existing.email;

  const nextPinHash = cleanPin ? hashPassword(cleanPin) : clearPin ? null : existing.pin_hash;

  try {
    if (password && String(password).length >= 8) {
      const passHash = hashPassword(String(password));
      db.prepare('UPDATE staff_users SET name = ?, email = ?, role_id = ?, active = ?, password_hash = ?, pin_hash = ? WHERE id = ?').run(
        nextName,
        nextEmail,
        nextRoleId,
        nextActive,
        passHash,
        nextPinHash,
        id,
      );
    } else {
      db.prepare('UPDATE staff_users SET name = ?, email = ?, role_id = ?, active = ?, pin_hash = ? WHERE id = ?').run(
        nextName,
        nextEmail,
        nextRoleId,
        nextActive,
        nextPinHash,
        id,
      );
    }
    logAudit(
      req.staffUser!.id,
      req.staffUser!.name,
      'STAFF_UPDATED',
      'staff_users',
      id,
      {
        name: nextName,
        role: nextRoleName,
        active: Boolean(nextActive),
        passwordChanged: Boolean(password),
        pinChanged: Boolean(cleanPin),
        pinCleared: Boolean(clearPin && !cleanPin),
      },
      req.ip,
    );
    broadcastEvent('staff:permissions-updated', { userId: id });
    res.json({ ok: true });
  } catch {
    res.status(409).json({ error: 'Another user account already uses that email.' });
  }
});

apiRouter.patch('/admin/staff/:id', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const id = Number(req.params.id);
  const { active } = req.body ?? {};
  const existing = db
    .prepare(
      `SELECT u.id, u.active, r.name as role_name
       FROM staff_users u
       JOIN staff_roles r ON u.role_id = r.id
       WHERE u.id = ?`,
    )
    .get(id) as { id: number; active: number; role_name: StaffRoleName } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User account not found.' });
    return;
  }
  if (!active && existing.role_name === 'OWNER') {
    const activeOwners = (
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM staff_users u JOIN staff_roles r ON u.role_id = r.id WHERE r.name = 'OWNER' AND u.active = 1`,
        )
        .get() as { cnt: number }
    ).cnt;
    if (activeOwners <= 1) {
      res.status(409).json({ error: 'Cannot disable the last active Owner account.' });
      return;
    }
  }
  db.prepare('UPDATE staff_users SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
  logAudit(req.staffUser!.id, req.staffUser!.name, 'STAFF_TOGGLED', 'staff_users', id, { active }, req.ip);
  broadcastEvent('staff:permissions-updated', { userId: id });
  res.json({ ok: true });
});

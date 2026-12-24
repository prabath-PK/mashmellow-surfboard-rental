import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, UPLOADS_DIR } from '@mashmellow/database';
import type { Currency, LoyaltyTier, PeriodType } from '@mashmellow/shared';

export function getSetting<T>(key: string, fallback: T): T {
  const row = db.prepare('SELECT value_json FROM system_settings WHERE key = ?').get(key) as
    | { value_json: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

// Booking numbers: two-digit year, month letter (A = January ... L = December),
// then a number that keeps counting through the month and restarts at 001 next
// month, e.g. 26A001, 26A002 ... 26B001. Requests and walk-in rentals share
// the counter; a rental opened from a request keeps the request's number.
const MONTH_LETTERS = 'ABCDEFGHIJKL';
export const BOOKING_CODE_PATTERN = /^\d{2}[A-L]\d{3,}$/;

export function bookingCodePrefix(date = new Date()): string {
  return `${String(date.getFullYear()).slice(-2)}${MONTH_LETTERS[date.getMonth()]}`;
}

function isBookingCodeTaken(code: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM rental_requests WHERE request_code = ?
         UNION ALL SELECT 1 FROM rentals WHERE rental_code = ? LIMIT 1`,
      )
      .get(code, code),
  );
}

/** Takes the next booking number for this month. Call inside the transaction that saves it. */
export function nextBookingCode(date = new Date()): string {
  const prefix = bookingCodePrefix(date);
  for (;;) {
    db.prepare(
      `INSERT INTO code_sequences (prefix, last_value) VALUES (?, 1)
       ON CONFLICT(prefix) DO UPDATE SET last_value = last_value + 1`,
    ).run(prefix);
    const { last_value } = db.prepare('SELECT last_value FROM code_sequences WHERE prefix = ?').get(prefix) as {
      last_value: number;
    };
    const code = `${prefix}${String(last_value).padStart(3, '0')}`;
    if (!isBookingCodeTaken(code)) return code;
  }
}

/** The rental number for a request being handed over: the request's own number when possible. */
export function rentalCodeForRequest(requestCode: string): string {
  const taken = db.prepare('SELECT 1 FROM rentals WHERE rental_code = ?').get(requestCode);
  return BOOKING_CODE_PATTERN.test(requestCode) && !taken ? requestCode : nextBookingCode();
}

export function getLatestExchangeRate(): number {
  const row = db
    .prepare(
      "SELECT rate FROM exchange_rate_history WHERE base_currency = 'USD' AND quote_currency = 'LKR' ORDER BY id DESC LIMIT 1",
    )
    .get() as { rate: number } | undefined;
  return row?.rate ?? 300;
}

export function normalizeWhatsApp(raw: string, defaultCountryCode = '94'): { valid: boolean; e164: string; error?: string } {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) {
    return { valid: false, e164: '', error: 'WhatsApp number is required.' };
  }

  let digits = '';
  if (cleaned.startsWith('+')) {
    digits = cleaned.slice(1);
  } else if (cleaned.startsWith('00')) {
    digits = cleaned.slice(2);
  } else if (cleaned.startsWith('0')) {
    digits = `${defaultCountryCode}${cleaned.slice(1)}`;
  } else {
    digits = cleaned;
  }

  if (!/^\d{8,15}$/.test(digits)) {
    return {
      valid: false,
      e164: '',
      error: 'Enter a valid WhatsApp number with country code (e.g. +94771234567 or 0771234567).',
    };
  }

  return { valid: true, e164: `+${digits}` };
}

export function calculateLoyaltyTier(lifetimeUsd: number): LoyaltyTier {
  const tiers = getSetting<LoyaltyTier[]>('loyalty_tiers', [
    { name: 'Wave Starter', min_usd: 0, discount_percent: 0 },
    { name: 'Reef Regular', min_usd: 150, discount_percent: 5 },
    { name: 'Point Break VIP', min_usd: 400, discount_percent: 10 },
    { name: 'Local Legend', min_usd: 800, discount_percent: 15 },
  ]);
  const sorted = [...tiers].sort((a, b) => b.min_usd - a.min_usd);
  for (const tier of sorted) {
    if (lifetimeUsd >= tier.min_usd) {
      return tier;
    }
  }
  return { name: 'Wave Starter', min_usd: 0, discount_percent: 0 };
}

export function recalculateCustomerLoyalty(customerId: number): {
  lifetimeUsd: number;
  tierName: string;
  discountPercent: number;
} {
  const acct = db.prepare('SELECT id FROM loyalty_accounts WHERE customer_id = ?').get(customerId) as
    | { id: number }
    | undefined;
  let accountId = acct?.id;
  if (!accountId) {
    const res = db
      .prepare('INSERT INTO loyalty_accounts (customer_id, lifetime_qualifying_usd, current_tier_name, discount_percent) VALUES (?, 0, ?, 0)')
      .run(customerId, 'Wave Starter');
    accountId = Number(res.lastInsertRowid);
  }

  const sumRow = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'EARN' THEN qualifying_amount_usd ELSE -qualifying_amount_usd END), 0) as total_usd
       FROM loyalty_transactions WHERE loyalty_account_id = ?`,
    )
    .get(accountId) as { total_usd: number };

  const lifetimeUsd = Math.max(0, Number(sumRow.total_usd.toFixed(2)));
  const tier = calculateLoyaltyTier(lifetimeUsd);
  db.prepare(
    `UPDATE loyalty_accounts
     SET lifetime_qualifying_usd = ?, current_tier_name = ?, discount_percent = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(lifetimeUsd, tier.name, tier.discount_percent, accountId);

  return { lifetimeUsd, tierName: tier.name, discountPercent: tier.discount_percent };
}

export function calculateRateForPeriod(
  categoryId: number,
  periodType: PeriodType,
  currency: Currency,
  startIso: string,
  endIso: string,
): {
  agreedRate: number;
  lateFeePerHour: number;
  graceMinutes: number;
  units: number;
} {
  const rateRow = db
    .prepare(
      'SELECT * FROM rental_rates WHERE category_id = ? AND period_type = ? AND active = 1',
    )
    .get(categoryId, periodType) as
    | {
        duration_hours: number;
        price_usd: number;
        price_lkr: number;
        late_fee_per_hour_usd: number;
        late_fee_per_hour_lkr: number;
        grace_minutes: number;
      }
    | undefined;

  const fallbackDaily = db
    .prepare("SELECT * FROM rental_rates WHERE category_id = ? AND period_type = 'DAILY' AND active = 1")
    .get(categoryId) as
    | {
        duration_hours: number;
        price_usd: number;
        price_lkr: number;
        late_fee_per_hour_usd: number;
        late_fee_per_hour_lkr: number;
        grace_minutes: number;
      }
    | undefined;

  const activeRate = rateRow || fallbackDaily;
  if (!activeRate) {
    return { agreedRate: currency === 'USD' ? 25 : 7500, lateFeePerHour: currency === 'USD' ? 5 : 1500, graceMinutes: 15, units: 1 };
  }

  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();
  const diffHours = Math.max(1, (endMs - startMs) / (1000 * 60 * 60));

  const basePrice = currency === 'USD' ? activeRate.price_usd : activeRate.price_lkr;
  const lateFeePerHour = currency === 'USD' ? activeRate.late_fee_per_hour_usd : activeRate.late_fee_per_hour_lkr;

  let units = 1;
  if (periodType === 'HOURLY') {
    units = Math.max(1, Math.ceil(diffHours));
  } else if (periodType === 'DAILY') {
    units = Math.max(1, Math.ceil(diffHours / 24));
  } else if (periodType === 'WEEKLY') {
    units = Math.max(1, Math.ceil(diffHours / 168));
  } else {
    // CUSTOM: prorated in 12h blocks or daily equivalent
    units = Math.max(1, Math.ceil(diffHours / Math.max(1, activeRate.duration_hours)));
  }

  return {
    agreedRate: Number((basePrice * units).toFixed(2)),
    lateFeePerHour,
    graceMinutes: activeRate.grace_minutes,
    units,
  };
}

export function calculateLateFee(
  expectedReturnIso: string,
  actualReturnIso: string,
  lateFeePerHour: number,
  graceMinutes: number,
): number {
  const expectedMs = new Date(expectedReturnIso).getTime();
  const actualMs = new Date(actualReturnIso).getTime();
  const overdueMinutes = (actualMs - expectedMs) / (1000 * 60);
  if (overdueMinutes <= graceMinutes) return 0;
  const billableHours = Math.ceil((overdueMinutes - graceMinutes) / 60);
  return Number((billableHours * lateFeePerHour).toFixed(2));
}

const UPLOADS_BASE_DIR = UPLOADS_DIR;

export function saveBase64Upload(
  folder: 'customers' | 'inspections',
  dataUrl: string,
  prefix: string,
): { ok: true; relativeUrl: string } | { ok: false; error: string } {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match) {
    return { ok: false, error: 'Invalid image format. Only JPEG, PNG, and WebP images are permitted.' };
  }
  const mime = match[1];
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 5 * 1024 * 1024) {
    return { ok: false, error: 'Image exceeds 5MB limit.' };
  }

  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'upload';
  const filename = `${safePrefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const folderDir = path.resolve(UPLOADS_BASE_DIR, folder);
  if (!folderDir.startsWith(UPLOADS_BASE_DIR + path.sep)) {
    return { ok: false, error: 'Invalid upload directory.' };
  }
  fs.mkdirSync(folderDir, { recursive: true });
  const targetPath = path.resolve(folderDir, filename);
  if (!targetPath.startsWith(folderDir + path.sep)) {
    return { ok: false, error: 'Invalid file path.' };
  }
  fs.writeFileSync(targetPath, buf);
  return { ok: true, relativeUrl: `/api/uploads/${folder}/${filename}` };
}

export function resolveSafeUploadPath(folder: string, filename: string): string | null {
  if (folder !== 'customers' && folder !== 'inspections') return null;
  if (!/^[a-zA-Z0-9_.-]+$/.test(filename)) return null;
  const folderDir = path.resolve(UPLOADS_BASE_DIR, folder);
  const resolved = path.resolve(folderDir, filename);
  if (!resolved.startsWith(folderDir + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

export function logAudit(
  actorStaffId: number | null,
  actorName: string,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, unknown> = {},
  ipAddress = '',
): void {
  const safeStaffId = actorStaffId !== null && actorStaffId > 0 ? actorStaffId : null;
  db.prepare(
    `INSERT INTO audit_logs (actor_staff_id, actor_name, action, entity_type, entity_id, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(safeStaffId, actorName, action, entityType, String(entityId), JSON.stringify(details), ipAddress);
}

export function syncRentalTotalsAndInvoice(rentalId: number): void {
  const rental = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as
    | {
        id: number;
        rental_code: string;
        customer_id: number;
        currency: Currency;
        exchange_rate_lkr_per_usd: number;
        discount_amount: number;
        deposit_required: number;
      }
    | undefined;
  if (!rental) return;

  const itemsSum = db
    .prepare('SELECT COALESCE(SUM(agreed_rate), 0) as subtotal FROM rental_items WHERE rental_id = ?')
    .get(rentalId) as { subtotal: number };

  const dmgSum = db
    .prepare(
      `SELECT COALESCE(SUM(d.assessed_fee), 0) as dmg_total
       FROM inspection_damages d
       JOIN inspections i ON d.inspection_id = i.id
       WHERE i.rental_id = ? AND i.inspection_type = 'RETURN' AND d.is_pre_existing = 0`,
    )
    .get(rentalId) as { dmg_total: number };

  const adjRows = db
    .prepare('SELECT adjustment_type, amount FROM rental_adjustments WHERE rental_id = ?')
    .all(rentalId) as Array<{ adjustment_type: string; amount: number }>;

  let lateFeeTotal = 0;
  let adjustmentTotal = 0;
  for (const adj of adjRows) {
    if (adj.adjustment_type === 'LATE_FEE') {
      lateFeeTotal += adj.amount;
    } else {
      adjustmentTotal += adj.amount;
    }
  }

  const loyalty = db
    .prepare('SELECT discount_percent FROM loyalty_accounts WHERE customer_id = ?')
    .get(rental.customer_id) as { discount_percent: number } | undefined;

  const subtotal = Number(itemsSum.subtotal.toFixed(2));
  // Preserve explicit discount if already set, or compute from loyalty tier
  const discountPercent = loyalty?.discount_percent ?? 0;
  const computedDiscount =
    rental.discount_amount > 0 ? rental.discount_amount : Number(((subtotal * discountPercent) / 100).toFixed(2));

  const damageTotal = Number(dmgSum.dmg_total.toFixed(2));
  lateFeeTotal = Number(lateFeeTotal.toFixed(2));
  adjustmentTotal = Number(adjustmentTotal.toFixed(2));

  const totalDue = Math.max(0, Number((subtotal - computedDiscount + lateFeeTotal + damageTotal + adjustmentTotal).toFixed(2)));

  db.prepare(
    `UPDATE rentals
     SET subtotal_amount = ?, discount_amount = ?, late_fee_amount = ?, damage_amount = ?, total_amount = ?
     WHERE id = ?`,
  ).run(subtotal, computedDiscount, lateFeeTotal, damageTotal, totalDue, rentalId);

  const paidSum = db
    .prepare('SELECT COALESCE(SUM(amount), 0) as paid FROM payments WHERE rental_id = ?')
    .get(rentalId) as { paid: number };
  const amountPaid = Number(paidSum.paid.toFixed(2));

  const depRow = db.prepare('SELECT amount, refunded_amount, status FROM deposits WHERE rental_id = ?').get(rentalId) as
    | { amount: number; refunded_amount: number; status: string }
    | undefined;
  const depositHeld = depRow ? Math.max(0, depRow.amount - depRow.refunded_amount) : 0;
  const depositApplied = depRow?.status === 'FORFEITED' ? depositHeld : 0;

  const balanceDue = Math.max(0, Number((totalDue - amountPaid - depositApplied).toFixed(2)));
  const invStatus = balanceDue <= 0.01 ? 'PAID' : amountPaid > 0 ? 'PARTIALLY_PAID' : 'ISSUED';

  const existingInv = db.prepare('SELECT id, finalized_at FROM invoices WHERE rental_id = ?').get(rentalId) as
    | { id: number; finalized_at: string | null }
    | undefined;

  if (!existingInv) {
    const invNo = `INV-${rental.rental_code.replace(/^RNT-/, '')}`;
    db.prepare(
      `INSERT INTO invoices (
        invoice_number, rental_id, customer_id, currency, exchange_rate_lkr_per_usd,
        rental_subtotal, late_fee_total, damage_total, loyalty_discount, adjustment_total,
        total_due, amount_paid, deposit_held, deposit_applied, balance_due, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      invNo,
      rentalId,
      rental.customer_id,
      rental.currency,
      rental.exchange_rate_lkr_per_usd,
      subtotal,
      lateFeeTotal,
      damageTotal,
      computedDiscount,
      adjustmentTotal,
      totalDue,
      amountPaid,
      depositHeld,
      depositApplied,
      balanceDue,
      invStatus,
    );
  } else if (!existingInv.finalized_at) {
    db.prepare(
      `UPDATE invoices
       SET rental_subtotal = ?, late_fee_total = ?, damage_total = ?, loyalty_discount = ?, adjustment_total = ?,
           total_due = ?, amount_paid = ?, deposit_held = ?, deposit_applied = ?, balance_due = ?, status = ?
       WHERE id = ?`,
    ).run(
      subtotal,
      lateFeeTotal,
      damageTotal,
      computedDiscount,
      adjustmentTotal,
      totalDue,
      amountPaid,
      depositHeld,
      depositApplied,
      balanceDue,
      invStatus,
      existingInv.id,
    );
  }
}

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// All persistent data (SQLite file + uploaded images) lives in database/data,
// resolved from this file so it works regardless of the working directory.
// DATA_DIR overrides it, e.g. to point at a persistent disk on a server.
export const dataDir = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(import.meta.dirname, 'data');
export const UPLOADS_DIR = path.join(dataDir, 'uploads');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.join(UPLOADS_DIR, 'customers'), { recursive: true });
fs.mkdirSync(path.join(UPLOADS_DIR, 'inspections'), { recursive: true });

const dbPath = path.join(dataDir, 'mashmellow.sqlite');
export const db = new DatabaseSync(dbPath);

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

export function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if not active
    }
    throw err;
  }
}

export function initSchemaAndSeed(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      permissions_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      pin_hash TEXT,
      role_id INTEGER NOT NULL REFERENCES staff_roles(id),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '',
      full_name TEXT NOT NULL,
      whatsapp_raw TEXT NOT NULL,
      whatsapp_e164 TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL DEFAULT '',
      nationality TEXT NOT NULL DEFAULT '',
      hotel_or_stay TEXT NOT NULL DEFAULT '',
      passport_or_id TEXT NOT NULL DEFAULT '',
      id_photo_path TEXT NOT NULL DEFAULT '',
      privacy_consent INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customers_whatsapp ON customers(whatsapp_e164);

    CREATE TABLE IF NOT EXISTS customer_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      doc_type TEXT NOT NULL,
      file_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS surfboard_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      default_deposit_usd REAL NOT NULL DEFAULT 50,
      default_deposit_lkr REAL NOT NULL DEFAULT 15000,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS rental_rates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL REFERENCES surfboard_categories(id) ON DELETE CASCADE,
      period_type TEXT NOT NULL CHECK (period_type IN ('HOURLY','DAILY','WEEKLY','CUSTOM')),
      duration_hours INTEGER NOT NULL,
      price_usd REAL NOT NULL,
      price_lkr REAL NOT NULL,
      late_fee_per_hour_usd REAL NOT NULL,
      late_fee_per_hour_lkr REAL NOT NULL,
      grace_minutes INTEGER NOT NULL DEFAULT 15,
      active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(category_id, period_type)
    );

    CREATE TABLE IF NOT EXISTS surfboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_number TEXT NOT NULL UNIQUE,
      category_id INTEGER NOT NULL REFERENCES surfboard_categories(id),
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      length_ft TEXT NOT NULL,
      volume_liters REAL NOT NULL DEFAULT 0,
      fin_setup TEXT NOT NULL DEFAULT 'Thruster',
      color TEXT NOT NULL DEFAULT '',
      condition_notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','RESERVED','RENTED','MAINTENANCE','RETIRED')),
      photo_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_surfboards_category_status ON surfboards(category_id, status);

    CREATE TABLE IF NOT EXISTS board_accessories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL REFERENCES surfboards(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      serial_or_code TEXT NOT NULL DEFAULT '',
      condition TEXT NOT NULL DEFAULT 'GOOD',
      included_by_default INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS rental_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_code TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      requested_start TEXT NOT NULL,
      requested_end TEXT NOT NULL,
      period_type TEXT NOT NULL CHECK (period_type IN ('HOURLY','DAILY','WEEKLY','CUSTOM')),
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      items_json TEXT NOT NULL,
      terms_accepted INTEGER NOT NULL DEFAULT 1,
      terms_version TEXT NOT NULL DEFAULT '2026.1',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CONVERTED')),
      reviewed_by INTEGER REFERENCES staff_users(id),
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_requests_status ON rental_requests(status);

    CREATE TABLE IF NOT EXISTS rentals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_code TEXT NOT NULL UNIQUE,
      request_id INTEGER REFERENCES rental_requests(id),
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      exchange_rate_lkr_per_usd REAL NOT NULL,
      start_time TEXT NOT NULL,
      expected_return_time TEXT NOT NULL,
      actual_return_time TEXT,
      status TEXT NOT NULL DEFAULT 'ALLOCATED' CHECK (status IN ('ALLOCATED','ACTIVE','PARTIAL_RETURN','COMPLETED','CANCELLED')),
      subtotal_amount REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      late_fee_amount REAL NOT NULL DEFAULT 0,
      damage_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      deposit_required REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      guest_access_token TEXT NOT NULL UNIQUE,
      created_by INTEGER REFERENCES staff_users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_rentals_status ON rentals(status);
    CREATE INDEX IF NOT EXISTS idx_rentals_customer ON rentals(customer_id);

    CREATE TABLE IF NOT EXISTS rental_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
      board_id INTEGER NOT NULL REFERENCES surfboards(id),
      category_id INTEGER NOT NULL REFERENCES surfboard_categories(id),
      period_type TEXT NOT NULL,
      agreed_rate REAL NOT NULL,
      agreed_late_fee_per_hour REAL NOT NULL,
      grace_minutes INTEGER NOT NULL DEFAULT 15,
      item_status TEXT NOT NULL DEFAULT 'ALLOCATED' CHECK (item_status IN ('ALLOCATED','HANDED_OVER','RETURNED','DAMAGED_HOLD')),
      handover_at TEXT,
      return_at TEXT,
      expected_return_time TEXT,
      notes TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_rental_items_board ON rental_items(board_id, item_status);

    CREATE TABLE IF NOT EXISTS damage_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      severity TEXT NOT NULL CHECK (severity IN ('MINOR','MODERATE','MAJOR')),
      default_fee_usd REAL NOT NULL,
      default_fee_lkr REAL NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS inspections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
      rental_item_id INTEGER NOT NULL REFERENCES rental_items(id) ON DELETE CASCADE,
      board_id INTEGER NOT NULL REFERENCES surfboards(id),
      inspection_type TEXT NOT NULL CHECK (inspection_type IN ('HANDOVER','RETURN')),
      overall_condition TEXT NOT NULL DEFAULT 'GOOD',
      checklist_json TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      staff_user_id INTEGER REFERENCES staff_users(id),
      staff_confirmed_at TEXT,
      guest_confirmed_at TEXT,
      guest_signature_data TEXT,
      guest_ack_name TEXT,
      immutable_locked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inspection_damages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
      damage_type_id INTEGER REFERENCES damage_types(id),
      zone TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('MINOR','MODERATE','MAJOR')),
      description TEXT NOT NULL DEFAULT '',
      is_pre_existing INTEGER NOT NULL DEFAULT 0,
      assessed_fee REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      resolved INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS inspection_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rental_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
      adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('EXTENSION','EARLY_RETURN','DISCOUNT','LATE_FEE','MANUAL')),
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      created_by INTEGER REFERENCES staff_users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      rental_id INTEGER NOT NULL UNIQUE REFERENCES rentals(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      exchange_rate_lkr_per_usd REAL NOT NULL,
      rental_subtotal REAL NOT NULL DEFAULT 0,
      late_fee_total REAL NOT NULL DEFAULT 0,
      damage_total REAL NOT NULL DEFAULT 0,
      loyalty_discount REAL NOT NULL DEFAULT 0,
      adjustment_total REAL NOT NULL DEFAULT 0,
      total_due REAL NOT NULL DEFAULT 0,
      amount_paid REAL NOT NULL DEFAULT 0,
      deposit_held REAL NOT NULL DEFAULT 0,
      deposit_applied REAL NOT NULL DEFAULT 0,
      balance_due REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','PARTIALLY_PAID','PAID','VOID')),
      immutable_snapshot_json TEXT,
      issued_at TEXT NOT NULL DEFAULT (datetime('now')),
      finalized_at TEXT
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
      invoice_id INTEGER REFERENCES invoices(id),
      amount REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      method TEXT NOT NULL CHECK (method IN ('CASH','CARD','BANK_TRANSFER','ONLINE')),
      reference TEXT NOT NULL DEFAULT '',
      recorded_by INTEGER REFERENCES staff_users(id),
      paid_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL CHECK (target_type IN ('RENTAL','LATE_FEE','DAMAGE','DEPOSIT')),
      amount REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL UNIQUE REFERENCES rentals(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      method TEXT NOT NULL CHECK (method IN ('CASH','CARD','BANK_TRANSFER','ONLINE')),
      status TEXT NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD','PARTIALLY_REFUNDED','REFUNDED','FORFEITED')),
      refunded_amount REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      handled_by INTEGER REFERENCES staff_users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS loyalty_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
      lifetime_qualifying_usd REAL NOT NULL DEFAULT 0,
      current_tier_name TEXT NOT NULL DEFAULT 'Wave Starter',
      discount_percent REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loyalty_account_id INTEGER NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
      rental_id INTEGER REFERENCES rentals(id),
      qualifying_amount_original REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('USD','LKR')),
      exchange_rate_used REAL NOT NULL,
      qualifying_amount_usd REAL NOT NULL,
      transaction_type TEXT NOT NULL CHECK (transaction_type IN ('EARN','REVERSAL')),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exchange_rate_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      base_currency TEXT NOT NULL DEFAULT 'USD',
      quote_currency TEXT NOT NULL DEFAULT 'LKR',
      rate REAL NOT NULL,
      effective_from TEXT NOT NULL DEFAULT (datetime('now')),
      set_by INTEGER REFERENCES staff_users(id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL CHECK (channel IN ('IN_APP','WHATSAPP')),
      recipient_type TEXT NOT NULL CHECK (recipient_type IN ('STAFF','CUSTOMER')),
      recipient_id INTEGER,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'UNREAD' CHECK (status IN ('UNREAD','READ','SENT','FAILED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_staff_id INTEGER REFERENCES staff_users(id),
      actor_name TEXT NOT NULL DEFAULT 'System',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by INTEGER REFERENCES staff_users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const rentalItemCols = db.prepare('PRAGMA table_info(rental_items)').all() as Array<{ name: string }>;
  if (!rentalItemCols.some((c) => c.name === 'expected_return_time')) {
    db.exec('ALTER TABLE rental_items ADD COLUMN expected_return_time TEXT');
  }
  db.exec(`
    UPDATE rental_items
    SET expected_return_time = (
      SELECT rentals.expected_return_time FROM rentals WHERE rentals.id = rental_items.rental_id
    )
    WHERE expected_return_time IS NULL
  `);

  // Monthly booking-number counters, e.g. prefix '26A' (2026, January) -> last number used.
  db.exec(`
    CREATE TABLE IF NOT EXISTS code_sequences (
      prefix TEXT PRIMARY KEY,
      last_value INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Requests saved to the QR Queue by staff at the counter (not by a guest's own QR check-in).
  const requestCols = db.prepare('PRAGMA table_info(rental_requests)').all() as Array<{ name: string }>;
  if (!requestCols.some((c) => c.name === 'source')) {
    db.exec("ALTER TABLE rental_requests ADD COLUMN source TEXT NOT NULL DEFAULT 'GUEST_QR'");
  }
  if (!requestCols.some((c) => c.name === 'created_by')) {
    db.exec('ALTER TABLE rental_requests ADD COLUMN created_by INTEGER');
  }
  if (!requestCols.some((c) => c.name === 'created_by_name')) {
    db.exec("ALTER TABLE rental_requests ADD COLUMN created_by_name TEXT NOT NULL DEFAULT ''");
  }

  const staffUserCols = db.prepare('PRAGMA table_info(staff_users)').all() as Array<{ name: string }>;
  if (!staffUserCols.some((c) => c.name === 'pin_hash')) {
    db.exec('ALTER TABLE staff_users ADD COLUMN pin_hash TEXT');
  }

  const customerCols = db.prepare('PRAGMA table_info(customers)').all() as Array<{ name: string }>;
  if (!customerCols.some((c) => c.name === 'first_name')) {
    db.exec("ALTER TABLE customers ADD COLUMN first_name TEXT NOT NULL DEFAULT ''");
  }
  if (!customerCols.some((c) => c.name === 'last_name')) {
    db.exec("ALTER TABLE customers ADD COLUMN last_name TEXT NOT NULL DEFAULT ''");
  }
  if (!customerCols.some((c) => c.name === 'hotel_or_stay')) {
    db.exec("ALTER TABLE customers ADD COLUMN hotel_or_stay TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    UPDATE customers
    SET first_name = CASE
          WHEN instr(trim(full_name), ' ') > 0 THEN substr(trim(full_name), 1, instr(trim(full_name), ' ') - 1)
          ELSE trim(full_name)
        END,
        last_name = CASE
          WHEN instr(trim(full_name), ' ') > 0 THEN trim(substr(trim(full_name), instr(trim(full_name), ' ') + 1))
          ELSE ''
        END
    WHERE first_name = '' AND last_name = '' AND trim(full_name) != ''
  `);

  migrateWhatsApp();
  migratePasskeys();
  seedInitialData();
  grantWhatsAppInvoicePermissionOnce();
}

/**
 * WhatsApp Cloud API: guest consent on the customer record, one row per
 * message sent, and the status webhooks Meta posts back (stored once each, so
 * a repeated webhook changes nothing).
 */
/**
 * Fingerprint / face sign-in (WebAuthn passkeys). One row per phone a staff
 * member turned it on for. Only the phone's public key is kept: the
 * fingerprint or face never leaves the phone.
 */
function migratePasskeys(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_passkeys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_user_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL UNIQUE,
      public_key BLOB NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0,
      transports TEXT NOT NULL DEFAULT '',
      rp_id TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_staff_passkeys_user ON staff_passkeys(staff_user_id);
  `);
}

function migrateWhatsApp(): void {
  const customerCols = db.prepare('PRAGMA table_info(customers)').all() as Array<{ name: string }>;
  const addCustomerCol = (name: string, ddl: string) => {
    if (!customerCols.some((c) => c.name === name)) db.exec(`ALTER TABLE customers ADD COLUMN ${ddl}`);
  };
  addCustomerCol(
    'whatsapp_consent',
    "whatsapp_consent TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (whatsapp_consent IN ('UNKNOWN','OPTED_IN','OPTED_OUT'))",
  );
  addCustomerCol('whatsapp_consent_at', 'whatsapp_consent_at TEXT');
  addCustomerCol('whatsapp_consent_source', "whatsapp_consent_source TEXT NOT NULL DEFAULT ''");
  addCustomerCol('whatsapp_consent_by', "whatsapp_consent_by TEXT NOT NULL DEFAULT ''");

  db.exec(`
    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL DEFAULT 1,
      rental_id INTEGER REFERENCES rentals(id) ON DELETE SET NULL,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      message_type TEXT NOT NULL DEFAULT 'INVOICE',
      recipient_e164 TEXT NOT NULL,
      template_name TEXT NOT NULL DEFAULT '',
      template_language TEXT NOT NULL DEFAULT '',
      document_filename TEXT NOT NULL DEFAULT '',
      document_sha256 TEXT NOT NULL DEFAULT '',
      document_path TEXT,
      document_deleted_at TEXT,
      meta_media_id TEXT,
      meta_media_deleted_at TEXT,
      meta_message_id TEXT UNIQUE,
      request_key TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING','ACCEPTED','SENT','DELIVERED','READ','FAILED','UNKNOWN')),
      error_code TEXT,
      error_message TEXT,
      sent_by INTEGER,
      sent_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      accepted_at TEXT,
      sent_at TEXT,
      delivered_at TEXT,
      read_at TEXT,
      failed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_invoice ON whatsapp_messages(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_status ON whatsapp_messages(status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_messages_request_key
      ON whatsapp_messages(invoice_id, request_key) WHERE request_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL DEFAULT 1,
      event_key TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      meta_message_id TEXT,
      status TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      matched_message_id INTEGER,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_whatsapp_webhook_events_msg ON whatsapp_webhook_events(meta_message_id);
  `);
}

/**
 * The "Send Invoices via WhatsApp" permission arrived after the roles were
 * set up. Give it to Manager once (Counter Staff stays off); after that the
 * owner's choices in Role Permissions are left alone.
 */
function grantWhatsAppInvoicePermissionOnce(): void {
  const flag = 'migration:whatsapp_send_invoice_permission';
  if (db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get(flag)) return;
  const manager = db.prepare("SELECT id, permissions_json FROM staff_roles WHERE name = 'MANAGER'").get() as
    | { id: number; permissions_json: string }
    | undefined;
  if (manager) {
    const perms = JSON.parse(manager.permissions_json) as string[];
    if (!perms.includes('whatsapp:send_invoice')) {
      perms.push('whatsapp:send_invoice');
      db.prepare('UPDATE staff_roles SET permissions_json = ? WHERE id = ?').run(JSON.stringify(perms), manager.id);
    }
  }
  db.prepare("INSERT INTO system_settings (key, value_json) VALUES (?, 'true')").run(flag);
}

/**
 * Creates the first owner account from .env, if configured. Credentials are
 * never hard-coded. Without OWNER_PASSWORD no owner is created and the app
 * shows its first-run "claim owner" screen instead. Runs only while no active
 * owner exists, so changing .env later never overwrites an existing account.
 */
function seedOwnerFromEnv(): void {
  const password = process.env.OWNER_PASSWORD ?? '';
  if (!password) return;

  const ownerCount = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM staff_users u
         JOIN staff_roles r ON u.role_id = r.id
         WHERE r.name = 'OWNER' AND u.active = 1`,
      )
      .get() as { cnt: number }
  ).cnt;
  if (ownerCount > 0) return;

  if (password.length < 8) {
    console.warn('OWNER_PASSWORD must be at least 8 characters; no owner account was created.');
    return;
  }

  const ownerRole = db.prepare("SELECT id FROM staff_roles WHERE name = 'OWNER'").get() as { id: number } | undefined;
  if (!ownerRole) return;

  const name = process.env.OWNER_NAME?.trim() || 'Owner';
  const email = (process.env.OWNER_EMAIL?.trim() || 'owner@mashmellowsurf.local').toLowerCase();
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  db.prepare('INSERT INTO staff_users (name, email, password_hash, role_id, active) VALUES (?, ?, ?, ?, 1)').run(
    name,
    email,
    `${salt}:${derived}`,
    ownerRole.id,
  );
  console.log(`Created owner account "${name}" from OWNER_PASSWORD in .env.`);
}

/**
 * Older versions seeded a fake WhatsApp number and location into the shop
 * profile. Clear those exact placeholder values so they never appear on
 * invoices or the guest kiosk; anything the owner entered is left untouched.
 */
function clearPlaceholderShopContact(): void {
  const row = db.prepare("SELECT value_json FROM system_settings WHERE key = 'shop_profile'").get() as
    | { value_json: string }
    | undefined;
  if (!row) return;
  const profile = JSON.parse(row.value_json) as Record<string, unknown>;
  let changed = false;
  if (profile.phone_whatsapp === '+94771234567') {
    profile.phone_whatsapp = '';
    changed = true;
  }
  if (
    profile.location_name === 'Main Beachfront Outpost — Weligama Bay' ||
    profile.location_name === 'Main Beachfront Outpost'
  ) {
    profile.location_name = '';
    changed = true;
  }
  if (changed) {
    db.prepare("UPDATE system_settings SET value_json = ?, updated_at = datetime('now') WHERE key = 'shop_profile'").run(
      JSON.stringify(profile),
    );
  }
}

function seedInitialData(): void {
  const roleCount = (db.prepare('SELECT COUNT(*) as cnt FROM staff_roles').get() as { cnt: number }).cnt;
  if (roleCount === 0) {
    const insertRole = db.prepare('INSERT INTO staff_roles (name, permissions_json) VALUES (?, ?)');
    insertRole.run('OWNER', JSON.stringify(['*']));
    insertRole.run(
      'MANAGER',
      JSON.stringify([
        'dashboard:view',
        'requests:manage',
        'rentals:manage',
        'inventory:manage',
        'customers:manage',
        'inspections:manage',
        'billing:manage',
        'reports:view',
        'settings:view',
      ]),
    );
    insertRole.run(
      'STAFF',
      JSON.stringify([
        'dashboard:view',
        'requests:manage',
        'rentals:manage',
        'inventory:view',
        'customers:manage',
        'inspections:manage',
        'billing:manage',
      ]),
    );
  }

  seedOwnerFromEnv();

  const settingCount = (db.prepare('SELECT COUNT(*) as cnt FROM system_settings').get() as { cnt: number }).cnt;
  if (settingCount === 0) {
    const insertSetting = db.prepare('INSERT INTO system_settings (key, value_json) VALUES (?, ?)');
    insertSetting.run(
      'shop_profile',
      JSON.stringify({
        shop_name: 'Mashmellow Surfboard Rental',
        // Left blank on purpose: the owner enters the real values in Settings.
        location_name: '',
        phone_whatsapp: '',
        default_currency: 'USD',
        default_country_code: '94',
        terms_version: '2026.1',
        terms_text:
          '1. Equipment Care: Renters agree to inspect each surfboard and leash prior to departure and report pre-existing marks.\n2. Safety & Ocean Conditions: Surfing carries inherent ocean risks. Always wear the provided leash and surf within your skill level.\n3. Loss & Damage: Unreported damage, broken fins, creased decks, or lost boards are billed according to the posted Mashmellow Damage Schedule.\n4. Late Returns: A grace period applies per rate tier; thereafter hourly late fees apply automatically.',
      }),
    );
    insertSetting.run(
      'loyalty_tiers',
      JSON.stringify([
        { name: 'Wave Starter', min_usd: 0, discount_percent: 0 },
        { name: 'Reef Regular', min_usd: 150, discount_percent: 5 },
        { name: 'Point Break VIP', min_usd: 400, discount_percent: 10 },
        { name: 'Local Legend', min_usd: 800, discount_percent: 15 },
      ]),
    );
    insertSetting.run(
      'whatsapp_config',
      JSON.stringify({
        enabled: true,
        auto_send_confirmation: true,
        auto_send_handover: true,
      }),
    );
  }

  clearPlaceholderShopContact();

  db.prepare("INSERT OR IGNORE INTO system_settings (key, value_json) VALUES ('theme_config', ?)").run(
    JSON.stringify({ mode: 'light' }),
  );

  const rateCount = (db.prepare('SELECT COUNT(*) as cnt FROM exchange_rate_history').get() as { cnt: number }).cnt;
  if (rateCount === 0) {
    db.prepare('INSERT INTO exchange_rate_history (base_currency, quote_currency, rate) VALUES (?, ?, ?)').run(
      'USD',
      'LKR',
      300,
    );
  }

  const dmgCount = (db.prepare('SELECT COUNT(*) as cnt FROM damage_types').get() as { cnt: number }).cnt;
  if (dmgCount === 0) {
    const insertDmg = db.prepare(
      'INSERT INTO damage_types (name, severity, default_fee_usd, default_fee_lkr, description) VALUES (?, ?, ?, ?, ?)',
    );
    insertDmg.run('Minor Rail / Tail Ding', 'MINOR', 15, 4500, 'Surface shatter or small resin crack without water intrusion.');
    insertDmg.run('Leash Plug / Rope Replacement', 'MINOR', 12, 3600, 'Snapped leash cord or torn ankle cuff.');
    insertDmg.run('Broken / Missing Single Fin', 'MODERATE', 25, 7500, 'One fin snapped or lost during session.');
    insertDmg.run('Fin Box Tear-Out', 'MAJOR', 65, 19500, 'Damaged FCS/Futures/Single-fin box requiring structural rebuild.');
    insertDmg.run('Deck Crease / Delamination', 'MAJOR', 85, 25500, 'Buckled stringer crease or waterlogged foam section.');
    insertDmg.run('Total Board Snap / Loss', 'MAJOR', 350, 105000, 'Unrepairable snap in half or unrecovered board.');
  }
}

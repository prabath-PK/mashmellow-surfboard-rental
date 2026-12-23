import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// All persistent data (SQLite file + uploaded images) lives in database/data,
// resolved from this file so it works regardless of the working directory.
export const dataDir = path.resolve(import.meta.dirname, 'data');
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

  seedInitialData();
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

  const existingKelum = db
    .prepare("SELECT id FROM staff_users WHERE lower(name) = 'kelum' OR email = 'kelum@mashmellowsurf.local'")
    .get() as { id: number } | undefined;
  if (!existingKelum) {
    const ownerRole = db.prepare("SELECT id FROM staff_roles WHERE name = 'OWNER'").get() as { id: number } | undefined;
    if (ownerRole) {
      const salt = crypto.randomBytes(16).toString('hex');
      const derived = crypto.scryptSync('kelum12345', salt, 64).toString('hex');
      const passHash = `${salt}:${derived}`;
      db.prepare('INSERT INTO staff_users (name, email, password_hash, role_id, active) VALUES (?, ?, ?, ?, 1)').run(
        'Kelum',
        'kelum@mashmellowsurf.local',
        passHash,
        ownerRole.id,
      );
    }
  }

  const settingCount = (db.prepare('SELECT COUNT(*) as cnt FROM system_settings').get() as { cnt: number }).cnt;
  if (settingCount === 0) {
    const insertSetting = db.prepare('INSERT INTO system_settings (key, value_json) VALUES (?, ?)');
    insertSetting.run(
      'shop_profile',
      JSON.stringify({
        shop_name: 'Mashmellow Surfboard Rental',
        location_name: 'Main Beachfront Outpost — Weligama Bay',
        phone_whatsapp: '+94771234567',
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
        auto_send_invoice: true,
      }),
    );
  }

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

  const catCount = (db.prepare('SELECT COUNT(*) as cnt FROM surfboard_categories').get() as { cnt: number }).cnt;
  if (catCount === 0) {
    const categories = [
      {
        name: 'Beginner Soft-Tops',
        slug: 'soft-tops',
        description: 'Stable foam-deck boards (7\'0" – 8\'6") ideal for whitewater & first green waves.',
        image_url: '/src/assets/images/board_softtop_1797592746036.jpg',
        depUsd: 40,
        depLkr: 12000,
        rates: [
          ['HOURLY', 1, 7, 2100, 5, 1500, 15],
          ['DAILY', 24, 18, 5400, 4, 1200, 30],
          ['WEEKLY', 168, 90, 27000, 4, 1200, 60],
          ['CUSTOM', 12, 14, 4200, 4, 1200, 20],
        ],
      },
      {
        name: 'Funboards & Mid-Lengths',
        slug: 'mid-lengths',
        description: 'Versatile epoxy and PU cruisers (6\'10" – 7\'8") for smooth paddling and point breaks.',
        image_url: '/src/assets/images/board_longboard_1797592747264.jpg',
        depUsd: 60,
        depLkr: 18000,
        rates: [
          ['HOURLY', 1, 9, 2700, 6, 1800, 15],
          ['DAILY', 24, 24, 7200, 5, 1500, 30],
          ['WEEKLY', 168, 120, 36000, 5, 1500, 60],
          ['CUSTOM', 12, 19, 5700, 5, 1500, 20],
        ],
      },
      {
        name: 'Classic Longboards',
        slug: 'longboards',
        description: 'Single-fin nose riders and logs (9\'0" – 9\'6") built for trim and glide.',
        image_url: '/src/assets/images/board_longboard_1797592747264.jpg',
        depUsd: 80,
        depLkr: 24000,
        rates: [
          ['HOURLY', 1, 11, 3300, 7, 2100, 15],
          ['DAILY', 24, 28, 8400, 6, 1800, 30],
          ['WEEKLY', 168, 145, 43500, 6, 1800, 60],
          ['CUSTOM', 12, 22, 6600, 6, 1800, 20],
        ],
      },
      {
        name: 'Performance Shortboards',
        slug: 'shortboards',
        description: 'Responsive fiberglass thrusters (5\'8" – 6\'4") for reef breaks and steeper faces.',
        image_url: '/src/assets/images/board_shortboard_1797592746382.jpg',
        depUsd: 90,
        depLkr: 27000,
        rates: [
          ['HOURLY', 1, 12, 3600, 8, 2400, 15],
          ['DAILY', 24, 32, 9600, 7, 2100, 30],
          ['WEEKLY', 168, 165, 49500, 7, 2100, 60],
          ['CUSTOM', 12, 25, 7500, 7, 2100, 20],
        ],
      },
      {
        name: 'Twin-Fin Fish',
        slug: 'twin-fish',
        description: 'Fast swallow-tail twin fins (5\'4" – 6\'0") for playful beach and reef walls.',
        image_url: '/src/assets/images/board_shortboard_1797592746382.jpg',
        depUsd: 85,
        depLkr: 25500,
        rates: [
          ['HOURLY', 1, 11, 3300, 7, 2100, 15],
          ['DAILY', 24, 30, 9000, 6, 1800, 30],
          ['WEEKLY', 168, 155, 46500, 6, 1800, 60],
          ['CUSTOM', 12, 24, 7200, 6, 1800, 20],
        ],
      },
      {
        name: 'Step-Up & Reef Guns',
        slug: 'step-up',
        description: 'High-hold pin-tail boards (6\'6" – 7\'4") tuned for overhead swell.',
        image_url: '/src/assets/images/board_shortboard_1797592746382.jpg',
        depUsd: 100,
        depLkr: 30000,
        rates: [
          ['HOURLY', 1, 14, 4200, 9, 2700, 15],
          ['DAILY', 24, 36, 10800, 8, 2400, 30],
          ['WEEKLY', 168, 185, 55500, 8, 2400, 60],
          ['CUSTOM', 12, 28, 8400, 8, 2400, 20],
        ],
      },
    ];

    const insertCat = db.prepare(
      'INSERT INTO surfboard_categories (name, slug, description, image_url, default_deposit_usd, default_deposit_lkr) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertRate = db.prepare(
      'INSERT INTO rental_rates (category_id, period_type, duration_hours, price_usd, price_lkr, late_fee_per_hour_usd, late_fee_per_hour_lkr, grace_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );

    const catIds: Record<string, number> = {};
    for (const c of categories) {
      const res = insertCat.run(c.name, c.slug, c.description, c.image_url, c.depUsd, c.depLkr);
      const catId = Number(res.lastInsertRowid);
      catIds[c.slug] = catId;
      for (const r of c.rates) {
        insertRate.run(catId, r[0], r[1], r[2], r[3], r[4], r[5], r[6]);
      }
    }

    // Seed 104 numbered surfboards (MS-001 through MS-104) across the 6 categories
    const insertBoard = db.prepare(
      'INSERT INTO surfboards (board_number, category_id, brand, model, length_ft, volume_liters, fin_setup, color, condition_notes, status, photo_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertAcc = db.prepare(
      'INSERT INTO board_accessories (board_id, name, serial_or_code, condition) VALUES (?, ?, ?, ?)',
    );

    const fleetPlan: Array<{
      slug: string;
      count: number;
      brands: string[];
      models: string[];
      lengths: string[];
      volumes: number[];
      fin: string;
      colors: string[];
      photo: string;
    }> = [
      {
        slug: 'soft-tops',
        count: 26,
        brands: ['Softech', 'Catch Surf', 'MF Softboards'],
        models: ['Roller', 'Odysea Log', 'Beastie'],
        lengths: ['7\'0"', '7\'6"', '8\'0"', '8\'6"'],
        volumes: [66, 72, 84, 94],
        fin: 'Soft Thruster',
        colors: ['Sand / Navy', 'Ocean Teal', 'Slate Blue'],
        photo: '/src/assets/images/board_softtop_1797592746036.jpg',
      },
      {
        slug: 'mid-lengths',
        count: 22,
        brands: ['Torq', 'NSP', 'Channel Islands'],
        models: ['Mod Fun', 'Elements Cruise', 'CI Mid'],
        lengths: ['6\'10"', '7\'2"', '7\'6"', '7\'8"'],
        volumes: [44, 48, 52, 56],
        fin: '2+1 Fin Box',
        colors: ['Ivory / Slate', 'Seafoam', 'Warm Linen'],
        photo: '/src/assets/images/board_longboard_1797592747264.jpg',
      },
      {
        slug: 'longboards',
        count: 18,
        brands: ['Takayama', 'Walden', 'McTavish'],
        models: ['In The Pink', 'Magic Model', 'Fireball'],
        lengths: ['9\'0"', '9\'2"', '9\'4"', '9\'6"'],
        volumes: [68, 72, 76, 80],
        fin: 'Single Fin',
        colors: ['Cream / Slate', 'Amber Tint', 'Classic White'],
        photo: '/src/assets/images/board_longboard_1797592747264.jpg',
      },
      {
        slug: 'shortboards',
        count: 20,
        brands: ['JS Industries', 'Channel Islands', 'Pyzel'],
        models: ['Monsta', 'Happy Everyday', 'Phantom'],
        lengths: ['5\'10"', '6\'0"', '6\'2"', '6\'4"'],
        volumes: [27.5, 29.8, 31.4, 33.2],
        fin: 'FCS II Thruster',
        colors: ['White / Teal', 'Crisp White', 'Charcoal Tail'],
        photo: '/src/assets/images/board_shortboard_1797592746382.jpg',
      },
      {
        slug: 'twin-fish',
        count: 10,
        brands: ['Christenson', 'Album', 'Lost'],
        models: ['Lane Splitter', 'Twinsman', 'RNF 96'],
        lengths: ['5\'6"', '5\'8"', '5\'10"', '6\'0"'],
        volumes: [30.5, 32.0, 34.0, 36.2],
        fin: 'Keel Twin',
        colors: ['Deep Teal', 'Sand Resin', 'White / Cedar'],
        photo: '/src/assets/images/board_shortboard_1797592746382.jpg',
      },
      {
        slug: 'step-up',
        count: 8,
        brands: ['Pyzel', 'DHD', 'Chilli'],
        models: ['Ghost', 'Sweet Spot', 'Faded 2.0'],
        lengths: ['6\'6"', '6\'8"', '7\'0"', '7\'2"'],
        volumes: [35.5, 37.8, 40.2, 43.0],
        fin: 'Futures Thruster',
        colors: ['Clean White', 'Ice / Reef Teal'],
        photo: '/src/assets/images/board_shortboard_1797592746382.jpg',
      },
    ];

    let seq = 1;
    for (const plan of fleetPlan) {
      const categoryId = catIds[plan.slug];
      for (let i = 0; i < plan.count; i++) {
        const boardNo = `MS-${String(seq).padStart(3, '0')}`;
        const status = seq === 14 || seq === 52 ? 'MAINTENANCE' : 'AVAILABLE';
        const notes =
          status === 'MAINTENANCE'
            ? 'Scheduled ding resin touch-up in workshop bay.'
            : 'Clean deck, watertight glass, wax ready.';
        const bRes = insertBoard.run(
          boardNo,
          categoryId,
          plan.brands[i % plan.brands.length],
          plan.models[i % plan.models.length],
          plan.lengths[i % plan.lengths.length],
          plan.volumes[i % plan.volumes.length],
          plan.fin,
          plan.colors[i % plan.colors.length],
          notes,
          status,
          plan.photo,
        );
        const boardId = Number(bRes.lastInsertRowid);
        insertAcc.run(boardId, '6ft Comp Leash', `LSH-${boardNo}`, 'GOOD');
        insertAcc.run(boardId, `${plan.fin} Fin Set`, `FIN-${boardNo}`, 'GOOD');
        seq++;
      }
    }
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

  // Seed realistic sample customer, active rental, pending QR request, and completed rental with loyalty if none exist
  const custCount = (db.prepare('SELECT COUNT(*) as cnt FROM customers').get() as { cnt: number }).cnt;
  if (custCount === 0) {
    const now = new Date();
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
    const hoursFromNow = (h: number) => new Date(now.getTime() + h * 3600 * 1000).toISOString();

    const c1 = db
      .prepare(
        'INSERT INTO customers (full_name, whatsapp_raw, whatsapp_e164, email, nationality, passport_or_id, privacy_consent) VALUES (?, ?, ?, ?, ?, ?, 1)',
      )
      .run('Liam Henderson', '+61 412 889 210', '+61412889210', 'liam.henderson@example.com', 'Australia', 'AU-902814');
    const c1Id = Number(c1.lastInsertRowid);
    const l1 = db
      .prepare(
        'INSERT INTO loyalty_accounts (customer_id, lifetime_qualifying_usd, current_tier_name, discount_percent) VALUES (?, ?, ?, ?)',
      )
      .run(c1Id, 210, 'Reef Regular', 5);
    const l1Id = Number(l1.lastInsertRowid);

    const c2 = db
      .prepare(
        'INSERT INTO customers (full_name, whatsapp_raw, whatsapp_e164, email, nationality, passport_or_id, privacy_consent) VALUES (?, ?, ?, ?, ?, ?, 1)',
      )
      .run('Nadia Perera', '077 451 8820', '+94774518820', 'nadia.p@example.lk', 'Sri Lanka', 'NIC-945210884V');
    const c2Id = Number(c2.lastInsertRowid);
    db.prepare(
      'INSERT INTO loyalty_accounts (customer_id, lifetime_qualifying_usd, current_tier_name, discount_percent) VALUES (?, ?, ?, ?)',
    ).run(c2Id, 45, 'Wave Starter', 0);

    // Seed 1 pending QR request from Nadia
    db.prepare(
      `INSERT INTO rental_requests (request_code, customer_id, requested_start, requested_end, period_type, currency, items_json, terms_accepted, notes, status)
       VALUES (?, ?, ?, ?, 'DAILY', 'LKR', ?, 1, ?, 'PENDING')`,
    ).run(
      'REQ-2026-1001',
      c2Id,
      hoursFromNow(1),
      hoursFromNow(25),
      JSON.stringify([{ category_id: 2, category_name: 'Funboards & Mid-Lengths', quantity: 1 }]),
      'Looking for a 7ft2 mid-length with single + side bites.',
    );

    // Seed 1 active rental for Liam (2 boards)
    const activeToken = crypto.randomBytes(16).toString('hex');
    const rActive = db
      .prepare(
        `INSERT INTO rentals (rental_code, customer_id, currency, exchange_rate_lkr_per_usd, start_time, expected_return_time, status, subtotal_amount, discount_amount, late_fee_amount, damage_amount, total_amount, deposit_required, notes, guest_access_token)
         VALUES (?, ?, 'USD', 300, ?, ?, 'ACTIVE', 60, 3, 0, 0, 57, 170, ?, ?)`,
      )
      .run('RNT-2026-2001', c1Id, hoursAgo(3), hoursFromNow(21), 'Morning reef session — 2 boards allocated.', activeToken);
    const rActiveId = Number(rActive.lastInsertRowid);

    // Mark boards MS-049 (Longboard) and MS-067 (Shortboard) as RENTED
    const bLong = db.prepare("SELECT id, category_id FROM surfboards WHERE board_number = 'MS-049'").get() as {
      id: number;
      category_id: number;
    };
    const bShort = db.prepare("SELECT id, category_id FROM surfboards WHERE board_number = 'MS-067'").get() as {
      id: number;
      category_id: number;
    };
    db.prepare("UPDATE surfboards SET status = 'RENTED' WHERE id IN (?, ?)").run(bLong.id, bShort.id);

    const ri1 = db
      .prepare(
        `INSERT INTO rental_items (rental_id, board_id, category_id, period_type, agreed_rate, agreed_late_fee_per_hour, grace_minutes, item_status, handover_at)
         VALUES (?, ?, ?, 'DAILY', 28, 6, 30, 'HANDED_OVER', ?)`,
      )
      .run(rActiveId, bLong.id, bLong.category_id, hoursAgo(3));
    const ri2 = db
      .prepare(
        `INSERT INTO rental_items (rental_id, board_id, category_id, period_type, agreed_rate, agreed_late_fee_per_hour, grace_minutes, item_status, handover_at)
         VALUES (?, ?, ?, 'DAILY', 32, 7, 30, 'HANDED_OVER', ?)`,
      )
      .run(rActiveId, bShort.id, bShort.category_id, hoursAgo(3));

    // Handover inspections for both active items
    const defaultChecklist = JSON.stringify([
      { area: 'Nose & Tip', status: 'GOOD', note: 'Clean' },
      { area: 'Rails (Left & Right)', status: 'GOOD', note: 'No cracks' },
      { area: 'Deck & Wax', status: 'GOOD', note: 'Fresh basecoat' },
      { area: 'Bottom & Stringer', status: 'GOOD', note: 'Smooth' },
      { area: 'Tail & Leash Plug', status: 'GOOD', note: 'Secure' },
      { area: 'Fins & Fin Box', status: 'GOOD', note: 'Tight screws' },
    ]);
    db.prepare(
      `INSERT INTO inspections (rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json, notes, staff_confirmed_at, guest_confirmed_at, guest_ack_name, immutable_locked)
       VALUES (?, ?, ?, 'HANDOVER', 'GOOD', ?, 'Clean handover at counter', ?, ?, 'Liam Henderson', 1)`,
    ).run(rActiveId, Number(ri1.lastInsertRowid), bLong.id, defaultChecklist, hoursAgo(3), hoursAgo(3));
    db.prepare(
      `INSERT INTO inspections (rental_id, rental_item_id, board_id, inspection_type, overall_condition, checklist_json, notes, staff_confirmed_at, guest_confirmed_at, guest_ack_name, immutable_locked)
       VALUES (?, ?, ?, 'HANDOVER', 'GOOD', ?, 'Clean handover at counter', ?, ?, 'Liam Henderson', 1)`,
    ).run(rActiveId, Number(ri2.lastInsertRowid), bShort.id, defaultChecklist, hoursAgo(3), hoursAgo(3));

    db.prepare(
      `INSERT INTO deposits (rental_id, amount, currency, method, status, notes)
       VALUES (?, 170, 'USD', 'CARD', 'HELD', 'Pre-authorized security deposit for 2 boards')`,
    ).run(rActiveId);

    const invActive = db
      .prepare(
        `INSERT INTO invoices (invoice_number, rental_id, customer_id, currency, exchange_rate_lkr_per_usd, rental_subtotal, late_fee_total, damage_total, loyalty_discount, adjustment_total, total_due, amount_paid, deposit_held, deposit_applied, balance_due, status)
         VALUES (?, ?, ?, 'USD', 300, 60, 0, 0, 3, 0, 57, 57, 170, 0, 0, 'PAID')`,
      )
      .run('INV-2026-2001', rActiveId, c1Id);
    db.prepare(
      `INSERT INTO payments (rental_id, invoice_id, amount, currency, method, reference)
       VALUES (?, ?, 57, 'USD', 'CARD', 'POS-88412')`,
    ).run(rActiveId, Number(invActive.lastInsertRowid));

    // Seed 1 completed past rental for Liam so reports & history are populated
    const pastToken = crypto.randomBytes(16).toString('hex');
    const rPast = db
      .prepare(
        `INSERT INTO rentals (rental_code, customer_id, currency, exchange_rate_lkr_per_usd, start_time, expected_return_time, actual_return_time, status, subtotal_amount, discount_amount, late_fee_amount, damage_amount, total_amount, deposit_required, notes, guest_access_token)
         VALUES (?, ?, 'USD', 300, ?, ?, ?, 'COMPLETED', 165, 0, 0, 0, 165, 90, '7-day shortboard quiver rental.', ?)`,
      )
      .run('RNT-2026-1984', c1Id, hoursAgo(220), hoursAgo(52), hoursAgo(53), pastToken);
    const rPastId = Number(rPast.lastInsertRowid);
    const invPast = db
      .prepare(
        `INSERT INTO invoices (invoice_number, rental_id, customer_id, currency, exchange_rate_lkr_per_usd, rental_subtotal, late_fee_total, damage_total, loyalty_discount, adjustment_total, total_due, amount_paid, deposit_held, deposit_applied, balance_due, status, finalized_at)
         VALUES (?, ?, ?, 'USD', 300, 165, 0, 0, 0, 0, 165, 165, 90, 0, 0, 'PAID', ?)`,
      )
      .run('INV-2026-1984', rPastId, c1Id, hoursAgo(53));
    db.prepare(
      `INSERT INTO payments (rental_id, invoice_id, amount, currency, method, reference, paid_at)
       VALUES (?, ?, 165, 'USD', 'CASH', 'COUNTER-CASH', ?)`,
    ).run(rPastId, Number(invPast.lastInsertRowid), hoursAgo(53));
    db.prepare(
      `INSERT INTO loyalty_transactions (loyalty_account_id, rental_id, qualifying_amount_original, currency, exchange_rate_used, qualifying_amount_usd, transaction_type, note)
       VALUES (?, ?, 165, 'USD', 300, 165, 'EARN', 'Completed 7-day rental RNT-2026-1984')`,
    ).run(l1Id, rPastId);
    db.prepare(
      `INSERT INTO loyalty_transactions (loyalty_account_id, rental_id, qualifying_amount_original, currency, exchange_rate_used, qualifying_amount_usd, transaction_type, note)
       VALUES (?, ?, 45, 'USD', 300, 45, 'EARN', 'Prior day session')`,
    ).run(l1Id, null);

    db.prepare(
      `INSERT INTO notifications (channel, recipient_type, event_type, title, message, status)
       VALUES ('IN_APP', 'STAFF', 'REQUEST_CREATED', 'New QR Rental Request', 'Nadia Perera requested 1x Funboards & Mid-Lengths (LKR).', 'UNREAD')`,
    ).run();
  }
}

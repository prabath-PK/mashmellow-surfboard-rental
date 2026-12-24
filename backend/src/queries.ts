import { db } from '@mashmellow/database';
import type {
  ChecklistItem,
  Customer,
  DepositRecord,
  InspectionDamageRecord,
  InspectionPhotoRecord,
  InspectionRecord,
  InvoiceRecord,
  PaymentRecord,
  RentalDetail,
  RentalItemDetail,
  SurfboardCategory,
} from '@mashmellow/shared';

export function getCategoriesWithRatesAndCounts(): SurfboardCategory[] {
  const cats = db.prepare('SELECT * FROM surfboard_categories ORDER BY id ASC').all() as Array<{
    id: number;
    name: string;
    slug: string;
    description: string;
    image_url: string;
    default_deposit_usd: number;
    default_deposit_lkr: number;
    active: number;
  }>;

  return cats.map((c) => {
    const counts = db
      .prepare(
        `SELECT
          COUNT(*) as total_count,
          SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) as available_count
         FROM surfboards WHERE category_id = ?`,
      )
      .get(c.id) as { total_count: number; available_count: number };
    const rates = db.prepare('SELECT * FROM rental_rates WHERE category_id = ? ORDER BY duration_hours ASC').all(c.id) as Array<any>;
    return {
      ...c,
      active: Boolean(c.active),
      total_count: counts.total_count ?? 0,
      available_count: counts.available_count ?? 0,
      rates: rates.map((r) => ({ ...r, active: Boolean(r.active) })),
    };
  });
}

export function getCustomerWithLoyalty(customerId: number): Customer | null {
  const row = db
    .prepare(
      `SELECT c.*, COALESCE(l.lifetime_qualifying_usd, 0) as lifetime_qualifying_usd,
              COALESCE(l.current_tier_name, 'Wave Starter') as current_tier_name,
              COALESCE(l.discount_percent, 0) as discount_percent,
              (SELECT COUNT(*) FROM rentals r WHERE r.customer_id = c.id) as rental_count
       FROM customers c
       LEFT JOIN loyalty_accounts l ON l.customer_id = c.id
       WHERE c.id = ?`,
    )
    .get(customerId) as any;
  if (!row) return null;
  return {
    ...row,
    privacy_consent: Boolean(row.privacy_consent),
  };
}

export function getRentalDetailById(rentalId: number): RentalDetail | null {
  const row = db.prepare('SELECT * FROM rentals WHERE id = ?').get(rentalId) as any;
  if (!row) return null;

  const customer = getCustomerWithLoyalty(row.customer_id);
  if (!customer) return null;

  const itemRows = db
    .prepare(
      `SELECT ri.*, b.board_number, b.brand, b.model, b.length_ft, c.name as category_name
       FROM rental_items ri
       JOIN surfboards b ON ri.board_id = b.id
       JOIN surfboard_categories c ON ri.category_id = c.id
       WHERE ri.rental_id = ?
       ORDER BY ri.id ASC`,
    )
    .all(rentalId) as any[];

  const items: RentalItemDetail[] = itemRows.map((it) => {
    const insRows = db
      .prepare(
        `SELECT i.*, u.name as staff_name, b.board_number
         FROM inspections i
         LEFT JOIN staff_users u ON i.staff_user_id = u.id
         JOIN surfboards b ON i.board_id = b.id
         WHERE i.rental_item_id = ?
         ORDER BY i.id ASC`,
      )
      .all(it.id) as any[];

    const inspections: InspectionRecord[] = insRows.map((ins) => {
      const dmgRows = db
        .prepare(
          `SELECT d.*, dt.name as damage_name
           FROM inspection_damages d
           LEFT JOIN damage_types dt ON d.damage_type_id = dt.id
           WHERE d.inspection_id = ?`,
        )
        .all(ins.id) as any[];

      const photoRows = db
        .prepare('SELECT * FROM inspection_photos WHERE inspection_id = ? ORDER BY id ASC')
        .all(ins.id) as unknown as InspectionPhotoRecord[];

      let checklist: ChecklistItem[] = [];
      try {
        checklist = JSON.parse(ins.checklist_json);
      } catch {
        checklist = [];
      }

      return {
        id: ins.id,
        rental_id: ins.rental_id,
        rental_item_id: ins.rental_item_id,
        board_id: ins.board_id,
        board_number: ins.board_number,
        inspection_type: ins.inspection_type,
        overall_condition: ins.overall_condition,
        checklist,
        notes: ins.notes,
        staff_user_id: ins.staff_user_id,
        staff_name: ins.staff_name ?? 'Counter Staff',
        staff_confirmed_at: ins.staff_confirmed_at,
        guest_confirmed_at: ins.guest_confirmed_at,
        guest_signature_data: ins.guest_signature_data,
        guest_ack_name: ins.guest_ack_name,
        immutable_locked: Boolean(ins.immutable_locked),
        created_at: ins.created_at,
        damages: dmgRows.map(
          (d): InspectionDamageRecord => ({
            ...d,
            is_pre_existing: Boolean(d.is_pre_existing),
            resolved: Boolean(d.resolved),
          }),
        ),
        photos: photoRows,
      };
    });

    return {
      id: it.id,
      rental_id: it.rental_id,
      board_id: it.board_id,
      board_number: it.board_number,
      brand: it.brand,
      model: it.model,
      length_ft: it.length_ft,
      category_id: it.category_id,
      category_name: it.category_name,
      period_type: it.period_type,
      agreed_rate: it.agreed_rate,
      agreed_late_fee_per_hour: it.agreed_late_fee_per_hour,
      grace_minutes: it.grace_minutes,
      item_status: it.item_status,
      handover_at: it.handover_at,
      return_at: it.return_at,
      expected_return_time: it.expected_return_time || row.expected_return_time,
      notes: it.notes,
      inspections,
    };
  });

  const paymentRows = db
    .prepare(
      `SELECT p.*, u.name as recorded_by_name
       FROM payments p
       LEFT JOIN staff_users u ON p.recorded_by = u.id
       WHERE p.rental_id = ?
       ORDER BY p.id DESC`,
    )
    .all(rentalId) as unknown as PaymentRecord[];

  const deposit = db.prepare('SELECT * FROM deposits WHERE rental_id = ?').get(rentalId) as DepositRecord | undefined;
  const invoice = db.prepare('SELECT * FROM invoices WHERE rental_id = ?').get(rentalId) as InvoiceRecord | undefined;
  const adjustments = db
    .prepare('SELECT id, adjustment_type, amount, reason, created_at FROM rental_adjustments WHERE rental_id = ? ORDER BY id DESC')
    .all(rentalId) as any[];

  // Where the booking came from: the guest's own QR check-in, a counter booking
  // saved to the QR Queue by staff, or a straight walk-in at the POS.
  const requestSource = row.request_id
    ? ((db.prepare('SELECT source FROM rental_requests WHERE id = ?').get(row.request_id) as { source?: string } | undefined)
        ?.source ?? 'GUEST_QR')
    : null;
  const source: RentalDetail['source'] =
    requestSource === 'GUEST_QR' ? 'QR' : requestSource === 'STAFF_COUNTER' ? 'COUNTER' : 'WALK_IN';

  return {
    id: row.id,
    rental_code: row.rental_code,
    request_id: row.request_id,
    source,
    customer,
    currency: row.currency,
    exchange_rate_lkr_per_usd: row.exchange_rate_lkr_per_usd,
    start_time: row.start_time,
    expected_return_time: row.expected_return_time,
    actual_return_time: row.actual_return_time,
    status: row.status,
    subtotal_amount: row.subtotal_amount,
    discount_amount: row.discount_amount,
    late_fee_amount: row.late_fee_amount,
    damage_amount: row.damage_amount,
    total_amount: row.total_amount,
    deposit_required: row.deposit_required,
    notes: row.notes,
    guest_access_token: row.guest_access_token,
    created_at: row.created_at,
    items,
    payments: paymentRows,
    deposit: deposit ?? null,
    invoice: invoice ?? null,
    adjustments,
  };
}

export function getRentalDetailByToken(token: string): RentalDetail | null {
  const row = db.prepare('SELECT id FROM rentals WHERE guest_access_token = ?').get(token) as { id: number } | undefined;
  if (!row) return null;
  return getRentalDetailById(row.id);
}

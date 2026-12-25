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
  RentalActivityEntry,
  RentalActivityStep,
  RentalDetail,
  RentalItemDetail,
  SurfboardCategory,
  WhatsAppMessageStatus,
} from '@mashmellow/shared';
import { WHATSAPP_STATUS_LABELS } from '@mashmellow/shared';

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
    activity: getRentalActivity(rentalId),
  };
}

type AuditRow = {
  actor_name: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  created_at: string;
};

function money(amount: unknown, currency: string): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  return `${currency} ${n.toLocaleString('en-US', { maximumFractionDigits: currency === 'LKR' ? 0 : 2 })}`;
}

/**
 * Who did each step of a rental, built from the audit log (which already
 * records the staff member and time for every action) plus the request row
 * for a guest's own QR check-in. Oldest first.
 */
export function getRentalActivity(rentalId: number): RentalActivityEntry[] {
  const rental = db.prepare('SELECT id, request_id, currency FROM rentals WHERE id = ?').get(rentalId) as
    | { id: number; request_id: number | null; currency: string }
    | undefined;
  if (!rental) return [];
  const cur = rental.currency;

  const boardNumber = (id: unknown): string => {
    const row = db.prepare('SELECT board_number FROM surfboards WHERE id = ?').get(Number(id)) as
      | { board_number: string }
      | undefined;
    return row?.board_number ?? '';
  };
  const boardsText = (nums: unknown): string => {
    const list = Array.isArray(nums) ? nums.map(String).filter(Boolean) : [];
    if (!list.length) return '';
    return `${list.length === 1 ? 'Board' : 'Boards'} ${list.join(', ')}`;
  };

  const entries: RentalActivityEntry[] = [];
  const staff = (step: RentalActivityStep, label: string, detail: string, actor: string, at: string) =>
    entries.push({ step, label, detail, actor_name: actor || 'Staff', actor_kind: 'STAFF', channel: 'COUNTER', at });
  const guest = (step: RentalActivityStep, label: string, detail: string, actor: string, at: string) =>
    entries.push({ step, label, detail, actor_name: actor || 'Guest', actor_kind: 'GUEST', channel: 'QR', at });

  // 1. Registration: the guest's own QR check-in, or staff saving it to the QR Queue.
  if (rental.request_id) {
    const reqRow = db
      .prepare(
        `SELECT r.request_code, r.source, r.created_by_name, r.created_at, c.full_name
         FROM rental_requests r JOIN customers c ON c.id = r.customer_id WHERE r.id = ?`,
      )
      .get(rental.request_id) as
      | { request_code: string; source: string; created_by_name: string; created_at: string; full_name: string }
      | undefined;
    if (reqRow) {
      if (reqRow.source === 'STAFF_COUNTER') {
        staff('REGISTERED', 'Guest registered', 'Saved to the QR Queue at the counter', reqRow.created_by_name, reqRow.created_at);
      } else {
        guest('REGISTERED', 'Guest registered', 'Checked in by scanning the QR code', reqRow.full_name, reqRow.created_at);
      }
    }
  }

  // 2. Everything else from the audit log, for this rental and its request,
  //    inspections, payments, deposit and invoice.
  const inspectionIds = (
    db.prepare('SELECT id FROM inspections WHERE rental_id = ?').all(rentalId) as Array<{ id: number }>
  ).map((r) => String(r.id));
  const paymentIds = (
    db.prepare('SELECT id FROM payments WHERE rental_id = ?').all(rentalId) as Array<{ id: number }>
  ).map((r) => String(r.id));
  const invoiceIds = (
    db.prepare('SELECT id FROM invoices WHERE rental_id = ?').all(rentalId) as Array<{ id: number }>
  ).map((r) => String(r.id));

  const clauses: string[] = ["(entity_type IN ('rentals','deposits') AND entity_id = ?)"];
  const params: string[] = [String(rentalId)];
  const addIn = (type: string, ids: string[]) => {
    if (!ids.length) return;
    clauses.push(`(entity_type = '${type}' AND entity_id IN (${ids.map(() => '?').join(',')}))`);
    params.push(...ids);
  };
  if (rental.request_id) addIn('rental_requests', [String(rental.request_id)]);
  addIn('inspections', inspectionIds);
  addIn('payments', paymentIds);
  addIn('invoices', invoiceIds);

  const audits = db
    .prepare(
      `SELECT actor_name, action, entity_type, entity_id, details_json, created_at
       FROM audit_logs WHERE ${clauses.join(' OR ')} ORDER BY id ASC`,
    )
    .all(...params) as AuditRow[];

  for (const a of audits) {
    let d: Record<string, any> = {};
    try {
      d = JSON.parse(a.details_json || '{}');
    } catch {
      d = {};
    }
    const who = a.actor_name;
    switch (a.action) {
      case 'REQUEST_APPROVED_ALLOCATED':
        staff('BOARDS_ASSIGNED', 'Boards assigned', boardsText(d.boardNumbers), who, a.created_at);
        break;
      case 'COUNTER_RENTAL_CREATED': {
        const nums = (
          db
            .prepare(
              `SELECT b.board_number FROM rental_items ri JOIN surfboards b ON b.id = ri.board_id
               WHERE ri.rental_id = ? ORDER BY ri.id ASC`,
            )
            .all(rentalId) as Array<{ board_number: string }>
        ).map((r) => r.board_number);
        // A walk-in is registered and given boards in one go at the POS.
        if (!rental.request_id) staff('REGISTERED', 'Guest registered', 'Walk-in at the POS', who, a.created_at);
        staff('BOARDS_ASSIGNED', 'Boards assigned', boardsText(nums), who, a.created_at);
        break;
      }
      case 'HANDOVER_CONFIRMED':
        staff('HANDED_OVER', 'Board handed over', boardsText([boardNumber(d.boardId)]) + ' · checked', who, a.created_at);
        break;
      case 'QUICK_RELEASE_BOARD':
        staff(
          'HANDED_OVER',
          'Board handed over',
          `${boardsText((Array.isArray(d.boardIds) ? d.boardIds : []).map(boardNumber))} · quick release`,
          who,
          a.created_at,
        );
        break;
      case 'GUEST_HANDOVER_CONFIRMED':
        guest('GUEST_CONFIRMED', 'Guest confirmed handover', 'Signed on the guest pass', who, a.created_at);
        break;
      case 'BOARD_RETURN_INSPECTED': {
        const notes = [boardsText([boardNumber(d.boardId)])];
        if (d.hasDamage) notes.push('damage noted');
        if (Number(d.lateFee) > 0) notes.push(`late fee ${money(d.lateFee, cur)}`);
        staff('COLLECTED', 'Board collected', notes.filter(Boolean).join(' · '), who, a.created_at);
        break;
      }
      case 'GUEST_RETURN_ACKNOWLEDGED':
        guest('GUEST_ACK_RETURN', 'Guest acknowledged return', 'Signed on the guest pass', who, a.created_at);
        break;
      case 'BOARD_EXTENDED':
      case 'RENTAL_EXTENDED':
        staff(
          'EXTENDED',
          'Time extended',
          [d.boardNumber ? `Board ${d.boardNumber}` : 'Whole rental', d.reason].filter(Boolean).join(' · '),
          who,
          a.created_at,
        );
        break;
      case 'BOARD_SWAPPED':
        staff('BOARD_SWAPPED', 'Board swapped', `${d.oldBoard ?? '?'} → ${d.newBoard ?? '?'}`, who, a.created_at);
        break;
      case 'BOARDS_ADDED_TO_RENTAL':
        staff('BOARDS_ADDED', 'Boards added', boardsText(d.addedBoards), who, a.created_at);
        break;
      case 'RENTAL_ADJUSTMENT_ADDED':
        staff(
          'ADJUSTMENT',
          'Price adjusted',
          [String(d.adjustmentType ?? '').replace(/_/g, ' ').toLowerCase(), money(d.amount, cur), d.reason]
            .filter(Boolean)
            .join(' · '),
          who,
          a.created_at,
        );
        break;
      case 'PAYMENT_RECORDED':
        staff('PAYMENT', 'Payment taken', [money(d.payAmt, cur), d.method].filter(Boolean).join(' · '), who, a.created_at);
        break;
      case 'INVOICE_FINALIZED':
        staff('INVOICE', 'Invoice finalized', String(d.invoiceNumber ?? ''), who, a.created_at);
        break;
      default:
        if (a.action.startsWith('DEPOSIT_')) {
          const kinds: Record<string, string> = { COLLECT: 'collected', REFUND: 'refunded', FORFEIT: 'kept (forfeited)' };
          const raw = a.action.slice('DEPOSIT_'.length);
          const kind = kinds[raw] ?? raw.toLowerCase().replace(/_/g, ' ');
          staff('DEPOSIT', `Deposit ${kind}`, money(d.amount, cur), who, a.created_at);
        }
    }
  }

  // 3. Invoices sent through WhatsApp.
  if (invoiceIds.length) {
    const sent = db
      .prepare(
        `SELECT sent_by_name, status, created_at FROM whatsapp_messages
         WHERE rental_id = ? ORDER BY id ASC`,
      )
      .all(rentalId) as Array<{ sent_by_name: string; status: string; created_at: string }>;
    for (const m of sent) {
      staff('WHATSAPP', 'Invoice sent on WhatsApp', WHATSAPP_STATUS_LABELS[m.status as WhatsAppMessageStatus] ?? m.status, m.sent_by_name, m.created_at);
    }
  }

  // Oldest first; the sort is stable, so same-second steps keep their order.
  return entries.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}

export function getRentalDetailByToken(token: string): RentalDetail | null {
  const row = db.prepare('SELECT id FROM rentals WHERE guest_access_token = ?').get(token) as { id: number } | undefined;
  if (!row) return null;
  const rental = getRentalDetailById(row.id);
  if (!rental) return null;
  // The guest pass does not show staff names.
  const { activity: _staffOnly, ...forGuest } = rental;
  return forGuest;
}

import type { WhatsAppConsent } from './whatsapp.ts';

export type Currency = 'USD' | 'LKR';
/** Rental period. 'CUSTOM' is the Half-day period; see periods.ts for names and order. */
export type PeriodType = 'HOURLY' | 'DAILY' | 'WEEKLY' | 'CUSTOM';
export * from './periods.ts';
export * from './permissions.ts';
export * from './countries.ts';
export * from './phone.ts';
export * from './whatsapp.ts';
export type BoardStatus = 'AVAILABLE' | 'RESERVED' | 'RENTED' | 'MAINTENANCE' | 'RETIRED';
export type RequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CONVERTED';
export type RentalStatus = 'ALLOCATED' | 'ACTIVE' | 'PARTIAL_RETURN' | 'COMPLETED' | 'CANCELLED';
export type RentalItemStatus = 'ALLOCATED' | 'HANDED_OVER' | 'RETURNED' | 'DAMAGED_HOLD';
export type InspectionType = 'HANDOVER' | 'RETURN';
export type DamageSeverity = 'MINOR' | 'MODERATE' | 'MAJOR';
export type PaymentMethod = 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'ONLINE';
export type DepositStatus = 'HELD' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'FORFEITED';
export type InvoiceStatus = 'DRAFT' | 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
export type StaffRoleName = 'OWNER' | 'MANAGER' | 'STAFF';

export interface StaffUserPublic {
  id: number;
  name: string;
  email: string;
  role: StaffRoleName;
  permissions: string[];
  active: boolean;
  has_pin?: boolean;
}

/** A phone a staff member set up for fingerprint / face sign-in. */
export interface StaffPasskeyRecord {
  id: number;
  staff_user_id: number;
  device_label: string;
  /** The web address (domain) it works on; a passkey only works on its own site. */
  rp_id: string;
  created_at: string;
  last_used_at: string | null;
}

export interface StaffRoleRecord {
  id: number;
  name: StaffRoleName;
  permissions: string[];
}

export type ThemeMode = 'light' | 'dark';

export interface ThemeConfig {
  mode: ThemeMode;
}

export interface ShopProfile {
  shop_name: string;
  tagline?: string;
  location_name: string;
  phone_whatsapp: string;
  business_email?: string;
  website?: string;
  tax_id?: string;
  default_currency: Currency;
  default_country_code: string;
  terms_version: string;
  terms_text: string;
  invoice_footer?: string;
}

export interface WhatsappConfig {
  enabled: boolean;
  auto_send_confirmation: boolean;
  auto_send_handover: boolean;
  auto_send_invoice: boolean;
}

export interface SurfboardCategory {
  id: number;
  name: string;
  slug: string;
  description: string;
  image_url: string;
  default_deposit_usd: number;
  default_deposit_lkr: number;
  active: boolean;
  available_count?: number;
  total_count?: number;
  rates?: RentalRate[];
}

export interface RentalRate {
  id: number;
  category_id: number;
  period_type: PeriodType;
  duration_hours: number;
  price_usd: number;
  price_lkr: number;
  late_fee_per_hour_usd: number;
  late_fee_per_hour_lkr: number;
  grace_minutes: number;
  active: boolean;
}

export interface Surfboard {
  id: number;
  board_number: string;
  category_id: number;
  category_name?: string;
  brand: string;
  model: string;
  length_ft: string;
  volume_liters: number;
  fin_setup: string;
  color: string;
  condition_notes: string;
  status: BoardStatus;
  photo_url: string;
  accessories?: BoardAccessory[];
}

export interface BoardAccessory {
  id: number;
  board_id: number;
  name: string;
  serial_or_code: string;
  condition: string;
  included_by_default: boolean;
}

export interface Customer {
  id: number;
  first_name?: string;
  last_name?: string;
  full_name: string;
  whatsapp_raw: string;
  whatsapp_e164: string;
  email: string;
  nationality: string;
  hotel_or_stay?: string;
  passport_or_id: string;
  id_photo_path: string;
  privacy_consent: boolean;
  /** Whether the guest agreed to receive WhatsApp messages from the business. */
  whatsapp_consent?: WhatsAppConsent;
  whatsapp_consent_at?: string | null;
  /** How consent was given or withdrawn, e.g. GUEST_CHECKIN, POS, STAFF_CONFIRMED, WHATSAPP_REPLY. */
  whatsapp_consent_source?: string;
  whatsapp_consent_by?: string;
  created_at: string;
  lifetime_qualifying_usd?: number;
  current_tier_name?: string;
  discount_percent?: number;
  rental_count?: number;
}

export interface DamageType {
  id: number;
  name: string;
  severity: DamageSeverity;
  default_fee_usd: number;
  default_fee_lkr: number;
  description: string;
  active: boolean;
}

export interface LoyaltyTier {
  name: string;
  min_usd: number;
  discount_percent: number;
}

export interface RentalRequestItemInput {
  category_id: number;
  category_name?: string;
  quantity: number;
  /** Boards picked at the counter when staff saved the request to the QR Queue. */
  preferred_board_ids?: number[];
}

export interface RentalRequestRecord {
  id: number;
  request_code: string;
  customer_id: number;
  customer_name: string;
  customer_whatsapp: string;
  customer_email: string;
  customer_nationality: string;
  customer_hotel_or_stay?: string;
  customer_passport_or_id?: string;
  customer_has_id_photo?: boolean;
  customer_loyalty_tier: string;
  customer_discount_percent: number;
  requested_start: string;
  requested_end: string;
  period_type: PeriodType;
  currency: Currency;
  items: RentalRequestItemInput[];
  terms_accepted: boolean;
  notes: string;
  status: RequestStatus;
  created_at: string;
  /** GUEST_QR: the guest's own check-in. STAFF_COUNTER: saved by staff at the POS. */
  source?: 'GUEST_QR' | 'STAFF_COUNTER';
  created_by_name?: string;
}

export interface ChecklistItem {
  area: string;
  status: 'GOOD' | 'MINOR_WEAR' | 'DAMAGED';
  note: string;
}

export interface InspectionDamageRecord {
  id: number;
  inspection_id: number;
  damage_type_id: number | null;
  damage_name?: string;
  zone: string;
  severity: DamageSeverity;
  description: string;
  is_pre_existing: boolean;
  assessed_fee: number;
  currency: Currency;
  resolved: boolean;
}

export interface InspectionPhotoRecord {
  id: number;
  inspection_id: number;
  file_path: string;
  caption: string;
  uploaded_at: string;
}

export interface InspectionRecord {
  id: number;
  rental_id: number;
  rental_item_id: number;
  board_id: number;
  board_number?: string;
  inspection_type: InspectionType;
  overall_condition: string;
  checklist: ChecklistItem[];
  notes: string;
  staff_user_id: number | null;
  staff_name?: string;
  staff_confirmed_at: string | null;
  guest_confirmed_at: string | null;
  guest_signature_data: string | null;
  guest_ack_name: string | null;
  immutable_locked: boolean;
  created_at: string;
  damages: InspectionDamageRecord[];
  photos: InspectionPhotoRecord[];
}

export interface RentalItemDetail {
  id: number;
  rental_id: number;
  board_id: number;
  board_number: string;
  brand: string;
  model: string;
  length_ft: string;
  category_id: number;
  category_name: string;
  period_type: PeriodType;
  agreed_rate: number;
  agreed_late_fee_per_hour: number;
  grace_minutes: number;
  item_status: RentalItemStatus;
  handover_at: string | null;
  return_at: string | null;
  expected_return_time?: string | null;
  notes: string;
  inspections: InspectionRecord[];
}

export interface PaymentRecord {
  id: number;
  rental_id: number;
  invoice_id: number | null;
  amount: number;
  currency: Currency;
  method: PaymentMethod;
  reference: string;
  recorded_by_name?: string;
  paid_at: string;
}

export interface DepositRecord {
  id: number;
  rental_id: number;
  amount: number;
  currency: Currency;
  method: PaymentMethod;
  status: DepositStatus;
  refunded_amount: number;
  notes: string;
  created_at: string;
}

export interface InvoiceRecord {
  id: number;
  invoice_number: string;
  rental_id: number;
  customer_id: number;
  currency: Currency;
  exchange_rate_lkr_per_usd: number;
  rental_subtotal: number;
  late_fee_total: number;
  damage_total: number;
  loyalty_discount: number;
  adjustment_total: number;
  total_due: number;
  amount_paid: number;
  deposit_held: number;
  deposit_applied: number;
  balance_due: number;
  status: InvoiceStatus;
  issued_at: string;
  finalized_at: string | null;
}

export interface RentalDetail {
  id: number;
  rental_code: string;
  request_id: number | null;
  /** QR: guest's own QR check-in. COUNTER: saved to the QR Queue by staff. WALK_IN: straight from the POS. */
  source?: 'QR' | 'COUNTER' | 'WALK_IN';
  customer: Customer;
  currency: Currency;
  exchange_rate_lkr_per_usd: number;
  start_time: string;
  expected_return_time: string;
  actual_return_time: string | null;
  status: RentalStatus;
  subtotal_amount: number;
  discount_amount: number;
  late_fee_amount: number;
  damage_amount: number;
  total_amount: number;
  deposit_required: number;
  notes: string;
  guest_access_token: string;
  created_at: string;
  items: RentalItemDetail[];
  payments: PaymentRecord[];
  deposit: DepositRecord | null;
  invoice: InvoiceRecord | null;
  adjustments: Array<{
    id: number;
    adjustment_type: string;
    amount: number;
    reason: string;
    created_at: string;
  }>;
  /** Who did each step, oldest first. Staff screens only: left out of the guest pass. */
  activity?: RentalActivityEntry[];
}

/** The main steps of a rental, plus the other things staff can do to it. */
export type RentalActivityStep =
  | 'REGISTERED'
  | 'BOARDS_ASSIGNED'
  | 'HANDED_OVER'
  | 'GUEST_CONFIRMED'
  | 'COLLECTED'
  | 'GUEST_ACK_RETURN'
  | 'EXTENDED'
  | 'BOARD_SWAPPED'
  | 'BOARDS_ADDED'
  | 'ADJUSTMENT'
  | 'PAYMENT'
  | 'DEPOSIT'
  | 'INVOICE'
  | 'WHATSAPP';

export interface RentalActivityEntry {
  step: RentalActivityStep;
  /** Short heading, e.g. "Boards assigned". */
  label: string;
  /** Extra facts, e.g. "Boards 04, 12". */
  detail: string;
  /** Staff member's name, or the guest's name when the guest did it on their phone. */
  actor_name: string;
  actor_kind: 'STAFF' | 'GUEST';
  /** QR: done by the guest through the QR check-in or guest pass. COUNTER: done by staff. */
  channel: 'QR' | 'COUNTER';
  /** SQLite UTC time, "YYYY-MM-DD HH:MM:SS". */
  at: string;
}

export interface DailySummaryResponse {
  date: string;
  serverToday: string;
  isToday: boolean;
  /** Current LKR per USD. */
  exchangeRate: number;
  kpis: {
    boardsOut: number;
    boardsAllocated: number;
    boardsReturned: number;
    lateBoards: number;
    returnedLateCount: number;
    damagedBoards: number;
    damageIncidents: number;
    damageFeeUsdEq: number;
    damageHoldNow: number;
    qrWaitingNow: number;
    qrReceivedOnDate: number;
    qrWaitingFromDate: number;
    qrApprovedOnDate: number;
    qrRejectedOnDate: number;
    rentalsCreated: number;
    extensionsCount: number;
    revenueUsd: number;
    revenueLkr: number;
    revenueUsdEq: number;
    paymentCount: number;
    maintenanceNow: number;
    availableNow: number;
    rentedNow: number;
    totalBoards: number;
  };
  boardsOutList: Array<{
    rental_item_id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    board_number: string;
    category_name: string;
    item_status: RentalItemStatus;
    handover_at: string;
    expected_return_time: string;
  }>;
  lateBoardsList: Array<{
    rental_item_id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    customer_whatsapp: string;
    board_number: string;
    category_name: string;
    expected_return_time: string;
    handover_at: string | null;
    hours_late: number;
    currency: Currency;
  }>;
  damagedList: Array<{
    id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    board_number: string;
    damage_name: string;
    zone: string;
    severity: DamageSeverity;
    description: string;
    assessed_fee: number;
    currency: Currency;
    resolved: boolean;
    created_at: string;
    /** LKR per USD locked on the rental. */
    fx_rate: number;
  }>;
  qrWaitingList: Array<{
    id: number;
    request_code: string;
    customer_name: string;
    customer_whatsapp: string;
    period_type: PeriodType;
    currency: Currency;
    status: RequestStatus;
    requested_start: string;
    requested_end: string;
    created_at: string;
    items_summary: string;
  }>;
  qrOnDateList: Array<{
    id: number;
    request_code: string;
    customer_name: string;
    customer_whatsapp: string;
    period_type: PeriodType;
    currency: Currency;
    status: RequestStatus;
    requested_start: string;
    requested_end: string;
    created_at: string;
    items_summary: string;
  }>;
  returnsList: Array<{
    rental_item_id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    board_number: string;
    category_name: string;
    item_status: RentalItemStatus;
    return_at: string;
    expected_return_time: string;
    was_late: boolean;
  }>;
  paymentsList: Array<{
    id: number;
    rental_id: number;
    rental_code: string;
    customer_name: string;
    amount: number;
    currency: Currency;
    method: PaymentMethod;
    reference: string;
    paid_at: string;
    /** LKR per USD locked on the rental. */
    fx_rate: number;
  }>;
  activityFeed: Array<{
    id: string;
    type: 'HANDOVER' | 'RETURN' | 'DAMAGE' | 'QR_REQUEST' | 'PAYMENT' | 'EXTENSION';
    timestamp: string;
    title: string;
    subtitle: string;
    rental_id?: number;
    request_id?: number;
    severity?: DamageSeverity;
    amount_label?: string;
  }>;
}

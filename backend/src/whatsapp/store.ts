// Database access for WhatsApp messages, consent and settings.
import { db } from '@mashmellow/database';
import type { WhatsAppConsent, WhatsAppMessageRecord, WhatsAppMessageStatus } from '@mashmellow/shared';
import { getSetting, logAudit } from '../utils.ts';

/** Single-business app today; kept on every row so the tables can be shared later. */
export const BUSINESS_ID = 1;

export function nowSql(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function unixToSql(ts: number | null): string {
  return ts ? new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 19) : nowSql();
}

/** +94771234567 -> +9477*****67, for logs. */
export function maskNumber(e164: string): string {
  return e164.length > 6 ? `${e164.slice(0, 5)}${'*'.repeat(Math.max(0, e164.length - 7))}${e164.slice(-2)}` : '***';
}

export function saveSetting(key: string, value: unknown, updatedBy: number | null = null): void {
  db.prepare(
    `INSERT INTO system_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = datetime('now')`,
  ).run(key, JSON.stringify(value), updatedBy && updatedBy > 0 ? updatedBy : null);
}

export function patchSetting<T extends object>(key: string, patch: Partial<T>): void {
  saveSetting(key, { ...getSetting<T>(key, {} as T), ...patch });
}

export interface MessageRow {
  id: number;
  business_id: number;
  rental_id: number | null;
  invoice_id: number | null;
  customer_id: number | null;
  message_type: string;
  recipient_e164: string;
  template_name: string;
  template_language: string;
  document_filename: string;
  document_sha256: string;
  document_path: string | null;
  meta_media_id: string | null;
  meta_message_id: string | null;
  request_key: string | null;
  status: WhatsAppMessageStatus;
  error_code: string | null;
  error_message: string | null;
  sent_by: number | null;
  sent_by_name: string;
  created_at: string;
  updated_at: string;
  accepted_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  failed_at: string | null;
}

/** Safe view for the browser: no file paths or media IDs. */
export function toRecord(row: MessageRow): WhatsAppMessageRecord {
  return {
    id: row.id,
    business_id: row.business_id,
    rental_id: row.rental_id,
    invoice_id: row.invoice_id,
    customer_id: row.customer_id,
    message_type: row.message_type,
    recipient_e164: row.recipient_e164,
    template_name: row.template_name,
    template_language: row.template_language,
    document_filename: row.document_filename,
    document_sha256: row.document_sha256,
    document_available: Boolean(row.document_path),
    meta_message_id: row.meta_message_id,
    status: row.status,
    error_code: row.error_code,
    error_message: row.error_message,
    sent_by: row.sent_by,
    sent_by_name: row.sent_by_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
    accepted_at: row.accepted_at,
    sent_at: row.sent_at,
    delivered_at: row.delivered_at,
    read_at: row.read_at,
    failed_at: row.failed_at,
  };
}

export function getMessage(id: number): MessageRow | undefined {
  return db.prepare('SELECT * FROM whatsapp_messages WHERE id = ?').get(id) as MessageRow | undefined;
}

export function listInvoiceMessages(invoiceId: number): WhatsAppMessageRecord[] {
  const rows = db
    .prepare('SELECT * FROM whatsapp_messages WHERE invoice_id = ? AND business_id = ? ORDER BY id DESC LIMIT 50')
    .all(invoiceId, BUSINESS_ID) as unknown as MessageRow[];
  return rows.map(toRecord);
}

export function setMessageOutcome(
  id: number,
  status: 'FAILED' | 'UNKNOWN',
  errorCode: string,
  errorMessage: string,
): void {
  db.prepare(
    `UPDATE whatsapp_messages
     SET status = ?, error_code = ?, error_message = ?, failed_at = CASE WHEN ? = 'FAILED' THEN datetime('now') ELSE failed_at END,
         updated_at = datetime('now')
     WHERE id = ? AND status IN ('PENDING','UNKNOWN')`,
  ).run(status, errorCode, errorMessage.slice(0, 500), status, id);
}

export interface ConsentChange {
  customerId: number;
  consent: WhatsAppConsent;
  source: string;
  byName: string;
  actorId: number | null;
  ip?: string;
}

export function setCustomerConsent(c: ConsentChange): void {
  db.prepare(
    `UPDATE customers
     SET whatsapp_consent = ?, whatsapp_consent_at = datetime('now'), whatsapp_consent_source = ?, whatsapp_consent_by = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  ).run(c.consent, c.source.slice(0, 40), c.byName.slice(0, 120), c.customerId);
  logAudit(
    c.actorId,
    c.byName || 'System',
    c.consent === 'OPTED_OUT' ? 'WHATSAPP_OPTED_OUT' : 'WHATSAPP_OPTED_IN',
    'customers',
    c.customerId,
    { source: c.source },
    c.ip ?? '',
  );
}

/** At sign-up a ticked box records consent; an unticked one changes nothing. */
export function recordSignupConsent(customerId: number, optedIn: unknown, source: string, byName: string, actorId: number | null): void {
  if (optedIn !== true) return;
  setCustomerConsent({ customerId, consent: 'OPTED_IN', source, byName, actorId });
}

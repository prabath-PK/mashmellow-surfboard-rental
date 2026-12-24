// Applies Meta's webhook events: message status updates and guest replies
// (STOP / START). Each event is stored once by a unique key, so Meta's
// retries and duplicates change nothing. Statuses only ever move forward.
import { db } from '@mashmellow/database';
import type { WhatsAppMessageStatus } from '@mashmellow/shared';
import { broadcastEvent } from '../ws.ts';
import { describeMetaError, detectConsentKeyword, type ParsedWebhook, type StatusUpdate } from './cloud/index.ts';
import { BUSINESS_ID, getMessage, maskNumber, patchSetting, setCustomerConsent, unixToSql, type MessageRow } from './store.ts';

const RANK: Record<WhatsAppMessageStatus, number> = {
  PENDING: 0,
  UNKNOWN: 0,
  ACCEPTED: 1,
  SENT: 2,
  DELIVERED: 3,
  READ: 4,
  FAILED: -1,
};

const FROM_META: Record<string, WhatsAppMessageStatus> = {
  sent: 'SENT',
  delivered: 'DELIVERED',
  read: 'READ',
  failed: 'FAILED',
};

/** The status after an update, or null to keep the current one. */
export function nextStatus(current: WhatsAppMessageStatus, incoming: WhatsAppMessageStatus): WhatsAppMessageStatus | null {
  if (current === 'FAILED') return null; // final
  if (incoming === 'FAILED') return RANK[current] >= RANK.DELIVERED ? null : 'FAILED';
  return RANK[incoming] > RANK[current] ? incoming : null;
}

export interface WebhookSummary {
  statuses: number;
  messages: number;
  duplicates: number;
  unmatched: number;
  optOuts: number;
  optIns: number;
}

function storeEvent(key: string, type: string, metaMessageId: string | null, status: string | null, payload: unknown): number | null {
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO whatsapp_webhook_events (business_id, event_key, event_type, meta_message_id, status, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(BUSINESS_ID, key, type, metaMessageId, status, JSON.stringify(payload).slice(0, 20_000));
  return res.changes > 0 ? Number(res.lastInsertRowid) : null;
}

function findMessage(s: StatusUpdate): MessageRow | undefined {
  const byWamid = db.prepare('SELECT * FROM whatsapp_messages WHERE meta_message_id = ?').get(s.messageId) as MessageRow | undefined;
  if (byWamid) return byWamid;
  // A send that timed out has no message ID yet; our callback data names the row.
  const m = /^wamsg:(\d+)$/.exec(s.bizOpaqueCallbackData ?? '');
  if (!m) return undefined;
  const row = getMessage(Number(m[1]));
  if (!row || (row.meta_message_id && row.meta_message_id !== s.messageId)) return undefined;
  db.prepare("UPDATE whatsapp_messages SET meta_message_id = ?, updated_at = datetime('now') WHERE id = ?").run(s.messageId, row.id);
  return { ...row, meta_message_id: s.messageId };
}

function applyStatus(row: MessageRow, s: StatusUpdate): boolean {
  const incoming = FROM_META[s.status];
  if (!incoming) return false; // e.g. "deleted" or "warning": nothing to do
  const at = unixToSql(s.timestamp);
  const target = nextStatus(row.status, incoming);

  // Fill in any missing timestamp even when events arrive out of order.
  const sets: string[] = [];
  const args: Array<string | number> = [];
  const fill = (col: string) => {
    sets.push(`${col} = COALESCE(${col}, ?)`);
    args.push(at);
  };
  if (incoming === 'FAILED') {
    if (!target) return false;
    fill('failed_at');
    const e = s.errors[0];
    sets.push('error_code = ?', 'error_message = ?');
    args.push(e?.code !== undefined ? String(e.code) : 'FAILED', describeMetaError(e?.code, e?.details || e?.message || e?.title || ''));
  } else {
    fill('sent_at');
    if (incoming === 'DELIVERED' || incoming === 'READ') fill('delivered_at');
    if (incoming === 'READ') fill('read_at');
    // A confirmed delivery clears an earlier "unconfirmed" note.
    if (target && (row.status === 'UNKNOWN' || row.status === 'PENDING')) sets.push('error_code = NULL', 'error_message = NULL');
  }
  if (target) {
    sets.push('status = ?');
    args.push(target);
  }
  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE whatsapp_messages SET ${sets.join(', ')} WHERE id = ?`).run(...args, row.id);
  return Boolean(target);
}

export function processWebhook(parsed: ParsedWebhook, expectedPhoneNumberId: string): WebhookSummary {
  const summary: WebhookSummary = { statuses: 0, messages: 0, duplicates: 0, unmatched: 0, optOuts: 0, optIns: 0 };
  const touchedInvoices = new Set<number>();

  for (const s of parsed.statuses) {
    if (expectedPhoneNumberId && s.phoneNumberId && s.phoneNumberId !== expectedPhoneNumberId) continue;
    const eventId = storeEvent(`status:${s.messageId}:${s.status}`, 'status', s.messageId, s.status, s);
    if (eventId === null) {
      summary.duplicates++;
      continue;
    }
    summary.statuses++;
    const row = findMessage(s);
    if (!row) {
      summary.unmatched++;
      continue;
    }
    db.prepare('UPDATE whatsapp_webhook_events SET matched_message_id = ? WHERE id = ?').run(row.id, eventId);
    if (applyStatus(row, s) && row.invoice_id) touchedInvoices.add(row.invoice_id);
  }

  for (const m of parsed.messages) {
    if (expectedPhoneNumberId && m.phoneNumberId && m.phoneNumberId !== expectedPhoneNumberId) continue;
    // Only the keyword is kept, not the guest's message text.
    const keyword = detectConsentKeyword(m.text);
    const eventId = storeEvent(`message:${m.messageId}`, 'message', m.messageId, keyword, {
      from: maskNumber(`+${m.from}`),
      type: m.type,
      keyword,
    });
    if (eventId === null) {
      summary.duplicates++;
      continue;
    }
    summary.messages++;
    if (!keyword) continue;
    const customer = db
      .prepare('SELECT id, whatsapp_consent FROM customers WHERE whatsapp_e164 = ?')
      .get(`+${m.from.replace(/\D/g, '')}`) as { id: number; whatsapp_consent: string } | undefined;
    if (!customer) continue;
    const consent = keyword === 'OPT_OUT' ? 'OPTED_OUT' : 'OPTED_IN';
    if (customer.whatsapp_consent === consent) continue;
    setCustomerConsent({ customerId: customer.id, consent, source: 'WHATSAPP_REPLY', byName: 'Guest (WhatsApp reply)', actorId: null });
    if (keyword === 'OPT_OUT') summary.optOuts++;
    else summary.optIns++;
    console.info(`[whatsapp] customer #${customer.id} ${consent === 'OPTED_OUT' ? 'opted out' : 'opted back in'} by WhatsApp reply`);
  }

  patchSetting('whatsapp_webhook_state', { lastReceivedAt: new Date().toISOString() });
  for (const invoiceId of touchedInvoices) broadcastEvent('whatsapp:updated', { invoiceId });
  if (summary.optOuts || summary.optIns) broadcastEvent('rental:updated', {});
  return summary;
}

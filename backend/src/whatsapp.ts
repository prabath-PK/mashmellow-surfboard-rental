import { db } from '@mashmellow/database';
import { broadcastEvent } from './ws.ts';

// Prepares a wa.me link for staff to send a short message from their own
// WhatsApp (reminders, confirmations). Invoices go through the Cloud API
// instead (see ./whatsapp/invoiceSender.ts): free-text messages cannot be
// sent from the business number unless the guest wrote in the last 24 hours,
// so this helper never calls the API.

export interface WhatsAppSendResult {
  mode: 'MANUAL_LINK';
  delivered: false;
  waLink: string;
  message: string;
}

export function buildWaMeLink(whatsappE164: string, message: string): string {
  const digits = whatsappE164.replace(/[^\d]/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export async function sendOrPrepareWhatsApp(params: {
  customerId: number;
  whatsappE164: string;
  eventType: string;
  title: string;
  message: string;
  payload?: Record<string, unknown>;
}): Promise<WhatsAppSendResult> {
  const waLink = buildWaMeLink(params.whatsappE164, params.message);
  db.prepare(
    `INSERT INTO notifications (channel, recipient_type, recipient_id, event_type, title, message, payload_json, status)
     VALUES ('WHATSAPP', 'CUSTOMER', ?, ?, ?, ?, ?, 'SENT')`,
  ).run(
    params.customerId,
    params.eventType,
    params.title,
    params.message,
    JSON.stringify({ ...(params.payload ?? {}), waLink, mode: 'MANUAL_LINK' }),
  );
  broadcastEvent('notification:created', { eventType: params.eventType, title: params.title });
  return { mode: 'MANUAL_LINK', delivered: false, waLink, message: params.message };
}

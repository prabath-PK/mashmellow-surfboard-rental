import { db } from '@mashmellow/database';
import { broadcastEvent } from './ws.ts';

export interface WhatsAppSendResult {
  mode: 'CLOUD_API' | 'MANUAL_LINK';
  delivered: boolean;
  waLink: string;
  message: string;
  error?: string;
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
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();

  if (accessToken && phoneNumberId) {
    try {
      const toDigits = params.whatsappE164.replace(/[^\d]/g, '');
      const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: toDigits,
          type: 'text',
          text: { body: params.message },
        }),
      });
      const delivered = resp.ok;
      db.prepare(
        `INSERT INTO notifications (channel, recipient_type, recipient_id, event_type, title, message, payload_json, status)
         VALUES ('WHATSAPP', 'CUSTOMER', ?, ?, ?, ?, ?, ?)`,
      ).run(
        params.customerId,
        params.eventType,
        params.title,
        params.message,
        JSON.stringify({ ...(params.payload ?? {}), waLink, mode: 'CLOUD_API' }),
        delivered ? 'SENT' : 'FAILED',
      );
      broadcastEvent('notification:created', { eventType: params.eventType, title: params.title });
      return {
        mode: 'CLOUD_API',
        delivered,
        waLink,
        message: params.message,
        error: delivered ? undefined : `WhatsApp API returned HTTP ${resp.status}`,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Network error';
      db.prepare(
        `INSERT INTO notifications (channel, recipient_type, recipient_id, event_type, title, message, payload_json, status)
         VALUES ('WHATSAPP', 'CUSTOMER', ?, ?, ?, ?, ?, 'FAILED')`,
      ).run(
        params.customerId,
        params.eventType,
        params.title,
        params.message,
        JSON.stringify({ ...(params.payload ?? {}), waLink, error: errMsg }),
      );
      return { mode: 'MANUAL_LINK', delivered: false, waLink, message: params.message, error: errMsg };
    }
  }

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

  return {
    mode: 'MANUAL_LINK',
    delivered: false,
    waLink,
    message: params.message,
  };
}

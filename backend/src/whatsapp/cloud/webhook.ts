// Meta webhook helpers: the subscription handshake, signature check and a
// tidy view of the payload. Reusable; no app imports.
import crypto from 'node:crypto';

/** GET handshake: returns the challenge to echo back, or null to refuse. */
export function verifySubscription(
  query: Record<string, unknown>,
  expectedToken: string,
): string | null {
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string' || !expectedToken) return null;
  const a = Buffer.from(token);
  const b = Buffer.from(expectedToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  // Meta sends a numeric challenge; refuse anything else rather than echo it.
  return /^[A-Za-z0-9_-]{1,128}$/.test(challenge) ? challenge : null;
}

/** Checks X-Hub-Signature-256 ("sha256=<hex>") over the exact raw request body. */
export function verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!appSecret || !header || !header.startsWith('sha256=')) return false;
  const given = header.slice('sha256='.length).trim();
  if (!/^[a-f0-9]{64}$/i.test(given)) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(given.toLowerCase(), 'hex'), Buffer.from(expected, 'hex'));
}

export interface StatusUpdate {
  messageId: string;
  status: string; // sent | delivered | read | failed
  timestamp: number | null; // unix seconds
  recipientId: string | null;
  bizOpaqueCallbackData: string | null;
  errors: Array<{ code?: number; title?: string; message?: string; details?: string }>;
  phoneNumberId: string | null;
}

export interface InboundMessage {
  messageId: string;
  from: string;
  timestamp: number | null;
  type: string;
  /** Text the guest sent or the button they tapped, when there is one. */
  text: string;
  phoneNumberId: string | null;
}

export interface ParsedWebhook {
  statuses: StatusUpdate[];
  messages: InboundMessage[];
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Pulls status updates and incoming messages out of a webhook body; ignores anything else. */
export function parseWebhook(body: unknown): ParsedWebhook {
  const out: ParsedWebhook = { statuses: [], messages: [] };
  const entries = (body as { entry?: unknown[] } | null)?.entry;
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const c = change as { field?: string; value?: Record<string, unknown> };
      if (c?.field !== 'messages' || !c.value) continue;
      const phoneNumberId = String((c.value.metadata as { phone_number_id?: string } | undefined)?.phone_number_id ?? '') || null;

      for (const s of (Array.isArray(c.value.statuses) ? c.value.statuses : []) as Array<Record<string, unknown>>) {
        if (typeof s?.id !== 'string' || typeof s?.status !== 'string') continue;
        out.statuses.push({
          messageId: s.id,
          status: s.status.toLowerCase(),
          timestamp: num(s.timestamp),
          recipientId: typeof s.recipient_id === 'string' ? s.recipient_id : null,
          bizOpaqueCallbackData: typeof s.biz_opaque_callback_data === 'string' ? s.biz_opaque_callback_data : null,
          errors: (Array.isArray(s.errors) ? s.errors : []).map((e: Record<string, unknown>) => ({
            code: typeof e?.code === 'number' ? e.code : undefined,
            title: typeof e?.title === 'string' ? e.title : undefined,
            message: typeof e?.message === 'string' ? e.message : undefined,
            details:
              typeof (e?.error_data as { details?: unknown } | undefined)?.details === 'string'
                ? String((e.error_data as { details: string }).details)
                : undefined,
          })),
          phoneNumberId,
        });
      }

      for (const m of (Array.isArray(c.value.messages) ? c.value.messages : []) as Array<Record<string, unknown>>) {
        if (typeof m?.id !== 'string' || typeof m?.from !== 'string') continue;
        const type = String(m.type ?? '');
        let text = '';
        if (type === 'text') text = String((m.text as { body?: string } | undefined)?.body ?? '');
        else if (type === 'button') text = String((m.button as { text?: string } | undefined)?.text ?? '');
        else if (type === 'interactive') {
          const i = m.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } } | undefined;
          text = String(i?.button_reply?.title ?? i?.list_reply?.title ?? '');
        }
        out.messages.push({ messageId: m.id, from: m.from, timestamp: num(m.timestamp), type, text, phoneNumberId });
      }
    }
  }
  return out;
}

// Only standard opt-out words: "cancel" or "end" could easily be about a booking.
const OPT_OUT_WORDS = new Set(['STOP', 'STOP ALL', 'UNSUBSCRIBE', 'OPT OUT', 'OPTOUT', 'STOP PROMOTIONS']);
const OPT_IN_WORDS = new Set(['START', 'SUBSCRIBE', 'OPT IN', 'OPTIN', 'UNSTOP']);

/** "STOP", "stop.", "Opt-out" ... -> 'OPT_OUT'; "START" -> 'OPT_IN'; anything else -> null. */
export function detectConsentKeyword(text: string): 'OPT_OUT' | 'OPT_IN' | null {
  const t = text.toUpperCase().replace(/[-_]/g, ' ').replace(/[^A-Z ]/g, '').replace(/\s+/g, ' ').trim();
  if (OPT_OUT_WORDS.has(t)) return 'OPT_OUT';
  if (OPT_IN_WORDS.has(t)) return 'OPT_IN';
  return null;
}

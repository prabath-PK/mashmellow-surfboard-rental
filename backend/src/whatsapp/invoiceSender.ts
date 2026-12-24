// Sends a finalized invoice PDF to the guest's WhatsApp: upload the PDF to
// Meta, then send the approved Utility template with the PDF as its document
// header. Every attempt is recorded; nothing is ever resent automatically.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, db, runInTransaction } from '@mashmellow/database';
import type { InvoiceWhatsAppContext, StaffUserPublic, WhatsAppConsent, WhatsAppTemplateCheck } from '@mashmellow/shared';
import { hasPermission, normalizePhoneE164 } from '@mashmellow/shared';
import { generateInvoicePdfBuffer } from '../pdf.ts';
import { getRentalDetailById } from '../queries.ts';
import { getSetting, logAudit } from '../utils.ts';
import { broadcastEvent } from '../ws.ts';
import {
  WhatsAppCloudError,
  buildDocumentTemplateComponents,
  createCloudClient,
  validateTemplate,
  type CloudClient,
} from './cloud/index.ts';
import { isSendingConfigured, readWhatsAppEnv, resolveTemplate, type WhatsAppEnvConfig } from './config.ts';
import {
  BUSINESS_ID,
  getMessage,
  listInvoiceMessages,
  maskNumber,
  saveSetting,
  setCustomerConsent,
  setMessageOutcome,
  toRecord,
  type MessageRow,
} from './store.ts';

const PRIVATE_DIR = path.join(dataDir, 'private', 'whatsapp');
/** A send still "in progress" after this long is treated as unconfirmed. */
const IN_FLIGHT_MS = 2 * 60 * 1000;
const TEMPLATE_CACHE_OK_MS = 10 * 60 * 1000;
const TEMPLATE_CACHE_BAD_MS = 60 * 1000;
const INVOICE_BODY_FIELDS = 3; // {{1}} guest name, {{2}} invoice number, {{3}} amount

export class WhatsAppSendError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'WhatsAppSendError';
  }
}

export function cloudClientFor(cfg: WhatsAppEnvConfig): CloudClient {
  return createCloudClient({
    accessToken: cfg.accessToken,
    phoneNumberId: cfg.phoneNumberId,
    businessAccountId: cfg.businessAccountId,
    apiVersion: cfg.apiVersion,
    baseUrl: cfg.graphBaseUrl,
    timeoutMs: cfg.timeoutMs,
  });
}

function formatAmount(amount: number, currency: string): string {
  return currency === 'LKR'
    ? `LKR ${Math.round(amount).toLocaleString('en-US')}`
    : `USD ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function safeFilename(invoiceNumber: string): string {
  return `${invoiceNumber.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'invoice'}.pdf`;
}

// ---------------------------------------------------------------------------
// Template check (cached, so each send does not query Meta)
// ---------------------------------------------------------------------------

let templateCache: { key: string; at: number; check: WhatsAppTemplateCheck } | null = null;

export function clearTemplateCache(): void {
  templateCache = null;
}

export async function checkInvoiceTemplate(force = false, cfg: WhatsAppEnvConfig = readWhatsAppEnv()): Promise<WhatsAppTemplateCheck> {
  const tpl = resolveTemplate(cfg);
  const key = `${tpl.name}|${tpl.language}`;
  if (!force && templateCache && templateCache.key === key) {
    const maxAge = templateCache.check.ok ? TEMPLATE_CACHE_OK_MS : TEMPLATE_CACHE_BAD_MS;
    if (Date.now() - templateCache.at < maxAge) return templateCache.check;
  }

  const checkedAt = new Date().toISOString();
  let check: WhatsAppTemplateCheck;
  if (!tpl.name) {
    check = { checkedAt, found: false, ok: false, problems: ['No invoice template name is set.'] };
  } else if (!cfg.accessToken || !cfg.businessAccountId) {
    check = {
      checkedAt,
      found: false,
      ok: false,
      problems: ['The access token and WhatsApp Business Account ID must be set before the template can be checked.'],
    };
  } else {
    const found = await cloudClientFor(cfg).getTemplate(tpl.name, tpl.language);
    if (!found) {
      check = {
        checkedAt,
        found: false,
        ok: false,
        problems: [`Template "${tpl.name}" in language "${tpl.language}" was not found in your WhatsApp Business Account.`],
      };
    } else {
      const v = validateTemplate(found, { category: 'UTILITY', headerFormat: 'DOCUMENT', bodyParameterCount: INVOICE_BODY_FIELDS });
      check = {
        checkedAt,
        found: true,
        status: v.status,
        category: v.category,
        hasDocumentHeader: v.hasDocumentHeader,
        bodyParameterCount: v.bodyParameterCount,
        ok: v.ok,
        problems: v.problems,
      };
    }
  }
  templateCache = { key, at: Date.now(), check };
  saveSetting('whatsapp_template_check', { ...check, templateName: tpl.name, templateLanguage: tpl.language });
  return check;
}

// ---------------------------------------------------------------------------
// What the dialog shows before sending
// ---------------------------------------------------------------------------

interface InvoiceRow {
  id: number;
  invoice_number: string;
  rental_id: number;
  customer_id: number;
  currency: string;
  total_due: number;
  balance_due: number;
  finalized_at: string | null;
}

interface CustomerRow {
  id: number;
  full_name: string;
  whatsapp_e164: string;
  whatsapp_consent: WhatsAppConsent;
  whatsapp_consent_at: string | null;
  whatsapp_consent_source: string;
}

function loadInvoice(invoiceId: number): { inv: InvoiceRow; cust: CustomerRow } {
  const inv = db
    .prepare(
      'SELECT id, invoice_number, rental_id, customer_id, currency, total_due, balance_due, finalized_at FROM invoices WHERE id = ?',
    )
    .get(invoiceId) as InvoiceRow | undefined;
  if (!inv) throw new WhatsAppSendError(404, 'NOT_FOUND', 'Invoice not found.');
  const cust = db
    .prepare(
      'SELECT id, full_name, whatsapp_e164, whatsapp_consent, whatsapp_consent_at, whatsapp_consent_source FROM customers WHERE id = ?',
    )
    .get(inv.customer_id) as CustomerRow | undefined;
  if (!cust) throw new WhatsAppSendError(404, 'NOT_FOUND', 'Customer for this invoice not found.');
  return { inv, cust };
}

function defaultCountryCode(): string {
  return getSetting('shop_profile', { default_country_code: '94' }).default_country_code || '94';
}

export function getInvoiceContext(invoiceId: number, user: StaffUserPublic): InvoiceWhatsAppContext {
  const { inv, cust } = loadInvoice(invoiceId);
  const cfg = readWhatsAppEnv();
  const tpl = resolveTemplate(cfg);
  const phone = normalizePhoneE164(cust.whatsapp_e164, defaultCountryCode());
  const configured = isSendingConfigured(cfg);
  const blockers: string[] = [];
  if (!configured) blockers.push('WhatsApp is not set up on the server yet. The owner can see what is missing under Owner Admin → Business Profile.');
  if (!inv.finalized_at) blockers.push('Finalize the invoice first, so the PDF sent is the final version.');
  if (!phone.valid) blockers.push(`The guest's WhatsApp number (${cust.whatsapp_e164}) is not valid: ${phone.error}`);
  return {
    invoiceId: inv.id,
    invoiceNumber: inv.invoice_number,
    finalized: Boolean(inv.finalized_at),
    amount: Number(inv.total_due),
    balanceDue: Number(inv.balance_due),
    currency: inv.currency,
    customerId: cust.id,
    customerName: cust.full_name,
    storedNumber: cust.whatsapp_e164,
    phone: { valid: phone.valid, e164: phone.e164, error: phone.error },
    consent: cust.whatsapp_consent ?? 'UNKNOWN',
    consentAt: cust.whatsapp_consent_at,
    consentSource: cust.whatsapp_consent_source ?? '',
    configured,
    blockers,
    canSend: hasPermission(user, 'whatsapp:send_invoice'),
    canManageConsent: hasPermission(user, 'customers:manage'),
    isOwner: hasPermission(user, '*'),
    templateName: tpl.name,
    templateLanguage: tpl.language,
    messages: listInvoiceMessages(inv.id),
  };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface SendInvoiceInput {
  invoiceId: number;
  user: StaffUserPublic;
  /** Random key made when the dialog opens; a repeated click returns the same record. */
  requestKey: string;
  /** Required when this invoice was already sent (or may have been). */
  confirmResend?: boolean;
  /** Staff confirm the guest agreed to WhatsApp messages (recorded as consent). */
  consentConfirmed?: boolean;
  ip?: string;
}

export async function sendInvoiceViaWhatsApp(input: SendInvoiceInput) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(input.requestKey)) {
    throw new WhatsAppSendError(400, 'BAD_REQUEST', 'Missing or invalid request key. Reopen the dialog and try again.');
  }
  const replay = db
    .prepare('SELECT * FROM whatsapp_messages WHERE invoice_id = ? AND request_key = ?')
    .get(input.invoiceId, input.requestKey) as MessageRow | undefined;
  if (replay) return { message: toRecord(replay), replay: true };

  const cfg = readWhatsAppEnv();
  if (!isSendingConfigured(cfg)) {
    throw new WhatsAppSendError(503, 'NOT_CONFIGURED', 'WhatsApp is not set up on the server yet. Ask the owner to finish the WhatsApp setup.');
  }

  const { inv, cust } = loadInvoice(input.invoiceId);
  if (!inv.finalized_at) throw new WhatsAppSendError(409, 'NOT_FINALIZED', 'Finalize the invoice before sending it.');

  const phone = normalizePhoneE164(cust.whatsapp_e164, defaultCountryCode());
  if (!phone.valid) {
    throw new WhatsAppSendError(422, 'INVALID_PHONE', `The guest's WhatsApp number is not valid: ${phone.error}`);
  }

  const isOwner = hasPermission(input.user, '*');
  if (cust.whatsapp_consent === 'OPTED_OUT' && !(input.consentConfirmed && isOwner)) {
    throw new WhatsAppSendError(
      403,
      'OPTED_OUT',
      'This guest opted out of WhatsApp messages. Only the owner can send after the guest asks again, and that is recorded.',
    );
  }
  if (cust.whatsapp_consent === 'UNKNOWN' && !input.consentConfirmed) {
    throw new WhatsAppSendError(412, 'CONSENT_REQUIRED', 'Confirm that the guest agreed to receive their invoice on WhatsApp.');
  }

  let template: WhatsAppTemplateCheck;
  try {
    template = await checkInvoiceTemplate(false, cfg);
  } catch (err) {
    const msg = err instanceof WhatsAppCloudError ? err.userMessage : 'Could not check the WhatsApp template.';
    throw new WhatsAppSendError(502, 'TEMPLATE_CHECK_FAILED', `Nothing was sent. ${msg}`);
  }
  if (!template.ok) {
    throw new WhatsAppSendError(409, 'TEMPLATE_NOT_READY', `Nothing was sent. ${template.problems.join(' ')}`, {
      problems: template.problems,
    });
  }

  const rental = getRentalDetailById(inv.rental_id);
  if (!rental) throw new WhatsAppSendError(404, 'NOT_FOUND', 'Rental for this invoice not found.');
  const pdf = await generateInvoicePdfBuffer(rental);
  const sha256 = crypto.createHash('sha256').update(pdf).digest('hex');
  const filename = safeFilename(inv.invoice_number);
  const tpl = resolveTemplate(cfg);
  const senderId = input.user.id > 0 ? input.user.id : null;

  // Reserve the send in one synchronous transaction, so two clicks (or two
  // staff members) cannot both get past the duplicate checks.
  const reservation = runInTransaction(() => {
    const again = db
      .prepare('SELECT id FROM whatsapp_messages WHERE invoice_id = ? AND request_key = ?')
      .get(inv.id, input.requestKey) as { id: number } | undefined;
    if (again) return { id: again.id, created: false };

    db.prepare(
      `UPDATE whatsapp_messages
       SET status = 'UNKNOWN', error_code = 'STALE',
           error_message = 'The send did not finish (the server may have restarted). Check WhatsApp before sending again.',
           updated_at = datetime('now')
       WHERE invoice_id = ? AND status = 'PENDING' AND created_at < datetime('now', ?)`,
    ).run(inv.id, `-${Math.round(IN_FLIGHT_MS / 1000)} seconds`);

    if (db.prepare("SELECT 1 FROM whatsapp_messages WHERE invoice_id = ? AND status = 'PENDING'").get(inv.id)) {
      throw new WhatsAppSendError(409, 'IN_PROGRESS', 'This invoice is being sent right now. Wait a moment and check the history.');
    }

    if (!input.confirmResend) {
      const prior = db
        .prepare(
          `SELECT * FROM whatsapp_messages
           WHERE invoice_id = ? AND status IN ('ACCEPTED','SENT','DELIVERED','READ','UNKNOWN')
           ORDER BY id DESC LIMIT 1`,
        )
        .get(inv.id) as MessageRow | undefined;
      if (prior) {
        throw new WhatsAppSendError(
          409,
          'ALREADY_SENT',
          prior.status === 'UNKNOWN'
            ? 'An earlier send of this invoice was not confirmed and may have reached the guest. Confirm to send it again.'
            : 'This invoice was already sent to the guest on WhatsApp. Confirm to send it again.',
          { previous: toRecord(prior) },
        );
      }
    }

    if (input.consentConfirmed && cust.whatsapp_consent !== 'OPTED_IN') {
      setCustomerConsent({
        customerId: cust.id,
        consent: 'OPTED_IN',
        source: cust.whatsapp_consent === 'OPTED_OUT' ? 'OWNER_RECONFIRMED' : 'STAFF_CONFIRMED',
        byName: input.user.name,
        actorId: input.user.id,
        ip: input.ip,
      });
    }

    const ins = db
      .prepare(
        `INSERT INTO whatsapp_messages
           (business_id, rental_id, invoice_id, customer_id, message_type, recipient_e164, template_name, template_language,
            document_filename, document_sha256, request_key, status, sent_by, sent_by_name)
         VALUES (?, ?, ?, ?, 'INVOICE', ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      )
      .run(
        BUSINESS_ID,
        inv.rental_id,
        inv.id,
        cust.id,
        phone.e164,
        tpl.name,
        tpl.language,
        filename,
        sha256,
        input.requestKey,
        senderId,
        input.user.name,
      );
    return { id: Number(ins.lastInsertRowid), created: true };
  });

  const messageId = reservation.id;
  // Another request with the same key got there first: report its record, do not send again.
  if (!reservation.created) return { message: toRecord(getMessage(messageId)!), replay: true };
  broadcastEvent('whatsapp:updated', { invoiceId: inv.id });

  // Private copy of exactly what was sent, kept for the retention period.
  try {
    fs.mkdirSync(PRIVATE_DIR, { recursive: true });
    const rel = path.posix.join('private', 'whatsapp', `wa-${messageId}-${sha256.slice(0, 12)}.pdf`);
    fs.writeFileSync(path.join(dataDir, rel), pdf, { mode: 0o600 });
    db.prepare("UPDATE whatsapp_messages SET document_path = ?, updated_at = datetime('now') WHERE id = ?").run(rel, messageId);
  } catch (err) {
    console.warn(`[whatsapp] could not keep a copy of message #${messageId}: ${(err as Error).message}`);
  }

  const client = cloudClientFor(cfg);
  const logTo = maskNumber(phone.e164);

  let mediaId: string;
  try {
    mediaId = (await client.uploadMedia({ data: pdf, mimeType: 'application/pdf', filename })).id;
    db.prepare("UPDATE whatsapp_messages SET meta_media_id = ?, updated_at = datetime('now') WHERE id = ?").run(mediaId, messageId);
  } catch (err) {
    const e = asCloudError(err);
    // The upload failing means no message went out, so this is a clean failure.
    setMessageOutcome(messageId, 'FAILED', e.codeLabel, `PDF upload failed. ${e.userMessage}`);
    console.warn(`[whatsapp] invoice ${inv.invoice_number} message #${messageId} upload failed: ${e.message}`);
    broadcastEvent('whatsapp:updated', { invoiceId: inv.id });
    throw new WhatsAppSendError(502, 'UPLOAD_FAILED', `Nothing was sent. ${e.userMessage}`, {
      message: toRecord(getMessage(messageId)!),
    });
  }

  try {
    const sent = await client.sendTemplate({
      to: phone.e164,
      templateName: tpl.name,
      languageCode: tpl.language,
      components: buildDocumentTemplateComponents({
        mediaId,
        filename,
        bodyParams: [cust.full_name, inv.invoice_number, formatAmount(Number(inv.total_due), inv.currency)],
      }),
      bizOpaqueCallbackData: `wamsg:${messageId}`,
    });
    // A status webhook may already have arrived and moved it further: never go backwards.
    db.prepare(
      `UPDATE whatsapp_messages
       SET meta_message_id = COALESCE(meta_message_id, ?),
           status = CASE WHEN status IN ('PENDING','UNKNOWN') THEN 'ACCEPTED' ELSE status END,
           accepted_at = datetime('now'), error_code = NULL, error_message = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(sent.messageId, messageId);
    console.info(`[whatsapp] invoice ${inv.invoice_number} message #${messageId} accepted by Meta for ${logTo}`);
  } catch (err) {
    const e = asCloudError(err);
    if (e.maybeProcessed) {
      setMessageOutcome(
        messageId,
        'UNKNOWN',
        e.codeLabel,
        `${e.userMessage} The message may still arrive; it was not resent automatically. Check with the guest before sending again.`,
      );
      console.warn(`[whatsapp] invoice ${inv.invoice_number} message #${messageId} unconfirmed: ${e.message}`);
      broadcastEvent('whatsapp:updated', { invoiceId: inv.id });
      throw new WhatsAppSendError(
        504,
        'SEND_UNCONFIRMED',
        `${e.userMessage} The message may still reach the guest, so it was not resent. Its status will update if WhatsApp confirms it.`,
        { message: toRecord(getMessage(messageId)!) },
      );
    }
    setMessageOutcome(messageId, 'FAILED', e.codeLabel, e.userMessage);
    console.warn(`[whatsapp] invoice ${inv.invoice_number} message #${messageId} rejected: ${e.message}`);
    broadcastEvent('whatsapp:updated', { invoiceId: inv.id });
    throw new WhatsAppSendError(502, 'SEND_FAILED', `Not sent. ${e.userMessage}`, { message: toRecord(getMessage(messageId)!) });
  }

  logAudit(input.user.id, input.user.name, 'WHATSAPP_INVOICE_SENT', 'invoices', inv.id, {
    invoiceNumber: inv.invoice_number,
    messageRecordId: messageId,
    to: phone.e164,
    template: tpl.name,
    resend: Boolean(input.confirmResend),
  }, input.ip ?? '');
  broadcastEvent('whatsapp:updated', { invoiceId: inv.id });
  return { message: toRecord(getMessage(messageId)!), replay: false };
}

function asCloudError(err: unknown): WhatsAppCloudError {
  if (err instanceof WhatsAppCloudError) return err;
  return new WhatsAppCloudError({
    kind: 'NETWORK',
    message: (err as Error)?.message ?? 'Unexpected error',
    userMessage: 'Something unexpected went wrong while talking to WhatsApp.',
    maybeProcessed: true,
  });
}

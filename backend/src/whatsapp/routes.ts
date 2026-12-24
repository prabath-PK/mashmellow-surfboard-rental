// HTTP routes for WhatsApp invoices, consent, settings and Meta's webhook.
import fs from 'node:fs';
import path from 'node:path';
import express, { type Response } from 'express';
import { dataDir, db } from '@mashmellow/database';
import { hasPermission, type WhatsAppConsent } from '@mashmellow/shared';
import { requirePermission, requireStaffAuth, type StaffAuthRequest } from '../auth.ts';
import { createRateLimiter, rateLimit } from '../rateLimit.ts';
import { logAudit } from '../utils.ts';
import { broadcastEvent } from '../ws.ts';
import { getAdminStatus, testConnection } from './admin.ts';
import { parseWebhook, verifySignature, verifySubscription } from './cloud/index.ts';
import { isValidTemplateLanguage, isValidTemplateName, readWhatsAppEnv } from './config.ts';
import { WhatsAppSendError, clearTemplateCache, getInvoiceContext, sendInvoiceViaWhatsApp } from './invoiceSender.ts';
import { getMessage, patchSetting, saveSetting, setCustomerConsent } from './store.ts';
import { processWebhook } from './webhookService.ts';

// Limits: per staff member, per invoice, and for the owner's connection test.
export const sendLimiterByUser = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
export const sendLimiterByInvoice = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5 });
const testLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 6 });
const webhookLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 1200 });

function userKey(req: express.Request): string {
  return `u:${(req as StaffAuthRequest).staffUser?.id ?? 'anon'}`;
}

function canViewInvoiceMessages(req: StaffAuthRequest, res: Response, next: express.NextFunction): void {
  if (hasPermission(req.staffUser, 'whatsapp:send_invoice') || hasPermission(req.staffUser, 'billing:manage')) {
    next();
    return;
  }
  res.status(403).json({ error: 'Permission denied: requires whatsapp:send_invoice or billing:manage.' });
}

function sendError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof WhatsAppSendError) {
    res.status(err.httpStatus).json({ error: err.message, code: err.code, ...err.extra });
    return;
  }
  console.error(`[whatsapp] ${fallback}:`, (err as Error)?.message ?? err);
  res.status(500).json({ error: fallback });
}

export const whatsappApiRouter = express.Router();

whatsappApiRouter.get('/invoices/:id/whatsapp', requireStaffAuth, canViewInvoiceMessages, (req: StaffAuthRequest, res) => {
  try {
    res.json(getInvoiceContext(Number(req.params.id), req.staffUser!));
  } catch (err) {
    sendError(res, err, 'Could not load WhatsApp details for this invoice.');
  }
});

whatsappApiRouter.post(
  '/invoices/:id/whatsapp',
  requireStaffAuth,
  requirePermission('whatsapp:send_invoice'),
  rateLimit(sendLimiterByUser, 'Too many WhatsApp sends. Wait a few minutes and try again.', userKey),
  rateLimit(sendLimiterByInvoice, 'This invoice was sent several times in the last hour. Wait before sending it again.', (req) => `i:${req.params.id}`),
  async (req: StaffAuthRequest, res) => {
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      res.status(400).json({ error: 'Invalid invoice.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const out = await sendInvoiceViaWhatsApp({
        invoiceId,
        user: req.staffUser!,
        requestKey: typeof body.requestKey === 'string' ? body.requestKey : '',
        confirmResend: body.confirmResend === true,
        consentConfirmed: body.consentConfirmed === true,
        ip: req.ip,
      });
      res.status(out.replay ? 200 : 201).json(out);
    } catch (err) {
      sendError(res, err, 'Could not send the invoice on WhatsApp.');
    }
  },
);

/** The private copy of a sent PDF, while it is kept (staff only, never public). */
whatsappApiRouter.get('/whatsapp/messages/:id/document', requireStaffAuth, canViewInvoiceMessages, (req: StaffAuthRequest, res) => {
  const row = getMessage(Number(req.params.id));
  if (!row?.document_path) {
    res.status(404).json({ error: 'This PDF copy is no longer kept.' });
    return;
  }
  const root = path.resolve(dataDir, 'private', 'whatsapp');
  const abs = path.resolve(dataDir, row.document_path);
  if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) {
    res.status(404).json({ error: 'This PDF copy is no longer kept.' });
    return;
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `inline; filename="${row.document_filename.replace(/"/g, '')}"`);
  res.sendFile(abs);
});

whatsappApiRouter.put('/customers/:id/whatsapp-consent', requireStaffAuth, requirePermission('customers:manage'), (req: StaffAuthRequest, res) => {
  const customerId = Number(req.params.id);
  const consent = (req.body?.consent ?? '') as WhatsAppConsent;
  if (consent !== 'OPTED_IN' && consent !== 'OPTED_OUT') {
    res.status(400).json({ error: 'consent must be OPTED_IN or OPTED_OUT.' });
    return;
  }
  const cust = db.prepare('SELECT id, whatsapp_consent FROM customers WHERE id = ?').get(customerId) as
    | { id: number; whatsapp_consent: WhatsAppConsent }
    | undefined;
  if (!cust) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  if (consent === 'OPTED_IN' && cust.whatsapp_consent === 'OPTED_OUT' && !hasPermission(req.staffUser, '*')) {
    res.status(403).json({ error: 'This guest opted out. Only the owner can record that they asked to receive messages again.' });
    return;
  }
  setCustomerConsent({
    customerId,
    consent,
    source: consent === 'OPTED_OUT' ? 'STAFF_RECORDED_OPT_OUT' : 'STAFF_CONFIRMED',
    byName: req.staffUser!.name,
    actorId: req.staffUser!.id,
    ip: req.ip,
  });
  broadcastEvent('rental:updated', { customerId });
  res.json({ ok: true, consent });
});

whatsappApiRouter.get('/admin/whatsapp/status', requireStaffAuth, requirePermission('settings:view'), (_req, res) => {
  res.json(getAdminStatus());
});

whatsappApiRouter.post(
  '/admin/whatsapp/test',
  requireStaffAuth,
  requirePermission('*'),
  rateLimit(testLimiter, 'Wait a minute before testing the connection again.', userKey),
  async (req: StaffAuthRequest, res) => {
    try {
      const status = await testConnection();
      logAudit(req.staffUser!.id, req.staffUser!.name, 'WHATSAPP_CONNECTION_TESTED', 'system_settings', 'whatsapp', {
        ok: status.connection.ok,
      }, req.ip ?? '');
      res.json(status);
    } catch (err) {
      sendError(res, err, 'Connection test failed.');
    }
  },
);

whatsappApiRouter.put('/admin/whatsapp/settings', requireStaffAuth, requirePermission('*'), (req: StaffAuthRequest, res) => {
  const name = String(req.body?.templateName ?? '').trim();
  const language = String(req.body?.templateLanguage ?? '').trim();
  if (name && !isValidTemplateName(name)) {
    res.status(400).json({ error: 'Template names use lowercase letters, numbers and underscores only (as in Meta).' });
    return;
  }
  if (language && !isValidTemplateLanguage(language)) {
    res.status(400).json({ error: 'Language must be a WhatsApp language code such as en, en_US or si.' });
    return;
  }
  saveSetting('whatsapp_template', { invoice_template_name: name, template_language: language }, req.staffUser!.id);
  clearTemplateCache();
  logAudit(req.staffUser!.id, req.staffUser!.name, 'WHATSAPP_SETTINGS_UPDATED', 'system_settings', 'whatsapp_template', {
    templateName: name,
    templateLanguage: language,
  }, req.ip ?? '');
  res.json(getAdminStatus());
});

// ---------------------------------------------------------------------------
// Meta webhook. Mounted before the JSON body parser, because the signature is
// checked over the exact raw bytes Meta sent.
// ---------------------------------------------------------------------------

export const whatsappWebhookRouter = express.Router();
whatsappWebhookRouter.use(rateLimit(webhookLimiter, 'Too many requests.'));

whatsappWebhookRouter.get('/', (req, res) => {
  const challenge = verifySubscription(req.query as Record<string, unknown>, readWhatsAppEnv().webhookVerifyToken);
  if (challenge === null) {
    patchSetting('whatsapp_webhook_state', { lastRejectedAt: new Date().toISOString() });
    res.sendStatus(403);
    return;
  }
  patchSetting('whatsapp_webhook_state', { verifiedAt: new Date().toISOString() });
  console.info('[whatsapp] webhook subscription verified by Meta');
  res.status(200).type('text/plain').send(challenge);
});

whatsappWebhookRouter.post('/', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const cfg = readWhatsAppEnv();
  if (!cfg.appSecret) {
    console.warn('[whatsapp] webhook received but META_WHATSAPP_APP_SECRET is not set; refusing unsigned processing');
    res.sendStatus(503);
    return;
  }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySignature(raw, req.get('x-hub-signature-256'), cfg.appSecret)) {
    patchSetting('whatsapp_webhook_state', { lastRejectedAt: new Date().toISOString() });
    console.warn(`[whatsapp] webhook rejected: bad signature from ${req.ip}`);
    res.sendStatus(401);
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    res.sendStatus(400);
    return;
  }
  try {
    const summary = processWebhook(parseWebhook(payload), cfg.phoneNumberId);
    if (summary.statuses || summary.messages) {
      console.info(
        `[whatsapp] webhook: ${summary.statuses} status, ${summary.messages} message, ${summary.duplicates} duplicate, ${summary.unmatched} unmatched`,
      );
    }
    res.sendStatus(200);
  } catch (err) {
    // Safe for Meta to retry: every event is stored once.
    console.error('[whatsapp] webhook processing failed:', (err as Error).message);
    res.sendStatus(500);
  }
});

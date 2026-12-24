// Automated tests for the WhatsApp invoice integration.
// They run against a throwaway database and a local fake of Meta's Graph API:
// nothing here contacts Meta or sends a real WhatsApp message.
//
//   npm test            (from the project root)
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

// --- Environment first: modules read it when they load ----------------------
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashmellow-wa-test-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.OWNER_PASSWORD;
delete process.env.OWNER_PASSCODE;
delete process.env.REQUIRE_POS_AUTH;
delete process.env.WHATSAPP_ACCESS_TOKEN;
delete process.env.WHATSAPP_PHONE_NUMBER_ID;

const FAKE = {
  token: 'test-token-not-real-0123456789',
  phoneNumberId: '100000000000001',
  waba: '200000000000002',
  appSecret: 'test-app-secret-not-real',
  verifyToken: 'test-verify-token',
  template: 'rental_invoice_pdf',
  language: 'en',
};

function setWhatsAppEnv(graphBase: string): void {
  process.env.META_WHATSAPP_ACCESS_TOKEN = FAKE.token;
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = FAKE.phoneNumberId;
  process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID = FAKE.waba;
  process.env.META_WHATSAPP_APP_SECRET = FAKE.appSecret;
  process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = FAKE.verifyToken;
  process.env.META_WHATSAPP_API_VERSION = 'v26.0';
  process.env.WHATSAPP_INVOICE_TEMPLATE_NAME = FAKE.template;
  process.env.WHATSAPP_TEMPLATE_LANGUAGE = FAKE.language;
  process.env.META_GRAPH_BASE_URL = graphBase;
  process.env.WHATSAPP_API_TIMEOUT_MS = '400';
}

function clearWhatsAppEnv(): void {
  for (const k of [
    'META_WHATSAPP_ACCESS_TOKEN',
    'META_WHATSAPP_PHONE_NUMBER_ID',
    'META_WHATSAPP_BUSINESS_ACCOUNT_ID',
    'META_WHATSAPP_APP_SECRET',
    'META_WHATSAPP_WEBHOOK_VERIFY_TOKEN',
    'WHATSAPP_INVOICE_TEMPLATE_NAME',
  ]) {
    delete process.env[k];
  }
}

// --- Fake Graph API ---------------------------------------------------------
interface GraphCall {
  method: string;
  path: string;
  auth: string;
  body: Buffer;
}

const graph = {
  calls: [] as GraphCall[],
  upload: 'ok' as 'ok' | 'error',
  send: 'ok' as 'ok' | 'timeout' | 'undeliverable',
  templateStatus: 'APPROVED',
  messageSeq: 0,
  reset() {
    this.calls = [];
    this.upload = 'ok';
    this.send = 'ok';
    this.templateStatus = 'APPROVED';
  },
  count(method: string, suffix: string) {
    return this.calls.filter((c) => c.method === method && c.path.split('?')[0].endsWith(suffix)).length;
  },
};

function templateFixture(status: string) {
  return {
    id: 'tpl-1',
    name: FAKE.template,
    language: FAKE.language,
    status,
    category: 'UTILITY',
    parameter_format: 'POSITIONAL',
    components: [
      { type: 'HEADER', format: 'DOCUMENT' },
      { type: 'BODY', text: 'Hi {{1}}, here is invoice {{2}} for {{3}}. Thank you for surfing with us.' },
      { type: 'FOOTER', text: 'Reply STOP to opt out' },
    ],
  };
}

const graphServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const url = req.url ?? '';
    const call: GraphCall = { method: req.method ?? '', path: url, auth: String(req.headers.authorization ?? ''), body: Buffer.concat(chunks) };
    graph.calls.push(call);
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const p = url.split('?')[0];
    if (req.method === 'POST' && p === `/v26.0/${FAKE.phoneNumberId}/media`) {
      if (graph.upload === 'error') return reply(400, { error: { message: 'Invalid file', code: 131053, fbtrace_id: 'x' } });
      return reply(200, { id: `media-${graph.calls.length}` });
    }
    if (req.method === 'POST' && p === `/v26.0/${FAKE.phoneNumberId}/messages`) {
      if (graph.send === 'timeout') {
        setTimeout(() => reply(200, { messages: [{ id: 'wamid.late' }] }), 1500);
        return;
      }
      if (graph.send === 'undeliverable') {
        return reply(400, { error: { message: 'Message undeliverable', code: 131026, fbtrace_id: 'y' } });
      }
      graph.messageSeq += 1;
      return reply(200, {
        messaging_product: 'whatsapp',
        contacts: [{ input: 'x', wa_id: 'x' }],
        messages: [{ id: `wamid.TEST${graph.messageSeq}` }],
      });
    }
    if (req.method === 'GET' && p === `/v26.0/${FAKE.phoneNumberId}`) {
      return reply(200, { id: FAKE.phoneNumberId, display_phone_number: '+94 77 000 0000', verified_name: 'Test Surf Shop', quality_rating: 'GREEN' });
    }
    if (req.method === 'GET' && p === `/v26.0/${FAKE.waba}/message_templates`) {
      return reply(200, { data: [templateFixture(graph.templateStatus)] });
    }
    if (req.method === 'DELETE' && p.startsWith('/v26.0/media-')) return reply(200, { success: true });
    reply(404, { error: { message: `Unknown fake route ${req.method} ${p}`, code: 100 } });
  });
});

// --- App under test ---------------------------------------------------------
type Json = Record<string, any>;
let base = '';
let apiServer: http.Server;
let db: typeof import('@mashmellow/database').db;
let mods: {
  shared: typeof import('@mashmellow/shared');
  cloud: typeof import('../src/whatsapp/cloud/index.ts');
  webhook: typeof import('../src/whatsapp/webhookService.ts');
  sender: typeof import('../src/whatsapp/invoiceSender.ts');
  admin: typeof import('../src/whatsapp/admin.ts');
  routes: typeof import('../src/whatsapp/routes.ts');
};
const tokens = { owner: '', manager: '', staff: '' };

async function call(p: string, opts: { token?: string; method?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.raw) body = new Uint8Array(opts.raw);
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const r = await fetch(base + p, { method: opts.method ?? 'GET', headers, body });
  const text = await r.text();
  let json: Json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { text };
  }
  return { status: r.status, json, text, headers: r.headers };
}

let seq = 0;
async function makeInvoice({ finalize = true } = {}): Promise<{ invoiceId: number; invoiceNumber: string; customerId: number; rentalId: number }> {
  seq += 1;
  const cat = db.prepare("SELECT id FROM surfboard_categories WHERE slug = 'test-cat'").get() as { id: number };
  const board = db
    .prepare("INSERT INTO surfboards (board_number, category_id, brand, model, length_ft) VALUES (?, ?, 'Test', 'Board', '8''0')")
    .run(`T${seq}`, cat.id);
  const phone = `+9477${String(1000000 + seq).slice(-7)}`;
  const cust = db
    .prepare(
      "INSERT INTO customers (first_name, last_name, full_name, whatsapp_raw, whatsapp_e164, privacy_consent) VALUES ('Ana', ?, ?, ?, ?, 1)",
    )
    .run(`Guest${seq}`, `Ana Guest${seq}`, phone, phone);
  const customerId = Number(cust.lastInsertRowid);
  db.prepare('INSERT INTO loyalty_accounts (customer_id) VALUES (?)').run(customerId);
  const rental = await call('/api/rentals', {
    token: tokens.owner,
    method: 'POST',
    body: { customerId, boardIds: [Number(board.lastInsertRowid)], periodType: 'DAILY', currency: 'USD' },
  });
  assert.ok(rental.status === 200 || rental.status === 201, `rental create ${rental.status} ${rental.text}`);
  const rentalId = Number(rental.json.rentalId ?? rental.json.rental?.id ?? rental.json.id);
  if (finalize) {
    const fin = await call(`/api/rentals/${rentalId}/finalize-invoice`, { token: tokens.owner, method: 'POST' });
    assert.equal(fin.status, 200, fin.text);
  }
  const inv = db.prepare('SELECT id, invoice_number FROM invoices WHERE rental_id = ?').get(rentalId) as { id: number; invoice_number: string };
  return { invoiceId: inv.id, invoiceNumber: inv.invoice_number, customerId, rentalId };
}

function key(): string {
  return crypto.randomBytes(12).toString('hex');
}

function sign(body: Buffer, secret = FAKE.appSecret): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

function statusPayload(statuses: Json[], messages: Json[] = []) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: FAKE.waba,
        changes: [
          {
            field: 'messages',
            value: { messaging_product: 'whatsapp', metadata: { phone_number_id: FAKE.phoneNumberId }, statuses, messages },
          },
        ],
      },
    ],
  };
}

async function postWebhook(payload: unknown, signature?: string) {
  const raw = Buffer.from(JSON.stringify(payload));
  return call('/api/whatsapp/webhook', {
    method: 'POST',
    raw,
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature ?? sign(raw) },
  });
}

function messageRow(id: number): Json {
  return db.prepare('SELECT * FROM whatsapp_messages WHERE id = ?').get(id) as Json;
}

before(async () => {
  await new Promise<void>((r) => graphServer.listen(0, '127.0.0.1', () => r()));
  const graphBase = `http://127.0.0.1:${(graphServer.address() as AddressInfo).port}`;
  setWhatsAppEnv(graphBase);

  const database = await import('@mashmellow/database');
  database.initSchemaAndSeed();
  db = database.db;
  db.prepare("INSERT INTO surfboard_categories (name, slug) VALUES ('Test', 'test-cat')").run();
  const catId = (db.prepare("SELECT id FROM surfboard_categories WHERE slug = 'test-cat'").get() as { id: number }).id;
  db.prepare(
    `INSERT INTO rental_rates (category_id, period_type, duration_hours, price_usd, price_lkr, late_fee_per_hour_usd, late_fee_per_hour_lkr)
     VALUES (?, 'DAILY', 24, 20, 6000, 5, 1500)`,
  ).run(catId);

  mods = {
    shared: await import('@mashmellow/shared'),
    cloud: await import('../src/whatsapp/cloud/index.ts'),
    webhook: await import('../src/whatsapp/webhookService.ts'),
    sender: await import('../src/whatsapp/invoiceSender.ts'),
    admin: await import('../src/whatsapp/admin.ts'),
    routes: await import('../src/whatsapp/routes.ts'),
  };
  const { createApiApp } = await import('../src/app.ts');
  apiServer = http.createServer(createApiApp());
  await new Promise<void>((r) => apiServer.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;

  tokens.owner = (await call('/api/auth/dev-session', { method: 'POST' })).json.token;
  assert.ok(tokens.owner, 'owner dev session');
  for (const [name, email, role] of [
    ['Mia Manager', 'mia@test.local', 'MANAGER'],
    ['Sam Staff', 'sam@test.local', 'STAFF'],
  ]) {
    const made = await call('/api/admin/staff', { token: tokens.owner, method: 'POST', body: { name, email, password: 'testpass123', role } });
    assert.ok(made.status === 200 || made.status === 201, `create ${role}: ${made.text}`);
  }
  tokens.manager = (await call('/api/auth/login', { method: 'POST', body: { email: 'mia@test.local', password: 'testpass123' } })).json.token;
  tokens.staff = (await call('/api/auth/login', { method: 'POST', body: { email: 'sam@test.local', password: 'testpass123' } })).json.token;
  assert.ok(tokens.manager && tokens.staff, 'staff sign-in');
});

after(async () => {
  await new Promise<void>((r) => apiServer.close(() => r()));
  await new Promise<void>((r) => graphServer.close(() => r()));
  try {
    db.close();
  } catch {
    // already closed
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  graph.reset();
  mods?.routes.sendLimiterByUser.reset();
  mods?.routes.sendLimiterByInvoice.reset();
  mods?.sender.clearTemplateCache();
});

// ============================================================================
describe('phone numbers (E.164)', () => {
  test('Sri Lankan numbers in every common form', () => {
    const { normalizePhoneE164 } = mods.shared;
    for (const input of ['0771234567', '077 123 4567', '+94 77 123 4567', '94771234567', '0094771234567', '+940771234567', '771234567']) {
      assert.equal(normalizePhoneE164(input).e164, '+94771234567', input);
    }
  });

  test('Sri Lankan landlines and short numbers are refused', () => {
    const { normalizePhoneE164 } = mods.shared;
    assert.equal(normalizePhoneE164('0112345678').valid, false);
    assert.equal(normalizePhoneE164('+9477123').valid, false);
    assert.equal(normalizePhoneE164('').valid, false);
    assert.equal(normalizePhoneE164('077-abc-4567').valid, false);
  });

  test('international numbers', () => {
    const { normalizePhoneE164 } = mods.shared;
    assert.equal(normalizePhoneE164('+44 7700 900123').e164, '+447700900123');
    assert.equal(normalizePhoneE164('0044 7700 900123').e164, '+447700900123');
    assert.equal(normalizePhoneE164('+1 (242) 555-1234').countryCode, '1242');
    assert.equal(normalizePhoneE164('+61 412 345 678').e164, '+61412345678');
    assert.equal(normalizePhoneE164('+999 1234 5678').valid, false, 'unknown country code');
    assert.equal(normalizePhoneE164('+4412345678901234').valid, false, 'longer than 15 digits');
  });
});

describe('cloud module (no network)', () => {
  test('webhook signature', () => {
    const { verifySignature } = mods.cloud;
    const body = Buffer.from('{"a":1}');
    assert.equal(verifySignature(body, sign(body), FAKE.appSecret), true);
    assert.equal(verifySignature(Buffer.from('{"a":2}'), sign(body), FAKE.appSecret), false, 'tampered body');
    assert.equal(verifySignature(body, sign(body, 'other'), FAKE.appSecret), false, 'wrong secret');
    assert.equal(verifySignature(body, undefined, FAKE.appSecret), false, 'missing header');
    assert.equal(verifySignature(body, sign(body).replace('sha256=', 'sha1='), FAKE.appSecret), false);
    assert.equal(verifySignature(body, sign(body), ''), false, 'no secret configured');
  });

  test('subscription handshake', () => {
    const { verifySubscription } = mods.cloud;
    const q = { 'hub.mode': 'subscribe', 'hub.verify_token': FAKE.verifyToken, 'hub.challenge': '1158201444' };
    assert.equal(verifySubscription(q, FAKE.verifyToken), '1158201444');
    assert.equal(verifySubscription({ ...q, 'hub.verify_token': 'nope' }, FAKE.verifyToken), null);
    assert.equal(verifySubscription({ ...q, 'hub.mode': 'other' }, FAKE.verifyToken), null);
    assert.equal(verifySubscription(q, ''), null);
    assert.equal(verifySubscription({ ...q, 'hub.challenge': '<script>' }, FAKE.verifyToken), null);
  });

  test('template must be an approved Utility template with a document header and 3 fields', () => {
    const { validateTemplate } = mods.cloud;
    const req = { category: 'UTILITY' as const, headerFormat: 'DOCUMENT' as const, bodyParameterCount: 3 };
    const good = templateFixture('APPROVED');
    assert.equal(validateTemplate(good, req).ok, true);
    assert.equal(validateTemplate(templateFixture('PENDING'), req).ok, false);
    assert.equal(validateTemplate({ ...good, category: 'MARKETING' }, req).ok, false);
    assert.equal(
      validateTemplate({ ...good, components: [{ type: 'HEADER', format: 'TEXT', text: 'Hi' }, good.components[1]] }, req).ok,
      false,
    );
    assert.equal(validateTemplate({ ...good, components: [good.components[0], { type: 'BODY', text: 'Hi {{1}} {{2}}' }] }, req).ok, false);
    assert.equal(
      validateTemplate({ ...good, parameter_format: 'NAMED', components: [good.components[0], { type: 'BODY', text: 'Hi {{name}}' }] }, req)
        .ok,
      false,
    );
  });

  test('template fields have line breaks removed', () => {
    const comps = mods.cloud.buildDocumentTemplateComponents({ mediaId: 'm1', filename: 'INV-1.pdf', bodyParams: ['Ana\nGuest', ''] }) as Json[];
    assert.deepEqual(comps[0].parameters[0], { type: 'document', document: { id: 'm1', filename: 'INV-1.pdf' } });
    assert.equal(comps[1].parameters[0].text, 'Ana Guest');
    assert.equal(comps[1].parameters[1].text, '-');
  });

  test('status only moves forward; failed is final', () => {
    const { nextStatus } = mods.webhook;
    assert.equal(nextStatus('ACCEPTED', 'SENT'), 'SENT');
    assert.equal(nextStatus('SENT', 'DELIVERED'), 'DELIVERED');
    assert.equal(nextStatus('READ', 'DELIVERED'), null);
    assert.equal(nextStatus('DELIVERED', 'SENT'), null);
    assert.equal(nextStatus('UNKNOWN', 'DELIVERED'), 'DELIVERED');
    assert.equal(nextStatus('SENT', 'FAILED'), 'FAILED');
    assert.equal(nextStatus('READ', 'FAILED'), null);
    assert.equal(nextStatus('FAILED', 'READ'), null);
  });

  test('opt-out keywords', () => {
    const { detectConsentKeyword } = mods.cloud;
    assert.equal(detectConsentKeyword('Stop'), 'OPT_OUT');
    assert.equal(detectConsentKeyword(' STOP. '), 'OPT_OUT');
    assert.equal(detectConsentKeyword('opt-out'), 'OPT_OUT');
    assert.equal(detectConsentKeyword('Unsubscribe'), 'OPT_OUT');
    assert.equal(detectConsentKeyword('start'), 'OPT_IN');
    assert.equal(detectConsentKeyword('Please stop by the shop tomorrow'), null);
    assert.equal(detectConsentKeyword('cancel my booking'), null);
  });

  test('Meta errors become readable messages without secrets', () => {
    const e = mods.cloud.errorFromGraphResponse(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
    assert.match(e.userMessage, /expired or is invalid/);
    assert.equal(e.maybeProcessed, false);
    assert.doesNotMatch(e.message + e.userMessage, new RegExp(FAKE.token));
  });
});

// ============================================================================
describe('settings and permissions', () => {
  test('not configured: shown as a blocker, sending refused', async () => {
    const saved = { ...process.env };
    clearWhatsAppEnv();
    try {
      const inv = await makeInvoice();
      const ctx = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner });
      assert.equal(ctx.status, 200);
      assert.equal(ctx.json.configured, false);
      assert.ok(ctx.json.blockers.some((b: string) => /not set up/.test(b)));
      const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, {
        token: tokens.owner,
        method: 'POST',
        body: { requestKey: key(), consentConfirmed: true },
      });
      assert.equal(r.status, 503);
      assert.equal(r.json.code, 'NOT_CONFIGURED');
      assert.equal(graph.calls.length, 0);
    } finally {
      Object.assign(process.env, saved);
    }
  });

  test('who may send', async () => {
    const inv = await makeInvoice();
    const noAuth = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { method: 'POST', body: { requestKey: key() } });
    assert.equal(noAuth.status, 401);
    const staff = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.staff, method: 'POST', body: { requestKey: key() } });
    assert.equal(staff.status, 403, 'Counter Staff do not have the permission by default');
    const staffView = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.staff });
    assert.equal(staffView.status, 200, 'billing staff can see the history');
    assert.equal(staffView.json.canSend, false);
    const mgrView = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.manager });
    assert.equal(mgrView.json.canSend, true, 'Manager has the permission by default');
  });

  test('admin status never exposes secrets; connection test is owner-only and read-only', async () => {
    const status = await call('/api/admin/whatsapp/status', { token: tokens.owner });
    assert.equal(status.status, 200);
    for (const secret of [FAKE.token, FAKE.appSecret, FAKE.verifyToken]) assert.ok(!status.text.includes(secret), 'secret leaked');
    assert.deepEqual(status.json.env, { accessToken: true, phoneNumberId: true, businessAccountId: true, appSecret: true, webhookVerifyToken: true });

    assert.equal((await call('/api/admin/whatsapp/test', { token: tokens.manager, method: 'POST' })).status, 403);
    const tested = await call('/api/admin/whatsapp/test', { token: tokens.owner, method: 'POST' });
    assert.equal(tested.status, 200);
    assert.equal(tested.json.connection.ok, true);
    assert.equal(tested.json.connection.displayPhoneNumber, '+94 77 000 0000');
    assert.equal(tested.json.template.ok, true);
    assert.equal(graph.count('POST', '/messages'), 0, 'test connection sends nothing');
    assert.equal(graph.count('POST', '/media'), 0);
    assert.ok(graph.calls.every((c) => c.auth === `Bearer ${FAKE.token}`));
  });

  test('template name and language can be changed by the owner, with validation', async () => {
    const bad = await call('/api/admin/whatsapp/settings', { token: tokens.owner, method: 'PUT', body: { templateName: 'Bad Name!' } });
    assert.equal(bad.status, 400);
    assert.equal((await call('/api/admin/whatsapp/settings', { token: tokens.manager, method: 'PUT', body: {} })).status, 403);
    const ok = await call('/api/admin/whatsapp/settings', {
      token: tokens.owner,
      method: 'PUT',
      body: { templateName: 'other_invoice', templateLanguage: 'en_US' },
    });
    assert.equal(ok.json.templateName, 'other_invoice');
    assert.equal(ok.json.templateSource, 'settings');
    // Back to the environment default for the remaining tests.
    const reset = await call('/api/admin/whatsapp/settings', { token: tokens.owner, method: 'PUT', body: { templateName: '', templateLanguage: '' } });
    assert.equal(reset.json.templateName, FAKE.template);
    assert.equal(reset.json.templateSource, 'environment');
  });
});

// ============================================================================
describe('sending an invoice', () => {
  test('consent is required, then the PDF is uploaded and sent with the approved template', async () => {
    const inv = await makeInvoice();
    const k = key();
    const noConsent = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.manager, method: 'POST', body: { requestKey: k } });
    assert.equal(noConsent.status, 412);
    assert.equal(noConsent.json.code, 'CONSENT_REQUIRED');
    assert.equal(graph.count('POST', '/media'), 0);

    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, {
      token: tokens.manager,
      method: 'POST',
      body: { requestKey: k, consentConfirmed: true },
    });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.message.status, 'ACCEPTED');
    assert.equal(r.json.message.sent_by_name, 'Mia Manager');
    assert.match(r.json.message.meta_message_id, /^wamid\./);

    const upload = graph.calls.find((c) => c.path.endsWith('/media'))!;
    assert.ok(upload.body.includes(Buffer.from('application/pdf')), 'uploaded as PDF');
    assert.ok(upload.body.includes(Buffer.from('%PDF-')), 'the actual PDF bytes are uploaded');

    const send = JSON.parse(graph.calls.find((c) => c.path.endsWith('/messages'))!.body.toString());
    assert.equal(send.type, 'template');
    const storedPhone = (db.prepare('SELECT whatsapp_e164 FROM customers WHERE id = ?').get(inv.customerId) as Json).whatsapp_e164 as string;
    assert.equal(send.to, storedPhone.slice(1), 'sent to the E.164 number without +');
    assert.equal(send.template.name, FAKE.template);
    assert.equal(send.template.language.code, FAKE.language);
    const header = send.template.components[0].parameters[0];
    assert.equal(header.type, 'document');
    assert.match(header.document.id, /^media-/);
    assert.equal(header.document.filename, `${inv.invoiceNumber}.pdf`);
    assert.equal(header.document.link, undefined, 'no public link is sent');
    const fields = send.template.components[1].parameters.map((p: Json) => p.text);
    assert.equal(fields[1], inv.invoiceNumber);
    assert.match(fields[2], /^USD \d/);
    assert.equal(send.biz_opaque_callback_data, `wamsg:${r.json.message.id}`);

    const cust = db.prepare('SELECT whatsapp_consent, whatsapp_consent_source FROM customers WHERE id = ?').get(inv.customerId) as Json;
    assert.equal(cust.whatsapp_consent, 'OPTED_IN');
    assert.equal(cust.whatsapp_consent_source, 'STAFF_CONFIRMED');

    const row = messageRow(r.json.message.id);
    assert.equal(row.business_id, 1);
    assert.equal(row.rental_id, inv.rentalId);
    assert.equal(row.invoice_id, inv.invoiceId);
    assert.equal(row.document_sha256.length, 64);
    assert.ok(row.document_path && fs.existsSync(path.join(dataDir, row.document_path)), 'private copy kept');
    assert.ok(row.meta_media_id);

    const doc = await call(`/api/whatsapp/messages/${row.id}/document`, { token: tokens.manager });
    assert.equal(doc.status, 200);
    assert.equal(doc.headers.get('content-type'), 'application/pdf');
    assert.equal((await call(`/api/whatsapp/messages/${row.id}/document`)).status, 401, 'never public');
  });

  test('double click with the same request key sends once', async () => {
    const inv = await makeInvoice();
    const body = { requestKey: key(), consentConfirmed: true };
    const [a, b] = await Promise.all([
      call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body }),
      call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body }),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.ok(statuses[0] === 200 || statuses[0] === 201 || statuses[0] === 409, `got ${statuses}`);
    assert.equal(graph.count('POST', '/messages'), 1, 'exactly one WhatsApp message');
    const again = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body });
    assert.equal(again.status, 200);
    assert.equal(again.json.replay, true);
    assert.equal(graph.count('POST', '/messages'), 1);
  });

  test('sending the same invoice again needs explicit confirmation', async () => {
    const inv = await makeInvoice();
    const first = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(first.status, 201);
    const dup = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key() } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'ALREADY_SENT');
    assert.equal(dup.json.previous.id, first.json.message.id);
    const resend = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, {
      token: tokens.owner,
      method: 'POST',
      body: { requestKey: key(), confirmResend: true },
    });
    assert.equal(resend.status, 201);
    assert.equal(graph.count('POST', '/messages'), 2);
  });

  test('draft invoices cannot be sent', async () => {
    const inv = await makeInvoice({ finalize: false });
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'NOT_FINALIZED');
    assert.equal(graph.calls.length, 0);
  });

  test('an invalid stored number is refused', async () => {
    const inv = await makeInvoice();
    db.prepare("UPDATE customers SET whatsapp_e164 = '+94112345678' WHERE id = ?").run(inv.customerId);
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(r.status, 422);
    assert.equal(r.json.code, 'INVALID_PHONE');
  });

  test('a template that is not approved blocks sending before anything is uploaded', async () => {
    graph.templateStatus = 'PENDING';
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'TEMPLATE_NOT_READY');
    assert.equal(graph.count('POST', '/media'), 0);
  });

  test('upload failure: nothing sent, recorded as failed', async () => {
    graph.upload = 'error';
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(r.status, 502);
    assert.equal(r.json.code, 'UPLOAD_FAILED');
    assert.equal(r.json.message.status, 'FAILED');
    assert.equal(graph.count('POST', '/messages'), 0);
  });

  test('Meta rejects the message: failed with a readable reason', async () => {
    graph.send = 'undeliverable';
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(r.status, 502);
    assert.equal(r.json.message.status, 'FAILED');
    assert.equal(r.json.message.error_code, '131026');
    assert.match(r.json.message.error_message, /not be delivered/);
    // A failed send can be retried without the "already sent" confirmation.
    graph.send = 'ok';
    const retry = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key() } });
    assert.equal(retry.status, 201);
  });

  test('timeout: marked unconfirmed, never resent, later confirmed by webhook', async () => {
    graph.send = 'timeout';
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(r.status, 504);
    assert.equal(r.json.code, 'SEND_UNCONFIRMED');
    const id = r.json.message.id as number;
    assert.equal(messageRow(id).status, 'UNKNOWN');
    await new Promise((res) => setTimeout(res, 1800));
    assert.equal(graph.count('POST', '/messages'), 1, 'no automatic resend');

    const blocked = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key() } });
    assert.equal(blocked.json.code, 'ALREADY_SENT', 'an unconfirmed send still needs confirmation to resend');

    const hook = await postWebhook(
      statusPayload([{ id: 'wamid.late', status: 'delivered', timestamp: '1767225600', recipient_id: '94770000000', biz_opaque_callback_data: `wamsg:${id}` }]),
    );
    assert.equal(hook.status, 200);
    const row = messageRow(id);
    assert.equal(row.status, 'DELIVERED');
    assert.equal(row.meta_message_id, 'wamid.late');
    assert.equal(row.error_message, null);
  });

  test('opt-out by STOP reply blocks sending; only the owner can override with confirmation', async () => {
    const inv = await makeInvoice();
    const phone = (db.prepare('SELECT whatsapp_e164 FROM customers WHERE id = ?').get(inv.customerId) as Json).whatsapp_e164 as string;
    const stop = await postWebhook(statusPayload([], [{ from: phone.slice(1), id: `wamid.in${seq}`, timestamp: '1767225600', type: 'text', text: { body: 'STOP' } }]));
    assert.equal(stop.status, 200);
    assert.equal((db.prepare('SELECT whatsapp_consent FROM customers WHERE id = ?').get(inv.customerId) as Json).whatsapp_consent, 'OPTED_OUT');
    assert.ok(!JSON.stringify(db.prepare('SELECT payload_json FROM whatsapp_webhook_events ORDER BY id DESC LIMIT 1').get()).includes('STOP"}'), 'message text not stored');

    const mgr = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.manager, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(mgr.status, 403);
    assert.equal(mgr.json.code, 'OPTED_OUT');
    const owner = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    assert.equal(owner.status, 201);
    assert.equal((db.prepare('SELECT whatsapp_consent_source FROM customers WHERE id = ?').get(inv.customerId) as Json).whatsapp_consent_source, 'OWNER_RECONFIRMED');
  });

  test('staff can record an opt-out; only the owner can reverse it', async () => {
    const inv = await makeInvoice();
    const out = await call(`/api/customers/${inv.customerId}/whatsapp-consent`, { token: tokens.staff, method: 'PUT', body: { consent: 'OPTED_OUT' } });
    assert.equal(out.status, 200);
    const back = await call(`/api/customers/${inv.customerId}/whatsapp-consent`, { token: tokens.staff, method: 'PUT', body: { consent: 'OPTED_IN' } });
    assert.equal(back.status, 403);
    const owner = await call(`/api/customers/${inv.customerId}/whatsapp-consent`, { token: tokens.owner, method: 'PUT', body: { consent: 'OPTED_IN' } });
    assert.equal(owner.status, 200);
  });

  test('rate limit per staff member', async () => {
    for (let i = 0; i < 10; i++) {
      const r = await call(`/api/invoices/${9000 + i}/whatsapp`, { token: tokens.manager, method: 'POST', body: { requestKey: 'x' } });
      assert.equal(r.status, 400);
    }
    const limited = await call('/api/invoices/9100/whatsapp', { token: tokens.manager, method: 'POST', body: { requestKey: 'x' } });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
  });
});

// ============================================================================
describe('webhook', () => {
  test('subscription verification', async () => {
    const ok = await call(`/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${FAKE.verifyToken}&hub.challenge=987654`);
    assert.equal(ok.status, 200);
    assert.equal(ok.text, '987654');
    const bad = await call('/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1');
    assert.equal(bad.status, 403);
  });

  test('unsigned or wrongly signed posts are rejected', async () => {
    const payload = statusPayload([]);
    assert.equal((await postWebhook(payload, '')).status, 401);
    assert.equal((await postWebhook(payload, sign(Buffer.from('other')))).status, 401);
  });

  test('statuses apply once, forward only, in any order', async () => {
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    const id = r.json.message.id as number;
    const wamid = r.json.message.meta_message_id as string;
    const ev = (status: string, ts: number) => ({ id: wamid, status, timestamp: String(ts), recipient_id: '94770000000' });

    // read arrives before delivered
    assert.equal((await postWebhook(statusPayload([ev('sent', 1767225600), ev('read', 1767225660)]))).status, 200);
    assert.equal(messageRow(id).status, 'READ');
    assert.equal((await postWebhook(statusPayload([ev('delivered', 1767225630)]))).status, 200);
    let row = messageRow(id);
    assert.equal(row.status, 'READ', 'never goes backwards');
    assert.ok(row.delivered_at && row.read_at && row.sent_at);

    // the same webhook again changes nothing
    const before = JSON.stringify(messageRow(id));
    assert.equal((await postWebhook(statusPayload([ev('read', 1767225660)]))).status, 200);
    assert.equal(JSON.stringify(messageRow(id)), before);

    // failed after read is ignored
    await postWebhook(statusPayload([{ ...ev('failed', 1767225700), errors: [{ code: 131026, title: 'x' }] }]));
    row = messageRow(id);
    assert.equal(row.status, 'READ');
  });

  test('a failed status records the reason', async () => {
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    await postWebhook(
      statusPayload([
        { id: r.json.message.meta_message_id, status: 'failed', timestamp: '1767225600', errors: [{ code: 131047, title: 'Re-engagement message' }] },
      ]),
    );
    const row = messageRow(r.json.message.id);
    assert.equal(row.status, 'FAILED');
    assert.equal(row.error_code, '131047');
    assert.match(row.error_message, /24 hours/);
  });

  test('events for another business phone number are ignored', async () => {
    const payload = statusPayload([{ id: 'wamid.other', status: 'delivered', timestamp: '1' }]);
    payload.entry[0].changes[0].value.metadata.phone_number_id = '999';
    assert.equal((await postWebhook(payload)).status, 200);
    assert.equal(db.prepare("SELECT 1 FROM whatsapp_webhook_events WHERE meta_message_id = 'wamid.other'").get(), undefined);
  });
});

// ============================================================================
describe('retention and links', () => {
  test('old PDF copies and Meta media are deleted', async () => {
    const inv = await makeInvoice();
    const r = await call(`/api/invoices/${inv.invoiceId}/whatsapp`, { token: tokens.owner, method: 'POST', body: { requestKey: key(), consentConfirmed: true } });
    const id = r.json.message.id as number;
    const file = path.join(dataDir, messageRow(id).document_path);
    db.prepare("UPDATE whatsapp_messages SET created_at = datetime('now', '-40 days') WHERE id = ?").run(id);
    graph.reset();
    const out = await mods.admin.runRetention();
    assert.ok(out.filesDeleted >= 1 && out.mediaDeleted >= 1);
    assert.equal(fs.existsSync(file), false);
    const row = messageRow(id);
    assert.equal(row.document_path, null);
    assert.ok(row.document_deleted_at && row.meta_media_deleted_at);
    assert.ok(graph.count('DELETE', row.meta_media_id) >= 1);
    assert.equal((await call(`/api/whatsapp/messages/${id}/document`, { token: tokens.owner })).status, 404);
  });

  test('guest invoice link stops working 30 days after finalizing', async () => {
    const inv = await makeInvoice();
    const token = (db.prepare('SELECT guest_access_token FROM rentals WHERE id = ?').get(inv.rentalId) as Json).guest_access_token;
    assert.equal((await call(`/api/public/rentals/${token}/invoice.pdf`)).status, 200);
    db.prepare("UPDATE invoices SET finalized_at = datetime('now', '-31 days') WHERE id = ?").run(inv.invoiceId);
    assert.equal((await call(`/api/public/rentals/${token}/invoice.pdf`)).status, 410);
  });

  test('finalizing no longer sends anything by itself', async () => {
    await makeInvoice();
    assert.equal(graph.calls.length, 0);
  });
});

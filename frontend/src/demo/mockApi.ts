// Demo backend for the GitHub Pages build, which has no server. It answers the
// app's /api requests from recorded sample responses (fixtures.json, made by
// scripts/capture-demo-data.mjs). Reading works everywhere; saving is turned
// off with a clear message. Only loaded when VITE_PREVIEW_ONLY is "true".
import fixturesText from './fixtures.json?raw';

type Fixture = { status: number; body?: unknown; contentType?: string; base64?: string };

const BASE = import.meta.env.BASE_URL; // e.g. "/mashmellow-surfboard-rental/"

// Images stored as "/src/assets/..." live under the site's sub-path on Pages.
const fixtures: Record<string, Fixture> = JSON.parse(
  fixturesText.replaceAll('"/src/assets/', `"${BASE}src/assets/`),
);

const READ_ONLY_MESSAGE =
  'Demo mode: changes are not saved. Run the app on your own computer or server to add and edit data.';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fromFixture(f: Fixture): Response {
  if (f.base64 !== undefined) {
    const bytes = Uint8Array.from(atob(f.base64), (ch) => ch.charCodeAt(0));
    return new Response(bytes, { status: f.status, headers: { 'Content-Type': f.contentType || 'application/octet-stream' } });
  }
  return json(f.status, f.body);
}

function findApiPath(input: RequestInfo | URL): { path: string; query: string } | null {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, window.location.href);
  if (url.origin !== window.location.origin) return null;
  // Accept both "/api/..." and "<base>/api/..."
  const idx = url.pathname.indexOf('/api/');
  if (idx === -1) return null;
  return { path: url.pathname.slice(idx), query: url.search };
}

// WhatsApp sending needs the real server and Meta credentials, so the demo
// shows it as "not set up" instead of an error.
function demoWhatsAppResponse(path: string): unknown {
  const inv = /^\/api\/invoices\/(\d+)\/whatsapp$/.exec(path);
  if (inv) {
    return {
      invoiceId: Number(inv[1]),
      invoiceNumber: '',
      finalized: true,
      amount: 0,
      balanceDue: 0,
      currency: 'USD',
      customerId: 0,
      customerName: 'Guest',
      storedNumber: '',
      phone: { valid: true, e164: '' },
      consent: 'UNKNOWN',
      consentAt: null,
      consentSource: '',
      configured: false,
      blockers: ['Demo mode: sending invoices on WhatsApp works only on your own server with Meta WhatsApp credentials.'],
      canSend: true,
      canManageConsent: false,
      isOwner: true,
      templateName: '',
      templateLanguage: 'en',
      messages: [],
    };
  }
  if (path === '/api/admin/whatsapp/status') {
    return {
      env: { accessToken: false, phoneNumberId: false, businessAccountId: false, appSecret: false, webhookVerifyToken: false },
      usingLegacyVariables: false,
      configured: false,
      apiVersion: 'v26.0',
      templateName: '',
      templateLanguage: 'en',
      templateSource: 'default',
      connection: { checkedAt: null, ok: null, displayPhoneNumber: null, verifiedName: null, qualityRating: null, error: null },
      template: null,
      webhook: { callbackPath: '/api/whatsapp/webhook', verifiedAt: null, lastReceivedAt: null, lastRejectedAt: null },
      retention: { pdfDays: 30, mediaDays: 7 },
    };
  }
  return null;
}

export function installDemoApi(): void {
  const realFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const api = findApiPath(input);
    if (!api) return realFetch(input, init);

    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const exact = fixtures[`${method} ${api.path}${api.query}`];
    const pathOnly = fixtures[`${method} ${api.path}`];
    // Same report or summary for any date/period not recorded.
    const anyQuery = Object.entries(fixtures).find(([k]) => k.startsWith(`${method} ${api.path}?`))?.[1];
    const hit = exact ?? pathOnly ?? anyQuery;
    if (hit) return fromFixture(hit);

    const demoWhatsApp = method === 'GET' ? demoWhatsAppResponse(api.path) : null;
    if (demoWhatsApp) return json(200, demoWhatsApp);

    if (method !== 'GET') return json(403, { error: READ_ONLY_MESSAGE });
    return json(404, { error: 'This information is not included in the demo.' });
  };
}

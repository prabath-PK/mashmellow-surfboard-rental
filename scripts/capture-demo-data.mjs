// Records API responses from a running server into frontend/src/demo/fixtures.json,
// which the GitHub Pages demo serves instead of a real backend.
//
// Run it against a server that uses DEMO data, never your real database:
//   1. Prepare a database with sample data and no staff accounts, so the server
//      allows its passwordless development session.
//   2. DATA_DIR=<that folder> PORT=3100 npx tsx backend/server.ts
//   3. node scripts/capture-demo-data.mjs http://localhost:3100
//
// The output is published on a public website, so the script strips password
// and PIN hashes and refuses to write if any remain.

import fs from 'node:fs';
import path from 'node:path';

const base = (process.argv[2] || 'http://localhost:3100').replace(/\/+$/, '');
const outFile = path.resolve(import.meta.dirname, '..', 'frontend', 'src', 'demo', 'fixtures.json');
const DEMO_USER = { id: 1, name: 'Demo Owner', email: 'demo@example.com', role: 'OWNER', permissions: ['*'], active: true };

const SECRET_KEYS = new Set(['password_hash', 'pin_hash', 'password', 'pin']);
function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !SECRET_KEYS.has(k)).map(([k, v]) => [k, scrub(v)]));
  }
  return value;
}

const devSession = await fetch(`${base}/api/auth/dev-session`, { method: 'POST' });
if (!devSession.ok) {
  throw new Error('Dev session refused. Use a demo database with no staff accounts and NODE_ENV not set to production.');
}
const { token } = await devSession.json();
const auth = { Authorization: `Bearer ${token}` };

const fixtures = {};
async function capture(apiPath, { binary = false } = {}) {
  const resp = await fetch(`${base}${apiPath}`, { headers: auth });
  const contentType = resp.headers.get('content-type') || '';
  if (binary || !contentType.includes('json')) {
    const buf = Buffer.from(await resp.arrayBuffer());
    fixtures[`GET ${apiPath}`] = { status: resp.status, contentType, base64: buf.toString('base64') };
    return null;
  }
  const body = scrub(await resp.json());
  fixtures[`GET ${apiPath}`] = { status: resp.status, body };
  if (!resp.ok) console.warn(`  ${resp.status} ${apiPath}`);
  return body;
}

const today = new Date().toISOString().slice(0, 10);
for (const p of [
  '/api/public/catalog',
  '/api/public/qr',
  '/api/dashboard/summary',
  '/api/dashboard/daily-summary',
  `/api/dashboard/daily-summary?date=${today}`,
  '/api/requests',
  '/api/admin/overview',
  '/api/admin/reports?period=daily',
  '/api/admin/reports?period=weekly',
  '/api/admin/reports?period=monthly',
]) {
  await capture(p);
}

const rentals = await capture('/api/rentals');
const rentalList = Array.isArray(rentals) ? rentals : rentals?.rentals ?? [];
for (const r of rentalList) {
  const detail = await capture(`/api/rentals/${r.id}`);
  const rental = detail?.rental ?? detail;
  const tokenValue = rental?.guest_access_token;
  if (tokenValue) await capture(`/api/public/rentals/${encodeURIComponent(tokenValue)}`);
  if (rental?.invoice?.id) await capture(`/api/invoices/${rental.invoice.id}/pdf`, { binary: true });
  if (tokenValue && rental?.invoice?.id) {
    await capture(`/api/public/rentals/${encodeURIComponent(tokenValue)}/invoice.pdf`, { binary: true });
  }
}

const customers = await capture('/api/customers');
for (const c of Array.isArray(customers) ? customers : customers?.customers ?? []) await capture(`/api/customers/${c.id}`);

const inventory = await capture('/api/inventory');
for (const b of inventory?.boards ?? []) await capture(`/api/inventory/${b.id}/history`);

// Sign-in: the demo always opens as a demo owner, with no password.
fixtures['GET /api/auth/status'] = {
  status: 200,
  body: {
    ...scrub(await (await fetch(`${base}/api/auth/status`)).json()),
    needsOwnerSetup: false,
    hasOwner: true,
    devBypass: true,
  },
};
fixtures['GET /api/auth/me'] = { status: 200, body: { user: DEMO_USER } };
fixtures['POST /api/auth/dev-session'] = { status: 200, body: { token: 'demo', user: DEMO_USER, devBypass: true } };
fixtures['POST /api/auth/login'] = { status: 200, body: { token: 'demo', user: DEMO_USER } };

const text = JSON.stringify(fixtures);
if (/password_hash|pin_hash/.test(text)) throw new Error('Refusing to write: password or PIN hashes found in the output.');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, text);
console.log(`Wrote ${Object.keys(fixtures).length} responses (${(text.length / 1024).toFixed(0)} KB) to ${path.relative(process.cwd(), outFile)}`);

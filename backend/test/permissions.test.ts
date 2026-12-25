// Role permissions at the POS: registering a guest is part of checkout.
//
//   npm test            (from the project root)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashmellow-perm-test-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.OWNER_PASSWORD;
delete process.env.OWNER_PASSCODE;
delete process.env.REQUIRE_POS_AUTH;

let base = '';
let apiServer: http.Server;
let db: typeof import('@mashmellow/database').db;
let owner = '';

async function call(p: string, opts: { token?: string; method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const r = await fetch(base + p, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
}

const tinyJpeg =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const guest = (n: string) => ({
  first_name: 'Perm',
  last_name: `Guest${n}`,
  whatsapp: `+947712345${n}`,
  email: `p${n}@test.local`,
  nationality: 'Sri Lankan',
  hotel_or_stay: 'Villa',
  passport_or_id: `P${n}234567`,
  id_photo_data_url: tinyJpeg,
  privacy_consent: true,
  update_if_exists: true,
});

async function staffWith(permissions: string[], pin: string): Promise<string> {
  const role = db.prepare("SELECT id FROM staff_roles WHERE name = 'STAFF'").get() as { id: number };
  assert.equal((await call(`/api/admin/roles/${role.id}`, { token: owner, method: 'PUT', body: { permissions } })).status, 200);
  const made = await call('/api/admin/staff', { token: owner, method: 'POST', body: { name: `Staff ${pin}`, pin, role: 'STAFF' } });
  assert.ok(made.status < 300, JSON.stringify(made.json));
  return (await call('/api/auth/login', { method: 'POST', body: { pin } })).json.token;
}

before(async () => {
  const database = await import('@mashmellow/database');
  database.initSchemaAndSeed();
  db = database.db;
  const { createApiApp } = await import('../src/app.ts');
  apiServer = http.createServer(createApiApp());
  await new Promise<void>((r) => apiServer.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;
  owner = (await call('/api/auth/dev-session', { method: 'POST' })).json.token;
  assert.ok(owner);
});

after(async () => {
  await new Promise<void>((r) => apiServer.close(() => r()));
  try {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows may still hold the file */
  }
});

test('staff with POS Checkout but not Customers & Loyalty can register a guest at the POS', async () => {
  const token = await staffWith(['requests:manage', 'rentals:manage', 'inventory:view', 'inspections:manage', 'billing:manage'], '7311');
  const r = await call('/api/customers', { token, method: 'POST', body: guest('11') });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.customer.full_name, 'Perm Guest11');
});

test('staff with neither permission get a message naming the tick boxes', async () => {
  const token = await staffWith(['inventory:view'], '7322');
  const r = await call('/api/customers', { token, method: 'POST', body: guest('22') });
  assert.equal(r.status, 403);
  assert.match(r.json.error, /"POS Checkout & Active Rentals" or "Customers & Loyalty"/);
  assert.match(r.json.error, /Owner Admin → User Role Permissions/);
  assert.doesNotMatch(r.json.error, /rentals:manage/);
});

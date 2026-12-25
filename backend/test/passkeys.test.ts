// Automated tests for fingerprint / face sign-in (WebAuthn passkeys).
// A small software "phone" below makes real P-256 keys and signs challenges the
// way a phone's fingerprint unlock does, so the server's checks run for real.
//
//   npm test            (from the project root)
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashmellow-passkey-test-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
delete process.env.OWNER_PASSWORD;
delete process.env.OWNER_PASSCODE;
delete process.env.REQUIRE_POS_AUTH;
delete process.env.WEBAUTHN_RP_ID;

// The browser's site address. The test server listens on 127.0.0.1, so the
// allowed origin is set explicitly (as it would be behind a proxy).
const ORIGIN = 'http://localhost:5173';
const RP_ID = 'localhost';
process.env.WEBAUTHN_ORIGINS = ORIGIN;

// --- Minimal CBOR encoder (enough for an attestation object and a COSE key) --
function cborHead(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}
type Cbor = number | string | Buffer | Map<Cbor, Cbor>;
function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  if (typeof v === 'string') {
    const s = Buffer.from(v, 'utf8');
    return Buffer.concat([cborHead(3, s.length), s]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([cborHead(2, v.length), v]);
  const parts: Buffer[] = [cborHead(5, v.size)];
  for (const [k, val] of v) parts.push(cbor(k), cbor(val));
  return Buffer.concat(parts);
}

const b64u = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();

/** A pretend phone with a fingerprint sensor: one key pair per passkey. */
class SoftPhone {
  readonly credId = crypto.randomBytes(32);
  private readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  counter = 0;
  userVerified = true;

  private coseKey(): Buffer {
    const jwk = this.keys.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    return cbor(
      new Map<Cbor, Cbor>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, Buffer.from(jwk.x, 'base64url')],
        [-3, Buffer.from(jwk.y, 'base64url')],
      ]),
    );
  }

  private flags(attested: boolean): number {
    return 0x01 | (this.userVerified ? 0x04 : 0) | (attested ? 0x40 : 0);
  }

  private counterBytes(): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(this.counter);
    return b;
  }

  register(options: { challenge: string; rp: { id: string } }, origin = ORIGIN) {
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(this.credId.length);
    const authData = Buffer.concat([
      sha256(options.rp.id),
      Buffer.from([this.flags(true)]),
      this.counterBytes(),
      Buffer.alloc(16), // aaguid
      credLen,
      this.credId,
      this.coseKey(),
    ]);
    const attestationObject = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientData),
        attestationObject: b64u(attestationObject),
        transports: ['internal'],
      },
    };
  }

  signIn(options: { challenge: string; rpId: string }, { origin = ORIGIN, bumpCounter = true } = {}) {
    if (bumpCounter) this.counter += 1;
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin, crossOrigin: false }));
    const authData = Buffer.concat([sha256(options.rpId), Buffer.from([this.flags(false)]), this.counterBytes()]);
    const signature = crypto.sign('sha256', Buffer.concat([authData, sha256(clientData)]), this.keys.privateKey);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientData),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
      },
    };
  }
}

// --- App under test ---------------------------------------------------------
type Json = Record<string, any>;
let base = '';
let apiServer: http.Server;
let db: typeof import('@mashmellow/database').db;
let limiter: typeof import('../src/passkeys.ts').passkeyLoginLimiter;
const tokens = { owner: '', mia: '', sam: '' };
const ids = { mia: 0, sam: 0 };

async function call(p: string, opts: { token?: string; method?: string; body?: unknown; origin?: string | null } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const r = await fetch(base + p, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await r.text();
  let json: Json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { text };
  }
  return { status: r.status, json };
}

async function enrol(phone: SoftPhone, token: string) {
  const start = await call('/api/auth/passkeys/register/options', { token, method: 'POST', body: {} });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  return call('/api/auth/passkeys/register/verify', {
    token,
    method: 'POST',
    body: { response: phone.register(start.json.options), deviceLabel: 'Test phone' },
  });
}

async function signIn(phone: SoftPhone, opts: { origin?: string; bumpCounter?: boolean } = {}) {
  const start = await call('/api/auth/passkeys/login/options', { method: 'POST', body: { credentialId: b64u(phone.credId) } });
  if (start.status !== 200) return start;
  return call('/api/auth/passkeys/login/verify', {
    method: 'POST',
    body: { challengeId: start.json.challengeId, response: phone.signIn(start.json.options, opts) },
  });
}

before(async () => {
  const database = await import('@mashmellow/database');
  database.initSchemaAndSeed();
  db = database.db;
  limiter = (await import('../src/passkeys.ts')).passkeyLoginLimiter;
  const { createApiApp } = await import('../src/app.ts');
  apiServer = http.createServer(createApiApp());
  await new Promise<void>((r) => apiServer.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;

  tokens.owner = (await call('/api/auth/dev-session', { method: 'POST' })).json.token;
  assert.ok(tokens.owner, 'owner dev session');
  for (const [name, email, role, pin] of [
    ['Mia Manager', 'mia@test.local', 'MANAGER', '4821'],
    ['Sam Staff', 'sam@test.local', 'STAFF', '5932'],
  ]) {
    const made = await call('/api/admin/staff', { token: tokens.owner, method: 'POST', body: { name, email, pin, role } });
    assert.ok(made.status < 300, `create ${role}: ${JSON.stringify(made.json)}`);
  }
  const mia = await call('/api/auth/login', { method: 'POST', body: { pin: '4821' } });
  const sam = await call('/api/auth/login', { method: 'POST', body: { pin: '5932' } });
  tokens.mia = mia.json.token;
  tokens.sam = sam.json.token;
  ids.mia = mia.json.user.id;
  ids.sam = sam.json.user.id;
  assert.ok(tokens.mia && tokens.sam, 'PIN sign-in');
});

after(async () => {
  await new Promise<void>((r) => apiServer.close(() => r()));
  try {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows may still hold the file; it is in the temp folder */
  }
});

describe('fingerprint sign-in', () => {
  const miaPhone = new SoftPhone();

  test('setting up needs a PIN or password session first', async () => {
    const r = await call('/api/auth/passkeys/register/options', { method: 'POST', body: {} });
    assert.equal(r.status, 401);
  });

  test('set up after a PIN sign-in, then sign in with the fingerprint', async () => {
    const made = await enrol(miaPhone, tokens.mia);
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.equal(made.json.credentialId, b64u(miaPhone.credId));
    assert.equal(made.json.passkeys.length, 1);
    assert.equal(made.json.passkeys[0].device_label, 'Test phone');

    const row = db.prepare('SELECT public_key, rp_id FROM staff_passkeys WHERE staff_user_id = ?').get(ids.mia) as {
      public_key: Uint8Array;
      rp_id: string;
    };
    assert.equal(row.rp_id, RP_ID);
    assert.ok(row.public_key.length > 30, 'public key stored');

    const r = await signIn(miaPhone);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.user.id, ids.mia);
    assert.equal(r.json.user.name, 'Mia Manager');
    const me = await call('/api/auth/me', { token: r.json.token });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.id, ids.mia);

    const audit = db.prepare("SELECT COUNT(*) as n FROM audit_logs WHERE action = 'STAFF_BIOMETRIC_LOGIN' AND actor_staff_id = ?").get(ids.mia) as { n: number };
    assert.equal(audit.n, 1);
  });

  test('the same phone cannot be added twice for the same person', async () => {
    const start = await call('/api/auth/passkeys/register/options', { token: tokens.mia, method: 'POST', body: {} });
    assert.deepEqual(
      start.json.options.excludeCredentials.map((c: { id: string }) => c.id),
      [b64u(miaPhone.credId)],
    );
    const again = await call('/api/auth/passkeys/register/verify', {
      token: tokens.mia,
      method: 'POST',
      body: { response: miaPhone.register(start.json.options) },
    });
    assert.equal(again.status, 409);
  });

  test('a challenge works once only (no replay)', async () => {
    const start = await call('/api/auth/passkeys/login/options', { method: 'POST', body: { credentialId: b64u(miaPhone.credId) } });
    const response = miaPhone.signIn(start.json.options);
    const first = await call('/api/auth/passkeys/login/verify', { method: 'POST', body: { challengeId: start.json.challengeId, response } });
    assert.equal(first.status, 200);
    const replay = await call('/api/auth/passkeys/login/verify', { method: 'POST', body: { challengeId: start.json.challengeId, response } });
    assert.equal(replay.status, 400);
    assert.equal(replay.json.code, 'EXPIRED');
  });

  test('a signature from another key is refused', async () => {
    const impostor = new SoftPhone();
    const start = await call('/api/auth/passkeys/login/options', { method: 'POST', body: { credentialId: b64u(miaPhone.credId) } });
    const forged = impostor.signIn(start.json.options);
    forged.id = forged.rawId = b64u(miaPhone.credId);
    const r = await call('/api/auth/passkeys/login/verify', { method: 'POST', body: { challengeId: start.json.challengeId, response: forged } });
    assert.equal(r.status, 401);
    assert.equal(r.json.token, undefined);
  });

  test('a signature made for another website is refused', async () => {
    const r = await signIn(miaPhone, { origin: 'https://evil.example' });
    assert.equal(r.status, 401);
  });

  test('the phone must confirm it was really the fingerprint or face', async () => {
    miaPhone.userVerified = false;
    try {
      const r = await signIn(miaPhone);
      assert.equal(r.status, 401);
    } finally {
      miaPhone.userVerified = true;
    }
  });

  test('a copied passkey (counter not moving forward) is refused', async () => {
    // Line the phone up with the server's last accepted count, then replay that count.
    const stored = db.prepare('SELECT sign_count FROM staff_passkeys WHERE credential_id = ?').get(b64u(miaPhone.credId)) as {
      sign_count: number;
    };
    assert.ok(stored.sign_count > 0);
    miaPhone.counter = stored.sign_count;
    const r = await signIn(miaPhone, { bumpCounter: false });
    assert.equal(r.status, 401);
    assert.equal((await signIn(miaPhone)).status, 200);
  });

  test('staff see only their own phones; the owner can remove them', async () => {
    const samPhone = new SoftPhone();
    assert.equal((await enrol(samPhone, tokens.sam)).status, 201);
    const mine = await call('/api/auth/passkeys', { token: tokens.sam });
    assert.equal(mine.json.passkeys.length, 1);
    assert.equal(mine.json.passkeys[0].staff_user_id, ids.sam);

    // Sam cannot remove Mia's phone, or see it.
    const miaRow = db.prepare('SELECT id FROM staff_passkeys WHERE staff_user_id = ?').get(ids.mia) as { id: number };
    assert.equal((await call(`/api/auth/passkeys/${miaRow.id}`, { token: tokens.sam, method: 'DELETE' })).status, 404);
    assert.equal((await call(`/api/admin/staff/${ids.mia}/passkeys`, { token: tokens.sam })).status, 403);
    assert.equal((await call(`/api/admin/staff/${ids.mia}/passkeys`, { token: tokens.sam, method: 'DELETE' })).status, 403);

    // The owner turns Sam's off (lost phone): the phone is told to forget it.
    const overview = await call('/api/admin/overview', { token: tokens.owner });
    assert.equal(overview.json.staff.find((u: Json) => u.id === ids.sam).passkey_count, 1);
    const off = await call(`/api/admin/staff/${ids.sam}/passkeys`, { token: tokens.owner, method: 'DELETE' });
    assert.equal(off.json.removed, 1);
    const r = await signIn(samPhone);
    assert.equal(r.status, 404);
    assert.equal(r.json.code, 'PASSKEY_REMOVED');
  });

  test('"Turn off on this phone" removes only that person\'s own passkey', async () => {
    const phone = new SoftPhone();
    assert.equal((await enrol(phone, tokens.sam)).status, 201);
    const wrong = await call('/api/auth/passkeys/forget', { token: tokens.mia, method: 'POST', body: { credentialId: b64u(phone.credId) } });
    assert.equal(wrong.json.removed, false);
    const right = await call('/api/auth/passkeys/forget', { token: tokens.sam, method: 'POST', body: { credentialId: b64u(phone.credId) } });
    assert.equal(right.json.removed, true);
    assert.equal((await signIn(phone)).json.code, 'PASSKEY_REMOVED');
  });

  test('a disabled staff account cannot sign in with its fingerprint', async () => {
    const phone = new SoftPhone();
    assert.equal((await enrol(phone, tokens.sam)).status, 201);
    assert.equal((await call(`/api/admin/staff/${ids.sam}`, { token: tokens.owner, method: 'PATCH', body: { active: false } })).status, 200);
    try {
      const r = await signIn(phone);
      assert.equal(r.status, 404);
      assert.equal(r.json.token, undefined);
    } finally {
      await call(`/api/admin/staff/${ids.sam}`, { token: tokens.owner, method: 'PATCH', body: { active: true } });
    }
  });

  test('the dev-mode and owner-passcode logins cannot set it up (no named account)', async () => {
    const r = await call('/api/auth/passkeys/register/options', { token: tokens.owner, method: 'POST', body: {} });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'NO_ACCOUNT');
  });

  test('sign-in attempts are rate-limited', async () => {
    limiter.reset();
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await call('/api/auth/passkeys/login/options', { method: 'POST', body: { credentialId: 'nope' } })).status;
    }
    assert.equal(last, 429);
    limiter.reset();
  });
});

describe('which address it works on', () => {
  test('a plain http address other than localhost is refused with a clear reason', async () => {
    const saved = process.env.WEBAUTHN_ORIGINS;
    delete process.env.WEBAUTHN_ORIGINS;
    try {
      // Same host as the server, but http on an IP: browsers do not allow passkeys there.
      const r = await call('/api/auth/passkeys/login/options', { method: 'POST', body: {}, origin: base });
      assert.equal(r.status, 400);
      assert.equal(r.json.code, 'NEEDS_HTTPS');
    } finally {
      process.env.WEBAUTHN_ORIGINS = saved;
    }
  });

  test('a request from another website is refused', async () => {
    const saved = process.env.WEBAUTHN_ORIGINS;
    delete process.env.WEBAUTHN_ORIGINS;
    try {
      const r = await call('/api/auth/passkeys/login/options', { method: 'POST', body: {}, origin: 'https://evil.example' });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'ORIGIN_MISMATCH');
    } finally {
      process.env.WEBAUTHN_ORIGINS = saved;
    }
  });

  test('a request without an Origin is refused', async () => {
    const r = await call('/api/auth/passkeys/login/options', { method: 'POST', body: {}, origin: null });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, 'NO_ORIGIN');
  });
});

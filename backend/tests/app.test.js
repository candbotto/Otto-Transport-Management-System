'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthFixture } = require('./helpers/authFixture');

// HTTP-level tests need the npm dependencies (express etc.). They run in CI
// and locally after `npm install`; elsewhere they are skipped.
let createApp;
try {
  ({ createApp } = require('../src/app'));
} catch {
  createApp = null;
}
const skip = createApp ? false : 'dependencies not installed (run npm install)';
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const PW = 'Test-pass-123';
const ORIGIN = 'https://otms-test.example.com';

/** Uploads fake PDF copies and returns the tokens for an entry's `documents` list. */
async function uploadDocs(call, token, module, types) {
  const out = [];
  for (const type of types) {
    const res = await call('/api/v1/entry-docs/upload', { method: 'POST', token, body: { module, type, fileName: `${type}.pdf`, mimeType: 'application/pdf', data: Buffer.from('%PDF-1.4 fake test copy').toString('base64') } });
    assert.equal(res.status, 200, `upload ${type}`);
    out.push((await res.json()).data);
  }
  return out;
}

async function withServer(fn, { fastWrites = false } = {}) {
  const f = createAuthFixture({ fastWrites });
  const { memoryStore } = require('../src/modules/storage/backup.service');
  const app = createApp({ config: f.config, db: f.db, logger: silent, googleVerify: null, passwordParams: f.passwordParams, clock: f.clock, store: memoryStore() });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, token, cookie, headers = {} } = {}) => fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const login = async (username) => {
    const res = await call('/api/v1/auth/login', { method: 'POST', body: { username, password: PW } });
    const json = await res.json();
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('otms_rt=')) || '';
    return { res, json, setCookie, cookie: setCookie.split(';')[0], token: json.data && json.data.accessToken };
  };
  try { await fn({ call, login, f }); } finally { await new Promise((r) => server.close(r)); }
}

test('health, 404, CORS and bad JSON', { skip }, async () => {
  await withServer(async ({ call }) => {
    const h = await call('/api/v1/health');
    assert.equal(h.status, 200);
    assert.equal((await h.json()).data.status, 'ok');
    assert.equal(h.headers.get('x-powered-by'), null);
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(h.headers.get('x-request-id'));

    const nf = await call('/api/v1/nope');
    assert.equal(nf.status, 404);
    assert.equal((await nf.json()).error.code, 'NOT_FOUND');

    const ok = await call('/api/v1/health', { headers: { Origin: ORIGIN } });
    assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
    assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
    const bad = await call('/api/v1/health', { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(bad.status, 403);

    const json = await call('/api/v1/auth/login', { method: 'POST', body: '{bad' });
    assert.equal(json.status, 400);
    assert.equal((await json.json()).error.code, 'INVALID_JSON');
  });
});

test('login sets an HttpOnly refresh cookie scoped to /api/v1/auth', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.op', password: PW });
    const r = await login('test.op');
    assert.equal(r.res.status, 200);
    assert.ok(r.token);
    assert.equal(r.json.data.user.role, 'OPERATOR');
    assert.match(r.setCookie, /HttpOnly/i);
    assert.match(r.setCookie, /Path=\/api\/v1\/auth/);
    assert.match(r.setCookie, /SameSite=Lax/i);
    assert.equal(r.res.headers.get('cache-control'), 'no-store');

    const wrong = await call('/api/v1/auth/login', { method: 'POST', body: { username: 'test.op', password: 'Wrong-pass-1' } });
    assert.equal(wrong.status, 401);
    const extra = await call('/api/v1/auth/login', { method: 'POST', body: { username: 'a', password: 'b', admin: true } });
    assert.equal(extra.status, 400);
  });
});

test('me, refresh (needs app header) and logout', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.op', password: PW });
    const r = await login('test.op');

    assert.equal((await call('/api/v1/auth/me')).status, 401);
    const me = await call('/api/v1/auth/me', { token: r.token });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).data.username, 'test.op');

    const noHeader = await call('/api/v1/auth/refresh', { method: 'POST', cookie: r.cookie });
    assert.equal(noHeader.status, 403);
    const refreshed = await call('/api/v1/auth/refresh', { method: 'POST', cookie: r.cookie, headers: { 'X-Requested-With': 'OTMS' } });
    assert.equal(refreshed.status, 200);
    const newCookie = refreshed.headers.getSetCookie().find((c) => c.startsWith('otms_rt=')).split(';')[0];
    assert.notEqual(newCookie, r.cookie);

    const out = await call('/api/v1/auth/logout', { method: 'POST', cookie: newCookie, headers: { 'X-Requested-With': 'OTMS' } });
    assert.equal(out.status, 204);
    const after = await call('/api/v1/auth/refresh', { method: 'POST', cookie: newCookie, headers: { 'X-Requested-With': 'OTMS' } });
    assert.equal(after.status, 401);
    assert.equal((await call('/api/v1/auth/me', { token: r.token })).status, 401);
  });
});

test('role checks on /users and /roles', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.admin', role: 'SUPER_ADMIN', password: PW });
    await f.addUser({ username: 'test.op', password: PW });
    const admin = await login('test.admin');
    const op = await login('test.op');

    assert.equal((await call('/api/v1/users')).status, 401);
    assert.equal((await call('/api/v1/users', { token: op.token })).status, 403);
    const list = await call('/api/v1/users', { token: admin.token });
    assert.equal(list.status, 200);
    assert.equal((await list.json()).data.length, 2);

    const created = await call('/api/v1/users', { method: 'POST', token: admin.token, body: { username: 'test.new', displayName: 'Test New', role: 'viewer', temporaryPassword: 'Temp-pass-123' } });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).data.role, 'VIEWER');

    const badRole = await call('/api/v1/users', { method: 'POST', token: admin.token, body: { username: 'test.x', displayName: 'X', role: 'GOD' } });
    assert.equal(badRole.status, 400);
    const opCreate = await call('/api/v1/users', { method: 'POST', token: op.token, body: { username: 'test.y', displayName: 'Y', role: 'VIEWER' } });
    assert.equal(opCreate.status, 403);

    const roles = await call('/api/v1/roles', { token: op.token });
    assert.equal(roles.status, 200);
    assert.equal((await roles.json()).data.length, 8); // Super Admin, Admin, C&B Admin, Manager, Supervisor, Approver, Operator, Viewer
  });
});

test('a temporary password blocks everything until changed', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.admin', role: 'SUPER_ADMIN', password: PW, mustChange: true });
    const r = await login('test.admin');
    assert.equal(r.json.data.user.mustChangePassword, true);
    const blocked = await call('/api/v1/users', { token: r.token });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, 'PASSWORD_CHANGE_REQUIRED');

    const changed = await call('/api/v1/auth/change-password', { method: 'POST', token: r.token, body: { currentPassword: PW, newPassword: 'New-pass-4567' } });
    assert.equal(changed.status, 200);
    const fresh = (await changed.json()).data.accessToken;
    assert.equal((await call('/api/v1/users', { token: fresh })).status, 200);
  });
});

test('auth config tells the login page whether Google sign-in is on', { skip }, async () => {
  await withServer(async ({ call }) => {
    const res = await call('/api/v1/auth/config');
    assert.deepEqual((await res.json()).data, { googleEnabled: false, googleClientId: null, adminGoogleOnly: false, googleNonce: null });
    const g = await call('/api/v1/auth/google', { method: 'POST', body: { credential: 'x'.repeat(30) } });
    assert.equal(g.status, 400);
    assert.equal((await g.json()).error.code, 'GOOGLE_LOGIN_DISABLED');
  });
});

test('master data: permissions, create, update with version, soft delete', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.manager', role: 'MANAGER', password: PW });
    await f.addUser({ username: 'test.op', role: 'OPERATOR', password: PW });
    const mgr = await login('test.manager');
    const op = await login('test.op');

    assert.equal((await call('/api/v1/vehicles')).status, 401);
    assert.equal((await call('/api/v1/vehicles', { token: op.token })).status, 200);
    const opCreate = await call('/api/v1/vehicles', { method: 'POST', token: op.token, body: { Vehicle_No: 'TEST 0001' } });
    assert.equal(opCreate.status, 403);

    const created = await call('/api/v1/vehicles', { method: 'POST', token: mgr.token, body: { Vehicle_No: 'test 0001', Capacity: '10+1' } });
    assert.equal(created.status, 201);
    const v = (await created.json()).data;
    assert.equal(v.Vehicle_ID, 'VEH-0001');
    assert.equal(v.Vehicle_No, 'TEST 0001');

    const bad = await call('/api/v1/vehicles', { method: 'POST', token: mgr.token, body: { Vehicle_No: 'TEST 0001' } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error.details.fields.Vehicle_No, /already used/);

    const noVersion = await call(`/api/v1/vehicles/${v.Vehicle_ID}`, { method: 'PATCH', token: mgr.token, body: { Notes: 'x' } });
    assert.equal(noVersion.status, 400);
    const upd = await call(`/api/v1/vehicles/${v.Vehicle_ID}`, { method: 'PATCH', token: mgr.token, body: { expectedVersion: 1, Notes: 'Test note' } });
    assert.equal(upd.status, 200);
    assert.equal((await upd.json()).data.Version, 2);

    assert.equal((await call(`/api/v1/vehicles/${v.Vehicle_ID}?expectedVersion=2`, { method: 'DELETE', token: op.token })).status, 403);
    assert.equal((await call(`/api/v1/vehicles/${v.Vehicle_ID}`, { method: 'DELETE', token: mgr.token })).status, 400);
    assert.equal((await call(`/api/v1/vehicles/${v.Vehicle_ID}?expectedVersion=2`, { method: 'DELETE', token: mgr.token })).status, 204);
    assert.equal((await call(`/api/v1/vehicles/${v.Vehicle_ID}`, { token: mgr.token })).status, 404);

    for (const path of ['drivers', 'routes', 'vendors', 'fuel-cards']) {
      assert.equal((await call(`/api/v1/${path}`, { token: op.token })).status, 200, path);
    }
  });
});

test('cost fields: vehicle EMI / insurance cost and driver salary only for Super Admin and Admin', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.admin3', role: 'ADMIN', password: PW });
    await f.addUser({ username: 'test.manager3', role: 'MANAGER', password: PW });
    await f.addUser({ username: 'test.cb3', role: 'CB_ADMIN', password: PW });
    const admin = await login('test.admin3'); const mgr = await login('test.manager3'); const cb = await login('test.cb3');
    const made = await call('/api/v1/drivers', { method: 'POST', token: admin.token, body: { Driver_Name: 'TESTDRIVER SAL', Monthly_Salary: 21000 } });
    assert.equal(made.status, 201);
    const d = (await made.json()).data;
    assert.equal(d.Monthly_Salary, 21000);
    for (const who of [mgr, cb]) {
      const list = (await (await call('/api/v1/drivers', { token: who.token })).json()).data;
      const mine = list.find((x) => x.Driver_ID === d.Driver_ID);
      assert.equal('Monthly_Salary' in mine, false);
      assert.equal('Monthly_Benefits' in mine, false);
      assert.equal('Monthly_Salary' in (await (await call(`/api/v1/drivers/${d.Driver_ID}`, { token: who.token })).json()).data, false);
    }
    // A manager's edit cannot change the salary, and the answer does not show it
    const upd = await call(`/api/v1/drivers/${d.Driver_ID}`, { method: 'PATCH', token: mgr.token, body: { expectedVersion: 1, Monthly_Salary: 1, Mobile: '9876543210' } });
    assert.equal(upd.status, 200);
    assert.equal('Monthly_Salary' in (await upd.json()).data, false);
    assert.equal((await (await call(`/api/v1/drivers/${d.Driver_ID}`, { token: admin.token })).json()).data.Monthly_Salary, 21000);
    // Vehicles: EMI / insurance cost hidden the same way
    const veh = await call('/api/v1/vehicles', { method: 'POST', token: admin.token, body: { Vehicle_No: 'TEST 0091', EMI_Lease_Monthly: 30000 } });
    const vid = (await veh.json()).data.Vehicle_ID;
    const seen = (await (await call(`/api/v1/vehicles/${vid}`, { token: mgr.token })).json()).data;
    assert.equal('EMI_Lease_Monthly' in seen, false);
    assert.equal(seen.Vehicle_No, 'TEST 0091');
  });
});

test('trips: permissions, duplicate refused with 409, list totals, import is Super Admin only', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.manager', role: 'MANAGER', password: PW });
    await f.addUser({ username: 'test.viewer', role: 'VIEWER', password: PW });
    const mgr = await login('test.manager');
    const viewer = await login('test.viewer');

    const veh = await call('/api/v1/vehicles', { method: 'POST', token: mgr.token, body: { Vehicle_No: 'TEST 0009' } });
    const { Vehicle_ID } = (await veh.json()).data;
    const body = { Trip_Date: '2026-02-27', Vehicle_ID, Driver_Name: 'Test Driver', Route_Name: 'Test route', Start_KM: 10, Closing_KM: 50 };

    assert.equal((await call('/api/v1/trips', { method: 'POST', token: viewer.token, body })).status, 403);
    const first = await call('/api/v1/trips', { method: 'POST', token: mgr.token, body });
    assert.equal(first.status, 201);
    assert.equal((await first.json()).data.Trip_ID, 'TRP-000001');
    const again = await call('/api/v1/trips', { method: 'POST', token: mgr.token, body });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).error.code, 'DUPLICATE_TRIP');

    const list = await call('/api/v1/trips?from=2026-02-01&to=2026-02-28', { token: viewer.token });
    const lj = await list.json();
    assert.equal(lj.total, 1);
    assert.equal(lj.summary.km, 40);
    const last = await call(`/api/v1/trips/last?vehicleId=${Vehicle_ID}`, { token: viewer.token });
    assert.equal((await last.json()).data.Closing_KM, 50);

    assert.equal((await call('/api/v1/trips/import', { method: 'POST', token: mgr.token, body: { dryRun: true } })).status, 403);
  });
});

test('cleaning: permissions, duplicate 409, working days and monthly report', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.manager', role: 'MANAGER', password: PW });
    await f.addUser({ username: 'test.viewer', role: 'VIEWER', password: PW });
    const mgr = await login('test.manager');
    const viewer = await login('test.viewer');
    const veh = await call('/api/v1/vehicles', { method: 'POST', token: mgr.token, body: { Vehicle_No: 'TEST 0010' } });
    const { Vehicle_ID } = (await veh.json()).data;
    const body = { Cleaning_Date: '2026-02-02', Vehicle_ID, Driver_Name: 'Test Driver', Cleaning_Status: 'OK', Alcohol_Check: 'OK', Uniform_Check: 'OK' };
    // A new entry needs its documents (28 Dec 2026): without them → 400; upload fake copies first.
    const noDocs = await call('/api/v1/cleaning', { method: 'POST', token: mgr.token, body });
    assert.equal(noDocs.status, 400);
    assert.match((await noDocs.json()).error.message, /Attach first: Gate entry register, Alcohol check report/);
    body.documents = await uploadDocs(call, mgr.token, 'cleaning', ['gate-register', 'alcohol-report']);

    assert.equal((await call('/api/v1/cleaning', { method: 'POST', token: viewer.token, body })).status, 403);
    const first = await call('/api/v1/cleaning', { method: 'POST', token: mgr.token, body });
    assert.equal(first.status, 201);
    assert.equal((await first.json()).data.Eligible, 'Yes');
    const again = await call('/api/v1/cleaning', { method: 'POST', token: mgr.token, body });
    assert.equal(again.status, 409);

    // Cleaning amount = cost figure: Super Admin / Admin only.
    await f.addUser({ username: 'test.admin', role: 'ADMIN', password: PW });
    const admin = await login('test.admin');
    // 26 Dec 2026: the cleaning amount lives in Daily entry – anyone who can edit cleaning sets working days, readers see it.
    assert.equal((await call('/api/v1/cleaning/working-days/2026-02', { method: 'PUT', token: viewer.token, body: { Working_Days: 24 } })).status, 403);
    assert.equal((await call('/api/v1/cleaning/working-days/2026-02', { method: 'PUT', token: mgr.token, body: { Working_Days: 24 } })).status, 200);
    assert.equal((await call('/api/v1/cleaning/summary/2026-02', { token: viewer.token })).status, 200);
    assert.equal((await call('/api/v1/cleaning/working-days/2026-02', { method: 'PUT', token: admin.token, body: { Working_Days: 25 } })).status, 200);
    const rep = await (await call('/api/v1/cleaning/summary/2026-02', { token: admin.token })).json();
    assert.equal(rep.data.totals.payable, 100);
    assert.equal((await call('/api/v1/cleaning/summary/2026-2', { token: admin.token })).status, 400);
  });
});

test('overtime, approvals and audit log: permissions over HTTP', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.operator', role: 'OPERATOR', password: PW });
    await f.addUser({ username: 'test.supervisor', role: 'SUPERVISOR', password: PW });
    await f.addUser({ username: 'test.admin', role: 'ADMIN', password: PW });
    const opr = await login('test.operator');
    const sup = await login('test.supervisor');
    const admin = await login('test.admin');
    const veh = await call('/api/v1/vehicles', { method: 'POST', token: admin.token, body: { Vehicle_No: 'TEST 0020' } });
    const { Vehicle_ID } = (await veh.json()).data;
    const drv = await call('/api/v1/drivers', { method: 'POST', token: admin.token, body: { Driver_Name: 'TEST OT DRIVER' } });
    const { Driver_ID } = (await drv.json()).data;

    const rules = await (await call('/api/v1/overtime/rules', { token: opr.token })).json();
    assert.equal(rules.data.rules[0].id, 'OT-001');
    const body = { OT_Date: '2026-02-20', Driver_ID, Vehicle_ID, Applied_Slab_ID: 'OT-001', Trip_KM: 20 };
    body.documents = await uploadDocs(call, opr.token, 'overtime', ['entry-pass', 'gate-register']);
    const made = await call('/api/v1/overtime', { method: 'POST', token: opr.token, body });
    assert.equal(made.status, 201);
    const ot = (await made.json()).data;
    assert.equal(ot.Calculated_OT_Amount, 75);
    assert.equal((await call('/api/v1/overtime', { method: 'POST', token: opr.token, body })).status, 409);

    // operators enter but do not approve, and see no OT report or audit log
    assert.equal((await call('/api/v1/approvals', { token: opr.token })).status, 403);
    assert.equal((await call('/api/v1/overtime/report?month=2026-02', { token: opr.token })).status, 403);
    assert.equal((await call('/api/v1/overtime/report?month=2026-02', { token: sup.token })).status, 403);
    assert.equal((await call('/api/v1/audit', { token: opr.token })).status, 403);

    const list = await (await call('/api/v1/approvals', { token: sup.token })).json();
    assert.equal(list.data[0].id, ot.OT_ID);
    const dec = await (await call('/api/v1/approvals/decide', { method: 'POST', token: sup.token, body: { entity: 'overtime', action: 'approve', items: [{ id: ot.OT_ID, version: ot.Version }] } })).json();
    assert.deepEqual(dec.data.done, [ot.OT_ID]);
    const rep = await (await call('/api/v1/overtime/report?month=2026-02', { token: admin.token })).json();
    assert.equal(rep.data.totals.payable, 75);
    // data entry prints the overtime payment sheet (approved, after the cap) from Daily entry › Overtime
    const pay = await (await call('/api/v1/overtime/payment?from=2026-02-01&to=2026-02-28', { token: opr.token })).json();
    assert.equal(pay.data.total, 75);
    assert.equal(pay.data.rows.length, 1);
    assert.ok('Bank_Acc_No' in pay.data.rows[0]);
    const audit = await (await call('/api/v1/audit?entity=overtime', { token: admin.token })).json();
    assert.ok(audit.total >= 2);
  });
});

test('refresh: signed-in users can drop the sheet cache, at most once every 15 seconds', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.operator2', role: 'OPERATOR', password: PW });
    const opr = await login('test.operator2');
    assert.equal((await call('/api/v1/refresh', { method: 'POST' })).status, 401);
    const first = await (await call('/api/v1/refresh', { method: 'POST', token: opr.token })).json();
    assert.equal(first.data.refreshed, true);
    const second = await (await call('/api/v1/refresh', { method: 'POST', token: opr.token })).json();
    assert.equal(second.data.refreshed, false);
  });
});

test('user names: any signed-in user gets display names only (no usernames or roles)', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.viewer9', role: 'VIEWER', password: PW });
    const v = await login('test.viewer9');
    assert.equal((await call('/api/v1/users/names')).status, 401);
    const res = await (await call('/api/v1/users/names', { token: v.token })).json();
    const me = res.data.find((u) => u.name === 'Test test.viewer9');
    assert.ok(me && me.id);
    assert.deepEqual(Object.keys(me).sort(), ['id', 'name']);
    assert.equal((await call('/api/v1/users', { token: v.token })).status, 403);
  });
});


test('storage: only Super Admin and C&B Admin – never the client Admin or others', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.super', role: 'SUPER_ADMIN', password: PW });
    await f.addUser({ username: 'test.cb', role: 'CB_ADMIN', password: PW });
    await f.addUser({ username: 'test.admin', role: 'ADMIN', password: PW });
    await f.addUser({ username: 'test.op', role: 'OPERATOR', password: PW });
    for (const [who, status] of [['test.super', 200], ['test.cb', 200], ['test.admin', 403], ['test.op', 403]]) {
      const { token } = await login(who);
      const res = await call('/api/v1/storage', { token });
      assert.equal(res.status, status, who);
      if (status === 200) {
        const d = (await res.json()).data;
        assert.ok(d.main.cells > 0);
        assert.equal(d.status.configured, false); // no archive sheet in this test
      }
    }
    const cb = await login('test.cb');
    const admin = await login('test.admin');
    assert.equal((await call('/api/v1/storage/archive', { method: 'POST', token: admin.token, body: { confirm: true } })).status, 403);
    assert.equal((await call('/api/v1/storage/archive', { method: 'POST', token: cb.token, body: {} })).status, 400);
    assert.equal((await call('/api/v1/storage/archive', { method: 'POST', token: cb.token, body: { confirm: true } })).status, 400); // not set up
    const me = await call('/api/v1/auth/me', { token: cb.token });
    if (me.status === 200) assert.ok((await me.json()).data.permissions.includes('storage:read'));
  });
});

test('MIS pack works on the live setup (archive on, no test clock)', { skip }, async () => {
  const f = createAuthFixture();
  const { createFakeSheets } = require('./helpers/fakeSheets');
  const { TABS } = require('../src/config/sheets.map');
  const arch = createFakeSheets(Object.fromEntries(Object.values(TABS).map((t) => [t.name, [t.columns]])));
  // As in production: no clock is passed to the app.
  const app = createApp({ config: f.config, db: f.db, logger: silent, googleVerify: null, passwordParams: f.passwordParams, archiveClient: arch });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await f.addUser({ username: 'mis.admin', role: 'SUPER_ADMIN', password: PW });
    const login = await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'mis.admin', password: PW }) })).json();
    const auth = { Authorization: `Bearer ${login.data.accessToken}` };
    for (const qs of ['from=2026-12-01&to=2026-12-27', 'from=2026-01-01&to=2026-12-27', 'month=2026-11']) {
      const res = await fetch(`${base}/api/v1/reports/mis-pack?${qs}`, { headers: auth });
      assert.equal(res.status, 200, `${qs}: ${await res.clone().text()}`);
      const j = await res.json();
      assert.ok(Array.isArray(j.data.months), qs);
    }
  } finally { await new Promise((r) => server.close(r)); }
});

test('fast writes (Cloudflare): sign in, refresh twice, log out – sessions written in the background', { skip }, async () => {
  await withServer(async ({ login, f, call }) => {
    await f.addUser({ username: 'test.op', password: PW });
    const r = await login('test.op');
    const h = { 'X-Requested-With': 'OTMS' };
    const r1 = await call('/api/v1/auth/refresh', { method: 'POST', cookie: r.cookie, headers: h });
    assert.equal(r1.status, 200);
    const c1 = r1.headers.getSetCookie().find((c) => c.startsWith('otms_rt=')).split(';')[0];
    const r2 = await call('/api/v1/auth/refresh', { method: 'POST', cookie: c1, headers: h });
    assert.equal(r2.status, 200, 'second refresh uses the rotated token kept in memory');
    const c2 = r2.headers.getSetCookie().find((c) => c.startsWith('otms_rt=')).split(';')[0];
    await f.db.flush();
    // After the background writes, a fresh read of the sheet agrees with memory: the newest token works, the old does not.
    f.db.cache.clear();
    // The token used just before: "refreshed in another tab" (409) inside the short grace window, as without fast writes.
    assert.equal((await call('/api/v1/auth/refresh', { method: 'POST', cookie: c1, headers: h })).status, 409);
    const r3 = await call('/api/v1/auth/refresh', { method: 'POST', cookie: c2, headers: h });
    assert.equal(r3.status, 200, 'the newest token works after the sheet is read fresh');
    const c3 = r3.headers.getSetCookie().find((c) => c.startsWith('otms_rt=')).split(';')[0];
    const out = await call('/api/v1/auth/logout', { method: 'POST', cookie: c3, headers: h });
    assert.equal(out.status, 204);
    assert.equal((await call('/api/v1/auth/refresh', { method: 'POST', cookie: c3, headers: h })).status, 401);
  }, { fastWrites: true });
});

test('10 am mail outbox: only the Apps Script with the private key can read it', { skip }, async () => {
  const f = createAuthFixture();
  const KEY = 'test-only-key-0123456789abcdef';
  const app = createApp({ config: { ...f.config, mail: { scriptKey: KEY } }, db: f.db, logger: silent, googleVerify: null, passwordParams: f.passwordParams, clock: f.clock });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/v1/system/digest/outbox`)).status, 401);
    assert.equal((await fetch(`${base}/api/v1/system/digest/outbox`, { headers: { 'X-OTMS-Key': 'wrong-key-0123456789abcdefgh' } })).status, 401);
    const ok = await fetch(`${base}/api/v1/system/digest/outbox`, { headers: { 'X-OTMS-Key': KEY } });
    assert.equal(ok.status, 200);
    const box = (await ok.json()).data;
    assert.equal(box.mode, 'test');
    assert.ok(Array.isArray(box.mails));
    const rep = await fetch(`${base}/api/v1/system/digest/outbox/sent`, { method: 'POST', headers: { 'X-OTMS-Key': KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ test: true, sent: [] }) });
    assert.equal(rep.status, 200);
  } finally { server.close(); }
});

test('sms API: data entry may use SMS (31 Dec 2026) but not go live or delete; admins see the status; the OpenSMS key is never returned', { skip }, async () => {
  await withServer(async ({ call, login, f }) => {
    await f.addUser({ username: 'sms.op', password: PW });
    await f.addUser({ username: 'sms.admin', role: 'ADMIN', password: PW });
    const op = await login('sms.op');
    assert.equal((await call('/api/v1/sms/status', { token: op.token })).status, 200);
    assert.notEqual((await call('/api/v1/sms/employees', { token: op.token })).status, 403); // SMS setup lists (the test sheet has no SMS tabs)
    assert.equal((await call('/api/v1/sms/settings', { method: 'PUT', token: op.token, body: { mode: 'live' } })).status, 403); // live: Super Admin only
    await f.addUser({ username: 'sms.viewer', role: 'VIEWER', password: PW });
    const vw = await login('sms.viewer');
    assert.equal((await call('/api/v1/sms/status', { token: vw.token })).status, 403);
    const ad = await login('sms.admin');
    const st = await call('/api/v1/sms/status', { token: ad.token });
    assert.equal(st.status, 200);
    const text = await st.text();
    const data = JSON.parse(text).data;
    assert.equal(data.mode, 'test');
    assert.equal(typeof data.configured, 'boolean');
    assert.ok(!/opensms_[A-Za-z0-9]|"apiKey"/.test(text), 'no key value in the answer (only the secret name)');
    // Going live is for the Super Admin only.
    const live = await call('/api/v1/sms/settings', { method: 'PUT', token: ad.token, body: { mode: 'live' } });
    assert.equal(live.status, 403);
    // Built-in Tamil templates are there from the start.
    const t = await (await call('/api/v1/sms/templates', { token: ad.token })).json();
    assert.ok(t.data.some((x) => x.Template_ID === 'BUILTIN-BRK-TA' && x.parts === 1));
  });
});

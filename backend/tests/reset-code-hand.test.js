'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const path = require('node:path').join(__dirname, '..');
const { createAuthFixture } = require(path + '/tests/helpers/authFixture');
const { createAuthService } = require(path + '/src/services/auth.service');
test('hand-typed credentials row (User_ID + Reset_Code only)', async () => {
  const f = createAuthFixture();
  const a = createAuthService({ db: f.db, config: f.config, clock: f.clock, passwordParams: f.passwordParams });
  const u = await f.addUser({ username: 'test.hand' });
  const tab = f.auth.tabs.get('Credentials');
  const h = tab[0]; const row = Array(h.length).fill(''); row[h.indexOf('User_ID')] = u.User_ID; row[h.indexOf('Reset_Code')] = 'Hand2027code';
  tab.push(row); f.db.cache.clear();
  const r = await a.login({ identifier: 'test.hand', password: 'Hand2027code', meta: { ip: '1' } });
  assert.equal(r.user.mustChangePassword, true);
  const ch = await a.changePassword({ user: { id: u.User_ID, sessionId: r.user.sessionId }, currentPassword: 'Hand2027code', newPassword: 'MyOwnPass2027', meta: {} });
  assert.ok(ch);
  const r2 = await a.login({ identifier: 'test.hand', password: 'MyOwnPass2027', meta: { ip: '1' } });
  assert.equal(r2.user.mustChangePassword, false);
});

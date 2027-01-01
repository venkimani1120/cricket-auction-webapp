// Smoke test: needs MONGODB_URI and ADMIN_PASSWORD
const assert = require('assert');
const { spawn } = require('child_process');
const base = 'http://localhost:3999/api/';
const server = spawn('node', ['server.js'], { env: { ...process.env, PORT: '3999' }, stdio: 'inherit' });
const call = (path, method = 'GET', body, admin = true) => fetch(base + path, {
  method,
  headers: { 'Content-Type': 'application/json', 'x-key': admin ? encodeURIComponent(process.env.ADMIN_PASSWORD) : '' },
  body: body && JSON.stringify(body),
});

(async () => {
  for (let i = 0; ; i++) {
    try { await call('seasons'); break; } catch (e) { if (i > 50) throw e; await new Promise(r => setTimeout(r, 200)); }
  }
  assert.strictEqual((await call('seasons', 'POST', { name: 'x' }, false)).status, 401);
  const { id } = await (await call('seasons', 'POST', { name: 'CI season' })).json();
  const state = { teams: [], players: [{ name: 'A', mobile: '9999999999' }], cur: null, bid: 0, lead: null };
  assert.strictEqual((await call('seasons/' + id, 'PUT', { state, version: 1 })).status, 200);
  assert.strictEqual((await call('seasons/' + id, 'PUT', { state, version: 1 })).status, 409);
  const guest = await (await call('seasons/' + id, 'GET', undefined, false)).json();
  assert.strictEqual(guest.state.players[0].mobile, undefined);
  // delete season
  assert.strictEqual((await call('seasons/' + id, 'DELETE', undefined, false)).status, 401);
  assert.strictEqual((await call('seasons/' + id, 'DELETE')).status, 204);
  assert.strictEqual((await call('seasons/' + id)).status, 404);
  assert.ok(!(await (await call('seasons')).json()).some(s => s.id === id));
  // master list
  assert.strictEqual((await call('players', 'GET', undefined, false)).status, 401);
  const mobile = '9' + String(Date.now()).slice(-9);
  const add = await (await call('players', 'POST', { players: [{ name: 'M1', city: 'C', mobile }, { name: 'M1 again', city: 'C', mobile }, { name: '', city: 'C', mobile: '1' }] })).json();
  assert.deepStrictEqual([add.added, add.duplicates, add.invalid], [1, 1, 1]);
  const list = await (await call('players')).json();
  const m = list.find(p => p.id === add.ids[0]);
  assert.strictEqual(m.role, 'Batsman');
  assert.strictEqual((await call('players/' + m.id, 'PUT', { ...m, name: 'M1 edited' })).status, 204);
  assert.strictEqual((await call('players/' + m.id, 'DELETE')).status, 204);
  assert.ok(!(await (await call('players')).json()).some(p => p.id === m.id));
  console.log('All checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.kill());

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
  console.log('All checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.kill());

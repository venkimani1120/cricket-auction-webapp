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
  // admin sessions: password -> token, token works, logout kills it
  assert.strictEqual((await call('login', 'POST', { password: 'wrong' }, false)).status, 401);
  const { token } = await (await call('login', 'POST', { password: process.env.ADMIN_PASSWORD }, false)).json();
  const withToken = (path, method = 'GET') => fetch(base + path, { method, headers: { 'x-token': token } });
  assert.strictEqual((await withToken('players')).status, 200);
  assert.strictEqual((await withToken('session/touch', 'POST')).status, 204);
  assert.strictEqual((await withToken('session')).status, 204);
  assert.strictEqual((await withToken('logout', 'POST')).status, 204);
  assert.strictEqual((await withToken('players')).status, 401);
  // routes: / goes to the guest page, both pages serve the app
  const root = await fetch('http://localhost:3999/', { redirect: 'manual' });
  assert.deepStrictEqual([root.status, root.headers.get('location')], [302, '/watch']);
  for (const path of ['/watch', '/admin']) assert.ok((await (await fetch('http://localhost:3999' + path)).text()).includes('<title>'));
  const { id } = await (await call('seasons', 'POST', { name: 'CI season' })).json();
  const state = { teams: [], players: [{ name: 'A', mobile: '9999999999' }], cur: null, bid: 0, lead: null };
  assert.strictEqual((await call('seasons/' + id, 'PUT', { state, version: 1 })).status, 200);
  assert.strictEqual((await call('seasons/' + id, 'PUT', { state, version: 1 })).status, 409);
  const guest = await (await call('seasons/' + id, 'GET', undefined, false)).json();
  assert.strictEqual(guest.state.players[0].mobile, undefined);
  // tournament result
  const teamState = { ...state, teams: [{ name: 'T1', captain: 'C1', purse: 1000, size: 2 }, { name: 'T2', captain: 'C2', purse: 1000, size: 2 }] };
  assert.strictEqual((await call('seasons/' + id, 'PUT', { state: teamState, version: 2 })).status, 200);
  assert.strictEqual((await call('seasons/' + id + '/result', 'PUT', { winner: 0 }, false)).status, 401);
  assert.strictEqual((await call('seasons/' + id + '/result', 'PUT', { winner: 0, runnerUp: 0 })).status, 400);
  assert.strictEqual((await call('seasons/' + id + '/result', 'PUT', { winner: 1, runnerUp: 0, note: 'Won by 5 runs', date: '2027-01-01' })).status, 204);
  const tour = (await (await call('tournaments', 'GET', undefined, false)).json()).find(t => t.id === id);
  assert.strictEqual(tour.teams[tour.result.winner].name, 'T2');
  assert.ok(!JSON.stringify(tour).includes('9999999999')); // no mobile numbers
  // viewers + chat
  const vid = 'testviewer' + Date.now();
  const pres = await (await call('seasons/' + id + '/presence', 'POST', { vid, name: 'Guest A' }, false)).json();
  assert.deepStrictEqual([pres.live, pres.total], [1, 1]);
  assert.strictEqual((await call('seasons/' + id + '/viewers', 'GET', undefined, false)).status, 401);
  assert.strictEqual((await (await call('seasons/' + id + '/viewers')).json()).list[0].name, 'Guest A');
  assert.strictEqual((await call('seasons/' + id + '/chat', 'POST', { vid, name: 'Guest A', text: 'x'.repeat(300) }, false)).status, 201);
  assert.strictEqual((await call('seasons/' + id + '/chat', 'POST', { vid, name: 'Guest A', text: 'again' }, false)).status, 429);
  assert.strictEqual((await call('seasons/' + id + '/chat', 'POST', { text: 'Welcome all' })).status, 201);
  const msgs = await (await call('seasons/' + id + '/chat', 'GET', undefined, false)).json();
  assert.deepStrictEqual(msgs.map(m => [m.name, m.text.length]), [['Guest A', 240], ['Auctioneer', 11]]);
  assert.strictEqual((await call('chat/' + msgs[0].id, 'DELETE', undefined, false)).status, 401);
  assert.strictEqual((await call('chat/' + msgs[0].id, 'DELETE')).status, 204);
  // schedule: guests wait for the auction time
  const future = new Date(Date.now() + 3600e3).toISOString();
  assert.strictEqual((await call('seasons/' + id + '/schedule', 'PUT', { auctionAt: future, matchFrom: '2027-02-10', matchTo: '2027-02-09' })).status, 400);
  assert.strictEqual((await call('seasons/' + id + '/schedule', 'PUT', { auctionAt: future, matchFrom: '2027-02-10', matchTo: '2027-02-12' }, false)).status, 401);
  assert.strictEqual((await call('seasons/' + id + '/schedule', 'PUT', { auctionAt: future, matchFrom: '2027-02-10', matchTo: '2027-02-12' })).status, 204);
  const listed = (await (await call('seasons', 'GET', undefined, false)).json()).find(s => s.id === id);
  assert.deepStrictEqual([listed.open, listed.matches], [false, { from: '2027-02-10', to: '2027-02-12' }]);
  assert.strictEqual((await call('seasons/' + id, 'GET', undefined, false)).status, 403);
  assert.strictEqual((await call('seasons/' + id + '/chat', 'GET', undefined, false)).status, 403);
  assert.strictEqual((await call('seasons/' + id)).status, 200);
  assert.strictEqual((await call('seasons/' + id + '/schedule', 'PUT', { auctionAt: new Date(Date.now() - 1000).toISOString(), matchFrom: '2027-02-10' })).status, 204);
  assert.strictEqual((await call('seasons/' + id, 'GET', undefined, false)).status, 200);
  // delete season
  assert.strictEqual((await call('seasons/' + id, 'DELETE', undefined, false)).status, 401);
  assert.strictEqual((await call('seasons/' + id, 'DELETE')).status, 204);
  assert.strictEqual((await call('seasons/' + id)).status, 404);
  assert.ok(!(await (await call('seasons')).json()).some(s => s.id === id));
  // master list
  assert.strictEqual((await call('players', 'GET', undefined, false)).status, 401);
  const mobile = '9' + String(Date.now()).slice(-9);
  const add = await (await call('players', 'POST', { players: [{ name: 'M1', city: 'C', mobile }, { name: 'M2', city: 'C', mobile }, { name: 'm1 ', city: 'C', mobile }, { name: 'M3', mobile }, { name: '', city: 'C', mobile: '1' }] })).json();
  assert.deepStrictEqual([add.added, add.duplicates, add.invalid], [3, 1, 1]); // same mobile is fine, same name + mobile is not; city is optional
  const list = await (await call('players')).json();
  const m = list.find(p => add.ids.includes(p.id) && p.name === 'M1');
  assert.strictEqual(m.role, ''); // optional fields stay empty
  assert.strictEqual((await call('players/' + m.id, 'PUT', { ...m, name: 'M1 edited' })).status, 204);
  assert.strictEqual((await call('players/' + m.id, 'PUT', { ...m, name: 'M2' })).status, 409);
  assert.strictEqual((await call('players/' + m.id, 'DELETE')).status, 204);
  assert.strictEqual((await call('players/delete', 'POST', { ids: add.ids }, false)).status, 401);
  assert.strictEqual((await (await call('players/delete', 'POST', { ids: add.ids })).json()).deleted, 2);
  assert.ok(!(await (await call('players')).json()).some(p => p.id === m.id));
  console.log('All checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.kill());

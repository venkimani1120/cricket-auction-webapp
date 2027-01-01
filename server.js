const express = require('express');
const { randomUUID, randomBytes, createHash, timingSafeEqual } = require('crypto');
const { MongoClient } = require('mongodb');
const { MONGODB_URI, ADMIN_PASSWORD, MONGODB_DB = 'cricket_auction', PORT = 3000, ANDROID_SHA256 = '' } = process.env;
// Android app (Trusted Web Activity): the upload key below, plus any extra certificate fingerprints in
// ANDROID_SHA256 (comma separated), e.g. the Play App Signing key shown in Play Console
const ANDROID_PACKAGE = 'com.venkimani.cricketauction';
const ANDROID_CERTS = ['6C:23:ED:F4:42:1D:47:9C:8B:6B:BF:65:C2:4F:E7:5D:BD:BD:08:51:94:28:DE:C4:DF:2D:66:91:D4:8A:6B:02',
  ...ANDROID_SHA256.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)];
if (!MONGODB_URI || !ADMIN_PASSWORD) throw new Error('Set MONGODB_URI and ADMIN_PASSWORD');

const adminKey = Buffer.from(encodeURIComponent(ADMIN_PASSWORD));
const passwordOk = v => { const k = Buffer.from(String(v || '')); return k.length === adminKey.length && timingSafeEqual(k, adminKey); };
// admin = a valid session token (x-token) from /api/login, or the password itself (x-key, for scripts and tests)
const isAdmin = req => !!req.admin;
const admin = (req, res, next) => isAdmin(req) ? next() : res.sendStatus(401);
const wrap = fn => (req, res, next) => fn(req, res).catch(next);

const ROLES = ['Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'], BATS = ['Right hand', 'Left hand'], BOWLS = ['None', 'Right arm', 'Left arm'];
const str = v => String(v ?? '').trim().slice(0, 80);
// season schedule: auction start (any ISO time) and match days (one date, or a first and last date)
const dayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
const cleanSchedule = b => {
  const at = b.auctionAt ? new Date(b.auctionAt) : null, from = b.matchFrom || null, to = b.matchTo || from;
  if ((at && isNaN(at)) || (from && (!dayOk(from) || !dayOk(to) || to < from)) || (!from && b.matchTo)) return null;
  return { auctionAt: at, matches: from ? { from, to } : null };
};
const pickOf = (list, v) => list.find(x => x.toLowerCase() === str(v).toLowerCase()) || list[0];
// master-list player from untrusted input; null when required fields are missing
const cleanPlayer = b => {
  const p = { name: str(b.name), city: str(b.city), mobile: str(b.mobile).replace(/[\s-]/g, ''), role: pickOf(ROLES, b.role), bat: pickOf(BATS, b.bat), bowl: pickOf(BOWLS, b.bowl) };
  return p.name && p.city && /^\+?\d{10,15}$/.test(p.mobile) ? p : null;
};

async function main() {
  const client = await MongoClient.connect(MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  const db = client.db(MONGODB_DB), col = db.collection('seasons'), master = db.collection('players');
  await master.createIndex({ mobile: 1 }, { unique: true });
  // viewers and chat expire on their own: viewers after 24h without a visit, messages after 7 days
  const viewers = db.collection('viewers'), chat = db.collection('chat');
  await viewers.createIndex({ season: 1, lastSeen: -1 });
  await viewers.createIndex({ lastSeen: 1 }, { expireAfterSeconds: 86400 });
  await chat.createIndex({ season: 1, at: -1 });
  await chat.createIndex({ at: 1 }, { expireAfterSeconds: 7 * 86400 });
  const LIVE_MS = 40000, lastPost = new Map();
  const counts = async season => {
    const [live, total, s] = await Promise.all([
      viewers.countDocuments({ season, lastSeen: { $gt: new Date(Date.now() - LIVE_MS) } }),
      viewers.countDocuments({ season }),
      col.findOne({ _id: season }, { projection: { peak: 1 } }),
    ]);
    return { live, total, peak: Math.max(s?.peak || 0, live) };
  };
  // guests can only reach a season once its auction time has come; 404 missing, 403 not open yet, 0 ok
  const access = async (id, req) => {
    const s = await col.findOne({ _id: id }, { projection: { auctionAt: 1 } });
    return !s ? 404 : !isAdmin(req) && s.auctionAt && s.auctionAt > new Date() ? 403 : 0;
  };
  const vidOk = v => /^[a-z0-9]{8,40}$/i.test(String(v || ''));
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render terminates HTTPS in front of the app
  app.use(express.json({ limit: '2mb' }));
  // admin sessions: token hash stored with an expiry that only real activity extends (polling does not)
  const SESSION_MS = 60 * 60e3, sessions = db.collection('sessions'), known = new Map();
  await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  const hash = t => createHash('sha256').update(String(t)).digest('hex');
  const tokenOk = async t => {
    if (!t) return false;
    const h = hash(t), now = Date.now();
    if ((known.get(h) || 0) > now) return true;
    const s = await sessions.findOne({ _id: h });
    if (!s || +s.expiresAt <= now) return known.delete(h), false;
    known.set(h, +s.expiresAt);
    return true;
  };
  app.use('/api', (req, res, next) => {
    if (passwordOk(req.get('x-key'))) { req.admin = true; return next(); }
    tokenOk(req.get('x-token')).then(ok => { req.admin = ok; next(); }, next);
  });
  // index.html is never cached so a new deploy shows up on the next page load
  // one page, two entry points: /watch for guests (the link to share) and /admin for the auctioneer
  app.get('/', (req, res) => res.redirect('/watch'));
  // lets Android open /watch as a full-screen app instead of a browser tab
  app.get('/.well-known/assetlinks.json', (req, res) => res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: [...new Set(ANDROID_CERTS)] },
  }]));
  app.get(['/watch', '/admin'], (req, res) => res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: 'public' }));
  app.use(express.static('public', { index: false }));

  app.get('/healthz', wrap(async (req, res) => {
    await db.command({ ping: 1 });
    res.send('ok');
  }));
  const fails = new Map(); // ip -> [count, first failure time]
  app.post('/api/login', wrap(async (req, res) => {
    const f = fails.get(req.ip), now = Date.now();
    if (f && f[0] >= 10 && now - f[1] < 15 * 60e3) return res.sendStatus(429); // 10 wrong tries per 15 minutes
    if (!passwordOk(encodeURIComponent(String(req.body?.password ?? '')))) {
      fails.set(req.ip, f && now - f[1] < 15 * 60e3 ? [f[0] + 1, f[1]] : [1, now]);
      if (fails.size > 5000) fails.clear();
      return res.sendStatus(401);
    }
    fails.delete(req.ip);
    const token = randomBytes(32).toString('base64url'), expiresAt = new Date(now + SESSION_MS);
    await sessions.insertOne({ _id: hash(token), expiresAt });
    known.set(hash(token), +expiresAt);
    res.json({ token, expiresAt });
  }));
  app.get('/api/session', admin, (req, res) => res.sendStatus(204)); // check only, does not extend
  // the page calls this when the admin is actually using it, keeping the session alive
  app.post('/api/session/touch', admin, wrap(async (req, res) => {
    const t = req.get('x-token');
    if (t) { const expiresAt = new Date(Date.now() + SESSION_MS); await sessions.updateOne({ _id: hash(t) }, { $set: { expiresAt } }); known.set(hash(t), +expiresAt); }
    res.sendStatus(204);
  }));
  app.post('/api/logout', wrap(async (req, res) => {
    const t = req.get('x-token');
    if (t) { known.delete(hash(t)); await sessions.deleteOne({ _id: hash(t) }); }
    res.sendStatus(204);
  }));
  app.get('/api/seasons', wrap(async (req, res) => {
    const list = await col.find({}, { projection: { name: 1, auctionAt: 1, matches: 1 } }).toArray(), now = Date.now();
    res.json(list.map(s => ({
      id: s._id, name: s.name, auctionAt: s.auctionAt || null, matches: s.matches || null,
      open: !s.auctionAt || +s.auctionAt <= now, startsIn: s.auctionAt ? Math.max(0, s.auctionAt - now) : 0,
    })));
  }));
  app.post('/api/seasons', admin, wrap(async (req, res) => {
    const name = String(req.body.name || '').trim(), sched = cleanSchedule(req.body);
    if (!name || !sched) return res.sendStatus(400);
    const _id = randomUUID();
    await col.insertOne({ _id, name, ...sched, version: 1, state: { teams: [], players: [], cur: null, bid: 0, lead: null } });
    res.json({ id: _id });
  }));
  app.put('/api/seasons/:id/schedule', admin, wrap(async (req, res) => {
    const sched = cleanSchedule(req.body);
    if (!sched) return res.sendStatus(400);
    const r = await col.updateOne({ _id: req.params.id }, { $set: sched });
    res.sendStatus(r.matchedCount ? 204 : 404);
  }));
  app.get('/api/seasons/:id', wrap(async (req, res) => {
    const s = await col.findOne({ _id: req.params.id });
    if (!s) return res.sendStatus(404);
    if (!isAdmin(req) && s.auctionAt && s.auctionAt > new Date()) return res.status(403).json({ auctionAt: s.auctionAt });
    if (!isAdmin(req)) s.state.players.forEach(p => delete p.mobile); // guests never receive numbers
    res.json({ state: s.state, version: s.version, result: s.result || null });
  }));
  // trophy results live outside the auction state so recording them never clashes with live bidding
  app.get('/api/tournaments', wrap(async (req, res) => {
    const list = await col.find({}, { projection: { name: 1, result: 1, 'state.teams': 1, 'state.players': 1 } }).toArray();
    res.json(list.reverse().map(s => ({
      id: s._id, name: s.name, result: s.result || null, total: s.state.players.length,
      teams: s.state.teams.map(({ name, captain }) => ({ name, captain })),
      players: s.state.players.filter(p => p.status === 'sold').map(({ id, name, role, team, price }) => ({ id, name, role, team, price })),
    })));
  }));
  app.put('/api/seasons/:id/result', admin, wrap(async (req, res) => {
    const s = await col.findOne({ _id: req.params.id }, { projection: { 'state.teams': 1, 'state.players': 1 } });
    if (!s) return res.sendStatus(404);
    const { winner, runnerUp = null, mvp = null, note, date } = req.body || {};
    if (winner === null) { await col.updateOne({ _id: s._id }, { $unset: { result: 1 } }); return res.sendStatus(204); }
    const team = v => Number.isInteger(v) && v >= 0 && v < s.state.teams.length;
    if (!team(winner) || (runnerUp !== null && (!team(runnerUp) || runnerUp === winner)) || (mvp !== null && !s.state.players.some(p => p.id === mvp))) return res.sendStatus(400);
    const result = { winner, runnerUp, mvp, note: String(note ?? '').trim().slice(0, 120), date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : '' };
    await col.updateOne({ _id: s._id }, { $set: { result } });
    res.sendStatus(204);
  }));
  // viewers: guests check in every few seconds; only the auctioneer sees who they are
  app.post('/api/seasons/:id/presence', wrap(async (req, res) => {
    const season = req.params.id, { vid } = req.body || {}, name = str(req.body?.name).slice(0, 40);
    if (!vidOk(vid) || !name) return res.sendStatus(400);
    const no = await access(season, req);
    if (no) return res.sendStatus(no);
    const now = new Date();
    await viewers.updateOne({ _id: season + ':' + vid }, { $set: { season, name, lastSeen: now }, $setOnInsert: { firstSeen: now } }, { upsert: true });
    const c = await counts(season);
    await col.updateOne({ _id: season }, { $max: { peak: c.live } });
    res.json(c);
  }));
  app.get('/api/seasons/:id/viewers', admin, wrap(async (req, res) => {
    const season = req.params.id, since = Date.now() - LIVE_MS;
    const list = await viewers.find({ season }).sort({ lastSeen: -1 }).limit(500).toArray();
    res.json({ ...(await counts(season)), list: list.map(v => ({ name: v.name, firstSeen: v.firstSeen, lastSeen: v.lastSeen, live: +v.lastSeen > since })) });
  }));
  // chat: public to everyone watching the season, latest 100 messages
  app.get('/api/seasons/:id/chat', wrap(async (req, res) => {
    const no = await access(req.params.id, req);
    if (no) return res.sendStatus(no);
    const after = new Date(+req.query.after || 0);
    const list = await chat.find({ season: req.params.id, at: { $gt: after } }).sort({ at: -1 }).limit(100).toArray();
    res.json(list.reverse().map(m => ({ id: m._id, name: m.name, text: m.text, at: +m.at, admin: !!m.admin, vid: m.admin ? '' : m.vid })));
  }));
  app.post('/api/seasons/:id/chat', wrap(async (req, res) => {
    const season = req.params.id, a = isAdmin(req), { vid } = req.body || {};
    const text = String(req.body?.text ?? '').trim().slice(0, 240), name = a ? 'Auctioneer' : str(req.body?.name).slice(0, 40);
    if (!text || !name || (!a && !vidOk(vid))) return res.sendStatus(400);
    const no = await access(season, req);
    if (no) return res.sendStatus(no);
    const who = a ? 'admin' : vid, t = Date.now();
    if (t - (lastPost.get(who) || 0) < 1500) return res.sendStatus(429); // one message every 1.5s per viewer
    lastPost.set(who, t);
    if (lastPost.size > 5000) lastPost.clear();
    await chat.insertOne({ _id: randomUUID(), season, name, text, at: new Date(t), admin: a, vid: a ? null : vid });
    res.sendStatus(201);
  }));
  app.delete('/api/chat/:mid', admin, wrap(async (req, res) => {
    await chat.deleteOne({ _id: req.params.mid });
    res.sendStatus(204);
  }));
  app.delete('/api/seasons/:id', admin, wrap(async (req, res) => {
    await Promise.all([viewers.deleteMany({ season: req.params.id }), chat.deleteMany({ season: req.params.id })]);
    const r = await col.deleteOne({ _id: req.params.id });
    res.sendStatus(r.deletedCount ? 204 : 404);
  }));
  app.put('/api/seasons/:id', admin, wrap(async (req, res) => {
    const { state, version } = req.body;
    if (!state || !Array.isArray(state.teams) || !Array.isArray(state.players)) return res.sendStatus(400);
    const r = await col.updateOne({ _id: req.params.id, version }, { $set: { state }, $inc: { version: 1 } });
    if (!r.matchedCount) return res.sendStatus(409);
    res.json({ version: version + 1 });
  }));
  // master list: every player the admin can add to any season (admin only, holds mobile numbers)
  app.get('/api/players', admin, wrap(async (req, res) => {
    const list = await master.find().sort({ name: 1 }).toArray();
    res.json(list.map(({ _id, ...p }) => ({ id: _id, ...p })));
  }));
  app.post('/api/players', admin, wrap(async (req, res) => {
    const input = Array.isArray(req.body.players) ? req.body.players.slice(0, 2000) : [];
    const docs = input.map(cleanPlayer).filter(Boolean).map(p => ({ _id: randomUUID(), ...p, createdAt: new Date() }));
    let ids = [];
    if (docs.length) {
      try { await master.insertMany(docs, { ordered: false }); }
      catch (e) { if (e.code !== 11000 && !e.writeErrors) throw e; } // duplicate mobiles are skipped
      ids = (await master.find({ _id: { $in: docs.map(d => d._id) } }, { projection: { _id: 1 } }).toArray()).map(d => d._id);
    }
    res.json({ ids, added: ids.length, duplicates: docs.length - ids.length, invalid: input.length - docs.length });
  }));
  app.put('/api/players/:id', admin, wrap(async (req, res) => {
    const p = cleanPlayer(req.body);
    if (!p) return res.sendStatus(400);
    try {
      const r = await master.updateOne({ _id: req.params.id }, { $set: p });
      res.sendStatus(r.matchedCount ? 204 : 404);
    } catch (e) { if (e.code === 11000) return res.sendStatus(409); throw e; }
  }));
  app.delete('/api/players/:id', admin, wrap(async (req, res) => {
    await master.deleteOne({ _id: req.params.id });
    res.sendStatus(204);
  }));
  app.use((err, req, res, next) => { console.error(err); res.sendStatus(500); });

  const server = app.listen(PORT, '0.0.0.0', () => console.log('Listening on ' + PORT));
  // Render sends SIGTERM before replacing an instance on deploy
  process.on('SIGTERM', () => server.close(() => client.close().finally(() => process.exit(0))));
}
main().catch(e => { console.error(e); process.exit(1); });

const express = require('express');
const { randomUUID, timingSafeEqual } = require('crypto');
const { MongoClient } = require('mongodb');
const { MONGODB_URI, ADMIN_PASSWORD, MONGODB_DB = 'cricket_auction', PORT = 3000 } = process.env;
if (!MONGODB_URI || !ADMIN_PASSWORD) throw new Error('Set MONGODB_URI and ADMIN_PASSWORD');

const adminKey = Buffer.from(encodeURIComponent(ADMIN_PASSWORD));
const isAdmin = req => {
  const k = Buffer.from(req.get('x-key') || '');
  return k.length === adminKey.length && timingSafeEqual(k, adminKey);
};
const admin = (req, res, next) => isAdmin(req) ? next() : res.sendStatus(401);
const wrap = fn => (req, res, next) => fn(req, res).catch(next);

const ROLES = ['Batsman', 'Bowler', 'All-rounder', 'Wicketkeeper'], BATS = ['Right hand', 'Left hand'], BOWLS = ['None', 'Right arm', 'Left arm'];
const str = v => String(v ?? '').trim().slice(0, 80);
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
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render terminates HTTPS in front of the app
  app.use(express.json({ limit: '2mb' }));
  // index.html is never cached so a new deploy shows up on the next page load
  app.use(express.static('public', { setHeaders: (res, path) => path.endsWith('.html') && res.set('Cache-Control', 'no-cache') }));

  app.get('/healthz', wrap(async (req, res) => {
    await db.command({ ping: 1 });
    res.send('ok');
  }));
  app.post('/api/login', admin, (req, res) => res.sendStatus(204));
  app.get('/api/seasons', wrap(async (req, res) => {
    const list = await col.find({}, { projection: { name: 1 } }).toArray();
    res.json(list.map(s => ({ id: s._id, name: s.name })));
  }));
  app.post('/api/seasons', admin, wrap(async (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!name) return res.sendStatus(400);
    const _id = randomUUID();
    await col.insertOne({ _id, name, version: 1, state: { teams: [], players: [], cur: null, bid: 0, lead: null } });
    res.json({ id: _id });
  }));
  app.get('/api/seasons/:id', wrap(async (req, res) => {
    const s = await col.findOne({ _id: req.params.id });
    if (!s) return res.sendStatus(404);
    if (!isAdmin(req)) s.state.players.forEach(p => delete p.mobile); // guests never receive numbers
    res.json({ state: s.state, version: s.version });
  }));
  app.delete('/api/seasons/:id', admin, wrap(async (req, res) => {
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

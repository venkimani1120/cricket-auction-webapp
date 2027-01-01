const express = require('express');
const { randomUUID } = require('crypto');
const { MongoClient } = require('mongodb');
const { MONGODB_URI, ADMIN_PASSWORD, PORT = 3000 } = process.env;
if (!MONGODB_URI || !ADMIN_PASSWORD) throw new Error('Set MONGODB_URI and ADMIN_PASSWORD');

const isAdmin = req => req.get('x-key') === encodeURIComponent(ADMIN_PASSWORD);
const admin = (req, res, next) => isAdmin(req) ? next() : res.sendStatus(401);
const wrap = fn => (req, res, next) => fn(req, res).catch(next);

async function main() {
  const col = (await MongoClient.connect(MONGODB_URI)).db('cricket_auction').collection('seasons');
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static('public'));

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
  app.put('/api/seasons/:id', admin, wrap(async (req, res) => {
    const { state, version } = req.body;
    if (!state || !Array.isArray(state.teams) || !Array.isArray(state.players)) return res.sendStatus(400);
    const r = await col.updateOne({ _id: req.params.id, version }, { $set: { state }, $inc: { version: 1 } });
    if (!r.matchedCount) return res.sendStatus(409);
    res.json({ version: version + 1 });
  }));
  app.listen(PORT, () => console.log('Listening on ' + PORT));
}
main().catch(e => { console.error(e); process.exit(1); });

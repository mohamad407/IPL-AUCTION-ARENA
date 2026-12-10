// MongoDB persistence. Enabled only when MONGODB_URI is set. When disabled, the app reports
// "not saved" to every client; it never pretends data is stored.
const { MongoClient } = require('mongodb');

const ROOM_SCHEMA = {
  bsonType: 'object',
  required: ['_id', 'code', 'phase', 'idx', 'teams', 'participants', 'updatedAt'],
  properties: {
    code: { bsonType: 'string', pattern: '^[0-9A-F]{6}$' },
    phase: { enum: ['lobby', 'bidding', 'rtm', 'settling', 'gap', 'done'] },
    idx: { bsonType: 'number', minimum: -1 },
    teams: { bsonType: 'object' },
    participants: { bsonType: 'array' },
    history: { bsonType: 'array' },
    bidLog: { bsonType: 'array' },
    updatedAt: { bsonType: 'date' },
  },
};
const PURCHASE_SCHEMA = {
  bsonType: 'object',
  required: ['roomCode', 'playerId', 'team', 'price', 'at'],
  properties: {
    roomCode: { bsonType: 'string' }, playerId: { bsonType: 'number' }, team: { bsonType: 'string' },
    price: { bsonType: 'number', minimum: 0 }, at: { bsonType: 'date' },
  },
};

class Store {
  constructor() { this.enabled = false; this.mode = 'memory'; this.ok = true; this.lastError = null; this.savedAt = null; }

  async connect(uri, dbName) {
    this.client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await this.client.connect();
    await this.client.db('admin').command({ ping: 1 });
    // database name: explicit argument, then MONGODB_DB, then the path in MONGODB_URI, then a default
    let uriDb = '';
    try { uriDb = decodeURIComponent(new URL(uri).pathname.replace(/^\//, '')); } catch (e) { uriDb = ''; }
    this.dbName = dbName || process.env.MONGODB_DB || uriDb || 'ipl_auction_arena';
    this.db = this.client.db(this.dbName);
    await this.setup();
    this.enabled = true; this.mode = 'mongodb'; this.ok = true;
  }

  async setup() {
    const have = new Set((await this.db.listCollections().toArray()).map(c => c.name));
    if (!have.has('rooms')) await this.db.createCollection('rooms', { validator: { $jsonSchema: ROOM_SCHEMA }, validationAction: 'error' });
    // existing databases: allow the new 'rtm' phase
    else await this.db.command({ collMod: 'rooms', validator: { $jsonSchema: ROOM_SCHEMA }, validationAction: 'error' });
    if (!have.has('rtm_transactions')) await this.db.createCollection('rtm_transactions');
    await this.db.collection('rtm_transactions').createIndex({ roomCode: 1, playerId: 1 });
    await this.db.collection('rtm_transactions').createIndex({ at: -1 });
    if (!have.has('purchases')) await this.db.createCollection('purchases', { validator: { $jsonSchema: PURCHASE_SCHEMA }, validationAction: 'error' });
    if (!have.has('sessions')) await this.db.createCollection('sessions');
    // one purchase per player per room: the database itself blocks duplicate sales
    await this.db.collection('purchases').createIndex({ roomCode: 1, playerId: 1 }, { unique: true });
    await this.db.collection('purchases').createIndex({ roomCode: 1, team: 1 });
    await this.db.collection('rooms').createIndex({ phase: 1, updatedAt: -1 });
    await this.db.collection('sessions').createIndex({ updatedAt: -1 });
  }

  status() { return { mode: this.mode, ok: this.ok, error: this.lastError, savedAt: this.savedAt }; }
  markOk() { this.ok = true; this.lastError = null; this.savedAt = Date.now(); }
  markErr(e) { this.ok = false; this.lastError = String(e && e.message || e); }

  async saveRoom(doc) {
    if (!this.enabled) return;
    await this.db.collection('rooms').replaceOne({ _id: doc._id }, doc, { upsert: true });
  }
  async loadRooms() {
    if (!this.enabled) return [];
    return this.db.collection('rooms').find({}).toArray();
  }
  // Returns true if this call created the purchase, false if the player was already sold in this room.
  async recordPurchase(roomCode, playerId, team, price, extra = {}) {
    if (!this.enabled) return true;
    try {
      await this.db.collection('purchases').insertOne({ roomCode, playerId, team, price, at: new Date(), ...extra });
      return true;
    } catch (e) {
      if (e && e.code === 11000) return false;
      throw e;
    }
  }
  // Every RTM decision (exercised, declined, matched ...) is kept permanently
  async recordRtm(tx) {
    if (!this.enabled) return;
    await this.db.collection('rtm_transactions').insertOne(tx);
  }
  async listRtm(roomCode) {
    if (!this.enabled) return [];
    return this.db.collection('rtm_transactions').find({ roomCode }).sort({ at: 1 }).toArray();
  }
  async listPurchases(roomCode) {
    if (!this.enabled) return [];
    return this.db.collection('purchases').find({ roomCode }).sort({ at: 1 }).toArray();
  }
  async saveSession(sessionId, name) {
    if (!this.enabled) return;
    await this.db.collection('sessions').insertOne({ _id: sessionId, sessionId, name, updatedAt: new Date() });
  }
  async loadSession(sessionId) {
    if (!this.enabled) return null;
    return this.db.collection('sessions').findOne({ _id: sessionId });
  }
  async close() { if (this.client) await this.client.close(); this.enabled = false; }
}

module.exports = { Store, ROOM_SCHEMA, PURCHASE_SCHEMA };

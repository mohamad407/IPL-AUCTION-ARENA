// MongoDB persistence against a REAL MongoDB server (MONGODB_TEST_URI, default mongodb://127.0.0.1:27017).
// Phase A/B run in-process; phase C kills a real server process mid-auction and restarts it.
const { spawn } = require('child_process');
const ioc = require('socket.io-client');
const BASE_URI = process.env.MONGODB_TEST_URI || 'mongodb://127.0.0.1:27017';
const DB = 'ipl_test_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
const URI = BASE_URI.replace(/\/?$/, '/') + DB;
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const srv = require('../server');
  const { store, init, newRoom, rooms, POOL, P, TEAMS, endPlayer, roomToDoc, restoreRooms } = srv;
  try {
    // ---- A: connection, schema validation, indexes, isolation ----
    await init({ uri: BASE_URI, dbName: DB });
    a(store.enabled && store.status().mode === 'mongodb', 'connected to MongoDB (mode=mongodb)');
    let rejected = null;
    try { await store.saveRoom({ _id: 'ABC123', code: 'ABC123', phase: 'bogus', idx: 0, teams: {}, participants: [], updatedAt: new Date() }); }
    catch (e) { rejected = e; }
    a(rejected && rejected.code === 121, 'database rejects an invalid room document (schema validation)');
    a(await store.recordPurchase('ROOMA1', 1, 'CSK', 200) === true, 'purchase recorded');
    a(await store.recordPurchase('ROOMA1', 1, 'GT', 300) === false, 'second purchase of the same player in the same room is refused by the unique index');
    a(await store.recordPurchase('ROOMB1', 1, 'GT', 300) === true, 'same player can be sold in a different room (rooms isolated)');
    const rowsA = await store.listPurchases('ROOMA1'), rowsB = await store.listPurchases('ROOMB1');
    a(rowsA.length === 1 && rowsA[0].team === 'CSK' && rowsB.length === 1 && rowsB[0].team === 'GT', 'purchases are listed per room only');
    await store.saveSession('00000000-0000-4000-8000-000000000001', 'Tester');
    a((await store.loadSession('00000000-0000-4000-8000-000000000001')).name === 'Tester', 'guest session persisted and loadable');

    // ---- B: crash between recording a sale and applying it, then recovery ----
    const r = newRoom('C0FFEE', 'host'); rooms.set(r.code, r);
    r.participants.set('u0', { uid: 'u0', name: 'Owner', team: 'CSK', sid: null });
    r.teams.CSK.owner = 'u0'; r.teams.CSK.ai = false;
    const startPurse = r.teams.CSK.purse, startSlots = r.teams.CSK.slots, startOS = r.teams.CSK.osSlots;
    const p0 = P(r.queue[0]), p1 = P(r.queue[1]);
    r.idx = 0; r.phase = 'bidding'; r.current = { player: p0, price: p0.reservePriceLakh, bidder: 'CSK', bids: [], deadline: null };
    endPlayer(r);                                   // sale of p0 to CSK at base price
    await sleep(300);
    a(r.teams.CSK.squad.length === 1 && r.phase === 'gap', 'sale of player 1 to CSK applied after recording it');
    // simulate: the purchase of p1 was written to MongoDB, then the process died before applying it
    r.idx = 1; r.phase = 'settling'; r.current = { player: p1, price: p1.reservePriceLakh + 50, bidder: 'CSK', bids: [], deadline: null };
    a(await store.recordPurchase('C0FFEE', p1.playerId, 'CSK', r.current.price) === true, 'crash window: purchase of player 2 written to MongoDB');
    await store.saveRoom(roomToDoc(r));
    rooms.clear();                                  // process "restarts": memory is empty
    await restoreRooms();
    const back = rooms.get('C0FFEE');
    a(back && back.teams.CSK.squad.length === 2, 'recovery applied the recorded purchase exactly once');
    const spend = p0.reservePriceLakh + (p1.reservePriceLakh + 50);
    a(back.teams.CSK.purse === startPurse - spend, 'recovered purse = start - spend (no double deduction)');
    a(back.teams.CSK.slots === startSlots - 2 && back.teams.CSK.osSlots === startOS - [p0, p1].filter(isOS).length, 'recovered slots and overseas slots correct');
    a(back.history.some(h => h.type === 'SOLD' && h.recovered && h.id === p1.playerId), 'recovered sale is logged as recovered');
    a(back.phase === 'gap', 'interrupted sale moves the auction on to the gap');
    rooms.clear(); await restoreRooms();            // restore again: must be idempotent
    a(rooms.get('C0FFEE').teams.CSK.squad.length === 2 && rooms.get('C0FFEE').teams.CSK.purse === startPurse - spend, 'second recovery does not re-apply any purchase');
    a(await store.recordPurchase('C0FFEE', p1.playerId, 'CSK', 1) === false, 'the database still refuses a second sale of the same player');
    const rowsR = await store.db.collection('purchases').countDocuments({ roomCode: 'C0FFEE', playerId: p1.playerId });
    a(rowsR === 1, 'exactly one purchase row exists for the recovered player');
    rooms.clear();

    // ---- C: real process killed mid-auction, then restarted ----
    const port = 3997 + Math.floor(Math.random() * 500);
    const env = { ...process.env, PORT: String(port), MONGODB_URI: URI, BID_MS: '150', GAP_MS: '100', VOTE_MS: '2000' };
    const start = () => new Promise((res, rej) => {
      const child = spawn('node', ['server.js'], { cwd: require('path').join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
      let err = ''; child.stderr.on('data', d => err += d);
      child.stdout.on('data', d => { if (String(d).includes('IPL Auction Arena on')) res(child); });
      child.on('exit', code => { if (code !== null && code !== 0) rej(new Error('server exited ' + code + ': ' + err)); });
    });
    let child = await start();
    const connect = (name, sessionId) => new Promise((res, rej) => {
      const s = ioc(`http://localhost:${port}`, { auth: { name, sessionId }, transports: ['websocket'], forceNew: true, reconnection: false });
      s.once('session', d => res({ s, session: d.sessionId })); s.once('connect_error', rej);
    });
    const emit = (s, e, ...x) => new Promise(r => s.emit(e, ...x, r));
    const g = await connect('Gina');
    const { code } = await emit(g.s, 'createRoom');
    await emit(g.s, 'pickTeam', 'CSK');
    let latest = null; g.s.on('state', st => latest = st);
    await emit(g.s, 'start', { ai: 'easy' });
    for (let i = 0; i < 80 && !(latest && latest.progress.index >= 15); i++) await sleep(100);
    const before = latest.progress.index;
    a(before >= 15, `auction running: ${before} players resolved before the crash`);
    child.kill('SIGKILL'); await sleep(300);
    child = await start();                          // restart the real server process
    const g2 = await connect('Gina', g.session);
    a(g2.session === g.session, 'guest reconnects with the same session after restart');
    let st2 = null; g2.s.on('state', st => st2 = st);
    const j = await emit(g2.s, 'joinRoom', code);
    a(j.ok && j.team === 'CSK', 'restored room: user rejoins the same franchise');
    for (let i = 0; i < 60 && !(st2 && st2.progress.index > before); i++) await sleep(100);
    a(st2 && st2.progress.index > before, `auction continues after restart (${before} -> ${st2 && st2.progress.index})`);
    await sleep(800);
    const ids = st2.history.filter(h => h.type === 'SOLD').map(h => h.id);
    a(new Set(ids).size === ids.length, 'no player sold twice across the crash and restart');
    const dbRows = await store.db.collection('purchases').find({ roomCode: code }).toArray();
    a(new Set(dbRows.map(x => x.playerId)).size === dbRows.length, 'database has no duplicate purchases for the room');
    a(dbRows.length === ids.length, `database purchases (${dbRows.length}) match sold history (${ids.length})`);
    for (const t of st2.teams) {
      const spend = t.squad.reduce((s, p) => s + p.price, 0);
      const orig = TEAMS.find(x => x.code === t.code);
      a(t.purse === orig.purseLakh - spend && t.purse >= 0, `${t.code}: purse matches purchases after restart and never negative`);
      a(t.squad.length <= orig.slots && t.squad.length + t.retained.length <= 25, `${t.code}: squad within limits`);
    }
    g2.s.close(); g.s.close(); child.kill('SIGTERM');
    await store.db.dropDatabase();
    console.log('ALL PERSISTENCE TESTS PASSED');
    process.exit(0);
  } catch (e) {
    console.error('FAIL', e && e.message || e);
    try { await store.db.dropDatabase(); } catch (_) {}
    process.exit(1);
  }
})();
function isOS(p) { return p.country !== 'India'; }

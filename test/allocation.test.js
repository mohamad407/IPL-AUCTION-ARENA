// Verifies: 282 candidates stay available, 184 retained are assigned separately and never auctioned,
// purses/slots/overseas limits hold through a full simulated auction.
process.env.BID_MS = 25; process.env.GAP_MS = 1; process.env.VOTE_MS = 50; process.env.PORT = 0;
const crypto = require('crypto'), fs = require('fs');
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };
const { POOL, PLAYERS, RETAINED, TEAMS, newRoom, check, startNext, P } = require('../server');

// ---- source records unchanged ----
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
a(sha('seed/ipl2027_players.json') === '33887a92a5f6802739b821a7b7f57eeb775496f4d904803b3d4183cee3ec691a',
  'auction source file unchanged (sha256 matches the uploaded build)');
a(PLAYERS.length === 282, '282 auction candidates loaded');
a(POOL.length === 282, 'all 282 candidates available in the auction pool');
a(new Set(POOL.map(p => p.playerId)).size === 282, 'pool has no duplicate candidates');
a(POOL.every(p => P(p.playerId) === p), 'pool entries are the original records');

// ---- retained separation ----
a(RETAINED.length === 184, '184 retained players in separate dataset');
const retNames = new Set(RETAINED.map(r => r.fullName));
a(POOL.every(p => !retNames.has(p.fullName)), 'no retained player is in the auction pool');
const room = newRoom('TEST01', 'host');
const assigned = TEAMS.flatMap(t => room.teams[t.code].retained);
a(assigned.length === 184, '184 retained players assigned to franchises at start');
a(new Set(assigned.map(r => r.retainedId)).size === 184, 'each retained player assigned exactly once');
a(assigned.every(r => r.franchise === room.teams[r.franchise].code), 'retained players sit with their own franchise');
a(room.queue.length === 282 && room.queue.every(id => POOL.some(p => p.playerId === id)), 'auction queue = the 282 candidates');
const fitsCap = TEAMS.every(t => room.teams[t.code].retained.length + room.teams[t.code].slots === 25);
a(fitsCap, 'every franchise: retained + remaining slots = 25');
a(TEAMS.reduce((s, t) => s + room.teams[t.code].slots, 0) === 66, 'remaining slots total 66');
a(TEAMS.reduce((s, t) => s + room.teams[t.code].retained.length, 0) + 66 === 250, 'final capacity 184 + 66 = 250');
a(TEAMS.every(t => room.teams[t.code].osSlots + room.teams[t.code].retained.filter(r => r.overseas).length === 8),
  'overseas: retained overseas + remaining overseas slots = 8 per franchise');
a(TEAMS.reduce((s, t) => s + room.teams[t.code].osSlots, 0) === 25, 'remaining overseas slots total 25');
a(TEAMS.reduce((s, t) => s + room.teams[t.code].purse, 0) === 29795, 'starting purse ₹297.95 Cr; retention salaries not deducted again');

// ---- validation rules ----
const sample = P(room.queue[0]); // any candidate
const setUp = (r, p) => { r.phase = 'bidding'; r.current = { player: p, price: p.reservePriceLakh, bidder: null, bids: [], deadline: Date.now() + 1e6 }; };
setUp(room, sample);
a(check(room, 'CSK') === null, 'valid team can bid on an open candidate');
const t = room.teams.RCB; const saved = t.slots; t.slots = 0;
a(check(room, 'RCB') === 'No squad slots left', 'team with no remaining slots is rejected');
t.slots = saved;
const ost = room.teams.CSK; const so = ost.osSlots; ost.osSlots = 0;
const osPlayer = POOL.find(p => p.country !== 'India');
setUp(room, osPlayer);
a(check(room, 'CSK') === 'No overseas slots left', 'overseas candidate rejected when team has no overseas slots');
ost.osSlots = so;
setUp(room, sample);
const pu = room.teams.PBKS; const sp = pu.purse; pu.purse = 0;
a(check(room, 'PBKS') === 'Insufficient purse', 'team with exhausted purse is rejected');
pu.purse = sp;

// ---- full simulated auction with AI bidders ----
const full = newRoom('SIM001', 'host');
full.phase = 'lobby';
const simDone = new Promise(res => {
  const iv = setInterval(() => { if (full.phase === 'done') { clearInterval(iv); res(); } }, 20);
});
startNext(full);
simDone.then(() => {
  const H = full.history;
  const sold = H.filter(h => h.type === 'SOLD'), uns = H.filter(h => h.type === 'UNSOLD'), skp = H.filter(h => h.type === 'SKIPPED');
  a(sold.length + uns.length + skp.length === 282, `every candidate resolved once: ${sold.length} sold, ${uns.length} unsold`);
  const soldIds = sold.map(h => h.id);
  a(new Set(soldIds).size === soldIds.length, 'no candidate sold twice');
  a(soldIds.every(id => !retNames.has(P(id).fullName)), 'no retained player was auctioned or sold');
  a(H.every(h => !h.player || !retNames.has(h.player)), 'no retained player appears anywhere in auction history');
  a(sold.length <= 66, `purchases (${sold.length}) do not exceed 66 remaining slots`);
  for (const t of TEAMS) {
    const r = full.teams[t.code];
    const bought = r.squad;
    a(r.purse >= 0 && r.slots >= 0 && r.osSlots >= 0, `${t.code}: purse/slots/overseas non-negative (purse ${r.purse}, slots ${r.slots}, OS ${r.osSlots})`);
    a(r.slots === t.slots - bought.length, `${t.code}: slots = initial remaining - bought`);
    a(r.purse === t.purseLakh - bought.reduce((s, p) => s + p.price, 0), `${t.code}: purse = starting purse - purchases`);
    a(r.osSlots === t.osSlots - bought.filter(p => p.country !== 'India').length, `${t.code}: overseas slots = initial - overseas bought`);
    a(r.retained.length + bought.length <= 25, `${t.code}: final squad ${r.retained.length + bought.length} within 25`);
    const os = r.retained.filter(x => x.overseas).length + bought.filter(p => p.country !== 'India').length;
    a(os <= 8, `${t.code}: overseas total ${os} within 8`);
  }
  console.log(`info  purchased ${sold.length} of 66 slots; ${uns.length} unsold`);
  console.log('ALL ALLOCATION TESTS PASSED');
  process.exit(0);
});

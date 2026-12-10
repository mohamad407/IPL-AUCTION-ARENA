process.env.INTRO_MS = 0;
process.env.RTM_MS = 60000;
const S = require('../server');
const { MODES, MEGA_POOL, newRoom, startNext, endPlayer, snapshot, roomToDoc, roomFromDoc, rtmAct, rtmValidate, P } = S;

let fails = 0;
const a = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const quiet = r => { clearTimeout(r.timer); clearTimeout(r.aiTimer); r.timer = null; };
const byName = n => MEGA_POOL.find(p => p.fullName === n);

// puts `name` on the block with `bidder` leading at `price`, then closes bidding
function lot(room, name, bidder, price) {
  const id = byName(name).playerId;
  room.idx = room.queue.indexOf(id) - 1;
  startNext(room); quiet(room);
  room.current.bidder = bidder; room.current.price = price;
  endPlayer(room); quiet(room);
}
const fresh = () => {
  const r = newRoom('ABCDEF', 'h', 'mega');
  Object.values(r.teams).forEach(t => { t.ai = false; t.owner = 'u_' + t.code; });
  return r;
};

(async () => {
  // ---- mega data ----
  const r0 = newRoom('A00001', 'h', 'mega');
  const want = { CSK: [5500, 20, 7, 1], DC: [7300, 21, 7, 2], GT: [6900, 20, 7, 1], KKR: [5100, 19, 6, 0], LSG: [6900, 20, 7, 1],
                 MI: [4500, 20, 8, 1], PBKS: [11050, 23, 8, 4], RR: [4100, 19, 7, 0], RCB: [8300, 22, 8, 3], SRH: [4500, 20, 5, 1] };
  a(Object.entries(want).every(([c, v]) => { const t = r0.teams[c]; return t.purse === v[0] && t.slots === v[1] && t.osSlots === v[2] && t.rtm === v[3]; }), 'team purse, slots, overseas slots and RTM cards match the table');
  a(Object.values(r0.teams).reduce((n, t) => n + t.retained.length, 0) === 46, '46 retained players');
  a(Object.values(r0.teams).reduce((n, t) => n + t.slots, 0) === 204, '204 available squad slots');
  a(r0.queue.length === 326 && !MEGA_POOL.some(p => ['Travis Head', 'Pat Cummins', 'Tristan Stubbs', 'Yash Dayal', 'Ramandeep Singh', 'Shahrukh Khan'].includes(p.fullName)), 'retained players are removed from the pool (326 players)');
  a(MEGA_POOL.filter(p => p.fullName === 'Shashank Singh').length === 1, 'the other Shashank Singh (not retained) stays in the pool');
  a(newRoom('A00002', 'h').queue.length === 282, 'standard mode still has its own 282-player pool');

  // ---- decline ----
  let r = fresh();
  lot(r, 'Harry Brook', 'GT', 500);        // Brook's 2023 team: SRH (1 card)
  a(r.phase === 'rtm' && r.rtm.stage === 'offer' && r.rtm.team === 'SRH', 'RTM offered to the former franchise');
  a(rtmAct(r, 'GT', 'exercise') === 'It is not your decision', 'only the former franchise may decide');
  a(rtmAct(r, 'SRH', 'decline') === null, 'SRH declines');
  await wait(20);
  a(r.teams.GT.squad.some(p => p.fullName === 'Harry Brook' && p.price === 500) && r.teams.SRH.rtm === 1, 'decline: bidder gets player at the bid, no card used');
  a(r.phase === 'gap', 'auction moves on');

  // ---- exercise, bidder does not raise ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500);
  a(rtmAct(r, 'SRH', 'exercise') === null && r.rtm.stage === 'counter', 'exercise moves to the bidder');
  a(rtmAct(r, 'SRH', 'raise', 600) === 'It is not your decision', 'former franchise cannot act in the counter stage');
  a(rtmAct(r, 'GT', 'hold') === null, 'bidder keeps the bid');
  await wait(20);
  a(r.teams.SRH.squad.some(p => p.fullName === 'Harry Brook' && p.price === 500 && p.rtm) && r.teams.SRH.rtm === 0 && r.teams.SRH.purse === 4000, 'no raise: former franchise gets him at the original bid, card deducted');
  a(r.teams.GT.purse === 6900 && !r.teams.GT.squad.length, 'original bidder pays nothing');

  // ---- raise, MATCH ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500);
  rtmAct(r, 'SRH', 'exercise');
  a(rtmAct(r, 'GT', 'raise', 525) === 'Invalid raise amount', 'raise must follow the bid step');
  a(rtmAct(r, 'GT', 'raise', 700) === null && r.rtm.stage === 'final' && r.rtm.price === 700, 'bidder raises once');
  a(rtmAct(r, 'SRH', 'match') === null, 'former franchise matches');
  await wait(20);
  a(r.teams.SRH.squad.some(p => p.fullName === 'Harry Brook' && p.price === 700) && r.teams.SRH.rtm === 0, 'MATCH: former franchise gets him at the increased bid');

  // ---- raise, DECLINE ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500);
  rtmAct(r, 'SRH', 'exercise'); rtmAct(r, 'GT', 'raise', 700);
  rtmAct(r, 'SRH', 'decline');
  await wait(20);
  a(r.teams.GT.squad.some(p => p.fullName === 'Harry Brook' && p.price === 700) && r.teams.GT.purse === 6200, 'DECLINE: original bidder gets him at the increased bid');
  a(r.teams.SRH.rtm === 1, 'card is NOT deducted when RTM is declined after a raise');

  // ---- raise beyond the former franchise's purse -> cannot match ----
  r = fresh(); r.teams.SRH.purse = 600; lot(r, 'Harry Brook', 'GT', 500);
  rtmAct(r, 'SRH', 'exercise'); rtmAct(r, 'GT', 'raise', 700);
  await wait(20);
  a(r.teams.GT.squad.some(p => p.fullName === 'Harry Brook') && r.teams.SRH.rtm === 1, 'cannot afford the raised price: bidder wins, card kept');

  // ---- no RTM possible ----
  r = fresh(); lot(r, 'Karun Nair', 'GT', 100);         // LSG 2023 team, LSG has 1 card
  a(r.phase === 'rtm' && r.rtm.team === 'LSG', 'another former franchise (LSG) is offered RTM');
  r = fresh(); lot(r, 'Harry Brook', 'SRH', 500);       // the former team is the winner
  await wait(20);
  a(r.phase === 'gap' && r.teams.SRH.squad.length === 1 && r.teams.SRH.rtm === 1, 'former franchise is the top bidder: plain sale, no RTM');
  r = fresh(); const kkr = MEGA_POOL.find(p => p.rtmTeam === 'KKR');
  lot(r, kkr.fullName, 'GT', 300); await wait(20);
  a(r.phase === 'gap' && r.teams.GT.squad.length === 1, 'KKR has 0 cards: no RTM offered');
  r = fresh(); lot(r, 'Travis Head' === 0 ? '' : 'Steve Smith', 'GT', 400); await wait(20);
  a(r.phase === 'gap', 'player with no former franchise: no RTM');

  // ---- validation ----
  r = fresh(); r.teams.SRH.slots = 0; lot(r, 'Harry Brook', 'GT', 500); await wait(20);
  a(r.phase === 'gap' && r.teams.GT.squad.length === 1, 'no squad slot: RTM not offered');
  r = fresh(); r.teams.SRH.osSlots = 0; lot(r, 'Harry Brook', 'GT', 500); await wait(20);
  a(r.phase === 'gap', 'no overseas slot (Brook is overseas): RTM not offered');
  r = fresh(); r.teams.SRH.purse = 400; lot(r, 'Harry Brook', 'GT', 500); await wait(20);
  a(r.phase === 'gap', 'insufficient purse: RTM not offered');
  r = fresh(); // PBKS holds 2 uncapped retained -> cannot RTM another uncapped player
  const pu = MEGA_POOL.find(p => p.rtmTeam === 'PBKS' && p.cappedStatus !== 'Capped');
  a(rtmValidate(r, 'PBKS', pu, 20) === 'The 2 uncapped-player limit for retentions and RTM is reached', 'composition: PBKS (2 uncapped retained) cannot RTM an uncapped player');
  const pc = { ...byName('Harry Brook'), rtmTeam: 'PBKS' };   // a capped overseas player whose former team is PBKS
  a(rtmValidate(r, 'PBKS', pc, 100) === null, 'composition: PBKS can RTM a capped player');
  a(rtmValidate(r, 'RR', P(byName('Harry Brook').playerId), 100) !== null, 'RTM only for the player\'s own former franchise');
  r = fresh(); r.teams.SRH.rtm = 0; lot(r, 'Harry Brook', 'GT', 500); await wait(20);
  a(r.phase === 'gap' && r.teams.SRH.rtm === 0, 'RTM count never goes below zero');

  // ---- one RTM chain per player; nobody else can act ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500);
  a(rtmAct(r, 'GT', 'decline') === 'It is not your decision' && rtmAct(r, 'LSG', 'exercise') === 'It is not your decision', 'another franchise cannot exercise RTM on the same player');

  // ---- restart safety ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500); rtmAct(r, 'SRH', 'exercise'); rtmAct(r, 'GT', 'raise', 800);
  const doc = JSON.parse(JSON.stringify(roomToDoc(r)));
  const back = roomFromDoc(doc);
  a(doc.mode === 'mega' && back.mode === 'mega' && back.phase === 'rtm' && back.rtm.stage === 'final' && back.rtm.price === 800 && back.teams.SRH.rtm === 1, 'RTM state survives a server restart');
  quiet(r);
  back.teams.SRH.ai = false; S.resumeRoom(back, false);
  a(back.phase === 'rtm' && snapshot(back).rtm.actor === 'SRH', 'restored room waits for the same decision-maker');
  rtmAct(back, 'SRH', 'match'); await wait(20);
  a(back.teams.SRH.squad.some(p => p.fullName === 'Harry Brook' && p.price === 800 && p.rtm) && back.teams.SRH.rtm === 0, 'decision after restart is applied correctly');
  const doc2 = JSON.parse(JSON.stringify(roomToDoc(back)));
  const back2 = roomFromDoc(doc2);
  a(back2.teams.SRH.rtm === 0 && back2.teams.SRH.squad[0].rtm === true, 'RTM card count and RTM pick persist');
  quiet(back); quiet(back2);

  // ---- timeouts ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500);
  S.rtmDo(r, 'exercise'); S.rtmDo(r, 'hold', 'timeout'); await wait(20);
  a(r.teams.SRH.squad.length === 1, 'counter-stage timeout means no raise');

  // ---- snapshot ----
  r = fresh(); lot(r, 'Harry Brook', 'GT', 500);
  const sn = snapshot(r);
  a(sn.mode === 'mega' && sn.phase === 'rtm' && sn.rtm.actor === 'SRH' && sn.teams.find(t => t.code === 'SRH').rtm === 1, 'snapshot exposes mode, RTM state and card counts');
  quiet(r);

  console.log(fails ? `${fails} FAILED` : 'ALL RTM TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();

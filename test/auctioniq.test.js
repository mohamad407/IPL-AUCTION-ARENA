// AuctionIQ answers from live state and never mutates it.
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };
const { answer } = require('../lib/auctioniq');
const { TEAMS, POOL, newRoom } = require('../server');
const room = newRoom('IQ', 'h');
room.teams.CSK.purse = 9000; room.teams.GT.purse = 500;
room.participants.set('me', { uid: 'me', name: 'Me', team: 'CSK', sid: 'x' });
room.phase = 'bidding';
room.current = { player: POOL[0], price: 200, bidder: 'GT', bids: [], deadline: null };
const ctx = () => ({ teams: Object.values(room.teams), current: room.current, phase: room.phase, history: room.history, progress: { index: 1, total: 282 }, myTeamCode: 'CSK' });
const before = JSON.stringify({ teams: room.teams, current: room.current, history: room.history });

const q = s => answer(ctx(), s).text;
a(q('who is the current highest bidder?').includes('GT'), 'current highest bidder');
a(q('what is the current bid?').includes('₹2.00 crore'), 'current bid (200 lakh shown as ₹2.00 crore)');
a(q('which team has the highest purse?').includes('CSK'), 'highest purse team');
a(q('how many slots does CSK have?').includes('6 squad slots'), 'CSK slots');
a(q('how much purse does my team have left?').includes('CSK'), 'my team purse');
a(q('how much purse do I have left?').includes('CSK'), 'first-person question resolves to my team');
a(q('which teams can afford this player?').includes('CSK'), 'affordability uses live purse');
a(q('how does skip set work?').includes('Skip Set'), 'skip set rule');
a(q('what are the bidding rules?').includes('50 lakh'), 'bid increment rule');
a(answer({ ...ctx(), current: null, phase: 'gap' }, 'current player?').text.includes('No player'), 'no invented player when none is on the block');
a(answer({ ...ctx(), current: null }, 'which teams can afford this player').text.includes('No player'), 'no invented affordability without a player');
a(answer(ctx(), 'what is the weather').matched === false, 'unknown question gets help, not invented data');
a(q('tell me sold players').includes('0 sold'), 'sold count from history');
a(JSON.stringify({ teams: room.teams, current: room.current, history: room.history }) === before, 'AuctionIQ never mutates auction state');
console.log('ALL AUCTIONIQ TESTS PASSED');
process.exit(0);

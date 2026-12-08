const P = require('../seed/ipl2027_players.json'), T = require('../seed/ipl2027_teams.json');
const R = require('../seed/ipl2027_retained_players.json').players;
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };

// auction list
a(P.length === 282, '282 auction-list players');
a(new Set(P.map(p => p.playerId)).size === 282, 'unique auction player ids');
a(P.every(p => p.reservePriceLakh > 0 && p.role && p.country), 'auction required fields');

// retained list (from official PDF via scripts/parse_retained_pdf.py)
a(R.length === 184, '184 retained players');
a(new Set(R.map(r => r.retainedId)).size === 184, 'unique retained ids');
a(R.every(r => r.retentionLakh > 0 && r.franchise && r.currency === 'INR lakh'), 'retained required fields');
const per = {}; R.forEach(r => per[r.franchise] = (per[r.franchise] || 0) + 1);
const spec = { CSK: 19, DC: 16, GT: 22, KKR: 17, LSG: 18, MI: 16, PBKS: 19, RR: 19, RCB: 20, SRH: 18 };
a(Object.entries(spec).every(([k, v]) => per[k] === v), 'retained count per team matches spec');

// team configuration
a(T.length === 10, '10 teams');
a(T.every(t => t.slots === 25 - per[t.code]), 'remaining slots = 25 - retained, per team');
a(T.every(t => t.osSlots === 8 - R.filter(r => r.franchise === t.code && r.overseas).length), 'overseas slots = 8 - retained overseas, per team');
a(Math.abs(T.reduce((s, t) => s + t.purseLakh, 0) - 29795) < 1, 'total purse 297.95 Cr');
a(T.reduce((s, t) => s + t.slots, 0) === 66, 'total slots 66');
a(T.reduce((s, t) => s + t.osSlots, 0) === 25, 'total overseas slots 25');

// pool reconciliation: no retained player may appear in the auction list
const auctionNames = new Set(P.map(p => p.fullName));
const overlap = R.filter(r => auctionNames.has(r.fullName));
a(overlap.length === 0, 'no retained player appears in the auction list');
console.log(`info  auction pool = ${P.length - overlap.length} (all candidates kept; retained players are a separate dataset)`);

// AI franchise decisions: known role gaps, unknown retained roles, overseas and purse constraints.
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };
const { valuation, wantsToBid, reserveFor, roleConfidence, teamBias } = require('../lib/ai');
const team = (over = {}) => ({ code: 'CSK', purse: 20000, slots: 10, osSlots: 3, squad: [], retained: [], ...over });
const bowler = { role: 'BOWLER', reservePriceLakh: 100, cappedStatus: 'Capped', country: 'India' };
const keeper = { role: 'WICKETKEEPER', reservePriceLakh: 100, cappedStatus: 'Capped', country: 'India' };
const os = { role: 'BATTER', reservePriceLakh: 100, cappedStatus: 'Capped', country: 'Australia' };

a(valuation(team({ squad: [{ role: 'BATTER' }] }), bowler) > valuation(team({ squad: [{ role: 'BOWLER' }, { role: 'BOWLER' }, { role: 'BOWLER' }] }), bowler),
  'a franchise short of bowlers values a bowler above one with three already');
a(valuation(team({ squad: [] }), keeper) > valuation(team({ squad: [{ role: 'WICKETKEEPER' }] }), keeper),
  'no wicketkeeper yet -> higher value for a keeper');
const unknownOnly = team({ retained: [{ role: undefined }, { role: undefined }], squad: [] });
a(roleConfidence(unknownOnly) === 0, 'retained players with unknown roles give zero role confidence');
a(valuation(unknownOnly, bowler) === valuation(team({ retained: [{ role: undefined }, { role: undefined }], squad: [] }), keeper), 'unknown roles: role of the candidate makes no difference');
a(valuation(team({ osSlots: 0 }), os) >= 0, 'valuation defined when overseas slots are gone');
a(valuation(team({ osSlots: 1 }), os) < valuation(team({ osSlots: 3 }), os), 'last overseas place is valued more cautiously');
a(teamBias('CSK') === teamBias('CSK') && teamBias('CSK') >= 0.9 && teamBias('CSK') <= 1.1, 'franchise bias is stable and within 0.90-1.10');
a(!wantsToBid(team({ purse: 150, slots: 5 }), bowler, 100, {}), 'does not bid when the purse cannot keep the reserve for remaining places');
a(wantsToBid(team({ purse: 20000, slots: 10, squad: [{ role: 'BATTER' }] }), bowler, 100, { progress: 0.5, level: 1 }), 'bids when the value covers price and reserve');
a(reserveFor(team({ slots: 1 })) === 0 && reserveFor(team({ slots: 6 })) > 0, 'reserve scales with remaining places');
console.log('ALL AI TESTS PASSED');
process.exit(0);

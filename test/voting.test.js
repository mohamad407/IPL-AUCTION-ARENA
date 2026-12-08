// Skip Player / Skip Set rules and timer pause/resume. Short timers via env.
process.env.BID_MS = 400; process.env.GAP_MS = 300; process.env.VOTE_MS = 1200; process.env.PORT = 0;
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { newRoom, startNext, startVote, resolveVote, endPlayer, P, POOL } = require('../server');

function roomWith(n) {
  const room = newRoom('VOTE' + n, 'h');
  const codes = ['CSK', 'GT', 'RCB', 'MI', 'KKR'];
  for (let i = 0; i < n; i++) { const uid = 'u' + i; room.participants.set(uid, { uid, name: uid, team: codes[i], sid: 's' + i }); room.teams[codes[i]].owner = uid; room.teams[codes[i]].ai = false; }
  return room;
}

(async () => {
  // majority = floor(N/2)+1, N = human franchise owners
  for (const [n, need] of [[1, 1], [2, 2], [3, 2], [4, 3], [5, 3]]) {
    const r = roomWith(n); r.phase = 'bidding'; startNext(r); // starts the first candidate
    r.timer && clearTimeout(r.timer);
    const err = startVote(r, 'player', 'u0');
    if (need === 1) {   // a single owner's yes is already a majority: approved at once
      a(!err && r.vote === null && r.history.some(h => h.type === 'SKIPPED'), `N=${n} humans -> need 1, approved immediately`);
    } else {
      a(!err && r.vote.need === need, `N=${n} humans -> need ${need} approvals`);
      resolveVote(r, false);
    }
    clearTimeout(r.timer); clearTimeout(r.aiTimer);
  }

  // AI and spectators cannot start or vote
  const r0 = roomWith(3); startNext(r0); clearTimeout(r0.timer);
  a(startVote(r0, 'player', 'ghost') === 'Only franchise owners can vote', 'non-participant cannot start a vote');
  // Skip Player is not allowed after a bid
  startVote(r0, 'player', 'u0'); resolveVote(r0, false); clearTimeout(r0.timer); clearTimeout(r0.aiTimer);
  r0.current.bidder = 'GT';
  a(startVote(r0, 'player', 'u0') === 'Player can only be skipped before the first bid', 'Skip Player blocked after a bid');
  r0.current.bidder = null;

  // ---- Skip Set: only at a real set boundary ----
  const { skipSetBoundary } = require('../server');
  // helper: run the auction without bids (each player goes unsold) until the gap after the LAST player of a set
  const advanceToSetBoundary = (room, targetSet) => {
    for (let guard = 0; guard < 400; guard++) {
      if (room.phase === 'gap' && room.current.player.setNo === targetSet && skipSetBoundary(room) !== null) return true;
      if (room.phase === 'bidding') { endPlayer(room); }
      else if (room.phase === 'gap') { clearTimeout(room.timer); room.timer = null; startNext(room); }
      else return false;
    }
    return false;
  };
  const sets = [...new Set(POOL.map(p => p.setNo))];
  const firstSet = P(POOL[0].playerId).setNo;

  // Mid-set gap: after the first player of set 1 (set 1 has more players) Skip Set must be refused
  const m = roomWith(3); Object.values(m.teams).forEach(t => t.ai = false);
  startNext(m); endPlayer(m);                       // first player unsold -> gap, still inside set 1
  a(m.phase === 'gap' && skipSetBoundary(m) === null, 'mid-set gap: no Skip Set boundary');
  a(startVote(m, 'set', 'u0') === 'Skip Set is only available at a set boundary, after the last player of a set', 'mid-set gap: Skip Set refused');
  clearTimeout(m.timer); clearTimeout(m.aiTimer); m.timer = null;

  // Valid boundary: walk to the gap after the last player of set 1 (approved vote case)
  const b = roomWith(3); Object.values(b.teams).forEach(t => t.ai = false); startNext(b);
  a(advanceToSetBoundary(b, firstSet), 'reached the gap at the end of set ' + firstSet);
  const upcoming = skipSetBoundary(b);
  a(upcoming !== null && upcoming !== firstSet, `boundary: next set ${upcoming} differs from current set ${firstSet}`);
  const upcomingIds = b.queue.slice(b.idx + 1).filter(id => P(id).setNo === upcoming);
  const idxBefore = b.idx;
  a(startVote(b, 'set', 'u0') === null, 'valid boundary: Skip Set vote opens');
  a(b.timer === null, 'gap timer paused while the Skip Set vote runs');
  // rejected/expired: resume the normal gap timer
  await sleep(1300);                                 // VOTE_MS 1200 expires without quorum
  a(b.vote === null && b.idx === idxBefore, 'rejected Skip Set: nothing skipped');
  a(b.timer !== null && b.phase === 'gap', 'rejected Skip Set: gap timer resumed');
  await sleep(550);
  a(b.phase === 'bidding' && b.idx === idxBefore + 1, 'rejected Skip Set: normal auction continues with the next player');
  clearTimeout(b.timer); clearTimeout(b.aiTimer);

  // Approved vote at a boundary skips exactly the upcoming set
  const c = roomWith(3); Object.values(c.teams).forEach(t => t.ai = false); startNext(c);
  advanceToSetBoundary(c, firstSet);
  const up2 = skipSetBoundary(c);
  const upIds = c.queue.slice(c.idx + 1).filter(id => P(id).setNo === up2);
  startVote(c, 'set', 'u0'); c.vote.yes.add('u1'); resolveVote(c, true);
  const skippedIds = c.history.filter(h => h.type === 'SKIPPED' && h.viaSet).map(h => h.id);
  a(JSON.stringify(skippedIds) === JSON.stringify(upIds), `approved vote skipped exactly the ${upIds.length} players of upcoming set ${up2}`);
  a(c.queue[c.idx + 1] !== undefined && P(c.queue[c.idx + 1]).setNo !== up2 && P(c.queue[c.idx]).setNo === up2, 'approved vote ends on the last player of the skipped set');
  a(c.history.some(h => h.type === 'SET_SKIPPED' && h.set === up2), 'SET_SKIPPED recorded for the right set');
  await sleep(1600);
  a(c.phase === 'bidding' && P(c.current.player.playerId).setNo !== up2, 'after approval the auction moves to the set after the skipped one');
  clearTimeout(c.timer); clearTimeout(c.aiTimer);
  console.log('ALL VOTING TESTS PASSED');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });

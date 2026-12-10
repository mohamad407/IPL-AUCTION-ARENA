// Skip Player / Skip Set rules and timer pause/resume. Short timers via env.
process.env.BID_MS = 400; process.env.GAP_MS = 300; process.env.VOTE_MS = 1200; process.env.PORT = 0; process.env.INTRO_MS = 0;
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
  // two YES votes are needed (one if only one owner is present), N = human franchise owners
  for (const [n, need] of [[1, 1], [2, 2], [3, 2], [4, 2], [5, 2]]) {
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

  // ---- Skip Set: always available; the skip is carried out only after the current set's bidding ----
  const { skipSetTarget, snapshot } = require('../server');
  const sets = [...new Set(POOL.map(p => p.setNo))];
  const firstSet = P(POOL[0].playerId).setNo;
  const humans = room => Object.values(room.teams).forEach(t => t.ai = false);
  const quiet = room => { clearTimeout(room.timer); clearTimeout(room.aiTimer); room.timer = null; };

  // 1) Available mid-set, even while a bid is live. It targets the NEXT set only.
  const m = roomWith(3); humans(m); startNext(m); quiet(m);
  m.current.bidder = 'GT'; m.current.price += 50;            // live bidding with a bid placed
  const nextSet = skipSetTarget(m);
  a(nextSet !== null && nextSet !== firstSet, `Skip Set is active mid-set and targets the next set (${nextSet})`);
  a(snapshot(m).skip.set === nextSet && snapshot(m).skip.setQueued === false, 'snapshot exposes the active Skip Set target');
  a(startVote(m, 'set', 'u0') === null, 'Skip Set vote opens during live bidding');
  a(startVote(m, 'set', 'u1') === 'A vote is already active', 'only one vote at a time');
  resolveVote(m, false);
  a(!m.skipSets.has(nextSet), 'rejected vote queues nothing');
  quiet(m);

  // 2) Approved vote only QUEUES the skip; nothing is skipped yet
  const c = roomWith(3); humans(c); startNext(c); quiet(c);
  const target = skipSetTarget(c);
  const targetIds = c.queue.filter(id => P(id).setNo === target);
  startVote(c, 'set', 'u0'); c.vote.yes.add('u1'); resolveVote(c, true);
  a(c.skipSets.has(target), 'approved vote queues the set');
  a(!c.history.some(h => h.type === 'SKIPPED'), 'nothing is skipped at approval time');
  a(c.history.some(h => h.type === 'SET_SKIP_QUEUED' && h.set === target), 'SET_SKIP_QUEUED recorded');
  a(snapshot(c).skip.setQueued === true, 'snapshot says the set is queued');
  a(startVote(c, 'set', 'u0') !== null, 'the same set cannot be queued twice');
  quiet(c); c.current.bidder = null;

  // 3) Keep auctioning the current set; the queued set is skipped only after the current set is done
  let guard = 0;
  while (guard++ < 400) {
    quiet(c);
    if (c.phase === 'bidding') endPlayer(c);
    else if (c.phase === 'gap') {
      const nextId = c.queue[c.idx + 1];
      if (nextId !== undefined && P(nextId).setNo === target) break;       // reached the boundary
      startNext(c);
    } else break;
  }
  a(c.phase === 'gap' && P(c.queue[c.idx + 1]).setNo === target, 'current set finished normally; auction is at the boundary');
  a(!c.history.some(h => h.type === 'SKIPPED' && h.viaSet), 'players of the current set were all auctioned (none skipped early)');
  quiet(c); startNext(c);                                                  // gap ends -> skip applies
  const skippedIds = c.history.filter(h => h.type === 'SKIPPED' && h.viaSet).map(h => h.id);
  a(JSON.stringify(skippedIds) === JSON.stringify(targetIds), `skipped exactly the ${targetIds.length} players of set ${target}`);
  a(c.history.some(h => h.type === 'SET_SKIPPED' && h.set === target), 'SET_SKIPPED recorded for the right set');
  a(!c.skipSets.has(target), 'queue entry cleared after the skip');
  a(c.phase === 'bidding' && P(c.current.player.playerId).setNo !== target && P(c.current.player.playerId).setNo !== firstSet, 'auction moved on to the set after the skipped one');
  quiet(c);

  // 4) Last set: nothing later to skip
  const z = roomWith(3); humans(z); startNext(z); quiet(z);
  z.idx = z.queue.length - 1; z.current.player = P(z.queue[z.idx]);
  a(skipSetTarget(z) === null && startVote(z, 'set', 'u0') === 'There is no later set left to skip', 'no Skip Set after the final set');
  quiet(z);

  // 5) Welcome is announced once per room
  const w = roomWith(2); humans(w);
  a(w.welcomed === false, 'welcome not yet spoken');
  startNext(w); quiet(w);
  a(w.welcomed === true, 'welcome spoken at the first lot');


  // ---- Skip CURRENT set (vote): the rest of this set is skipped ----
  const cs = roomWith(3); humans(cs); startNext(cs); quiet(cs);
  const curSet = cs.current.player.setNo;
  const rest = cs.queue.filter(id => P(id).setNo === curSet && cs.queue.indexOf(id) > cs.idx);
  a(snapshot(cs).skip.curSet.remaining === rest.length && rest.length > 0, 'snapshot reports how many players remain in the current set');
  a(startVote(cs, 'curset', 'u0') === null && cs.vote.type === 'curset', 'Skip current set vote opens');
  cs.vote.yes.add('u1'); resolveVote(cs, true);
  a(cs.skipSets.has(curSet), 'approved: current set queued');
  a(cs.history.some(h => h.type === 'SKIPPED' && h.id === cs.queue[0]), 'the lot on the block (no bids) is skipped with the set');
  quiet(cs); startNext(cs); quiet(cs);
  const skippedRest = cs.history.filter(h => h.type === 'SKIPPED' && h.viaSet).map(h => h.id);
  a(JSON.stringify(skippedRest) === JSON.stringify(rest), `the remaining ${rest.length} players of the set are skipped`);
  a(P(cs.current.player.playerId).setNo !== curSet, 'auction continues with the next set');

  // with a bid already placed the lot finishes first
  const cb = roomWith(3); humans(cb); startNext(cb); quiet(cb);
  cb.current.bidder = 'GT'; cb.current.price += 50;
  startVote(cb, 'curset', 'u0'); cb.vote.yes.add('u1'); resolveVote(cb, true);
  a(cb.phase === 'bidding' && !cb.history.some(h => h.type === 'SKIPPED'), 'a lot that already has a bid is not skipped');
  quiet(cb);

  // last player of a set cannot be "skipped as a set"
  const cl = roomWith(3); humans(cl); startNext(cl); quiet(cl);
  const lastOfSet = cl.queue.filter(id => P(id).setNo === cl.current.player.setNo).pop();
  cl.idx = cl.queue.indexOf(lastOfSet); cl.current.player = P(lastOfSet);
  a(startVote(cl, 'curset', 'u0') === 'This is the last player of the set', 'refused on the last player of a set');
  quiet(cl);

  console.log('ALL VOTING TESTS PASSED');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });

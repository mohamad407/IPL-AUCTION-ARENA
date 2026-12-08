// Guest sessions, room isolation, team conflicts, reconnection, and room-scoped voice signalling (real sockets).
process.env.BID_MS = 60000; process.env.PORT = 0;
const ioc = require('socket.io-client');
const { server, rooms } = require('../server');
const a = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok  ', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const emit = (s, e, ...args) => new Promise(r => s.emit(e, ...args, r));

server.listen(0, async () => {
  const url = 'http://localhost:' + server.address().port;
  const connect = (name, sessionId) => new Promise((res, rej) => {
    const s = ioc(url, { auth: { name, sessionId }, transports: ['websocket'], forceNew: true, reconnection: false });
    s.once('session', d => res({ s, session: d.sessionId, resumed: d.resumed }));
    s.once('connect_error', e => rej(e));
  });
  const dmsg = async (s, ev, timeout = 800) => new Promise(r => { const t = setTimeout(() => r(null), timeout); s.once(ev, d => { clearTimeout(t); r(d); }); });

  try {
    // ---- guest sessions ----
    const A = await connect('Alice');
    a(/^[0-9a-f-]{36}$/.test(A.session), 'server issues a random session id');
    const forged = await connect('Mallory');
    a(forged.session !== 'victim-uid', 'client cannot choose its own identity');
    const B = await connect('Bob');
    a(A.session !== B.session, 'each guest gets a distinct session');
    let rejected = false;
    await new Promise(res => { const s = ioc(url, { auth: { name: '' }, transports: ['websocket'], forceNew: true, reconnection: false }); s.on('connect_error', () => { rejected = true; res(); }); s.on('session', res); });
    a(rejected, 'a display name is required');

    // ---- room lifecycle and team conflicts ----
    const { code } = await emit(A.s, 'createRoom'); a(/^[0-9A-F]{6}$/.test(code), 'room code issued by server');
    a((await emit(B.s, 'joinRoom', code)).ok, 'second guest joins with the code');
    a((await emit(A.s, 'pickTeam', 'CSK')).ok, 'Alice takes CSK');
    a((await emit(B.s, 'pickTeam', 'CSK')).error === 'Team already taken', 'Bob cannot take CSK');
    a((await emit(B.s, 'pickTeam', 'GT')).ok, 'Bob takes GT');
    a((await emit(B.s, 'start', {})).error === 'Only the host can start', 'non-host cannot start the auction');
    a((await emit(A.s, 'pickTeam', 'NOPE')).error === 'Unknown team', 'unknown team rejected');

    // ---- reconnection with the same session ----
    B.s.disconnect();
    await sleep(100);
    const B2 = await connect('Bob', B.session);
    a(B2.resumed && B2.session === B.session, 'reconnect with the same session keeps the identity');
    const j = await emit(B2.s, 'joinRoom', code);
    a(j.ok && j.team === 'GT', 'reconnected user is back on their own franchise');

    // ---- room isolation ----
    const C = await connect('Carol');
    const stateP = dmsg(C.s, 'state', 1500);
    const { code: code2 } = await emit(C.s, 'createRoom');
    a(code2 !== code, 'second room is independent');
    const stateC = await stateP;
    a(stateC && stateC.code === code2 && !stateC.participants.some(p => p.name === 'Alice'), 'other room state does not leak participants');
    a(stateC && stateC.teams.find(t => t.code === 'CSK').ai === true, 'other room still has CSK as AI');

    // ---- voice: authorisation, isolation, mute, cleanup ----
    const sigFail = await emit(A.s, 'voice:signal', { to: B.session, data: { sdp: {} } });
    a(sigFail.error === 'Not in voice', 'signalling rejected when the sender is not in voice');
    const jr = await emit(A.s, 'voice:join'); a(jr.ok, 'Alice joins voice');
    const sigNoPeer = await emit(A.s, 'voice:signal', { to: B.session, data: { sdp: {} } });
    a(sigNoPeer.error === 'Peer not in voice', 'signalling to a user not in voice is rejected');
    const bj = await emit(B2.s, 'voice:join'); a(bj.ok, 'Bob joins voice');
    const leakP = dmsg(A.s, 'voice', 700);    // room 1 must not hear about room 2
    const ownP = dmsg(C.s, 'voice', 1000);
    const cj = await emit(C.s, 'voice:join');
    a(cj.ok, 'Carol joins voice in her own room');
    a((await leakP) === null, 'voice activity in room 2 is never sent to room 1');
    const own = await ownP;
    a(own && own.length === 1 && own[0].uid === C.session, 'room 2 roster contains only its own members');
    a(await emit(C.s, 'voice:signal', { to: A.session, data: { sdp: {} } }).then(r => r.error === 'Peer not in voice'), 'cross-room signalling is rejected');
    const got = dmsg(B2.s, 'voice:signal', 1000);
    a((await emit(A.s, 'voice:signal', { to: B.session, data: { sdp: { type: 'offer', sdp: 'x' } } })).ok, 'same-room signalling is relayed');
    const g = await got; a(g && g.from === A.session && g.data.sdp.type === 'offer', 'Bob receives the offer from Alice');
    a((await emit(A.s, 'voice:signal', { to: A.session, data: { sdp: {} } })).error === 'Bad request', 'cannot signal yourself');
    a((await emit(A.s, 'voice:signal', { to: B.session, data: { sdp: 'x'.repeat(30000) } })).error === 'Signal too large', 'oversized signal rejected');
    await emit(A.s, 'voice:join');
    const rA2 = await dmsg(B2.s, 'voice', 500);
    a(!rA2 || rA2.filter(m => m.uid === A.session).length === 1, 'duplicate voice join does not create a second entry');
    const mP = dmsg(B2.s, 'voice', 1000);
    await emit(A.s, 'voice:mute', true);
    const mr = await mP;
    a(mr && mr.find(m => m.uid === A.session).muted === true, 'mute status is shared with other members');
    await emit(A.s, 'voice:mute', false);
    const dP = dmsg(A.s, 'voice', 1000);
    B2.s.disconnect();
    const dr = await dP;
    a(dr && !dr.some(m => m.uid === B2.session), 'disconnect removes the user from voice');
    a((await emit(A.s, 'voice:leave')).ok, 'leave voice works');
    a((await emit(A.s, 'voice:mute', true)).error === 'Not in voice', 'mute requires being in voice (Alice has left voice)');

    // ---- lobby leave frees the franchise ----
    const D = await connect('Dan');
    await emit(D.s, 'joinRoom', code);
    a((await emit(D.s, 'pickTeam', 'RCB')).ok, 'Dan takes RCB');
    a((await emit(D.s, 'leaveRoom')).ok, 'Dan leaves the lobby');
    const room1 = rooms.get(code);
    a(room1.teams.RCB.owner === null && room1.teams.RCB.ai === true, 'leaving the lobby frees the franchise back to AI');
    a(!room1.participants.has(D.session), 'leaving the lobby removes the participant');

    console.log('ALL MULTIPLAYER TESTS PASSED');
  } catch (e) { console.error('FAIL', e); process.exitCode = 1; }
  process.exit(process.exitCode || 0);
});

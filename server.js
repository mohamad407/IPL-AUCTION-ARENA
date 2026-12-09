// IPL Auction Arena - Express + Socket.IO.
// The auction is server-authoritative. Guest sessions are issued by the server.
// Rooms are persisted to MongoDB when MONGODB_URI is set.
// Voice is WebRTC peer-to-peer: this server only relays signalling.

require('dotenv').config();

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const { answer } = require('./lib/auctioniq');
const { wantsToBid } = require('./lib/ai');
const { Store } = require('./lib/store');

const PLAYERS = require('./seed/ipl2027_players.json');
const TEAMS = require('./seed/ipl2027_teams.json');
const RETAINED = require('./seed/ipl2027_retained_players.json').players || [];

const BID_MS = +process.env.BID_MS || 12000;
const GAP_MS = +process.env.GAP_MS || 4000;
const VOTE_MS = +process.env.VOTE_MS || 30000;
// Time the auctioneer needs to announce a lot (name, country, "bidding starts now").
// Nobody (humans or AI) can bid until it is over. INTRO_MS=0 disables it (used by tests).
const INTRO_FIXED = process.env.INTRO_MS !== undefined && process.env.INTRO_MS !== ''
  ? +process.env.INTRO_MS
  : null;
const WELCOME_MS = +process.env.WELCOME_MS || 2600;

const introMs = (player, withWelcome) =>
  INTRO_FIXED !== null
    ? INTRO_FIXED
    : 1800 +
      (player.fullName.length + player.country.length) * 95 +
      1500 +
      (withWelcome ? WELCOME_MS : 0);

// Skip Player / Skip Set need this many YES votes from franchise owners (the starter's vote counts).
const SKIP_YES_NEEDED = +process.env.SKIP_YES_NEEDED || 2;

const STEP = 50;
const MAX_SQUAD = 25;
const MAX_OS = 8;
const MAX_ROOM_HUMANS = 10;
const MAX_SIGNAL_CHARS = 20000;
const SAVE_RETRY_MS = 2000;

// 282 auction candidates stay in the pool.
// Retained players are a separate dataset and are never auctioned.
const retainedNames = new Set(RETAINED.map(r => r.fullName));

const POOL = PLAYERS
  .filter(p => !retainedNames.has(p.fullName))
  .sort((a, b) => a.setNo - b.setNo || a.listSrNo - b.listSrNo);

const store = new Store();
const app = express();

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/players', (q, r) => r.json(PLAYERS));
app.get('/api/teams', (q, r) => r.json(TEAMS));
app.get('/api/ice', (q, r) => r.json({ iceServers: iceServers() }));

const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map();
const sessions = new Set();

function iceServers() {
  const stun = (
    process.env.STUN_URLS ||
    'stun:stun.l.google.com:19302'
  ).split(',').map(s => s.trim()).filter(Boolean);

  const out = [{ urls: stun }];

  if (process.env.TURN_URLS) {
    out.push({
      urls: process.env.TURN_URLS.split(',').map(s => s.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || ''
    });
  }

  return out;
}

const fmt = l => l >= 100
  ? `${+(l / 100).toFixed(2)} crore`
  : `${l} lakh`;

const isOS = p => p.country !== 'India';
const P = id => PLAYERS.find(p => p.playerId === id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const cleanName = n => String(n || '')
  .replace(/[\u0000-\u001f<>]/g, '')
  .trim()
  .slice(0, 24);

const makeLimiter = max => {
  const hits = new Map();

  return uid => {
    const n = Date.now();
    const a = (hits.get(uid) || []).filter(t => n - t < 1000);
    a.push(n);
    hits.set(uid, a);
    return a.length > max;
  };
};

const limited = makeLimiter(8);
const signalLimited = makeLimiter(60);

function newRoom(code, host) {
  const teams = {};

  TEAMS.forEach(t => {
    teams[t.code] = {
      code: t.code,
      name: t.name,
      color: t.color,
      purse: t.purseLakh,
      slots: t.slots,
      osSlots: t.osSlots,
      retained: RETAINED
        .filter(r => r.franchise === t.code)
        .map(r => ({ ...r })),
      squad: [],
      owner: null,
      ai: true
    };
  });

  return {
    code,
    host,
    participants: new Map(),
    voice: new Map(),
    teams,
    queue: POOL.map(p => p.playerId),
    idx: -1,
    phase: 'lobby',
    current: null,
    timer: null,
    gapDeadline: null,
    aiTimer: null,
    vote: null,
    pausedVote: null,
    // Sets whose skip was approved. They are skipped only when the auction reaches them,
    // i.e. after bidding on the current set is complete.
    skipSets: new Set(),
    welcomed: false,
    history: [],
    bidLog: [],
    created: Date.now(),
    evId: 0,
    ai: 'medium',
    dirty: false,
    flushing: false
  };
}

const nextPrice = c => c.price + STEP;

function check(room, code) {
  const c = room.current;
  const t = room.teams[code];

  if (room.phase !== 'bidding' || !c) return 'No active bidding';
  if (room.vote) return 'A skip vote is in progress';
  if (c.intro) return 'The auctioneer is still announcing the player';
  if (!t) return 'Unknown team';
  if (c.bidder === code) return 'You already hold the highest bid';

  const p = nextPrice(c);

  if (t.slots <= 0) return 'No squad slots left';
  if (isOS(c.player) && t.osSlots <= 0) return 'No overseas slots left';
  if (t.purse < p) return 'Insufficient purse';

  return null;
}

// Skip Player: only while the current player is open.
const canSkipPlayer = room =>
  room.phase === 'bidding' &&
  !!room.current &&
  !room.current.bidder &&
  !room.vote;

// Skip Set: only at the boundary between auction sets.
function skipSetBoundary(room) {
  if (room.phase !== 'gap' || !room.current || room.vote) {
    return null;
  }

  const nextId = room.queue[room.idx + 1];

  if (nextId === undefined) return null;

  const upcoming = P(nextId).setNo;

  return upcoming !== room.current.player.setNo
    ? upcoming
    : null;
}

// Skip Set is always available while the auction runs. It targets the NEXT set after the
// set that is on the block now. Approval only queues the skip; it is carried out when the
// auction reaches that set (so live bidding is never interrupted).
function skipSetTarget(room) {
  if (!room.current || (room.phase !== 'bidding' && room.phase !== 'gap')) {
    return null;
  }

  const cur = room.current.player.setNo;

  for (let i = room.idx + 1; i < room.queue.length; i++) {
    const s = P(room.queue[i]).setNo;
    if (s !== cur) return s;
  }

  return null;
}

const setLabel = setNo => {
  const p = POOL.find(x => x.setNo === setNo);
  return p ? p.auctionSet : String(setNo);
};

// Remaining (not yet auctioned) players grouped by set, in auction order.
function upcomingBySet(room) {
  const out = [];
  const cur = room.current ? room.current.player.setNo : null;

  for (const id of room.queue.slice(room.idx + 1)) {
    const p = P(id);
    let g = out[out.length - 1];

    if (!g || g.setNo !== p.setNo) {
      g = {
        setNo: p.setNo,
        label: p.auctionSet,
        isCurrentSet: p.setNo === cur,
        queuedSkip: room.skipSets.has(p.setNo),
        players: []
      };
      out.push(g);
    }

    g.players.push({
      id: p.playerId,
      name: p.fullName,
      country: p.country,
      role: p.role,
      base: p.reservePriceLakh,
      overseas: isOS(p),
      capped: p.cappedStatus
    });
  }

  return out;
}

// Carry out approved set skips when the auction arrives at them.
function applyPendingSkips(room) {
  while (room.idx + 1 < room.queue.length) {
    const setNo = P(room.queue[room.idx + 1]).setNo;

    if (!room.skipSets.has(setNo)) break;

    while (
      room.idx + 1 < room.queue.length &&
      P(room.queue[room.idx + 1]).setNo === setNo
    ) {
      room.idx++;

      const p = P(room.queue[room.idx]);

      log(room, {
        type: 'SKIPPED',
        player: p.fullName,
        id: p.playerId,
        viaSet: true
      });
    }

    room.skipSets.delete(setNo);

    log(room, { type: 'SET_SKIPPED', set: setNo, label: setLabel(setNo) });
    say(room, `Set ${setLabel(setNo)} has been skipped.`, 'info');
  }
}

const upcomingSetPlayers = (room, setNo) =>
  room.queue
    .slice(room.idx + 1)
    .filter(id => P(id).setNo === setNo);

function progressOf(room) {
  return {
    index: Math.max(room.idx, 0) + 1,
    total: room.queue.length,
    set: room.current
      ? room.current.player.auctionSet
      : null
  };
}

function snapshot(room) {
  const c = room.current;
  const target = skipSetTarget(room);

  return {
    code: room.code,
    host: room.host,
    phase: room.phase,
    now: Date.now(),

    participants: [...room.participants.values()].map(p => ({
      uid: p.uid,
      name: p.name,
      team: p.team,
      online: !!p.sid
    })),

    teams: Object.values(room.teams),

    current: c && {
      player: c.player,
      price: c.price,
      bidder: c.bidder,
      nextPrice: nextPrice(c),
      intro: !!c.intro,
      deadline: c.deadline,
      bids: c.bids.slice(-8)
    },

    progress: progressOf(room),

    skip: {
      player: canSkipPlayer(room),
      set: target,
      setLabel: target ? setLabel(target) : null,
      setPlayers: target
        ? upcomingSetPlayers(room, target).length
        : 0,
      setQueued: target !== null && room.skipSets.has(target),
      setPending: [...room.skipSets],
      atBoundary: skipSetBoundary(room) !== null
    },

    vote: room.vote && {
      type: room.vote.type,
      by: room.vote.by,
      yes: room.vote.yes.size,
      no: room.vote.no.size,
      need: room.vote.need,
      deadline: room.vote.deadline,
      upcomingSet: room.vote.upcomingSet || null
    },

    history: room.history,
    persistence: store.status()
  };
}

function push(room) {
  io.to(room.code).emit('state', snapshot(room));
  persist(room);
}

const say = (room, text, kind = 'info', extra = {}) =>
  io.to(room.code).emit('announce', {
    id: ++room.evId,
    text,
    kind,
    ...extra
  });

const log = (room, e) =>
  room.history.push({
    t: Date.now(),
    ...e
  });

function voiceRoster(room) {
  return [...room.voice.values()].map(v => ({
    uid: v.uid,
    name: v.name,
    muted: v.muted,
    team: (room.participants.get(v.uid) || {}).team || null
  }));
}

const pushVoice = room =>
  io.to(room.code).emit('voice', voiceRoster(room));

// ---- MongoDB persistence ----

function persist(room) {
  if (!store.enabled) return;

  room.dirty = true;

  if (room.flushing) return;

  room.flushing = true;
  setImmediate(() => flush(room));
}

async function flush(room) {
  while (room.dirty) {
    room.dirty = false;

    try {
      await store.saveRoom(roomToDoc(room));
      store.markOk();
    } catch (e) {
      store.markErr(e);
      room.dirty = true;
      await sleep(SAVE_RETRY_MS);
    }
  }

  room.flushing = false;
}

function roomToDoc(room) {
  const teams = {};

  for (const t of Object.values(room.teams)) {
    teams[t.code] = {
      code: t.code,
      purse: t.purse,
      slots: t.slots,
      osSlots: t.osSlots,
      owner: t.owner,
      ai: t.ai,

      squad: t.squad.map(s => ({
        playerId: s.playerId,
        price: s.price
      })),

      retainedIds: t.retained.map(r => r.retainedId)
    };
  }

  return {
    _id: room.code,
    code: room.code,
    host: room.host,
    phase: room.phase,
    idx: room.idx,
    ai: room.ai,
    evId: room.evId,

    createdAt: new Date(room.created),
    updatedAt: new Date(),

    participants: [...room.participants.values()].map(p => ({
      uid: p.uid,
      name: p.name,
      team: p.team
    })),

    teams,

    current: room.current && {
      playerId: room.current.player.playerId,
      price: room.current.price,
      bidder: room.current.bidder,
      bids: room.current.bids,
      deadline: room.current.deadline
    },

    gapDeadline: room.gapDeadline,
    skipSets: [...room.skipSets],

    vote: room.vote
      ? {
          type: room.vote.type,
          by: room.vote.by,
          yes: [...room.vote.yes],
          no: [...room.vote.no],
          need: room.vote.need,
          voters: room.vote.voters,
          resumeMs: room.vote.resumeMs
        }
      : null,

    history: room.history,
    bidLog: room.bidLog
  };
}

// ---- Auction timers ----

function scheduleBidEnd(room, ms) {
  clearTimeout(room.timer);

  room.current.deadline = Date.now() + ms;
  room.timer = setTimeout(() => endPlayer(room), ms);
}

function scheduleGap(room, ms) {
  clearTimeout(room.timer);

  room.gapDeadline = Date.now() + ms;
  room.timer = setTimeout(() => startNext(room), ms);
}

function pauseForVote(room) {
  const now = Date.now();
  let resumeMs = BID_MS;

  if (room.phase === 'bidding' && room.current && room.current.intro) {
    resumeMs = Math.max(0, (room.current.introUntil || now) - now);
  } else if (room.phase === 'bidding' && room.current) {
    resumeMs = Math.max(
      0,
      (room.current.deadline || now) - now
    );

    room.current.deadline = null;
  } else if (room.phase === 'gap') {
    resumeMs = Math.max(
      0,
      (room.gapDeadline || now) - now
    );
  }

  clearTimeout(room.timer);
  room.timer = null;

  clearTimeout(room.aiTimer);

  return resumeMs;
}

function resumeAfterVote(room, ms) {
  if (room.phase === 'bidding' && room.current && room.current.intro) {
    startIntro(room, Math.max(300, ms));
  } else if (room.phase === 'bidding') {
    scheduleBidEnd(room, Math.max(500, ms));
    scheduleAI(room);
  } else if (room.phase === 'gap') {
    scheduleGap(room, Math.max(500, ms));
  }
}

function startNext(room) {
  clearTimeout(room.timer);
  room.timer = null;

  applyPendingSkips(room);

  room.idx++;

  if (room.idx >= room.queue.length) {
    room.phase = 'done';
    room.current = null;
    log(room, { type: 'END' });
    push(room);
    return;
  }

  const player = P(room.queue[room.idx]);

  room.phase = 'bidding';

  room.current = {
    player,
    price: player.reservePriceLakh,
    bidder: null,
    bids: [],
    deadline: null,
    intro: false,
    introUntil: null
  };

  // The welcome is spoken once per auction. Every lot then gets: name, country, bidding starts.
  const firstLot = !room.welcomed;

  if (firstLot) {
    room.welcomed = true;
    say(room, 'Welcome to the IPL auction!', 'welcome');
  }

  say(
    room,
    `${player.fullName}, from ${player.country}. Bidding starts now.`,
    'lot',
    { name: player.fullName, country: player.country }
  );

  const wait = introMs(player, firstLot);

  if (wait > 0) {
    startIntro(room, wait);
    push(room);
  } else {
    scheduleBidEnd(room, BID_MS);
    push(room);
    scheduleAI(room);
  }
}

// The auctioneer is speaking: bids are refused until bidding opens.
function startIntro(room, ms) {
  clearTimeout(room.timer);

  room.current.intro = true;
  room.current.introUntil = Date.now() + ms;
  room.current.deadline = null;
  room.timer = setTimeout(() => openBidding(room), ms);
}

function openBidding(room) {
  if (room.phase !== 'bidding' || !room.current) return;

  room.current.intro = false;
  room.current.introUntil = null;

  scheduleBidEnd(room, BID_MS);
  push(room);
  scheduleAI(room);
}

function endPlayer(room, forced) {
  clearTimeout(room.timer);
  clearTimeout(room.aiTimer);

  room.timer = null;

  const c = room.current;

  if (!c || room.phase !== 'bidding') return;

  if (forced === 'SKIPPED') {
    log(room, {
      type: 'SKIPPED',
      player: c.player.fullName,
      id: c.player.playerId
    });

    say(room, 'This player has been skipped.');
    return finishPlayer(room);
  }

  if (c.bidder) {
    room.phase = 'settling';
    c.deadline = null;
    push(room);

    return settleAndContinue(
      room,
      c.bidder,
      c.player,
      c.price
    );
  }

  log(room, {
    type: 'UNSOLD',
    player: c.player.fullName,
    id: c.player.playerId
  });

  say(room, 'No bids received. The player is unsold.');
  finishPlayer(room);
}

function finishPlayer(room) {
  room.phase = 'gap';
  room.current.deadline = null;

  push(room);
  scheduleGap(room, GAP_MS);
}

function applySale(room, code, player, price, recovered) {
  const t = room.teams[code];

  t.purse -= price;
  t.slots--;

  if (isOS(player)) t.osSlots--;

  t.squad.push({
    ...player,
    price
  });

  log(room, {
    type: 'SOLD',
    player: player.fullName,
    id: player.playerId,
    team: t.code,
    price,
    purseAfter: t.purse,
    ...(recovered ? { recovered: true } : {})
  });

  if (!recovered) {
    say(
      room,
      `Sold! ${player.fullName} goes to ${t.name} for ${fmt(price)}.`
    );
  }
}

async function settleAndContinue(room, code, player, price) {
  for (;;) {
    try {
      const created = await store.recordPurchase(
        room.code,
        player.playerId,
        code,
        price
      );

      if (created) {
        applySale(room, code, player, price, false);
      } else {
        log(room, {
          type: 'DUPLICATE_BLOCKED',
          player: player.fullName,
          id: player.playerId
        });
      }

      return finishPlayer(room);

    } catch (e) {
      store.markErr(e);
      push(room);

      await sleep(SAVE_RETRY_MS);

      if (room.phase !== 'settling') return;
    }
  }
}

function bid(room, code, by) {
  const err = check(room, code);

  if (err) return err;

  const c = room.current;
  const t = room.teams[code];
  const price = nextPrice(c);

  c.price = price;
  c.bidder = code;

  c.bids.push({
    team: code,
    price,
    by,
    t: Date.now()
  });

  room.bidLog.push({
    player: c.player.playerId,
    team: code,
    price,
    by,
    t: Date.now()
  });

  say(room, `${t.name} bids ${fmt(price)}.`);

  scheduleBidEnd(room, BID_MS);
  push(room);
  scheduleAI(room);

  return null;
}

// ---- AI bidding ----

function scheduleAI(room) {
  clearTimeout(room.aiTimer);

  room.aiTimer = setTimeout(() => {
    if (room.phase !== 'bidding' || room.vote) return;

    const c = room.current;
    const price = nextPrice(c);

    const level = {
      easy: 0.7,
      medium: 1,
      hard: 1.3
    }[room.ai] || 1;

    const progress = (room.idx + 1) / room.queue.length;

    const cands = Object.values(room.teams)
      .filter(t => t.ai && !check(room, t.code));

    cands.sort(() => Math.random() - 0.5);

    for (const t of cands) {
      if (
        wantsToBid(
          t,
          c.player,
          price,
          { progress, level }
        )
      ) {
        bid(room, t.code, 'AI');
        return;
      }
    }

  }, (0.1 + Math.random() * 0.13) * BID_MS);
}

// ---- Skip voting ----

function startVote(room, type, uid) {
  if (room.vote) return 'A vote is already active';

  if (
    room.phase === 'lobby' ||
    room.phase === 'done' ||
    room.phase === 'settling'
  ) {
    return 'The auction is not running';
  }

  if (type === 'player' && !canSkipPlayer(room)) {
    return 'Player can only be skipped before the first bid';
  }

  let upcomingSet = null;

  if (type === 'set') {
    upcomingSet = skipSetTarget(room);

    if (upcomingSet === null) {
      return 'There is no later set left to skip';
    }

    if (room.skipSets.has(upcomingSet)) {
      return `Set ${setLabel(upcomingSet)} is already queued to be skipped`;
    }
  }

  const me = room.participants.get(uid);

  if (!me || !me.team) {
    return 'Only franchise owners can vote';
  }

  const voters = [...room.participants.values()]
    .filter(p => p.team).length;

  const resumeMs = pauseForVote(room);

  room.vote = {
    type,
    by: uid,
    upcomingSet,
    yes: new Set([uid]),
    no: new Set(),
    need: Math.min(SKIP_YES_NEEDED, voters),   // two owners must say yes (one if only one owner is present)
    voters,
    deadline: Date.now() + VOTE_MS,
    resumeMs
  };

  room.vote.timer = setTimeout(
    () => resolveVote(room, false),
    VOTE_MS
  );

  push(room);

  if (room.vote.yes.size >= room.vote.need) {
    resolveVote(room, true);
  }

  return null;
}

function resolveVote(room, approved) {
  const v = room.vote;

  if (!v) return;

  clearTimeout(v.timer);
  room.vote = null;

  log(room, {
    type: 'VOTE',
    kind: v.type,
    approved,
    yes: [...v.yes],
    no: [...v.no],
    voters: v.voters,
    ...(v.upcomingSet ? { set: v.upcomingSet } : {})
  });

  if (approved && v.type === 'player') {
    return endPlayer(room, 'SKIPPED');
  }

  if (approved && v.type === 'set') {
    // Queue only. The set is skipped when the auction reaches it.
    room.skipSets.add(v.upcomingSet);

    log(room, {
      type: 'SET_SKIP_QUEUED',
      set: v.upcomingSet,
      label: setLabel(v.upcomingSet)
    });

    say(
      room,
      `Set ${setLabel(v.upcomingSet)} will be skipped once bidding on the current set is complete.`,
      'info'
    );
  }

  resumeAfterVote(room, v.resumeMs);
  push(room);
}

// ---- Restore rooms after restart ----

function roomFromDoc(doc) {
  const room = newRoom(doc.code, doc.host);

  room.phase = doc.phase;
  room.idx = doc.idx;
  room.evId = doc.evId || 0;
  room.ai = doc.ai || 'medium';

  room.created = doc.createdAt
    ? new Date(doc.createdAt).getTime()
    : Date.now();

  room.participants = new Map(
    doc.participants.map(p => [
      p.uid,
      {
        uid: p.uid,
        name: p.name,
        team: p.team || null,
        sid: null
      }
    ])
  );

  for (const td of Object.values(doc.teams)) {
    const t = room.teams[td.code];

    if (!t) continue;

    Object.assign(t, {
      purse: td.purse,
      slots: td.slots,
      osSlots: td.osSlots,
      owner: td.owner,
      ai: td.ai
    });

    t.squad = td.squad.map(s => ({
      ...P(s.playerId),
      price: s.price
    }));
  }

  room.history = doc.history || [];
  room.bidLog = doc.bidLog || [];

  if (doc.current) {
    room.current = {
      player: P(doc.current.playerId),
      price: doc.current.price,
      bidder: doc.current.bidder,
      bids: doc.current.bids || [],
      deadline: doc.current.deadline || null
    };
  }

  room.gapDeadline = doc.gapDeadline || null;
  room.skipSets = new Set(doc.skipSets || []);
  room.welcomed = doc.idx >= 0;

  room.pausedVote = doc.vote
    ? { resumeMs: doc.vote.resumeMs }
    : null;

  return room;
}

function reconcilePurchases(room, rows) {
  let recoveredCurrent = false;

  for (const r of rows) {
    const t = room.teams[r.team];

    if (!t) continue;

    if (t.squad.some(s => s.playerId === r.playerId)) {
      continue;
    }

    const player = P(r.playerId);

    applySale(room, r.team, player, r.price, true);

    if (
      room.current &&
      room.current.player.playerId === r.playerId
    ) {
      recoveredCurrent = true;
    }
  }

  return recoveredCurrent;
}

function resumeRoom(room, recoveredCurrent) {
  const now = Date.now();
  const paused = room.pausedVote;

  if (paused) {
    log(room, {
      type: 'VOTE',
      cancelled: true,
      reason: 'server restarted'
    });
  }

  if (room.phase === 'lobby' || room.phase === 'done') {
    return push(room);
  }

  if (
    recoveredCurrent &&
    (room.phase === 'bidding' || room.phase === 'settling')
  ) {
    room.phase = 'gap';
    room.current.deadline = null;
  }

  room.pausedVote = null;

  if (room.phase === 'settling') {
    const c = room.current;

    if (c && c.bidder) {
      return settleAndContinue(
        room,
        c.bidder,
        c.player,
        c.price
      );
    }

    room.phase = 'bidding';
    return endPlayer(room);
  }

  if (room.phase === 'bidding') {
    const c = room.current;

    const rem = paused
      ? paused.resumeMs
      : c.deadline
        ? c.deadline - now
        : BID_MS;

    if (rem <= 0) return endPlayer(room);

    c.deadline = now + rem;

    room.timer = setTimeout(
      () => endPlayer(room),
      rem
    );

    scheduleAI(room);

  } else if (room.phase === 'gap') {
    const rem = paused
      ? paused.resumeMs
      : (room.gapDeadline || now) - now;

    if (rem <= 0) return startNext(room);

    scheduleGap(room, rem);
  }

  push(room);
}

async function restoreRooms() {
  if (!store.enabled) return 0;

  const docs = await store.loadRooms();

  for (const doc of docs) {
    const room = roomFromDoc(doc);

    rooms.set(room.code, room);

    const rows = await store.listPurchases(room.code);

    resumeRoom(
      room,
      reconcilePurchases(room, rows)
    );
  }

  return docs.length;
}

// ---- Socket authentication ----

io.use(async (s, next) => {
  try {
    const a = s.handshake.auth || {};
    const name = cleanName(a.name);

    if (!name) {
      return next(new Error('Enter a display name'));
    }

    let sid = null;

    if (
      typeof a.sessionId === 'string' &&
      /^[0-9a-f-]{36}$/.test(a.sessionId)
    ) {
      if (sessions.has(a.sessionId)) {
        sid = a.sessionId;
      } else if (
        store.enabled &&
        await store.loadSession(a.sessionId)
      ) {
        sessions.add(a.sessionId);
        sid = a.sessionId;
      }
    }

    const resumed = !!sid;

    if (!sid) {
      sid = crypto.randomUUID();

      await store.saveSession(sid, name);

      sessions.add(sid);
    }

    s.data = {
      uid: sid,
      name,
      resumed
    };

    next();

  } catch (e) {
    next(new Error('Session storage unavailable: ' + e.message));
  }
});

const roomOf = s => rooms.get(s.data.room);

// ---- Socket connections ----

io.on('connection', sock => {
  const { uid, name } = sock.data;

  sock.emit('session', {
    sessionId: uid,
    resumed: sock.data.resumed
  });

  const join = (room, cb) => {
    let p = room.participants.get(uid);

    if (!p) {
      if (room.participants.size >= MAX_ROOM_HUMANS) {
        return cb({ error: 'Room full' });
      }

      if (room.phase !== 'lobby') {
        return cb({ error: 'Auction already started' });
      }

      p = {
        uid,
        name,
        team: null
      };

      room.participants.set(uid, p);
      persist(room);
    }

    p.sid = sock.id;
    sock.data.room = room.code;
    sock.join(room.code);

    cb({
      ok: true,
      code: room.code,
      team: p.team
    });

    push(room);
    pushVoice(room);
  };

  sock.on('createRoom', cb => {
    let code;

    do {
      code = crypto.randomBytes(3)
        .toString('hex')
        .toUpperCase();
    } while (rooms.has(code));

    const r = newRoom(code, uid);

    rooms.set(code, r);

    join(r, cb);
  });

  sock.on('joinRoom', (code, cb) => {
    const r = rooms.get(
      String(code).toUpperCase().trim()
    );

    if (!r) {
      return cb({ error: 'Room not found' });
    }

    join(r, cb);
  });

  sock.on('leaveRoom', cb => {
    const r = roomOf(sock);

    if (!r) {
      return cb && cb({ ok: true });
    }

    const p = r.participants.get(uid);

    if (r.phase === 'lobby' && p) {
      if (p.team) {
        r.teams[p.team].owner = null;
        r.teams[p.team].ai = true;
      }

      r.participants.delete(uid);
      r.voice.delete(uid);

      if (r.host === uid) {
        const next = [...r.participants.keys()][0];

        if (next) r.host = next;
      }
    }

    sock.leave(r.code);

    delete sock.data.room;

    cb && cb({ ok: true });

    push(r);
    pushVoice(r);
  });

  sock.on('pickTeam', (code, cb) => {
    const r = roomOf(sock);

    if (!r || r.phase !== 'lobby') {
      return cb({ error: 'Not in lobby' });
    }

    const p = r.participants.get(uid);

    if (!p) {
      return cb({ error: 'Not in room' });
    }

    const t = r.teams[code];

    if (!t) {
      return cb({ error: 'Unknown team' });
    }

    if (t.owner && t.owner !== uid) {
      return cb({ error: 'Team already taken' });
    }

    if (p.team) {
      r.teams[p.team].owner = null;
      r.teams[p.team].ai = true;
    }

    p.team = code;
    t.owner = uid;
    t.ai = false;

    cb({ ok: true });

    push(r);
  });

  sock.on('start', (opts, cb) => {
    const r = roomOf(sock);

    if (!r || r.host !== uid) {
      return cb({ error: 'Only the host can start' });
    }

    if (r.phase !== 'lobby') {
      return cb({ error: 'Already started' });
    }

    if (![...r.participants.values()].some(p => p.team)) {
      return cb({ error: 'Pick a team first' });
    }

    if (
      opts &&
      ['easy', 'medium', 'hard'].includes(opts.ai)
    ) {
      r.ai = opts.ai;
    }

    cb({ ok: true });

    startNext(r);
  });

  sock.on('bid', cb => {
    const r = roomOf(sock);

    if (!r) {
      return cb({ error: 'No room' });
    }

    if (limited(uid)) {
      return cb({ error: 'Slow down' });
    }

    const p = r.participants.get(uid);

    if (!p || !p.team) {
      return cb({ error: 'You have no team' });
    }

    cb({
      error: bid(r, p.team, uid)
    });
  });

  sock.on('voteStart', (type, cb) => {
    const r = roomOf(sock);

    if (!r || !['player', 'set'].includes(type)) {
      return cb({ error: 'Bad request' });
    }

    cb({
      error: startVote(r, type, uid)
    });
  });

  sock.on('vote', (yes, cb) => {
    const r = roomOf(sock);

    if (!r || !r.vote) {
      return cb({ error: 'No active vote' });
    }

    const p = r.participants.get(uid);

    if (!p || !p.team) {
      return cb({
        error: 'Only franchise owners can vote'
      });
    }

    r.vote.yes.delete(uid);
    r.vote.no.delete(uid);

    (yes ? r.vote.yes : r.vote.no).add(uid);

    cb({ ok: true });

    if (r.vote.yes.size >= r.vote.need) {
      resolveVote(r, true);
    } else if (
      r.vote.voters - r.vote.no.size < r.vote.need
    ) {
      resolveVote(r, false);
    } else {
      push(r);
    }
  });

  // ---- WebRTC voice signalling ----

  sock.on('voice:join', cb => {
    const r = roomOf(sock);
    const p = r && r.participants.get(uid);

    if (!p || p.sid !== sock.id) {
      return cb({ error: 'Join the room first' });
    }

    r.voice.set(uid, {
      uid,
      name: p.name,
      muted: false,
      sid: sock.id
    });

    pushVoice(r);

    cb({ ok: true });
  });

  sock.on('voice:leave', cb => {
    const r = roomOf(sock);

    if (r && r.voice.delete(uid)) {
      pushVoice(r);
    }

    cb && cb({ ok: true });
  });

  sock.on('voice:mute', (muted, cb) => {
    const r = roomOf(sock);
    const v = r && r.voice.get(uid);

    if (!v || v.sid !== sock.id) {
      return cb({ error: 'Not in voice' });
    }

    v.muted = !!muted;

    pushVoice(r);

    cb({ ok: true });
  });

  sock.on('voice:signal', (msg, cb) => {
    const r = roomOf(sock);
    const me = r && r.voice.get(uid);

    if (!me || me.sid !== sock.id) {
      return cb({ error: 'Not in voice' });
    }

    if (
      !msg ||
      typeof msg.to !== 'string' ||
      !msg.data ||
      typeof msg.data !== 'object'
    ) {
      return cb({ error: 'Bad request' });
    }

    if (msg.to === uid) {
      return cb({ error: 'Bad request' });
    }

    const target = r.voice.get(msg.to);

    const tsock = target &&
      io.sockets.sockets.get(target.sid);

    if (
      !target ||
      !tsock ||
      tsock.data.room !== r.code
    ) {
      return cb({ error: 'Peer not in voice' });
    }

    if (
      JSON.stringify(msg.data).length > MAX_SIGNAL_CHARS
    ) {
      return cb({ error: 'Signal too large' });
    }

    if (signalLimited(uid)) {
      return cb({ error: 'Slow down' });
    }

    tsock.emit('voice:signal', {
      from: uid,
      data: msg.data
    });

    cb({ ok: true });
  });

  // ---- AuctionIQ ----

  // Read-only: players still to come, grouped by set.
  sock.on('upcoming', cb => {
    const r = roomOf(sock);

    if (!r || !r.participants.has(uid)) {
      return cb({ error: 'Join a room first' });
    }

    cb({
      sets: upcomingBySet(r),
      pending: [...r.skipSets]
    });
  });

  sock.on('iq', async (q, cb) => {
    if (limited(uid)) {
      return cb({ answer: 'Slow down a little.' });
    }

    const text = String(q || '').slice(0, 300);
    const r = roomOf(sock);

    if (!r) {
      return cb({
        answer: 'Join a room to ask AuctionIQ about a live auction.'
      });
    }

    const me = r.participants.get(uid);

    const res = answer({
      teams: Object.values(r.teams),
      current: r.current,
      phase: r.phase,
      history: r.history,
      progress: progressOf(r),
      myTeamCode: me && me.team
    }, text);

    if (res.matched || !process.env.GEMINI_API_KEY) {
      return cb({ answer: res.text });
    }

    try {
      const ctxText =
        `Phase: ${r.phase}. ${
          r.current
            ? `On the block: ${r.current.player.fullName}, current bid ${fmt(r.current.price)}.`
            : 'No player on the block.'
        }`;

      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL || 'gemini-2.0-flash'}:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            contents: [{
              parts: [{
                text:
                  `You are AuctionIQ for an IPL auction simulator. Rules: +50 lakh per bid, max 25 squad, max 8 overseas. Live state: ${ctxText} Answer briefly, never claim results you were not given: ${text}`
              }]
            }]
          })
        }
      );

      const j = await resp.json();

      cb({
        answer: j.candidates[0].content.parts[0].text
      });

    } catch (e) {
      cb({ answer: res.text });
    }
  });

  // ---- Disconnect handling ----

  sock.on('disconnect', () => {
    const r = roomOf(sock);

    if (!r) return;

    const p = r.participants.get(uid);

    if (p && p.sid === sock.id) {
      p.sid = null;
    }

    const v = r.voice.get(uid);

    if (v && v.sid === sock.id) {
      r.voice.delete(uid);
      pushVoice(r);
    }

    push(r);
  });
});

// ---- Application startup ----

async function init({ uri, dbName } = {}) {
  if (uri) {
    try {
      await store.connect(uri, dbName);
    } catch (e) {
      throw new Error(
        `MongoDB connection failed: ${e.message}. Check MONGODB_URI, that the database is reachable, and that the user has readWrite on it.`
      );
    }

    const n = await restoreRooms();

    console.log(
      `MongoDB connected. Restored ${n} room(s).`
    );

  } else {
    console.warn(
      'WARNING: MONGODB_URI is not set. Running WITHOUT persistence: rooms and sessions are lost on restart.'
    );
  }
}

if (require.main === module) {
  const port = process.env.PORT || 3000;

  init({
    uri: process.env.MONGODB_URI,
    dbName: process.env.MONGODB_DB
  })
    .then(() => {
      server.listen(port, () => {
        console.log(
          `IPL Auction Arena on :${port} | pool ${POOL.length}`
        );
      });
    })
    .catch(e => {
      console.error(e.message);
      process.exit(1);
    });
}

module.exports = {
  server,
  init,
  store,
  POOL,
  PLAYERS,
  RETAINED,
  TEAMS,
  newRoom,
  check,
  startNext,
  endPlayer,
  bid,
  P,
  startVote,
  resolveVote,
  rooms,
  sessions,
  voiceRoster,
  canSkipPlayer,
  skipSetBoundary,
  skipSetTarget,
  upcomingBySet,
  roomToDoc,
  roomFromDoc,
  reconcilePurchases,
  restoreRooms,
  snapshot
};

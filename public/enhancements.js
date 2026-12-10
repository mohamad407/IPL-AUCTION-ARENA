/* IPL Auction Arena - enhancements (loaded after the main script in index.html).
   1. floating animations   2. "Coming up" panel (upcoming sets/players)
   3. always-active Skip Set (queued, applied after the current set)   4. auctioneer voice */
(function () {
  'use strict';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rand = (a, b) => a + Math.random() * (b - a);
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  };

  /* ---- smooth mode: fewer effects on phones / low-power devices (can be switched in the panel) ---- */
  const autoLite = matchMedia('(max-width: 820px)').matches || matchMedia('(pointer: coarse)').matches ||
    (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
  let lite = store.get('smooth', autoLite ? '1' : '0') === '1';
  const applyLite = () => document.documentElement.classList.toggle('lite', lite);
  applyLite();

  /* =====================================================================
     1. FLOATING ANIMATIONS
     ===================================================================== */
  function buildAmbient() {
    if (reducedMotion || lite || document.querySelector('.fx')) return;
    const bg = document.querySelector('.bg');
    if (bg) {
      ['d', 'e'].forEach(c => { const o = document.createElement('div'); o.className = 'orb ' + c; bg.appendChild(o); });
    }
    const fx = document.createElement('div');
    fx.className = 'fx';
    fx.setAttribute('aria-hidden', 'true');
    const icons = ['🏏', '⚾', '⭐', '✨', '🏆', '🏏', '✨', '💰'];
    const n = innerWidth < 560 ? 12 : 24;
    for (let i = 0; i < n; i++) {
      const el = document.createElement('i');
      const dot = i % 3 === 0;
      if (dot) el.className = 'dot';
      else el.textContent = icons[i % icons.length];
      el.style.setProperty('--x', rand(2, 96).toFixed(1) + '%');
      el.style.setProperty('--s', (dot ? rand(6, 14) : rand(16, 30)).toFixed(0) + 'px');
      el.style.setProperty('--d', rand(16, 34).toFixed(1) + 's');
      el.style.setProperty('--delay', (-rand(0, 34)).toFixed(1) + 's');
      el.style.setProperty('--sway', rand(-70, 70).toFixed(0) + 'px');
      el.style.setProperty('--rot', rand(-200, 200).toFixed(0) + 'deg');
      fx.appendChild(el);
    }
    (bg || document.body).after(fx);
  }

  function floatBidLabel(amount, color) {
    if (reducedMotion) return;
    const card = $('bidcard'), price = $('price');
    if (!card || !price) return;
    const c = card.getBoundingClientRect(), p = price.getBoundingClientRect();
    const el = document.createElement('span');
    el.className = 'fl';
    el.textContent = '+' + L(amount);
    el.style.left = (p.left - c.left + p.width / 2 - 30) + 'px';
    el.style.top = (p.top - c.top + p.height * 0.15) + 'px';
    el.style.setProperty('--fx', rand(-26, 26).toFixed(0) + 'px');
    if (color) el.style.setProperty('--tcol', color);
    card.appendChild(el);
    setTimeout(() => el.remove(), 1600);
  }

  function burst(emojis, n) {
    if (reducedMotion) return;
    const card = $('bidcard');
    if (!card) return;
    const r = card.getBoundingClientRect();
    const box = document.createElement('div');
    box.className = 'fxburst';
    box.style.left = (r.left + r.width / 2) + 'px';
    box.style.top = (r.top + r.height / 2) + 'px';
    for (let i = 0; i < n; i++) {
      const b = document.createElement('b');
      b.textContent = emojis[i % emojis.length];
      const ang = rand(0, Math.PI * 2), dist = rand(70, 210);
      b.style.setProperty('--dx', (Math.cos(ang) * dist).toFixed(0) + 'px');
      b.style.setProperty('--dy', (Math.sin(ang) * dist - rand(40, 130)).toFixed(0) + 'px');
      b.style.setProperty('--rot', rand(-260, 260).toFixed(0) + 'deg');
      b.style.setProperty('--s', rand(18, 34).toFixed(0) + 'px');
      b.style.setProperty('--t', rand(1.4, 2.3).toFixed(2) + 's');
      box.appendChild(b);
    }
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 2600);
  }

  let fxPrev = null;
  function floatingEvents() {
    const c = S.current, key = c ? c.player.playerId : null, hl = S.history.length;
    if (!fxPrev) { fxPrev = { key, price: c ? c.price : null, hl }; return; }   // first render / reconnect: no replay
    if (c && key === fxPrev.key && fxPrev.price != null && c.price > fxPrev.price) {
      const t = c.bidder && S.teams.find(x => x.code === c.bidder);
      floatBidLabel(c.price - fxPrev.price, t && t.color);
    }
    if (hl > fxPrev.hl) {
      for (const h of S.history.slice(fxPrev.hl)) {
        if (h.type === 'SOLD') burst(['🏏', '🎉', '✨', '💰', '⭐'], lite ? 8 : 22);
        else if (h.type === 'UNSOLD') burst(['💨', '😶'], 6);
        else if (h.type === 'SET_SKIPPED') burst(['⏭️', '✨'], 8);
      }
    }
    fxPrev = { key, price: c ? c.price : null, hl };
  }

  /* =====================================================================
     2. SKIP SET: always active, applied after the current set
     ===================================================================== */
  function updateSkipSet() {
    const sk = S.skip || {}, t = myT();
    const btn = $('sks');
    let label;
    if (S.phase !== 'bidding' && S.phase !== 'gap') label = 'Skip next set';
    else if (sk.set == null) label = 'No later set to skip';
    else if (sk.setQueued) label = `✓ Set ${sk.setLabel} will be skipped`;
    else label = `Skip next set ${sk.setLabel} (${sk.setPlayers} players)`;
    setText(btn, label);
    btn.disabled = !(sk.set != null && !sk.setQueued && t && !S.vote);
    btn.classList.toggle('queued', !!sk.setQueued);

    let hint = $('skhint');
    if (!hint) {
      hint = document.createElement('div');
      hint.id = 'skhint';
      hint.className = 'mut';
      $('bidcard').querySelector('.hint').after(hint);
    }
    const pend = (sk.setPending || []);
    setHTML(hint, sk.set == null
      ? 'No later set is left, so there is nothing more to skip.'
      : `<b>Skip next set</b> is always available. If approved, <b>Set ${esc(sk.setLabel)}</b> is skipped only after bidding on the current set is complete.` +
        (pend.length ? ` Queued: ${pend.length} set${pend.length > 1 ? 's' : ''}.` : ''));

    // Skip CURRENT set (vote)
    let kb = $('skc');
    if (!kb) {
      kb = document.createElement('button');
      kb.id = 'skc'; kb.className = 'ghost';
      $('sks').after(kb);
      kb.onclick = () => sock.emit('voteStart', 'curset', r => r && r.error && note('msg', r.error));
    }
    const cs = sk.curSet || {};
    const live = S.phase === 'bidding' || S.phase === 'gap';
    setText(kb, !live ? 'Skip current set'
      : cs.queued ? `✓ Rest of set ${cs.label} will be skipped`
      : cs.remaining > 0 ? `Skip current set ${cs.label} (${cs.remaining} left)`
      : 'Last player of this set');
    kb.disabled = !(live && cs.remaining > 0 && !cs.queued && t && !S.vote);
    kb.classList.toggle('queued', !!cs.queued);

    if (S.vote && S.vote.type === 'set') {
      setText($('vt'), `Skip next set ${sk.setLabel || S.vote.upcomingSet}? ${S.vote.yes}/${S.vote.need} yes needed (30 s). It is skipped after the current set finishes. Auction timer paused.`);
    } else if (S.vote && S.vote.type === 'curset') {
      setText($('vt'), `Skip the rest of set ${cs.label || ''} (${S.vote.count || cs.remaining} players)? ${S.vote.yes}/${S.vote.need} yes needed (30 s). A lot that already has a bid finishes first. Auction timer paused.`);
    }
  }

  /* =====================================================================
     3. "COMING UP" PANEL
     ===================================================================== */
  let UP = null, upKey = '', upTimer = null;
  const openSets = new Set();           // set numbers the user expanded
  let panelOpen = store.get('upOpen', '1') === '1';

  function buildPanel() {
    if ($('upcard')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'upcard';
    card.style.marginTop = '18px';
    card.innerHTML =
      '<h3>📋 Coming up <span class="mut small" id="upsub"></span>' +
      '<button class="ghost upbtn" id="upbtn" type="button"></button></h3>' +
      '<div id="upbody">' +
        '<div class="nextrow" id="nextrow"></div>' +
        '<div class="upmore" id="upsets"></div>' +
        '<div class="aucset" id="aucset">' +
          '<span><span class="speaking-dot" id="spkdot"></span><b>🎙️ Auctioneer</b></span>' +
          '<label>Voice <select id="aucvoice"></select></label>' +
          '<label>Call <select id="aucmode"><option value="full">Full (bids &amp; sales)</option><option value="lots">Lots only (name &amp; country)</option></select></label>' +
          '<button class="ghost" id="auctest" type="button" style="min-height:34px;padding:6px 14px">▶ Test voice</button>' +
          '<label><input type="checkbox" id="smooth"> ⚡ Smooth mode (fewer animations)</label>' +
        '</div>' +
      '</div>';
    $('auction').querySelector('.stage').after(card);

    $('upbtn').onclick = () => { panelOpen = !panelOpen; store.set('upOpen', panelOpen ? '1' : '0'); applyPanelOpen(); if (panelOpen) fetchUpcoming(true); };
    $('upsets').addEventListener('toggle', e => {
      const d = e.target; if (!d.dataset || d.dataset.set == null) return;
      (d.open ? openSets.add : openSets.delete).call(openSets, +d.dataset.set);
      fillSet(d);
    }, true);
    applyPanelOpen();
  }
  function applyPanelOpen() {
    $('upbody').classList.toggle('hide', !panelOpen);
    setText($('upbtn'), panelOpen ? 'Hide' : 'Show players');
  }

  function fetchUpcoming(force) {
    if (!sock || !S || (S.phase !== 'bidding' && S.phase !== 'gap')) return;
    clearTimeout(upTimer);
    upTimer = setTimeout(() => {
      sock.emit('upcoming', r => { if (r && r.sets) { UP = r; renderUpcoming(); } });
    }, force ? 0 : 120);
  }

  function renderUpcoming() {
    if (!UP || !$('upcard')) return;
    const sets = UP.sets || [];
    const total = sets.reduce((n, s) => n + s.players.length, 0);
    setText($('upsub'), `${total} players in ${sets.length} sets still to come`);

    const flat = [];
    sets.forEach(s => s.players.forEach(p => flat.push({ ...p, label: s.label, skip: s.queuedSkip })));
    const nextPlayers = flat.filter(p => !p.skip).slice(0, 6);
    setHTML($('nextrow'), nextPlayers.map((p, i) =>
      `<div class="nx" style="--i:${i}"><small>${i === 0 ? 'Up next' : '#' + (i + 1)} · ${esc(p.label)}</small><b>${esc(p.name)}</b><span>${esc(p.country)} · ${esc(p.role)} · ${L(p.base)}</span></div>`
    ).join('') || '<span class="mut">No more players to come.</span>');

    const firstFuture = sets.find(s => !s.isCurrentSet);
    setHTML($('upsets'), sets.map(s => {
      const open = openSets.has(s.setNo) || (s.isCurrentSet && !openSets.size);
      const tags = (s.isCurrentSet ? '<span class="tagx c">Current set</span>' : '') +
        (firstFuture && s.setNo === firstFuture.setNo ? '<span class="tagx n">Next set</span>' : '') +
        (s.queuedSkip ? '<span class="tagx s">⏭ Will be skipped</span>' : '');
      return `<details class="upset ${s.isCurrentSet ? 'cur' : ''} ${s.queuedSkip ? 'skipq' : ''}" data-set="${s.setNo}" ${open ? 'open' : ''}>` +
        `<summary>Set ${esc(s.label)} <span class="mut small">${s.players.length} player${s.players.length > 1 ? 's' : ''}${s.isCurrentSet ? ' remaining' : ''}</span>${tags}</summary>` +
        `<div class="uplist">${open ? setRows(s) : ''}</div></details>`;
    }).join(''));
  }

  // player rows are only built for sets the user opens (keeps the page light on phones)
  const setRows = s => s.players.map((p, i) =>
    `<div class="upr ${p.overseas ? 'os' : ''}" style="--i:${i}"><em>${i + 1}</em><span class="pn2">${esc(p.name)}</span><span class="pc2">${esc(p.country)} · ${esc(p.role)}</span><span class="pb2">${L(p.base)}</span></div>`).join('');
  function fillSet(d) {
    const list = d.querySelector('.uplist');
    if (!d.open || !list || list.firstChild || !UP) return;
    const s = UP.sets.find(x => x.setNo === +d.dataset.set);
    if (s) list.innerHTML = setRows(s);
  }

  function watchProgress() {
    if (!S || (S.phase !== 'bidding' && S.phase !== 'gap')) { upKey = ''; return; }
    const k = [S.phase === 'gap' ? 'g' : 'b', S.progress.index, (S.skip.setPending || []).join(',')].join('|');
    if (k !== upKey) { upKey = k; if (panelOpen || !UP) fetchUpcoming(false); }
  }

  /* =====================================================================
     4. AUCTIONEER VOICE
     Browsers can only use the voices installed on the device. A real recording of an
     auctioneer can be played for the welcome line by dropping it at /audio/welcome.mp3.
     ===================================================================== */
  const AU = { mode: store.get('aucMode', lite ? 'lots' : 'full'), voiceURI: store.get('aucVoice', ''), voices: [] };
  const queue = [];
  let current = null;

  const MALE_HINT = /(google uk english male|microsoft (ravi|prabhat|ryan|george|guy|mark|david)|daniel|arthur|rishi|oliver|alex|fred|male)/i;
  function loadVoices() {
    if (!window.speechSynthesis) return;
    const all = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
    const score = v => (/en[-_]IN/i.test(v.lang) ? 3 : /en[-_]GB/i.test(v.lang) ? 2 : 1) + (MALE_HINT.test(v.name) ? 5 : 0);
    AU.voices = all.sort((a, b) => score(b) - score(a));
    const sel = $('aucvoice');
    if (sel) {
      sel.innerHTML = AU.voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('') || '<option>Default voice</option>';
      if (AU.voiceURI && AU.voices.some(v => v.voiceURI === AU.voiceURI)) sel.value = AU.voiceURI;
    }
  }
  const pickVoice = () => AU.voices.find(v => v.voiceURI === AU.voiceURI) || AU.voices[0] || null;

  function utter(text, opts, done) {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-IN';
    u.rate = opts.rate; u.pitch = opts.pitch; u.volume = 1;
    let fin = false;
    const end = () => { if (fin) return; fin = true; clearTimeout(wd); done(); };
    const wd = setTimeout(end, 2500 + text.length * 110);   // some browsers never fire onend
    u.onend = end; u.onerror = end;
    speechSynthesis.speak(u);
  }

  const pause = ms => new Promise(r => setTimeout(r, ms));

  function play(item, finished) {
    let stopped = false;
    const finish = () => { if (stopped) return; stopped = true; finished(); };
    item.stop = () => { if (window.speechSynthesis) speechSynthesis.cancel(); if (item.audio) item.audio.pause(); finish(); };
    setSpeaking(true);

    const speakParts = async () => {
      // "Name, from Country." -> short pause -> "Bidding starts now!"
      const parts = lite ? [item.text] : item.text.split(/(?<=[.!?])\s+/).filter(Boolean);
      const calm = item.imp;
      for (let i = 0; i < parts.length && !stopped; i++) {
        await new Promise(r => utter(parts[i], calm
          ? { rate: i === 0 ? 0.9 : 1.0, pitch: i === 0 ? 0.78 : 0.9 }
          : { rate: 1.05, pitch: 0.82 }, r));
        if (calm && i < parts.length - 1) await pause(260);
      }
      finish();
    };

    if (!window.speechSynthesis) return finish();
    if (item.kind === 'welcome') {
      // optional real recording; falls back to the synthetic voice if the file is missing/blocked
      const a = new Audio('/audio/welcome.mp3');
      item.audio = a;
      let fellBack = false;
      const fallback = () => { if (fellBack || stopped) return; fellBack = true; item.audio = null; speakParts(); };
      a.onended = finish;
      a.onerror = fallback;
      a.play().catch(fallback);
    } else speakParts();
  }

  function pump() {
    if (current || !queue.length) { if (!current) setSpeaking(false); return; }
    const it = queue.shift();
    current = it;
    play(it, () => { if (current === it) { current = null; } pump(); });
  }
  function setSpeaking(on) { const d = $('spkdot'); if (d) d.classList.toggle('on', on); }

  // replaces the original speak(); the original is called as speak(text) and now as speak(text, announcement)
  window.speak = function (text, a) {
    if (typeof muted !== 'undefined' && muted) return;
    if (!window.speechSynthesis) return;
    const kind = (a && a.kind) || 'info';
    const imp = kind === 'welcome' || kind === 'lot' || kind === 'rtm';
    if (AU.mode === 'lots' && !imp) return;
    if (!imp) {                                   // stale commentary is dropped, lots and welcome never are
      for (let i = queue.length - 1; i >= 0; i--) if (!queue[i].imp) queue.splice(i, 1);
      if (current && !current.imp) current.stop();
    }
    queue.push({ text, kind, imp });
    pump();
  };

  // the original Sound-off handler cancels speech; also clear our queue
  document.addEventListener('click', e => {
    if (e.target && e.target.id === 'mute') { queue.length = 0; if (current) current.stop(); }
  }, true);

  function buildAuctioneerControls() {
    loadVoices();
    if (window.speechSynthesis) speechSynthesis.addEventListener('voiceschanged', loadVoices);
    $('aucmode').value = AU.mode;
    $('smooth').checked = lite;
    $('smooth').onchange = e => { lite = e.target.checked; store.set('smooth', lite ? '1' : '0'); applyLite(); if (!lite) buildAmbient(); };
    $('aucmode').onchange = e => { AU.mode = e.target.value; store.set('aucMode', AU.mode); };
    $('aucvoice').onchange = e => { AU.voiceURI = e.target.value; store.set('aucVoice', AU.voiceURI); };
    $('auctest').onclick = () => {
      queue.length = 0; if (current) current.stop();
      window.speak('Welcome to the IPL auction!', { kind: 'welcome' });
      window.speak('Virat Kohli, from India. Bidding starts now!', { kind: 'lot' });
    };
  }

  /* =====================================================================
     5. AUCTIONEER INTRO: nobody can bid until the lot has been announced
     ===================================================================== */
  function updateIntro() {
    const c = S.current;
    if (!(c && c.intro && S.phase === 'bidding')) return;
    $('bid').disabled = true;
    setText($('bid'), '🎙️ Auctioneer announcing…');
    $('phase').className = 'phase';
    setText($('phase').lastChild, '🎙️ AUCTIONEER');
  }

  /* =====================================================================
     7. PLAYER PHOTOS: /players/<playerId>.jpg (or .png / .webp); falls back to initials
     ===================================================================== */
  let photoFor = null;
  function updatePhoto() {
    const c = S.current, box = $('phw');
    if (!c || !box || photoFor === c.player.playerId) return;
    photoFor = c.player.playerId;
    const old = box.querySelector('img'); if (old) old.remove();
    const id = c.player.playerId, exts = c.player.photoUrl ? [null] : ['jpg', 'png', 'webp'];
    const img = new Image();
    img.alt = c.player.fullName;
    let i = 0;
    img.onerror = () => { i++; if (i < exts.length) img.src = '/players/' + id + '.' + exts[i]; else img.remove(); };
    img.onload = () => { if (photoFor === id) box.appendChild(img); };
    img.src = c.player.photoUrl || '/players/' + id + '.' + exts[0];
  }

  /* =====================================================================
     6. SOLD TICKER (floating across the top of the screen)
     ===================================================================== */
  let tickN = -1;
  function buildTicker() {
    if ($('ticker')) return;
    const hd = document.querySelector('header');
    if (!hd) return;
    const t = document.createElement('div');
    t.id = 'ticker';
    t.className = 'hide';
    t.innerHTML = '<span class="tklabel">🔨 SOLD</span><div class="tkwin"><div class="tktrack" id="tktrack"></div></div>';
    hd.appendChild(t);
  }
  function updateTicker() {
    buildTicker();
    const sold = S.history.filter(h => h.type === 'SOLD');
    const show = sold.length > 0 && ['bidding', 'gap', 'rtm', 'settling', 'done'].includes(S.phase);
    $('ticker').classList.toggle('hide', !show);
    if (!show || sold.length === tickN) return;
    const fresh = tickN >= 0;
    tickN = sold.length;
    const items = sold.slice(-12).reverse().map((h, i) => {
      const tm = S.teams.find(x => x.code === h.team) || {};
      return `<span class="tk ${fresh && i === 0 ? 'new' : ''}" style="--tc:${tm.color || GOLD}">` +
        `<b class="tkn">${esc(h.player)}</b><span class="tka">→</span>` +
        `${logo(h.team, 'tl mini')}<b class="tkt">${esc(tm.name || h.team)}</b>` +
        `<span class="tkp">${L(h.price)}</span>${h.viaRtm ? '<span class="tkp">RTM</span>' : ''}</span>`;
    }).join('');
    const tr = $('tktrack'), win = tr.parentElement;
    tr.innerHTML = items;
    const w1 = Math.max(tr.scrollWidth, 1);
    const k = Math.max(1, Math.ceil((win.clientWidth + 40) / w1));   // fill the bar even with one sale
    const group = items.repeat(k);
    tr.innerHTML = group + group;                                     // doubled for a seamless loop
    tr.style.setProperty('--dur', Math.max(12, (w1 * k) / 70) + 's'); // about 70 px per second
  }

  /* =====================================================================
     8. MEGA AUCTION: mode badge, RTM panel, RTM hints
     ===================================================================== */
  const teamOf = code => S.teams.find(t => t.code === code) || { name: code, code, rtm: 0 };

  function updateModeBadge() {
    const mega = S.mode === 'mega';
    document.title = mega ? 'IPL Mega Auction Arena' : 'IPL Auction Arena';
    let b = $('modechip');
    if (!b) {
      b = document.createElement('span');
      b.id = 'modechip';
      b.className = 'modechip';
      $('rc').after(b);
    }
    setText(b, mega ? '🏆 MEGA AUCTION' : S.modeLabel || '');
    b.classList.toggle('mega', mega);
    let hb = $('hdrmode');
    if (!hb) {
      hb = document.createElement('span');
      hb.id = 'hdrmode';
      hb.className = 'modechip mega hdr';
      const br = document.querySelector('.brand');
      if (br) br.appendChild(hb);
    }
    setText(hb, 'MEGA AUCTION');
    hb.classList.toggle('hide', !mega);
  }

  function updateLotHints() {
    if (S.mode !== 'mega' || !S.current) return;
    const p = S.current.player;
    const kv = $('pkv');
    if (kv) kv.querySelectorAll('small').forEach(sm => { if (sm.textContent === 'IPL 2026') sm.textContent = 'Last IPL team'; });
    const tags = $('ptags');
    if (tags && !tags.querySelector('.rtmchip')) {
      const tm = p.rtmTeam && S.teams.find(t => t.code === p.rtmTeam);
      const chip = document.createElement('span');
      chip.className = 'chip rtmchip';
      chip.textContent = tm
        ? `🤝 RTM: ${tm.code} (${tm.rtm} card${tm.rtm === 1 ? '' : 's'} left)`
        : '🤝 No RTM (no former franchise)';
      tags.appendChild(chip);
    }
  }

  function buildRtm() {
    if ($('rtmcard')) return;
    const card = document.createElement('div');
    card.className = 'card hide';
    card.id = 'rtmcard';
    card.innerHTML = '<h3>🤝 Right to Match <span class="rtmcd" id="rtmcd"></span></h3><div id="rtmbody"></div>';
    $('auction').querySelector('.stage').before(card);
    card.addEventListener('click', e => {
      const b = e.target.closest('button[data-a]');
      if (!b || b.disabled) return;
      b.disabled = true;
      sock.emit('rtm', b.dataset.a, b.dataset.amt ? +b.dataset.amt : undefined, r => {
        if (r && r.error) { toast(r.error); b.disabled = false; }
      });
    });
    setInterval(() => {
      if (!S || S.phase !== 'rtm' || !S.rtm) return;
      const sec = Math.max(0, Math.ceil((S.rtm.deadline - Date.now()) / 1000));
      setText($('rtmcd'), sec + 's');
    }, 500);
  }

  function updateRtm() {
    buildRtm();
    const card = $('rtmcard'), r = S.rtm;
    const on = S.phase === 'rtm' && r && S.current;
    card.classList.toggle('hide', !on);
    if (!on) return;
    const p = S.current.player, F = teamOf(r.team), B = teamOf(r.bidder), me = myT();
    const mineAct = me && me.code === r.actor;
    const stepNo = { offer: 1, counter: 2, final: 3 }[r.stage];
    const dots = ['RTM offer', 'Bidder may raise', 'Final decision'].map((l, i) =>
      `<span class="rtmstep ${i + 1 === stepNo ? 'on' : i + 1 < stepNo ? 'done' : ''}">${i + 1}. ${l}</span>`).join('');
    let text, btns = '';
    if (r.stage === 'offer') {
      text = `<b>${esc(F.name)}</b> played <b>${esc(p.fullName)}</b> last season. Highest bid: <b>${L(r.price)}</b> by ${esc(B.name)}. Use the Right to Match?`;
      if (mineAct) btns = `<button class="gold" data-a="exercise">✋ Exercise RTM (${F.rtm} card${F.rtm === 1 ? '' : 's'} left)</button><button class="ghost" data-a="decline">Decline</button>`;
    } else if (r.stage === 'counter') {
      text = `<b>${esc(F.name)}</b> exercised RTM at <b>${L(r.price)}</b>. <b>${esc(B.name)}</b> can raise the bid once, or keep it.`;
      if (mineAct) {
        const room = B.purse;
        btns = [1, 2, 4].map(k => r.price + r.step * k).filter(v => v <= room)
          .map(v => `<button class="gold" data-a="raise" data-amt="${v}">Raise to ${L(v)}</button>`).join('') +
          `<button class="ghost" data-a="hold">Keep ${L(r.price)} (no raise)</button>`;
      }
    } else {
      text = `<b>${esc(B.name)}</b> raised to <b>${L(r.price)}</b>. <b>${esc(F.name)}</b>: match the new price, or decline?`;
      if (mineAct) btns = `<button class="gold" data-a="match">✅ Match ${L(r.price)}</button><button class="ghost" data-a="decline">Decline</button>`;
    }
    const wait = mineAct ? '<b class="rtmyou">Your decision</b>' : `<span class="mut">Waiting for ${esc(teamOf(r.actor).name)}…</span>`;
    setHTML($('rtmbody'), `<div class="rtmsteps">${dots}</div><p>${text}</p><div class="rtmbtns">${btns || wait}</div>`);
    if (mineAct && S.phase === 'rtm') { try { navigator.vibrate && navigator.vibrate(60); } catch (e) { /* ignore */ } }
  }

  /* =====================================================================
     9. MOBILE: keep BID reachable, calmer rendering
     ===================================================================== */
  function updateMobileBar() {
    const on = !!(S && ['bidding', 'gap', 'rtm', 'settling'].includes(S.phase));
    document.body.classList.toggle('inauc', on);
  }

  // confetti is lighter in smooth mode
  if (typeof confetti === 'function') {
    const oc = confetti;
    window.confetti = function (c) {
      oc(c);
      if (lite && typeof parts !== 'undefined' && parts.length > 45) parts.length = 45;
    };
  }

  /* =====================================================================
     wiring: wrap render()
     ===================================================================== */
  const origRender = window.render;
  let frame = 0;

  function afterRender() {
    if (!S) return;
    if (!$('upcard') && $('auction')) { buildPanel(); buildAuctioneerControls(); }
    updateModeBadge();
    floatingEvents();
    if (S.skip) updateSkipSet();
    updateIntro();
    updatePhoto();
    updateLotHints();
    updateRtm();
    updateTicker();
    updateMobileBar();
    const hd = document.querySelector('header');
    if (hd) document.documentElement.style.setProperty('--hdrh', hd.offsetHeight + 'px');
    watchProgress();
  }

  // several state messages in one frame are drawn once (smoother on phones)
  window.render = function () {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      try { origRender(); afterRender(); } catch (e) { console.warn('enhancements', e); }
    });
  };

  buildAmbient();
})();

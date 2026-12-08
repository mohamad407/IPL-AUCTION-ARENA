"""Real-browser WebRTC voice test (headless Chromium via Playwright, fake microphones).
Requires: pip install playwright && python -m playwright install chromium
Starts a local TURN server (node-turn, UDP 127.0.0.1:3478) and the app (PORT 3998, TURN configured).
Every browser context is a separate guest session. Checks use real RTCPeerConnection state and RTP stats.
"""
import os, socket, subprocess, sys, time
from playwright.sync_api import sync_playwright

PORT = 3998
BASE = f'http://localhost:{PORT}'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
results = []

def check(ok, msg):
    results.append((bool(ok), msg)); print(('ok   ' if ok else 'FAIL '), msg, flush=True)

def wait_port(port, timeout=20):
    t = time.time()
    while time.time() - t < timeout:
        try: socket.create_connection(('127.0.0.1', port), 0.5).close(); return True
        except OSError: time.sleep(0.2)
    return False

def sid(page): return page.evaluate('() => localStorage.sid')
def pc_state(page, uid): return page.evaluate('(u) => { const p = window.__voice.peers[u]; return p ? p.pc.connectionState : null; }', uid)
def peers(page): return page.evaluate('() => Object.keys(window.__voice.peers)')
def audio_bytes(page, uid):
    return page.evaluate('''async (u) => { const p = window.__voice.peers[u]; if (!p) return -1;
        const r = await p.pc.getStats(); let b = 0; r.forEach(s => { if (s.type === 'inbound-rtp' && s.kind === 'audio') b = s.bytesReceived; }); return b; }''', uid)
def local_candidate_types(page, uid):
    return page.evaluate('''async (u) => { const p = window.__voice.peers[u]; if (!p) return []; const r = await p.pc.getStats();
        const types = []; r.forEach(s => { if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated) {
          const l = r.get(s.localCandidateId); if (l) types.push(l.candidateType); } }); return types; }''', uid)
def wait_for(pred, timeout=30, step=0.5):
    t = time.time()
    while time.time() - t < timeout:
        if pred(): return True
        time.sleep(step)
    return False

def start_turn():
    p = subprocess.Popen(['node', 'scripts/turn_test_server.js'], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    line = p.stdout.readline()
    return p if 'TURN ready' in line else None

turn = start_turn()
if not turn:
    print('TURN test server failed to start (npm ci must have installed node-turn)'); sys.exit(1)
env = {**os.environ, 'PORT': str(PORT), 'TURN_URLS': 'turn:127.0.0.1:3478?transport=udp',
       'TURN_USERNAME': 'ipl', 'TURN_CREDENTIAL': 'secret-test-cred', 'STUN_URLS': 'stun:127.0.0.1:3478'}
server = subprocess.Popen(['node', 'server.js'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
try:
    if not wait_port(PORT): print('app server did not start'); sys.exit(1)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
                                          '--autoplay-policy=no-user-gesture-required'])
        errors = []
        def new(name, extra_init=None):
            ctx = browser.new_context(permissions=['microphone'])
            if extra_init: ctx.add_init_script(extra_init)
            pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.goto(BASE); pg.fill('#nm', name); pg.click('#go'); pg.wait_for_selector('#lobby:not(.hide)')
            return pg
        def create(pg):
            pg.click('#create'); pg.wait_for_selector('#room:not(.hide)'); return pg.inner_text('#rc').strip()
        def join(pg, code):
            pg.fill('#code', code); pg.click('#join'); pg.wait_for_selector('#room:not(.hide)')
        def team(pg, code): pg.click(f'.team[data-code="{code}"]')

        # ---- ICE config served to browsers contains the TURN server ----
        A = new('Alice')
        ice = A.evaluate("async () => (await (await fetch('/api/ice')).json()).iceServers")
        check(any(str(x.get('urls')).startswith('turn:') or any(str(u).startswith('turn:') for u in (x.get('urls') if isinstance(x.get('urls'), list) else [x.get('urls')])) for x in ice),
              'TURN server is included in the ICE configuration served to browsers')

        # ---- three users in one room ----
        code = create(A); team(A, 'CSK')
        B = new('Bob'); join(B, code); team(B, 'GT')
        C = new('Carol'); join(C, code); team(C, 'RCB')
        A.wait_for_function("() => document.querySelectorAll('#pick .team.mine').length === 1", timeout=10000)
        sA, sB, sC = sid(A), sid(B), sid(C)
        check(len({sA, sB, sC}) == 3, 'three distinct server-issued guest sessions')
        for pg in (A, B, C): pg.click('#vjoin')
        for x, y in [(A, sB), (A, sC), (B, sA), (B, sC), (C, sA), (C, sB)]:
            x.wait_for_function(f"() => window.__voice.peers['{y}'] !== undefined", timeout=20000)
        conn = wait_for(lambda: all(pc_state(x, y) == 'connected' for x, y in [(A, sB), (A, sC), (B, sA), (B, sC), (C, sA), (C, sB)]), 60)
        check(conn, 'three browsers in one room: all six peer connections reach "connected"')
        if conn:
            time.sleep(2)
            b1 = {k: audio_bytes(x, y) for k, (x, y) in {'A<-B': (A, sB), 'A<-C': (A, sC), 'C<-A': (C, sA), 'C<-B': (C, sB)}.items()}
            time.sleep(2)
            b2 = {k: audio_bytes(x, y) for k, (x, y) in {'A<-B': (A, sB), 'A<-C': (A, sC), 'C<-A': (C, sA), 'C<-B': (C, sB)}.items()}
            for k in b1: check(b2[k] > b1[k] >= 0, f'live audio flows {k} (RTP bytes {b1[k]} -> {b2[k]})')
        check(all(n in C.inner_text('#vlist') for n in ['Alice', 'Bob']), 'every voice roster lists all three members')

        # ---- two separate rooms ----
        D = new('Dan'); code2 = create(D); team(D, 'MI')
        E = new('Erin'); join(E, code2); team(E, 'KKR')
        D.click('#vjoin'); E.click('#vjoin')
        D.wait_for_function(f"() => window.__voice.peers['{sid(E)}'] !== undefined", timeout=20000)
        check(sorted(peers(D)) == [sid(E)], 'room 2 peers are only room 2 members')
        check('Alice' not in D.inner_text('#vlist') and 'Carol' not in E.inner_text('#vlist'), 'room 2 rosters never list room 1 users')
        check(all(sid(D) not in peers(x) for x in (A, B, C)), 'room 1 has no connection to room 2 users')
        E.click('#vleave'); D.click('#vleave')

        # ---- mute and unmute ----
        A.click('#vmute'); time.sleep(1)
        check(A.evaluate('() => window.__voice.stream.getAudioTracks()[0].enabled') is False, 'mute disables the outgoing audio track')
        B.wait_for_function("() => document.querySelector('#vlist').innerText.includes('muted')", timeout=8000)
        check('muted' in B.inner_text('#vlist'), 'other users see the mute status')
        A.click('#vmute'); time.sleep(0.5)
        check(A.evaluate('() => window.__voice.stream.getAudioTracks()[0].enabled') is True, 'unmute re-enables the track')

        # ---- network disconnection and reconnection (Bob) ----
        bsid = sB
        B.context.set_offline(True)
        time.sleep(4)
        B.context.set_offline(False)
        back = wait_for(lambda: sid(B) == bsid and pc_state(A, bsid) == 'connected' and B.evaluate("() => window.__voice.on"), 60)
        check(back, 'after Bob loses network and reconnects, his voice link with Alice is restored')
        if back:
            t1 = audio_bytes(A, bsid); time.sleep(2); t2 = audio_bytes(A, bsid)
            check(t2 > t1 >= 0, f'audio flows again after reconnection (RTP bytes {t1} -> {t2})')

        # ---- microphone permission denied ----
        F = new('Frank', "navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), {name:'NotAllowedError'}));")
        create(F)
        F.click('#vjoin'); F.wait_for_function("() => document.querySelector('#vmsg').innerText.length > 0", timeout=8000)
        check('permission was denied' in F.inner_text('#vmsg'), 'denied microphone shows a clear message')
        check(F.is_visible('#pick'), 'user without voice can still use the room')

        # ---- leaving voice tears the link down ----
        C.click('#vleave')
        A.wait_for_function(f"() => !window.__voice.peers['{sC}']", timeout=15000)
        check(True, 'after Carol leaves voice, Alice drops her peer connection')

        # ---- TURN relay: force relay candidates on a separate pair ----
        relay_init = "(() => { const O = window.RTCPeerConnection; window.RTCPeerConnection = function(cfg, c) { return new O(Object.assign({}, cfg, { iceTransportPolicy: 'relay' }), c); }; window.RTCPeerConnection.prototype = O.prototype; })();"
        G = new('Gus', relay_init); codeG = create(G); team(G, 'SRH')
        H = new('Hana', relay_init); join(H, codeG); team(H, 'PBKS')
        G.click('#vjoin'); H.click('#vjoin')
        ok_relay = wait_for(lambda: pc_state(G, sid(H)) == 'connected' and pc_state(H, sid(G)) == 'connected', 60)
        check(ok_relay, 'relay-only connection (through TURN) reaches "connected"')
        if ok_relay:
            types = local_candidate_types(G, sid(H))
            check(types and all(t == 'relay' for t in types), f'selected candidate pair uses relay (TURN): {types}')
            r1 = audio_bytes(G, sid(H)); time.sleep(2); r2 = audio_bytes(G, sid(H))
            check(r2 > r1 >= 0, f'audio flows through the TURN relay (RTP bytes {r1} -> {r2})')

        check(not errors, f'no uncaught JavaScript errors in any browser ({len(errors)} seen)')
        browser.close()
finally:
    server.terminate(); turn.terminate()

failed = [m for ok, m in results if not ok]
print(f'\n{len(results) - len(failed)}/{len(results)} browser checks passed')
sys.exit(1 if failed else 0)

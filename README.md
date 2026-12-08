# IPL Auction Arena (IPL 2027)

Multiplayer IPL auction simulator. Guests create or join rooms with a code, each person takes one franchise, unpicked franchises are run by AI, and there is optional live voice chat between people in the same room. Room state is saved to MongoDB and restored after a server restart.

## Quick start
```
npm ci
cp .env.example .env        # set MONGODB_URI (see MongoDB setup)
node --env-file=.env server.js
```
Open http://localhost:3000. Without `MONGODB_URI` the server still runs, but it says clearly that nothing is saved.

Tests: `npm test` (requires MongoDB at `MONGODB_TEST_URI`, default `mongodb://127.0.0.1:27017`). Browser voice test: `npm run test:browser` (see Testing).

## Architecture
- **Server:** Express + Socket.IO (`server.js`). Authoritative for bids, purses, slots, overseas limits, timers, votes and results. The browser never decides a transition.
- **Persistence:** `lib/store.js` (MongoDB driver). Each room is saved as one document after every state change. Each sale is recorded in a `purchases` collection *before* it changes any state.
- **AI:** `lib/ai.js`. Pure decision functions over a franchise's live state.
- **AuctionIQ:** `lib/auctioniq.js`. Answers from a snapshot of live state; it cannot change bids, purses or results.
- **Guests:** the server issues a random session id, stored in the database. The browser presents it on reconnect. A client cannot choose its own identity.
- **Voice:** WebRTC **full mesh**. Each pair of humans has one peer connection and audio goes directly between browsers. Socket.IO only relays SDP/ICE messages between members of the same room.
  - Mesh vs SFU for up to 10 humans: a mesh needs each person to upload to up to 9 others and creates up to 45 connections per room. That is fine for voice and needs no media server. An SFU (e.g. mediasoup, LiveKit) cuts uploads and scales further, but it is another service to deploy and run. This build uses mesh. Move to an SFU if rooms regularly have more than about 6 people talking.
- **Frontend:** plain HTML/CSS/JS in `public/index.html`.

## Data
- `seed/ipl2027_players.json`: all **282** auction candidates from the official 3 Dec 2026 auction list (parsed by `scripts/parse_pdf.py`). Names, base prices, roles and sets are unchanged.
- `seed/ipl2027_retained_players.json`: all **184** retained players from the official retained list (parsed by `scripts/parse_retained_pdf.py`, which checks each team's count, overseas count and salary total against the PDF's own summary rows).
- `seed/ipl2027_teams.json`: starting purses and remaining slots. Combined purse ₹297.95 Cr, 66 purchase slots, 25 overseas slots. Final capacity 184 + 66 = 250.

## Rules
- Squad limit 25 (retained players count). Overseas limit 8 (retained overseas players count).
- Bids step ₹50 lakh. The first bid is base price + ₹50 lakh.
- Retention salaries are historical. They are not deducted from purses again.
- **Skip Player:** only before the first valid bid on the current player.
- **Skip Set:** only in the gap after the **last player of a set**, when the next player belongs to a later set. It skips the **upcoming set in full**, and only that set. A gap between two players of the same set never qualifies. The server decides availability and the browser uses the server's flag, so the two cannot disagree.
- Votes: eligible voters are human franchise owners. AI never votes. Approval needs floor(N/2)+1 yes votes within 30 s. Abstaining is not a yes. One vote at a time.
- While a vote runs, the bid or gap timer is paused. A failed or expired vote resumes it with its remaining time.
- Players are never auctioned twice. Each resolution is recorded once.

## AI teams
Franchises choose bids from: the value of the player (base price, capped/associate/uncapped status), role needs, overseas places left, auction progress, purse per remaining place, and a fixed per-franchise bias of 0.90–1.10. Every bid must also leave enough purse to fill the remaining places.

**Limitation:** the 184 retained players have **no role or bowling style** in the source data, and I have not invented any. Role needs are therefore only trusted in proportion to how much of a squad has a known role. A franchise whose squad is mostly retained players will get weak role signals. Add verified roles to `seed/ipl2027_retained_players.json` to improve this.

## MongoDB setup
1. Run MongoDB 6 or later (Atlas or self-hosted). For a quick local test server: `mongod --dbpath ./data --port 27017`.
2. Create a database user with `readWrite` on the app's database.
3. Set `MONGODB_URI` (see `.env.example`). Do not put credentials in frontend code; the URI is read only on the server.
4. Startup: the server connects, checks the database, creates collections with schema validation and indexes, and restores rooms. If the database is unreachable, the server exits with a clear message.

**What is stored:** rooms (phase, participants, team selections, purses, slots, squads, current player and bids, timers, votes, history, bid log), guest sessions, and one purchase record per player per room.

**Duplicate protection:** a unique index on `(roomCode, playerId)` in `purchases` means the database refuses a second sale of the same player in a room. On restart, every recorded purchase is applied exactly once, and a purchase already reflected in the squad is skipped.

**Restart behaviour:**
- Rooms in the lobby or after the auction are restored as they were.
- An auction in progress resumes. A bidding or gap timer continues with its remaining time, or resolves immediately if it has already run out.
- A sale that was recorded but not yet applied is applied once during recovery.
- An open skip vote is cancelled, and the timer it had paused resumes.
- Users reconnect with their saved session and return to their franchise.
- Voice connections are not restored; members rejoin voice.

**Save failures:** if a save fails, the app shows "Save failed, retrying" in the browser and keeps retrying. Sales wait for the database before taking effect. Nothing is shown as saved when it is not.

## STUN / TURN
- STUN (`STUN_URLS`) is enough for many home networks.
- TURN (`TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`) is needed for users behind strict NAT or firewalls, including many mobile networks. Run a real TURN server such as coturn. Use short-lived credentials, because `/api/ice` sends the TURN credential to browsers.

## HTTPS and microphone access
Browsers allow microphone access only in a **secure context**: HTTPS, or `localhost`. On plain HTTP, voice will not start and the page says so. The game works without voice.

## Deployment
1. Use Node 20.6+ on the host. Set the environment variables above.
2. Provide a MongoDB database and set `MONGODB_URI`. Without it, nothing is saved.
3. Serve over HTTPS and enable WebSocket upgrades on the proxy.
4. Add a TURN server and set the TURN variables if voice must work across strict networks.

## Testing
- `npm test` (needs MongoDB at `MONGODB_TEST_URI`):
  - seed and retention checks (282 candidates, 184 retained, no overlap, team figures);
  - full simulated auction with AI bidders checking the purse, slot and overseas invariants;
  - Skip Player and Skip Set: majority, abstention, mid-set refusal, boundary, approval, rejection, timer pause/resume;
  - AI decisions; AuctionIQ answers and no-mutation;
  - guest sessions, team conflicts, reconnection, room isolation and room-scoped voice signalling, over real sockets;
  - **persistence against a real MongoDB server**: schema validation, unique purchase index, room isolation, a simulated crash between recording and applying a sale, idempotent recovery, and a **real server process killed mid-auction and restarted**, after which no player is sold twice and purses match purchases;
  - a smoke test over sockets.
- `npm run test:browser` (needs `npm ci` and Playwright; see below). Starts a local TURN server and the app, and runs headless Chromium with fake microphones:
  - three users in one room, all six peer connections connected, live audio measured in both directions;
  - two separate rooms that never connect or list each other;
  - mute and unmute, with the track disabled and the status shown to others;
  - a network drop and reconnect, with the voice link restored and audio flowing again;
  - denied microphone permission, with a clear message and the room still usable;
  - leaving voice, with the peer torn down;
  - a relay-only connection through the TURN server, with audio measured.

  Setup: `pip install playwright && python -m playwright install chromium`.

### Manual multi-device test (not done in this build)
Automated tests run on one machine in headless Chromium. They do not cover real phones, real microphones, or real networks. Before relying on voice, test:
1. Deploy to an HTTPS URL (or use localhost on one machine).
2. On two devices on different networks (e.g. mobile data and home Wi-Fi): create a room on one, join with the code on the other, pick different franchises, join voice on both, and speak.
3. Mute on one side; confirm the other side shows "muted" and hears nothing.
4. Deny microphone permission on a third device; confirm the room still works.
5. On a network that blocks peer-to-peer traffic, check that the status is clear, and that TURN connects it if configured.
Record browser, OS, network and result for each combination.

## Troubleshooting
- **"MongoDB connection failed"**: check `MONGODB_URI`, that the server is running and reachable, and that the user has `readWrite`.
- **"Not saved" banner**: no `MONGODB_URI` is set.
- **"Save failed, retrying"**: the database became unreachable. The app keeps retrying; sales wait until the save succeeds.
- **Voice does not start**: check that you're on HTTPS or localhost, and that the microphone permission was allowed.
- **Voice connects on one network but not another**: configure TURN.

## Not implemented
- **Verified player photos.** None were verified. Every player uses an initials placeholder; no image URLs are invented.
- **Full visual redesign.** The screens are functional and responsive; they are not a new design.
- **PDF file export.** Final results use the browser's print dialog (Print / Save as PDF).
- **Retained-player roles.** Not in the source data (see AI limitation).
- **Authentication.** None, by design (guest play). Sessions are server-issued random ids, but nothing ties a session to a real person.
- **Real-device voice testing.** See the manual test section.

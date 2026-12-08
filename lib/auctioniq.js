// AuctionIQ: answers questions from the live auction snapshot.
// Pure function: it reads state and returns text. It never changes bids, timers, purses or results.
const STEP = 50; // ₹50 lakh per bid
const money = l => (l >= 100 ? `₹${(l / 100).toFixed(2)} crore` : `₹${l} lakh`);
const isOS = p => p.country !== 'India';
const HELP = 'I can answer about the current player, the highest bid, team purses and slots, which teams can afford the current player, sold and unsold players, and how skip votes and bidding rules work.';

function findTeam(text, teams) {
  const s = text.toLowerCase();
  return teams.find(t => new RegExp(`(^|[^a-z])${t.code.toLowerCase()}([^a-z]|$)`).test(s))
      || teams.find(t => s.includes(t.name.toLowerCase())) || null;
}

const RULES = {
  skipSet: 'Skip Set is available only between players, at a set boundary. Human franchise owners vote; a majority of the eligible voters (floor(N/2)+1) must approve within 30 seconds. The auction timer is paused while the vote runs. If approved, the rest of the current set is skipped.',
  skipPlayer: 'Skip Player is available only before the first valid bid on the current player. Human franchise owners vote; a majority of the eligible voters (floor(N/2)+1) must approve within 30 seconds. Abstaining is not a yes. AI teams never vote. If the vote fails, the bidding timer resumes.',
  bidding: `Every bid raises the price by ${money(STEP)}. The first bid is the base price plus ${money(STEP)}. The server rejects a bid if the team lacks purse, squad slots or overseas slots, or already holds the highest bid.`,
  squad: 'Each franchise has a 25-player squad limit and an 8-overseas-player limit. Retained players count towards both. Retention salaries are historical and are not deducted again from the purse.',
};

function answer(ctx, question) {
  const { teams, current, phase, history = [], progress, myTeamCode } = ctx;
  const q = String(question || '').toLowerCase().trim();
  if (!q) return { matched: false, text: HELP };
  const me = myTeamCode ? teams.find(t => t.code === myTeamCode) : null;
  const team = findTeam(q, teams) || (/\b(my|mine|our|we|i)\b/.test(q) ? me : null);
  const player = current && current.player;
  const bidder = current && current.bidder ? teams.find(t => t.code === current.bidder) : null;
  const nextBid = current ? current.price + STEP : null;

  // rules and explanations
  if (/\b(rules?|explain|how (does|do|is|to)|increment)\b/.test(q) || /skip (player|set)/.test(q)) {
    if (/skip\s*set/.test(q)) return { matched: true, text: RULES.skipSet };
    if (/skip/.test(q)) return { matched: true, text: RULES.skipPlayer };
    if (/bid|increment/.test(q)) return { matched: true, text: RULES.bidding };
    if (/squad|overseas|retain/.test(q)) return { matched: true, text: RULES.squad };
    return { matched: true, text: `${RULES.bidding} ${RULES.squad}` };
  }

  // current player and bidding
  if (/current|on the block|who is up|right now|highest bid|who is bidding|leading|current bid|bid now/.test(q) && !team) {
    if (!player) return { matched: true, text: `No player is on the block right now (phase: ${phase}).` };
    if (/bidder|leading|highest bid|who is bidding/.test(q)) {
      return { matched: true, text: bidder
        ? `${bidder.name} (${bidder.code}) holds the highest bid at ${money(current.price)}. The next bid is ${money(nextBid)}.`
        : `No bids yet on ${player.fullName}. Base price ${money(player.reservePriceLakh)}.` };
    }
    if (/role|bowl|bat|country|profile|age|style|type/.test(q)) {
      return { matched: true, text: `${player.fullName}: ${player.country}, ${player.role}${player.battingHand ? ', ' + player.battingHand : ''}${player.bowlingStyle ? ', ' + player.bowlingStyle : ''}. Set ${player.auctionSet}. Base price ${money(player.reservePriceLakh)}.` };
    }
    return { matched: true, text: `${player.fullName}: current bid ${money(current.price)}, next bid ${money(nextBid)}${bidder ? ', held by ' + bidder.code : ', no bids yet'}.` };
  }

  // who can afford the current player
  if (/afford|can (buy|pay|bid)|who can/.test(q)) {
    if (!player) return { matched: true, text: 'No player is on the block to check affordability against.' };
    const able = teams.filter(t => t.purse >= nextBid && t.slots > 0 && (!isOS(player) || t.osSlots > 0));
    return { matched: true, text: able.length
      ? `Teams that can afford the next bid of ${money(nextBid)} for ${player.fullName}: ${able.map(t => t.code).join(', ')}.`
      : `No team can afford the next bid of ${money(nextBid)} for ${player.fullName} with its current purse and slots.` };
  }

  // richest team
  if (/(highest|most|richest|biggest|largest)\b.*\b(purse|money|budget)|\b(purse|money|budget)\b.*\b(highest|most|richest)/.test(q)) {
    const top = teams.reduce((a, b) => (b.purse > a.purse ? b : a));
    return { matched: true, text: `${top.name} (${top.code}) has the highest remaining purse: ${money(top.purse)}.` };
  }

  // overseas fast bowler need
  if (/(overseas|foreign).*(fast|pace|seam)|(fast|pace|seam).*(overseas|foreign)/.test(q)) {
    const need = teams.filter(t => t.osSlots > 0 && t.slots > 0
      && !t.squad.some(p => isOS(p) && p.role === 'BOWLER' && /fast|medium/i.test(p.bowlingStyle || '')));
    return { matched: true, text: need.length
      ? `Teams with overseas slots and open squad places, with no overseas fast bowler bought in this auction yet: ${need.map(t => t.code).join(', ')}. Retained-player roles are not in the source data, so retained bowlers are not counted here.`
      : 'No team with open overseas slots lacks an overseas fast bowler bought in this auction.' };
  }

  // sold and unsold
  if (/sold|unsold/.test(q) && !team) {
    const sold = history.filter(h => h.type === 'SOLD'), unsold = history.filter(h => h.type === 'UNSOLD');
    const spend = sold.reduce((s, h) => s + h.price, 0);
    return { matched: true, text: `${sold.length} sold for ${money(spend)} in total, ${unsold.length} unsold so far.` };
  }

  // remaining players in the queue
  if (/how many (players )?(left|remain)|remaining players|players left/.test(q) && progress) {
    return { matched: true, text: `${Math.max(0, progress.total - progress.index)} players are left in the auction queue (including the one on the block).` };
  }

  // a named or own team
  if (team) {
    const bought = team.squad.map(p => `${p.fullName} (${money(p.price)})`);
    const retained = team.retained.map(p => p.fullName);
    if (/squad|who|bought|players|list/.test(q)) {
      return { matched: true, text: `${team.code} retained (${retained.length}): ${retained.join(', ') || 'none'}. Bought in this auction (${bought.length}): ${bought.join(', ') || 'none'}.` };
    }
    if (/overseas/.test(q)) return { matched: true, text: `${team.code} has ${team.osSlots} overseas slots left.` };
    if (/slot/.test(q)) return { matched: true, text: `${team.code} has ${team.slots} squad slots left and ${team.osSlots} overseas slots left.` };
    return { matched: true, text: `${team.name} (${team.code}): purse ${money(team.purse)}, ${team.slots} slots and ${team.osSlots} overseas slots left. Retained ${retained.length}, bought ${bought.length}.` };
  }

  return { matched: false, text: HELP };
}

module.exports = { answer, money, HELP };

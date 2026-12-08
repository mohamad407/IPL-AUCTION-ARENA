// AI franchise decisions. Pure functions over the team's live state.
// Retained players have no role in the source data, so they count as UNKNOWN. Role needs are only
// trusted in proportion to how much of the squad has a known role.
const isOS = p => p.country !== 'India';
const MIN_RESERVE_LAKH = 30; // minimum amount kept back for each remaining squad place

// fixed per franchise, between 0.90 and 1.10, so franchises behave differently but consistently
function teamBias(code) {
  let h = 0; for (const c of code) h = (h * 31 + c.charCodeAt(0)) % 101;
  return 0.9 + (h % 21) / 100;
}

function roleConfidence(team) {
  const total = team.retained.length + team.squad.length;
  if (!total) return 1;
  const unknown = team.retained.filter(r => !r.role).length + team.squad.filter(p => !p.role).length;
  return 1 - unknown / total;
}

function roleNeedFactor(team, role) {
  const targets = { WICKETKEEPER: [1, 1.5], BOWLER: [3, 1.3], 'ALL-ROUNDER': [2, 1.2], BATTER: [2, 1.2] }[role];
  if (!targets) return 1;
  const have = team.squad.filter(p => p.role === role).length;
  const raw = have < targets[0] ? targets[1] : 0.85;
  return 1 + (raw - 1) * roleConfidence(team);     // attenuated when role data is missing
}

// what the franchise is willing to pay for this player, in lakh
function valuation(team, player, ctx = {}) {
  const base = player.reservePriceLakh;
  const mult = player.cappedStatus === 'Capped' ? 2.5 : player.cappedStatus === 'Associate' ? 1.6 : 2.0;
  const role = roleNeedFactor(team, player.role);
  const os = isOS(player) && team.osSlots <= 1 ? 0.75 : 1;                  // keep the last overseas place for need
  const stage = 1 + 0.15 * (ctx.progress || 0) * (team.slots / 25);          // later in the auction, hungry teams push harder
  const budget = team.purse / Math.max(1, team.slots) < base * 2 ? 0.9 : 1;  // thin budgets per place: thrift
  const level = ctx.level || 1;
  return base * mult * role * os * stage * budget * teamBias(team.code) * level;
}

// lakh that must remain after paying, so the team can still fill its other places
const reserveFor = team => Math.max(0, team.slots - 1) * MIN_RESERVE_LAKH;

function wantsToBid(team, player, price, ctx) {
  return price <= valuation(team, player, ctx) && team.purse - price >= reserveFor(team);
}

module.exports = { valuation, wantsToBid, reserveFor, roleConfidence, roleNeedFactor, teamBias, MIN_RESERVE_LAKH };

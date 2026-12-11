const STARTING_BANKROLL = 2500;
const MIN_BET = 50;
const MAX_PLAYERS = 8;

export function createRoom(code, hostId) {
  return {
    code,
    hostId,
    phase: "lobby", // lobby | betting | rolling | resolve | finished
    spot: "brick", // brick = back of 7/11 · court = handball court
    players: [],
    shooterIndex: 0,
    point: null,
    lastRoll: null,
    message: "Waiting for hustlers…",
    round: 0,
    betsLocked: false,
    history: [],
  };
}

export function setSpot(room, requesterId, spot) {
  if (requesterId !== room.hostId) return { error: "Only the host picks the spot." };
  if (room.phase !== "lobby") return { error: "Spot is locked once the game starts." };
  if (spot !== "brick" && spot !== "court") return { error: "Pick brick or court." };
  room.spot = spot;
  room.message =
    spot === "brick"
      ? "Back of the 7-Eleven. Brick wall. Place is live."
      : "Handball court. Blue wall. Place is live.";
  return { ok: true };
}

export function addPlayer(room, id, name) {
  if (room.players.length >= MAX_PLAYERS) {
    return { error: "Table full — max 8 players." };
  }
  if (room.phase !== "lobby") {
    return { error: "Game already started." };
  }
  if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    return { error: "That name is already on the block." };
  }
  const player = {
    id,
    name: name.slice(0, 16),
    bankroll: STARTING_BANKROLL,
    bet: null, // { side: 'pass'|'dont', amount }
    connected: true,
    color: PLAYER_COLORS[room.players.length % PLAYER_COLORS.length],
  };
  room.players.push(player);
  return { player };
}

export function removePlayer(room, id) {
  const idx = room.players.findIndex((p) => p.id === id);
  if (idx === -1) return;
  room.players.splice(idx, 1);
  if (room.hostId === id && room.players.length) {
    room.hostId = room.players[0].id;
  }
  if (room.shooterIndex >= room.players.length) {
    room.shooterIndex = 0;
  }
}

export function startGame(room, requesterId) {
  if (requesterId !== room.hostId) return { error: "Only the host can start." };
  if (room.players.length < 2) return { error: "Need at least 2 players." };
  room.phase = "betting";
  room.round = 1;
  room.point = null;
  room.shooterIndex = 0;
  room.message = `${shooterName(room)} got the dice. Place your bets.`;
  clearBets(room);
  return { ok: true };
}

export function placeBet(room, playerId, side, amount) {
  if (room.phase !== "betting") return { error: "Betting is closed." };
  const player = room.players.find((p) => p.id === playerId);
  if (!player) return { error: "Player not found." };
  if (side !== "pass" && side !== "dont") return { error: "Invalid side." };
  const amt = Math.floor(Number(amount));
  if (!Number.isFinite(amt) || amt < MIN_BET) {
    return { error: `Minimum bet is $${MIN_BET}.` };
  }
  if (amt > player.bankroll) return { error: "You don't have that much." };
  player.bet = { side, amount: amt };
  return { ok: true };
}

export function allBetsIn(room) {
  const active = room.players.filter((p) => p.bankroll >= MIN_BET && p.connected);
  if (active.length < 2) return false;
  return active.every((p) => p.bet);
}

export function rollDice(room, requesterId) {
  if (room.phase !== "betting" && room.phase !== "rolling") {
    return { error: "Can't roll right now." };
  }
  const shooter = room.players[room.shooterIndex];
  if (!shooter || shooter.id !== requesterId) {
    return { error: "Only the shooter can roll." };
  }
  if (room.phase === "betting") {
    const active = room.players.filter((p) => p.bankroll >= MIN_BET && p.connected);
    const missing = active.filter((p) => !p.bet);
    if (missing.length) {
      return { error: `Waiting on: ${missing.map((p) => p.name).join(", ")}` };
    }
  }

  room.phase = "rolling";
  const d1 = 1 + Math.floor(Math.random() * 6);
  const d2 = 1 + Math.floor(Math.random() * 6);
  const total = d1 + d2;
  room.lastRoll = { d1, d2, total };

  const result = resolveRoll(room, total);
  return { roll: room.lastRoll, ...result };
}

function resolveRoll(room, total) {
  const comeOut = room.point === null;

  if (comeOut) {
    if (total === 7 || total === 11) {
      settle(room, "pass");
      room.message = `${total}! Natural — Pass Line hits.`;
      room.history.unshift({ total, result: "natural", point: null });
      return afterSettle(room);
    }
    if (total === 2 || total === 3 || total === 12) {
      settle(room, "dont");
      room.message = `${total}! Craps — Don't Pass hits.`;
      room.history.unshift({ total, result: "craps", point: null });
      return afterSettle(room);
    }
    room.point = total;
    room.phase = "betting";
    room.message = `Point is ${total}. Bet again or let it ride — shooter keeps rolling.`;
    // Keep existing bets locked for point phase — street style: same bets ride
    // For fun multiplayer, reopen betting for the point
    clearBets(room);
    room.history.unshift({ total, result: "point", point: total });
    return { settled: false, point: total };
  }

  // Point phase
  if (total === room.point) {
    settle(room, "pass");
    room.message = `${total}! Point made — Pass Line cashes.`;
    room.history.unshift({ total, result: "made", point: room.point });
    room.point = null;
    return afterSettle(room);
  }
  if (total === 7) {
    settle(room, "dont");
    room.message = `Seven out! Don't Pass takes the pot.`;
    room.history.unshift({ total, result: "seven-out", point: room.point });
    room.point = null;
    return afterSettle(room);
  }

  room.phase = "betting";
  room.message = `${total} — still looking for ${room.point}. Bets open.`;
  clearBets(room);
  room.history.unshift({ total, result: "neutral", point: room.point });
  return { settled: false, point: room.point };
}

function settle(room, winningSide) {
  for (const p of room.players) {
    if (!p.bet) continue;
    if (p.bet.side === winningSide) {
      p.bankroll += p.bet.amount;
    } else {
      p.bankroll -= p.bet.amount;
      if (p.bankroll < 0) p.bankroll = 0;
    }
    p.bet = null;
  }
}

function afterSettle(room) {
  const alive = room.players.filter((p) => p.bankroll >= MIN_BET);
  if (alive.length <= 1) {
    room.phase = "finished";
    const winner = alive[0] || room.players.slice().sort((a, b) => b.bankroll - a.bankroll)[0];
    room.message = winner
      ? `${winner.name} cleaned the block. $${winner.bankroll} in the stash.`
      : "Everyone's broke. Game over.";
    return { settled: true, finished: true, winner: winner?.name ?? null };
  }

  // Pass dice to next alive player if come-out just settled (point cleared)
  advanceShooter(room);
  room.phase = "betting";
  room.round += 1;
  clearBets(room);
  room.message += ` ${shooterName(room)} got the dice.`;
  return { settled: true, finished: false };
}

function advanceShooter(room) {
  const n = room.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (room.shooterIndex + i) % n;
    if (room.players[idx].bankroll >= MIN_BET && room.players[idx].connected) {
      room.shooterIndex = idx;
      return;
    }
  }
}

function clearBets(room) {
  for (const p of room.players) p.bet = null;
}

function shooterName(room) {
  return room.players[room.shooterIndex]?.name ?? "Nobody";
}

export function publicState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    spot: room.spot || "brick",
    point: room.point,
    lastRoll: room.lastRoll,
    message: room.message,
    round: room.round,
    shooterId: room.players[room.shooterIndex]?.id ?? null,
    history: room.history.slice(0, 12),
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      bankroll: p.bankroll,
      bet: p.bet,
      connected: p.connected,
      color: p.color,
      isShooter: p.id === room.players[room.shooterIndex]?.id,
      isHost: p.id === room.hostId,
    })),
    minBet: MIN_BET,
    startingBankroll: STARTING_BANKROLL,
  };
}

const PLAYER_COLORS = [
  "#ff2d95",
  "#00e5ff",
  "#ffe566",
  "#7cff6b",
  "#ff8a3d",
  "#c77dff",
  "#ff6b6b",
  "#4ecdc4",
];

export function generateCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

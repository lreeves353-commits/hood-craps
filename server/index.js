import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import {
  createRoom,
  addPlayer,
  removePlayer,
  startGame,
  setSpot,
  placeBet,
  rollDice,
  publicState,
  generateCode,
} from "./game.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

const rooms = new Map(); // code -> room
const socketRoom = new Map(); // socketId -> code
const presence = new Map(); // socketId -> { name }
const streetChat = []; // last N street (lobby) messages
const tableChat = new Map(); // code -> messages[]
const CHAT_KEEP = 50;
const CHAT_MAX_LEN = 160;

app.use(express.static(join(__dirname, "../public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "hood-craps" });
});

function emitRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("state", publicState(room));
}

function pushChat(list, msg) {
  list.push(msg);
  while (list.length > CHAT_KEEP) list.shift();
}

function tableMessages(code) {
  if (!tableChat.has(code)) tableChat.set(code, []);
  return tableChat.get(code);
}

function displayName(socketId) {
  const code = socketRoom.get(socketId);
  if (code) {
    const room = rooms.get(code);
    const p = room?.players.find((x) => x.id === socketId);
    if (p?.name) return p.name;
  }
  const fromPresence = String(presence.get(socketId)?.name || "").trim();
  return fromPresence || "Hustler";
}

/** Socket.IO may pass a payload object where we expect only an ack. */
function ack(cb, payload) {
  if (typeof cb === "function") cb(payload);
}

/** Handlers with no payload: emit("start", cb) or emit("start", {}, cb). */
function takeAck(a, b) {
  if (typeof a === "function") return a;
  if (typeof b === "function") return b;
  return undefined;
}

/** Open lobbies + everyone currently connected — for click-to-join. */
function buildOnlinePayload() {
  const inRoom = new Set();
  const tables = [];

  for (const [code, room] of rooms) {
    const players = room.players
      .filter((p) => p.connected)
      .map((p) => {
        inRoom.add(p.id);
        return {
          id: p.id,
          name: p.name,
          color: p.color,
          isHost: p.id === room.hostId,
        };
      });
    if (players.length === 0) continue;
    tables.push({
      code,
      spot: room.spot || "brick",
      phase: room.phase,
      joinable: room.phase === "lobby" && players.length < 8,
      players,
    });
  }

  const idle = [];
  for (const [id, info] of presence) {
    if (inRoom.has(id)) continue;
    const name = String(info?.name || "").trim();
    idle.push({
      id,
      name: name || "Hustler",
      unnamed: !name,
    });
  }

  return {
    tables,
    idle,
    connected: presence.size,
    updatedAt: Date.now(),
  };
}

function broadcastOnline() {
  io.emit("online", buildOnlinePayload());
}

app.get("/api/online", (_req, res) => {
  res.json(buildOnlinePayload());
});

io.on("connection", (socket) => {
  presence.set(socket.id, { name: "" });
  // Push to every client immediately — not just the newcomer
  broadcastOnline();
  socket.emit("chat-history", { scope: "street", messages: streetChat });

  socket.on("presence", ({ name }, cb) => {
    const clean = String(name || "").trim().slice(0, 16);
    presence.set(socket.id, { name: clean });
    cb?.({ ok: true });
    broadcastOnline();
  });

  socket.on("online-list", (cb) => {
    cb?.({ ok: true, ...buildOnlinePayload() });
  });

  socket.on("chat-history", (cb) => {
    const code = socketRoom.get(socket.id);
    if (code && rooms.has(code)) {
      return ack(cb, {
        ok: true,
        scope: "table",
        code,
        messages: tableMessages(code),
      });
    }
    ack(cb, { ok: true, scope: "street", messages: streetChat });
  });

  /** Street talk (lobby) or table talk (in-game) — same event, scoped by room. */
  socket.on("chat", ({ text } = {}, cb) => {
    const clean = String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, CHAT_MAX_LEN);
    if (!clean) return ack(cb, { error: "Type something first." });

    const code = socketRoom.get(socket.id);
    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      fromId: socket.id,
      from: displayName(socket.id),
      text: clean,
      at: Date.now(),
      scope: code && rooms.has(code) ? "table" : "street",
      code: code && rooms.has(code) ? code : null,
    };

    if (msg.scope === "table") {
      pushChat(tableMessages(code), msg);
      io.to(code).emit("chat", msg);
    } else {
      pushChat(streetChat, msg);
      io.emit("chat", msg);
    }
    ack(cb, { ok: true, id: msg.id });
  });

  socket.on("create", ({ name }, cb) => {
    const clean = String(name || "").trim();
    if (clean.length < 1) return cb?.({ error: "Enter a name." });

    let code = generateCode();
    while (rooms.has(code)) code = generateCode();

    const room = createRoom(code, socket.id);
    const result = addPlayer(room, socket.id, clean);
    if (result.error) return cb?.({ error: result.error });

    rooms.set(code, room);
    tableChat.set(code, []);
    socket.join(code);
    socketRoom.set(socket.id, code);
    presence.set(socket.id, { name: clean });
    cb?.({ ok: true, playerId: socket.id, code });
    emitRoom(code);
    broadcastOnline();
    socket.emit("chat-history", {
      scope: "table",
      code,
      messages: tableMessages(code),
    });
  });

  socket.on("join", ({ code, name }, cb) => {
    const cleanCode = String(code || "").trim().toUpperCase();
    const clean = String(name || "").trim();
    if (clean.length < 1) return cb?.({ error: "Enter a name." });

    const room = rooms.get(cleanCode);
    if (!room) return cb?.({ error: "No table with that code." });

    const result = addPlayer(room, socket.id, clean);
    if (result.error) return cb?.({ error: result.error });

    socket.join(cleanCode);
    socketRoom.set(socket.id, cleanCode);
    presence.set(socket.id, { name: clean });
    cb?.({ ok: true, playerId: socket.id, code: cleanCode });
    emitRoom(cleanCode);
    broadcastOnline();
    socket.emit("chat-history", {
      scope: "table",
      code: cleanCode,
      messages: tableMessages(cleanCode),
    });
  });

  function sitAtTable(code, name, cb) {
    const clean = String(name || "").trim();
    if (clean.length < 1) return cb?.({ error: "Enter your street name first." });
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "Table closed." });
    if (room.phase !== "lobby") {
      return cb?.({ error: "Their game already started — wait for the next lobby." });
    }
    if (socketRoom.get(socket.id) === code) {
      return cb?.({ ok: true, playerId: socket.id, code, alreadyIn: true });
    }

    const result = addPlayer(room, socket.id, clean);
    if (result.error) return cb?.({ error: result.error });

    socket.join(code);
    socketRoom.set(socket.id, code);
    presence.set(socket.id, { name: clean });
    cb?.({ ok: true, playerId: socket.id, code });
    emitRoom(code);
    broadcastOnline();
    socket.emit("chat-history", {
      scope: "table",
      code,
      messages: tableMessages(code),
    });
  }

  /** Join whoever that player is sitting with — no table code needed. */
  socket.on("join-player", ({ playerId, name }, cb) => {
    const targetId = String(playerId || "");
    if (!targetId) return cb?.({ error: "No player selected." });
    if (targetId === socket.id) return cb?.({ error: "That's you." });

    let foundCode = null;
    for (const [code, room] of rooms) {
      if (room.players.some((p) => p.id === targetId && p.connected)) {
        foundCode = code;
        break;
      }
    }
    if (!foundCode) {
      return cb?.({ error: "That hustler isn't at an open table yet." });
    }
    sitAtTable(foundCode, name, cb);
  });

  /** Join an open table by code from the online board. */
  socket.on("join-table", ({ code, name }, cb) => {
    const cleanCode = String(code || "").trim().toUpperCase();
    if (!cleanCode) return cb?.({ error: "No table selected." });
    sitAtTable(cleanCode, name, cb);
  });

  socket.on("start", (a, b) => {
    const cb = takeAck(a, b);
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: "Not in a room." });
    const result = startGame(room, socket.id);
    if (result.error) return ack(cb, { error: result.error });
    ack(cb, { ok: true });
    emitRoom(code);
    broadcastOnline();
  });

  socket.on("spot", ({ spot } = {}, cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: "Not in a room." });
    const result = setSpot(room, socket.id, spot);
    if (result.error) return ack(cb, { error: result.error });
    ack(cb, { ok: true });
    emitRoom(code);
  });

  socket.on("bet", ({ side, amount } = {}, cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: "Not in a room." });
    const result = placeBet(room, socket.id, side, amount);
    if (result.error) return ack(cb, { error: result.error });
    ack(cb, { ok: true });
    emitRoom(code);
  });

  socket.on("roll", (a, b) => {
    const cb = takeAck(a, b);
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: "Not in a room." });
    const result = rollDice(room, socket.id);
    if (result.error) return ack(cb, { error: result.error });

    io.to(code).emit("dice", result.roll);
    setTimeout(() => {
      emitRoom(code);
      if (result.finished) {
        io.to(code).emit("finished", { winner: result.winner });
      }
    }, 1400);
    ack(cb, { ok: true });
  });

  socket.on("play-again", (a, b) => {
    const cb = takeAck(a, b);
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: "Not in a room." });
    if (socket.id !== room.hostId) return ack(cb, { error: "Only host can reset." });

    for (const p of room.players) {
      p.bankroll = 2500;
      p.bet = null;
    }
    room.phase = "lobby";
    room.point = null;
    room.lastRoll = null;
    room.round = 0;
    room.history = [];
    room.shooterIndex = 0;
    room.message = "Rematch locked. Host starts when ready.";
    ack(cb, { ok: true });
    emitRoom(code);
    broadcastOnline();
  });

  socket.on("disconnect", () => {
    const code = socketRoom.get(socket.id);
    socketRoom.delete(socket.id);
    presence.delete(socket.id);

    if (code) {
      const room = rooms.get(code);
      if (room) {
        const player = room.players.find((p) => p.id === socket.id);
        if (player) player.connected = false;

        if (room.phase === "lobby") {
          removePlayer(room, socket.id);
        }

        if (room.players.length === 0 || room.players.every((p) => !p.connected)) {
          rooms.delete(code);
          tableChat.delete(code);
        } else {
          emitRoom(code);
        }
      }
    }

    broadcastOnline();
  });
});

const PORT = Number(process.env.PORT) || 3847;
const HOST = process.env.HOST || "0.0.0.0";
httpServer.listen(PORT, HOST, () => {
  console.log(`\n  🎲  HOOD CRAPS running at http://${HOST}:${PORT}\n`);
});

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

app.use(express.static(join(__dirname, "../public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "hood-craps" });
});

function emitRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("state", publicState(room));
}

io.on("connection", (socket) => {
  socket.on("create", ({ name }, cb) => {
    const clean = String(name || "").trim();
    if (clean.length < 1) return cb?.({ error: "Enter a name." });

    let code = generateCode();
    while (rooms.has(code)) code = generateCode();

    const room = createRoom(code, socket.id);
    const result = addPlayer(room, socket.id, clean);
    if (result.error) return cb?.({ error: result.error });

    rooms.set(code, room);
    socket.join(code);
    socketRoom.set(socket.id, code);
    cb?.({ ok: true, playerId: socket.id, code });
    emitRoom(code);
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
    cb?.({ ok: true, playerId: socket.id, code: cleanCode });
    emitRoom(cleanCode);
  });

  socket.on("start", (cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "Not in a room." });
    const result = startGame(room, socket.id);
    if (result.error) return cb?.({ error: result.error });
    cb?.({ ok: true });
    emitRoom(code);
  });

  socket.on("spot", ({ spot }, cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "Not in a room." });
    const result = setSpot(room, socket.id, spot);
    if (result.error) return cb?.({ error: result.error });
    cb?.({ ok: true });
    emitRoom(code);
  });

  socket.on("bet", ({ side, amount }, cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "Not in a room." });
    const result = placeBet(room, socket.id, side, amount);
    if (result.error) return cb?.({ error: result.error });
    cb?.({ ok: true });
    emitRoom(code);
  });

  socket.on("roll", (cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "Not in a room." });
    const result = rollDice(room, socket.id);
    if (result.error) return cb?.({ error: result.error });

    io.to(code).emit("dice", result.roll);
    setTimeout(() => {
      emitRoom(code);
      if (result.finished) {
        io.to(code).emit("finished", { winner: result.winner });
      }
    }, 1400);
    cb?.({ ok: true });
  });

  socket.on("play-again", (cb) => {
    const code = socketRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "Not in a room." });
    if (socket.id !== room.hostId) return cb?.({ error: "Only host can reset." });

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
    cb?.({ ok: true });
    emitRoom(code);
  });

  socket.on("disconnect", () => {
    const code = socketRoom.get(socket.id);
    socketRoom.delete(socket.id);
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;

    const player = room.players.find((p) => p.id === socket.id);
    if (player) player.connected = false;

    if (room.phase === "lobby") {
      removePlayer(room, socket.id);
    }

    if (room.players.length === 0 || room.players.every((p) => !p.connected)) {
      rooms.delete(code);
      return;
    }

    emitRoom(code);
  });
});

const PORT = Number(process.env.PORT) || 3847;
const HOST = process.env.HOST || "0.0.0.0";
httpServer.listen(PORT, HOST, () => {
  console.log(`\n  🎲  HOOD CRAPS running at http://${HOST}:${PORT}\n`);
});

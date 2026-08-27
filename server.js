import express from "express";
import http from "http";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Server } from "socket.io";
import { customAlphabet } from "nanoid";

import LeaderboardEntry from "./models/LeaderboardEntry.js";

dotenv.config();

const nanoid = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 5); // room codes, no confusing chars

const app = express();
app.use(cors({ origin: process.env.CLIENT_URL || "*" }));
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_URL || "*", methods: ["GET", "POST"] }
});

// ---------- DB ----------
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("MongoDB connected"))
  .catch((err) => console.error("MongoDB connection error:", err.message));

// ---------- REST: top-level health + all-time leaderboard ----------
app.get("/health", (req, res) => res.json({ ok: true }));

app.get("/leaderboard/top", async (req, res) => {
  try {
    const top = await LeaderboardEntry.aggregate([
      { $group: { _id: "$playerName", totalScore: { $sum: "$score" }, matches: { $sum: 1 } } },
      { $sort: { totalScore: -1 } },
      { $limit: 20 }
    ]);
    res.json(top);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- In-memory game state (per room) ----------
// Rooms are ephemeral (live game state) -- only final results get persisted to Mongo.
const WORD_BANK = [
  "guitar", "volcano", "umbrella", "pyramid", "robot", "cactus", "lighthouse", "dragon",
  "waterfall", "spaceship", "pretzel", "octopus", "skateboard", "tornado", "castle",
  "penguin", "telescope", "jellyfish", "campfire", "unicorn", "backpack", "glacier",
  "windmill", "submarine", "hammock"
];
const ROUND_SECONDS = 80;
const rooms = new Map(); // roomCode -> room object

function createRoom(hostSocketId, hostName, settings = {}) {
  const code = nanoid();
  const room = {
    code,
    hostId: hostSocketId,
    players: [], // { id, name, score, connected }
    strokes: [],
    status: "lobby", // lobby | choosing | drawing | roundEnd | gameOver
    currentDrawerIndex: -1,
    currentRound: 0,
    totalRounds: settings.totalRounds || 3,
    currentWord: "",
    wordChoices: [],
    timeLeft: ROUND_SECONDS,
    timer: null,
    guessedCorrectly: new Set()
  };
  rooms.set(code, room);
  return room;
}

function publicRoomState(room) {
  return {
    code: room.code,
    status: room.status,
    players: room.players.map((p) => ({ id: p.id, name: p.name, score: p.score, connected: p.connected })),
    currentDrawerIndex: room.currentDrawerIndex,
    currentRound: room.currentRound,
    totalRounds: room.totalRounds,
    maskedWord: room.currentWord ? room.currentWord.replace(/[a-zA-Z]/g, "_ ") : "",
    timeLeft: room.timeLeft,
    strokes: room.strokes
  };
}

function broadcastState(room) {
  io.to(room.code).emit("room:state", publicRoomState(room));
}

function pickWordChoices() {
  const choices = [];
  while (choices.length < 3) {
    const w = WORD_BANK[Math.floor(Math.random() * WORD_BANK.length)];
    if (!choices.includes(w)) choices.push(w);
  }
  return choices;
}

function startTurn(room) {
  room.currentDrawerIndex = (room.currentDrawerIndex + 1) % room.players.length;
  if (room.currentDrawerIndex === 0) room.currentRound++;

  if (room.currentRound > room.totalRounds) {
    endGame(room);
    return;
  }

  room.strokes = [];
  room.guessedCorrectly = new Set();
  room.status = "choosing";
  room.wordChoices = pickWordChoices();
  room.currentWord = "";

  const drawer = room.players[room.currentDrawerIndex];
  broadcastState(room);
  io.to(drawer.id).emit("word:choices", room.wordChoices);
  io.to(room.code).emit("chat:system", `${drawer.name} is choosing a word...`);

  // Auto-pick if drawer doesn't choose within 10s
  room.chooseTimeout = setTimeout(() => {
    if (room.status === "choosing") {
      chooseWord(room, room.wordChoices[0]);
    }
  }, 10000);
}

function chooseWord(room, word) {
  clearTimeout(room.chooseTimeout);
  room.currentWord = word;
  room.status = "drawing";
  room.timeLeft = ROUND_SECONDS;

  const drawer = room.players[room.currentDrawerIndex];
  io.to(room.code).emit("chat:system", `${drawer.name}'s turn to draw!`);
  broadcastState(room);

  clearInterval(room.timer);
  room.timer = setInterval(() => {
    room.timeLeft--;
    io.to(room.code).emit("timer:tick", room.timeLeft);
    if (room.timeLeft <= 0) {
      clearInterval(room.timer);
      endRound(room);
    }
  }, 1000);
}

function endRound(room) {
  clearInterval(room.timer);
  io.to(room.code).emit("chat:system", `The word was "${room.currentWord}"`);
  room.status = "roundEnd";
  broadcastState(room);
  setTimeout(() => startTurn(room), 2500);
}

async function endGame(room) {
  room.status = "gameOver";
  const sorted = [...room.players].sort((a, b) => b.score - a.score);
  io.to(room.code).emit("game:over", sorted.map((p) => ({ name: p.name, score: p.score })));

  try {
    await LeaderboardEntry.insertMany(
      sorted.map((p, i) => ({
        roomCode: room.code,
        playerName: p.name,
        score: p.score,
        placement: i + 1
      }))
    );
  } catch (err) {
    console.error("Failed to save leaderboard:", err.message);
  }
}

// ---------- Socket handlers ----------
io.on("connection", (socket) => {
  socket.on("room:create", ({ name, totalRounds }, cb) => {
    const room = createRoom(socket.id, name, { totalRounds });
    room.players.push({ id: socket.id, name, score: 0, connected: true });
    socket.join(room.code);
    cb({ ok: true, roomCode: room.code });
    broadcastState(room);
  });

  socket.on("room:join", ({ roomCode, name }, cb) => {
    const room = rooms.get(roomCode);
    if (!room) return cb({ ok: false, error: "Room not found" });
    if (room.status !== "lobby") return cb({ ok: false, error: "Game already in progress" });

    room.players.push({ id: socket.id, name, score: 0, connected: true });
    socket.join(room.code);
    cb({ ok: true, roomCode: room.code });
    io.to(room.code).emit("chat:system", `${name} joined the room`);
    broadcastState(room);
  });

  socket.on("game:start", (roomCode) => {
    const room = rooms.get(roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (room.players.length < 2) return;
    room.currentRound = 0;
    room.currentDrawerIndex = -1;
    startTurn(room);
  });

  socket.on("word:choose", ({ roomCode, word }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    const drawer = room.players[room.currentDrawerIndex];
    if (!drawer || drawer.id !== socket.id) return;
    if (!room.wordChoices.includes(word)) return;
    chooseWord(room, word);
  });

  socket.on("draw:stroke", ({ roomCode, stroke }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    const drawer = room.players[room.currentDrawerIndex];
    if (!drawer || drawer.id !== socket.id) return; // only the drawer may draw
    room.strokes.push(stroke);
    socket.to(room.code).emit("draw:stroke", stroke); // relay to everyone else
  });

  socket.on("draw:undo", (roomCode) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    room.strokes.pop();
    io.to(room.code).emit("draw:sync", room.strokes);
  });

  socket.on("draw:clear", (roomCode) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    room.strokes = [];
    io.to(room.code).emit("draw:sync", room.strokes);
  });

  socket.on("chat:guess", ({ roomCode, text }) => {
    const room = rooms.get(roomCode);
    if (!room || room.status !== "drawing") return;
    const player = room.players.find((p) => p.id === socket.id);
    if (!player) return;

    const drawer = room.players[room.currentDrawerIndex];
    const isDrawer = drawer.id === socket.id;
    const alreadyGuessed = room.guessedCorrectly.has(socket.id);

    if (!isDrawer && !alreadyGuessed && text.trim().toLowerCase() === room.currentWord.toLowerCase()) {
      room.guessedCorrectly.add(socket.id);
      const speedBonus = Math.round((room.timeLeft / ROUND_SECONDS) * 100);
      player.score += 50 + speedBonus;
      drawer.score += 15;
      io.to(room.code).emit("chat:correct", { name: player.name });
      broadcastState(room);

      const guessersCount = room.players.length - 1;
      if (room.guessedCorrectly.size >= guessersCount) {
        endRound(room);
      }
    } else {
      // never leak the answer in chat -- just relay as a normal guess
      io.to(room.code).emit("chat:message", { name: player.name, text });
    }
  });

  socket.on("disconnect", () => {
    for (const room of rooms.values()) {
      const player = room.players.find((p) => p.id === socket.id);
      if (player) {
        player.connected = false;
        io.to(room.code).emit("chat:system", `${player.name} disconnected`);
        broadcastState(room);
      }
    }
  });
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));

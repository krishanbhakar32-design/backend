import express from "express";
import http from "http";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Server } from "socket.io";
import { customAlphabet } from "nanoid";

dotenv.config();

const nanoid = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 5);

// ---------- Required config (no silent fallbacks) ----------
// A missing CLIENT_URL used to fall back to "*" (accept any origin). That's
// an easy way to end up with a backend that quietly accepts connections
// from anywhere, or a frontend that can't tell it's misconfigured. Fail
// loudly instead so a bad deploy is obvious in the logs immediately.
const CLIENT_URL = process.env.CLIENT_URL;
if (!CLIENT_URL) {
  console.warn(
    "WARNING: CLIENT_URL is not set. CORS will reject all browser origins " +
    "until you set CLIENT_URL in your environment (e.g. your Vercel URL)."
  );
}

const app = express();
app.use(cors({ origin: CLIENT_URL || false }));
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CLIENT_URL || false, methods: ["GET", "POST"] }
});

// DB is optional for now — nothing in this build needs to persist yet.
if (process.env.MONGO_URI) {
  mongoose
    .connect(process.env.MONGO_URI)
    .then(() => console.log("MongoDB connected"))
    .catch((err) => console.error("MongoDB connection error:", err.message));
} else {
  console.log("No MONGO_URI set — running without a database (fine, nothing persists yet).");
}

app.get("/health", (req, res) => res.json({ ok: true }));

// ---------- Word pool (shuffle-bag, no repeats until exhausted) ----------
const WORD_BANK = [
  "guitar", "umbrella", "pyramid", "lighthouse", "pretzel", "skateboard", "backpack",
  "windmill", "submarine", "hammock", "telescope", "campfire", "anchor", "candle",
  "compass", "ladder", "kettle", "lantern", "mirror", "scissors", "typewriter",
  "violin", "wheelbarrow", "chandelier", "hourglass", "trophy", "parachute",
  "accordion", "binoculars", "bicycle", "drum", "envelope", "fan", "globe",
  "harp", "helmet", "kite", "magnet", "microscope", "necklace", "padlock",
  "piano", "raincoat", "sandal", "saddle", "shield", "suitcase", "thermometer",
  "trumpet", "wheel", "whistle", "anvil", "barrel", "basket", "bell", "bucket",
  "cage", "cannon", "castle", "chain", "clock", "coffin", "crown", "dagger",
  "flag", "gate", "harness", "jar", "key", "lamp", "map", "mask", "net",
  "oar", "pipe", "pot", "quill", "rope", "sail", "scroll", "spear", "staff",
  "throne", "torch", "vault", "wand", "well",
  "volcano", "waterfall", "glacier", "tornado", "cactus", "jellyfish", "octopus",
  "dragon", "unicorn", "penguin", "coral reef", "avalanche", "canyon", "comet",
  "desert island", "eclipse", "geyser", "iceberg", "lightning", "meteor",
  "mushroom cloud", "oasis", "quicksand", "rainbow", "sandstorm", "sinkhole",
  "starfish", "swamp", "thunderstorm", "tidal wave", "whirlpool", "beehive",
  "spiderweb", "cocoon", "driftwood", "fossil", "moss", "nest", "quarry",
  "reef", "tide pool",
  "sushi", "burrito", "pancake", "popcorn", "spaghetti", "watermelon", "cupcake",
  "sandwich", "ice cream cone", "birthday cake", "donut", "taco", "pizza",
  "waffle", "lollipop", "honeycomb", "gingerbread man", "hot dog", "noodles",
  "dumpling", "cheese wheel", "corn on the cob", "pumpkin pie", "milkshake",
  "sleepwalking", "juggling", "time travel", "gravity", "camouflage", "echo",
  "shadow puppet", "tug of war", "hide and seek", "quicksand trap", "levitation",
  "hibernation", "eavesdropping", "recycling", "teleportation", "invisibility",
  "hypnosis", "déjà vu", "stage fright", "writer's block", "sleep paralysis",
  "haunted house", "space station", "pirate ship", "ancient ruins", "night market",
  "abandoned mine", "secret passage", "treehouse", "greenhouse", "observatory",
  "windmill farm", "underground bunker", "floating market", "ghost town",
  "clock tower", "hall of mirrors", "hidden waterfall", "desert caravan",
  "mountain monastery", "sunken ship",
  "wizard", "vampire", "mermaid", "ninja", "pirate", "astronaut", "detective",
  "knight", "ghost", "robot", "genie", "yeti", "gnome", "centaur", "sphinx",
  "werewolf", "mummy", "cyclops", "scarecrow", "puppeteer"
];

const ROUND_SECONDS = 80;
const CHOOSE_SECONDS = 10;
const TIEBREAK_SECONDS = 25;
const VALID_THEMES = ["blackboard", "whiteboard", "neon", "graphpaper"];
const VALID_AVATARS = ["riya", "kabir", "zoya", "arjun", "mira", "dev"];
const MAX_PLAYERS_PER_ROOM = 10;
const MAX_NAME_LENGTH = 18;
const MAX_ROOM_NAME_LENGTH = 30;
const MAX_GUESS_LENGTH = 80;
const DISCONNECT_GRACE_MS = 12000; // how long a lobby ghost is kept before being purged

function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function drawWordChoices(room) {
  if (!room.wordBag || room.wordBag.length < 3) room.wordBag = shuffled(WORD_BANK);
  return room.wordBag.splice(0, 3);
}
function drawSingleWord(room) {
  if (!room.wordBag || room.wordBag.length < 1) room.wordBag = shuffled(WORD_BANK);
  return room.wordBag.splice(0, 1)[0];
}

function cleanName(raw) {
  return (raw || "").toString().trim().slice(0, MAX_NAME_LENGTH);
}

const rooms = new Map(); // roomCode -> room object

// ---------- Helpers ----------
function similarity(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const dp = Array(a.length + 1).fill(null).map(() => Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[a.length][b.length] / Math.max(a.length, b.length, 1);
}

function findPlayerBySocket(room, socketId) {
  return room.players.find((p) => p.socketId === socketId);
}

function createRoom({ hostClientId, roomName, theme, password }) {
  const code = nanoid();
  const cleanedRoomName = (roomName || "").toString().trim().slice(0, MAX_ROOM_NAME_LENGTH);
  const room = {
    code,
    roomName: cleanedRoomName || `Riddle Room ${code}`,
    hostClientId,
    password: (password || "").toString().trim() || null, // null = public, no password needed
    theme: VALID_THEMES.includes(theme) ? theme : "blackboard",
    players: [], // { clientId, socketId, name, avatar, score, connected, disconnectedAt }
    strokes: [],
    status: "lobby",
    currentDrawerIndex: -1,
    currentRound: 0,
    totalRounds: 3,
    currentWord: "",
    wordChoices: [],
    timeLeft: ROUND_SECONDS,
    timer: null,
    chooseTimeout: null,
    ghostSweepTimer: null,
    guessedCorrectly: new Set(),
    stats: { guessTimes: {}, drawerCorrectGuessesGenerated: {}, closestMiss: null },
    tiebreak: null
  };
  rooms.set(code, room);
  return room;
}

function publicRoomState(room) {
  return {
    code: room.code,
    roomName: room.roomName,
    hasPassword: !!room.password,
    theme: room.theme,
    status: room.status,
    hostClientId: room.hostClientId,
    players: room.players.map((p) => ({
      clientId: p.clientId, name: p.name, avatar: p.avatar, score: p.score, connected: p.connected
    })),
    currentDrawerIndex: room.currentDrawerIndex,
    currentRound: room.currentRound,
    totalRounds: room.totalRounds,
    maskedWord: room.currentWord ? room.currentWord.replace(/[a-zA-Z]/g, "_ ") : "",
    timeLeft: room.timeLeft,
    strokes: room.strokes,
    tiebreak: room.tiebreak ? { drawerIndex: room.tiebreak.candidates[room.tiebreak.index] ?? null } : null
  };
}

function publicRoomSummary(room) {
  return {
    code: room.code,
    roomName: room.roomName,
    theme: room.theme,
    playerCount: room.players.filter((p) => p.connected).length,
    maxPlayers: MAX_PLAYERS_PER_ROOM
  };
}

function broadcastState(room) {
  io.to(room.code).emit("room:state", publicRoomState(room));
  broadcastRoomList();
}

function broadcastRoomList() {
  const list = [...rooms.values()]
    .filter((r) => r.status === "lobby" && !r.password && r.players.some((p) => p.connected))
    .map(publicRoomSummary);
  io.emit("room:list", list);
}

// A ghost is a player who disconnected while the room was still in the
// lobby (i.e. before a match started) and hasn't reconnected within the
// grace period. These are the entries that would otherwise sit in the
// player list forever looking like a duplicate/stuck join.
function scheduleGhostSweep(room) {
  clearTimeout(room.ghostSweepTimer);
  room.ghostSweepTimer = setTimeout(() => {
    if (room.status !== "lobby") return;
    const before = room.players.length;
    room.players = room.players.filter((p) => p.connected || Date.now() - (p.disconnectedAt || 0) < DISCONNECT_GRACE_MS);
    if (room.players.length !== before) broadcastState(room);
    if (room.players.length === 0) {
      clearInterval(room.timer);
      clearTimeout(room.chooseTimeout);
      rooms.delete(room.code);
      broadcastRoomList();
    }
  }, DISCONNECT_GRACE_MS + 500);
}

function currentDrawerSocketId(room) {
  const drawer = room.players[room.currentDrawerIndex];
  return drawer ? drawer.socketId : null;
}

// ---------- Turn flow ----------
function startTurn(room) {
  room.currentDrawerIndex = (room.currentDrawerIndex + 1) % room.players.length;
  if (room.currentDrawerIndex === 0) room.currentRound++;

  if (room.currentRound > room.totalRounds) {
    finishMatch(room);
    return;
  }

  room.strokes = [];
  room.guessedCorrectly = new Set();
  room.status = "choosing";
  room.wordChoices = drawWordChoices(room);
  room.currentWord = "";
  room.timeLeft = CHOOSE_SECONDS;

  const drawer = room.players[room.currentDrawerIndex];
  broadcastState(room);
  if (drawer.socketId) io.to(drawer.socketId).emit("word:choices", room.wordChoices);
  io.to(room.code).emit("chat:system", `${drawer.name} is choosing a word...`);

  clearInterval(room.timer);
  room.timer = setInterval(() => {
    room.timeLeft--;
    io.to(room.code).emit("timer:tick", room.timeLeft);
    if (room.timeLeft <= 0) {
      clearInterval(room.timer);
      if (room.status === "choosing") chooseWord(room, room.wordChoices[0]);
    }
  }, 1000);
}

function chooseWord(room, word) {
  clearInterval(room.timer);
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

// ---------- Match end + tiebreaker ----------
function finishMatch(room) {
  const sorted = [...room.players].sort((a, b) => b.score - a.score);
  const topScore = sorted[0]?.score;
  const tiedForFirst = sorted.filter((p) => p.score === topScore);

  if (tiedForFirst.length > 1) {
    startTiebreak(room, tiedForFirst.map((p) => p.clientId));
  } else {
    endGame(room, sorted);
  }
}

function startTiebreak(room, tiedClientIds) {
  room.status = "tiebreak";
  room.tiebreak = { candidates: tiedClientIds.map((cid) => room.players.findIndex((p) => p.clientId === cid)), index: 0 };
  io.to(room.code).emit("chat:system", `It's a tie! Draw-off tiebreaker between: ${tiedClientIds
    .map((cid) => room.players.find((p) => p.clientId === cid)?.name)
    .join(", ")}`);
  runNextTiebreakDraw(room);
}

function runNextTiebreakDraw(room) {
  if (room.tiebreak.index >= room.tiebreak.candidates.length) {
    const winnerIdx = room.tiebreak.candidates[0];
    room.players[winnerIdx].score += 1;
    io.to(room.code).emit("chat:system", "No one guessed it — tiebreak decided by original standing.");
    const sorted = [...room.players].sort((a, b) => b.score - a.score);
    endGame(room, sorted);
    return;
  }

  room.currentDrawerIndex = room.tiebreak.candidates[room.tiebreak.index];
  room.strokes = [];
  room.guessedCorrectly = new Set();
  room.currentWord = drawSingleWord(room);
  room.timeLeft = TIEBREAK_SECONDS;

  const drawer = room.players[room.currentDrawerIndex];
  io.to(room.code).emit("chat:system", `Tiebreaker: ${drawer.name} draws now! (${TIEBREAK_SECONDS}s)`);
  if (drawer.socketId) io.to(drawer.socketId).emit("tiebreak:word", room.currentWord);
  broadcastState(room);

  clearInterval(room.timer);
  room.timer = setInterval(() => {
    room.timeLeft--;
    io.to(room.code).emit("timer:tick", room.timeLeft);
    if (room.timeLeft <= 0) {
      clearInterval(room.timer);
      advanceTiebreak(room, null);
    }
  }, 1000);
}

function advanceTiebreak(room, winnerClientId) {
  clearInterval(room.timer);
  if (winnerClientId) {
    const sorted = [...room.players].sort((a, b) => b.score - a.score);
    io.to(room.code).emit("chat:system", `${room.players.find((p) => p.clientId === winnerClientId)?.name} wins the tiebreaker!`);
    endGame(room, sorted, winnerClientId);
    return;
  }
  room.tiebreak.index++;
  setTimeout(() => runNextTiebreakDraw(room), 1500);
}

function endGame(room, sortedPlayers, tiebreakWinnerClientId) {
  room.status = "gameOver";
  clearInterval(room.timer);

  const stats = room.stats;
  let fastestGuesser = null;
  let bestAvg = Infinity;
  for (const [clientId, times] of Object.entries(stats.guessTimes)) {
    if (!times.length) continue;
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    if (avg < bestAvg) {
      bestAvg = avg;
      const p = room.players.find((pl) => pl.clientId === clientId);
      fastestGuesser = p ? { name: p.name, avgSeconds: Math.round(avg * 10) / 10 } : null;
    }
  }

  let bestDrawer = null;
  let mostGenerated = -1;
  for (const [clientId, count] of Object.entries(stats.drawerCorrectGuessesGenerated)) {
    if (count > mostGenerated) {
      mostGenerated = count;
      const p = room.players.find((pl) => pl.clientId === clientId);
      bestDrawer = p ? { name: p.name, correctGuessesGenerated: count } : null;
    }
  }

  io.to(room.code).emit("game:over", {
    standings: sortedPlayers.map((p) => ({ name: p.name, score: p.score })),
    tiebreakWinner: tiebreakWinnerClientId
      ? room.players.find((p) => p.clientId === tiebreakWinnerClientId)?.name
      : null,
    matchStats: { fastestGuesser, bestDrawer, closestMiss: stats.closestMiss }
  });
}

// ---------- Socket handlers ----------
io.on("connection", (socket) => {
  socket.on("room:list", (_, cb) => {
    const list = [...rooms.values()]
      .filter((r) => r.status === "lobby" && !r.password && r.players.some((p) => p.connected))
      .map(publicRoomSummary);
    if (cb) cb(list);
  });

  socket.on("room:create", ({ clientId, name, roomName, theme, password, avatar }, cb) => {
    const cleanedName = cleanName(name);
    if (!clientId || !cleanedName) return cb({ ok: false, error: "Enter a name first" });

    const room = createRoom({ hostClientId: clientId, roomName, theme, password });
    room.players.push({
      clientId, socketId: socket.id, name: cleanedName,
      avatar: VALID_AVATARS.includes(avatar) ? avatar : VALID_AVATARS[0],
      score: 0, connected: true, disconnectedAt: null
    });
    socket.join(room.code);
    cb({ ok: true, roomCode: room.code, state: publicRoomState(room) });
    broadcastState(room);
  });

  socket.on("room:join", ({ clientId, roomCode, name, password, avatar }, cb) => {
    const room = rooms.get(roomCode);
    if (!room) return cb({ ok: false, error: "Room not found" });

    const existing = room.players.find((p) => p.clientId === clientId);
    if (existing) {
      existing.socketId = socket.id;
      existing.connected = true;
      existing.disconnectedAt = null;
      socket.join(room.code);
      cb({ ok: true, roomCode: room.code, rejoined: true, state: publicRoomState(room) });
      io.to(room.code).emit("chat:system", `${existing.name} reconnected`);
      broadcastState(room);
      return;
    }

    if (room.status !== "lobby") return cb({ ok: false, error: "Game already in progress" });
    if (room.players.filter((p) => p.connected).length >= MAX_PLAYERS_PER_ROOM) {
      return cb({ ok: false, error: "Room is full" });
    }
    if (room.password && room.password !== (password || "").toString().trim()) {
      return cb({ ok: false, error: "Wrong password" });
    }

    const cleanedName = cleanName(name);
    if (!cleanedName) return cb({ ok: false, error: "Enter a name first" });

    room.players.push({
      clientId, socketId: socket.id, name: cleanedName,
      avatar: VALID_AVATARS.includes(avatar) ? avatar : VALID_AVATARS[0],
      score: 0, connected: true, disconnectedAt: null
    });
    socket.join(room.code);
    cb({ ok: true, roomCode: room.code, state: publicRoomState(room) });
    io.to(room.code).emit("chat:system", `${cleanedName} joined the room`);
    broadcastState(room);
  });

  socket.on("game:start", (roomCode) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    const requester = findPlayerBySocket(room, socket.id);
    if (!requester || requester.clientId !== room.hostClientId) return;
    if (room.players.filter((p) => p.connected).length < 2) return;

    room.currentRound = 0;
    room.currentDrawerIndex = -1;
    room.stats = { guessTimes: {}, drawerCorrectGuessesGenerated: {}, closestMiss: null };
    room.tiebreak = null;
    startTurn(room);
  });

  socket.on("word:choose", ({ roomCode, word }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (currentDrawerSocketId(room) !== socket.id) return;
    if (!room.wordChoices.includes(word)) return;
    chooseWord(room, word);
  });

  socket.on("draw:stroke", ({ roomCode, stroke }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (currentDrawerSocketId(room) !== socket.id) return;
    room.strokes.push(stroke);
    socket.to(room.code).emit("draw:stroke", stroke);
  });

  socket.on("draw:undo", (roomCode) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (currentDrawerSocketId(room) !== socket.id) return;
    room.strokes.pop();
    io.to(room.code).emit("draw:sync", room.strokes);
  });

  socket.on("draw:clear", (roomCode) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (currentDrawerSocketId(room) !== socket.id) return;
    room.strokes = [];
    io.to(room.code).emit("draw:sync", room.strokes);
  });

  socket.on("chat:guess", ({ roomCode, text }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (room.status !== "drawing" && room.status !== "tiebreak") return;

    const player = findPlayerBySocket(room, socket.id);
    if (!player) return;

    const drawer = room.players[room.currentDrawerIndex];
    const isDrawer = drawer.socketId === socket.id;
    const alreadyGuessed = room.guessedCorrectly.has(player.clientId);
    const guessText = (text || "").toString().trim().slice(0, MAX_GUESS_LENGTH);
    if (!guessText) return;

    const isCorrect = !isDrawer && !alreadyGuessed && guessText.toLowerCase() === room.currentWord.toLowerCase();

    if (isCorrect) {
      room.guessedCorrectly.add(player.clientId);

      if (room.status === "tiebreak") {
        advanceTiebreak(room, drawer.clientId);
        return;
      }

      const secondsTaken = ROUND_SECONDS - room.timeLeft;
      const speedBonus = Math.round((room.timeLeft / ROUND_SECONDS) * 100);
      player.score += 50 + speedBonus;
      drawer.score += 15;

      room.stats.guessTimes[player.clientId] = room.stats.guessTimes[player.clientId] || [];
      room.stats.guessTimes[player.clientId].push(secondsTaken);
      room.stats.drawerCorrectGuessesGenerated[drawer.clientId] =
        (room.stats.drawerCorrectGuessesGenerated[drawer.clientId] || 0) + 1;

      io.to(room.code).emit("chat:correct", { name: player.name });
      broadcastState(room);

      const guessersCount = room.players.filter((p) => p.connected).length - 1;
      if (room.guessedCorrectly.size >= guessersCount) endRound(room);
    } else {
      if (!isDrawer && room.status === "drawing" && room.currentWord) {
        const score = similarity(guessText, room.currentWord);
        if (score > 0.4 && score < 1 && (!room.stats.closestMiss || score > room.stats.closestMiss.score)) {
          room.stats.closestMiss = { name: player.name, guess: guessText, word: room.currentWord, score };
        }
      }
      io.to(room.code).emit("chat:message", { name: player.name, text: guessText });
    }
  });

  socket.on("disconnect", () => {
    for (const room of rooms.values()) {
      const player = findPlayerBySocket(room, socket.id);
      if (player) {
        player.connected = false;
        player.disconnectedAt = Date.now();
        io.to(room.code).emit("chat:system", `${player.name} disconnected`);
        broadcastState(room);
        if (room.status === "lobby") scheduleGhostSweep(room);
      }
    }
  });
});

// ---------- Self-ping keep-alive ----------
// Render's free tier spins the service down after ~15 minutes of no HTTP
// traffic. Pinging our own /health endpoint periodically keeps it awake.
// Only runs when we know our own public URL (set via RENDER_EXTERNAL_URL,
// which Render provides automatically — no need to hardcode it).
const SELF_URL = process.env.RENDER_EXTERNAL_URL || process.env.SELF_URL;
if (SELF_URL) {
  const PING_INTERVAL_MS = 10 * 60 * 1000;
  setInterval(() => {
    fetch(`${SELF_URL}/health`).catch(() => {
      // a failed self-ping isn't fatal, just means we might sleep this cycle
    });
  }, PING_INTERVAL_MS);
  console.log(`Self-ping keep-alive enabled for ${SELF_URL}`);
} else {
  console.log("SELF_URL/RENDER_EXTERNAL_URL not set — self-ping keep-alive disabled.");
}

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));

import express from "express";
import http from "http";
import { Server } from "socket.io";
import cors from "cors";

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"]
  }
});

app.use(cors());

const rooms = ["General", "Tech", "Gaming", "Random"];

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  socket.emit("rooms", rooms);

  socket.on("joinRoom", (room) => {
    socket.join(room);
    socket.currentRoom = room;
  });

  socket.on("sendMessage", ({ room, user, message }) => {
    io.to(room).emit("message", {
      user,
      message,
      time: new Date().toLocaleTimeString()
    });
  });

  socket.on("disconnect", () => {
    console.log("User disconnected:", socket.id);
  });
});

server.listen(4000, () => {
  console.log("Server running on http://localhost:4000");
});

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');

  if (fs.existsSync(publicIndex)) {
    res.sendFile(publicIndex);
  } else if (fs.existsSync(rootIndex)) {
    res.sendFile(rootIndex);
  } else {
    res.status(404).send('index.html nahi mila! GitHub par file ka naam (index.html) check karo.');
  }
});

const rooms = new Map();

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateCode() : code;
}

io.on('connection', (socket) => {
  socket.on('createRoom', ({ playerName, timeControl }) => {
    const code = generateCode();
    rooms.set(code, {
      code,
      timeControl: timeControl || 300,
      players: { w: { id: socket.id, name: playerName || 'White' }, b: null }
    });
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.color = 'w';
    socket.emit('roomCreated', { code, color: 'w', timeControl: timeControl || 300 });
  });

  socket.on('joinRoom', ({ code, playerName }) => {
    const roomCode = (code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('roomError', 'Room not found. Code check karo.');
    if (room.players.b) return socket.emit('roomError', 'Room full hai.');

    room.players.b = { id: socket.id, name: playerName || 'Black' };
    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.color = 'b';

    socket.emit('roomJoined', {
      code: roomCode,
      color: 'b',
      timeControl: room.timeControl,
      opponentName: room.players.w.name
    });
    io.to(room.players.w.id).emit('opponentJoined', { opponentName: room.players.b.name });
  });

  socket.on('makeMove', ({ code, move }) => socket.to(code).emit('opponentMove', move));
  socket.on('emojiReaction', ({ code, emoji }) => socket.to(code).emit('emojiReaction', { emoji }));
  socket.on('chatMessage', ({ code, sender, text }) => {
    if (!text || !text.trim()) return;
    io.to(code).emit('chatMessage', { sender, text: text.trim().slice(0, 200) });
  });
  socket.on('resign', ({ code, color }) => socket.to(code).emit('opponentResigned', { color }));
  socket.on('leaveRoom', () => handleDisconnect(socket));
  socket.on('disconnect', () => handleDisconnect(socket));
});

function handleDisconnect(socket) {
  const code = socket.data.roomCode;
  if (!code || !rooms.has(code)) return;
  socket.to(code).emit('opponentDisconnected');
  socket.leave(code);
  rooms.delete(code);
  socket.data.roomCode = null;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`♛ Indoor Players running on port ${PORT}`));
